// Descarga del inventario de Agrocarnes las bebidas de un pedido del restaurante
// cuando se confirma su pago (pedido del administrador, 31 dic 2026).
//
// Las bebidas son los platos con costo_regla.fuente = "compra" (ver costos.js).
// Por cada pedido con bebidas se crea un ajuste de inventario (AJ-xxxx) en la
// bodega de Agrocarnes que tenga existencia, con motivo "merma": la salida va al
// costo promedio y se contabiliza como costo de ventas (61359502 contra 1435).
// Si no hay existencia suficiente se descuenta lo que haya y el faltante queda
// anotado en pedidos.inventario_nota; el pago del pedido nunca falla por esto.
// Es idempotente: pedidos.inventario_ajuste_id evita descargar dos veces.
import { pool } from '../db/pool.js';
import { contexto } from '../db/contexto.js';
import { registrarMovimiento } from '../db/inventario.js';
import { contabilizar } from '../contabilidad/contabilizar.js';

const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

export async function descargarBebidas(pedidoId) {
  return contexto.exit(() => descargar(pedidoId));
}

async function descargar(pedidoId) {
  const c = await pool.connect();
  let ajusteId = null;
  try {
    await c.query('begin');
    const { rows: pr } = await c.query('SELECT id, codigo, turno, fecha, items, inventario_ajuste_id FROM pedidos WHERE id=$1 FOR UPDATE', [pedidoId]);
    const p = pr[0];
    if (!p || p.inventario_ajuste_id) { await c.query('rollback'); return null; }
    const { rows: menu } = await c.query(`SELECT id, costo_regla FROM pedidos_menu WHERE costo_regla->>'fuente' = 'compra'`);
    const reglas = new Map(menu.map(m => [m.id, m.costo_regla]));
    const pedir = [];
    for (const i of p.items || []) {
      const r = reglas.get(i.menu_id);
      if (r) pedir.push({ nombres: (r.productos || []).map(n => String(n).toLowerCase()), cant: Number(i.cant) * Number(r.cantidad || 1), plato: i.nombre });
    }
    if (!pedir.length) { await c.query('rollback'); return null; }

    // Existencia de las bebidas en las bodegas de Agrocarnes.
    const { rows: ex } = await c.query(
      `SELECT lower(p.nombre) AS nombre, p.id AS producto_id, p.nombre AS original, b.id AS bodega_id, b.empresa_id,
              coalesce(x.cantidad, 0) AS cantidad
         FROM producto p JOIN empresa e ON e.id = p.empresa_id
         JOIN bodega b ON b.empresa_id = p.empresa_id
         LEFT JOIN existencia x ON x.producto_id = p.id AND x.bodega_id = b.id
        WHERE e.nombre ILIKE 'agrocarnes%' AND p.maneja_inventario IS NOT FALSE
        ORDER BY coalesce(x.cantidad, 0) DESC`);
    const porBodega = new Map(); // bodega_id -> Map(producto_id -> cant)
    const faltan = [];
    let empresaId = null;
    for (const x of pedir) {
      // Primer producto de la lista con existencia; dentro de él, la bodega con más.
      let resto = x.cant;
      for (const n of x.nombres) {
        for (const e of ex.filter(e => e.nombre === n && Number(e.cantidad) > 0)) {
          const ya = porBodega.get(e.bodega_id)?.get(e.producto_id) || 0;
          const toma = Math.min(resto, Number(e.cantidad) - ya);
          if (toma <= 0) continue;
          if (!porBodega.has(e.bodega_id)) porBodega.set(e.bodega_id, new Map());
          porBodega.get(e.bodega_id).set(e.producto_id, ya + toma);
          empresaId = e.empresa_id; resto -= toma;
          if (resto <= 0) break;
        }
        if (resto <= 0) break;
      }
      if (resto > 0) faltan.push(`${x.plato} x${resto}`);
    }
    const nota = faltan.length ? `Sin existencia en Agrocarnes: ${faltan.join(', ')}` : null;
    if (!porBodega.size) {
      await c.query('UPDATE pedidos SET inventario_nota=$2 WHERE id=$1', [p.id, nota]);
      await c.query('commit');
      return null;
    }

    // Un pedido descarga de una sola bodega casi siempre; si son varias, se usa la de más líneas.
    const [bodegaId, lineas] = [...porBodega.entries()].sort((a, b) => b[1].size - a[1].size)[0];
    await c.query('select pg_advisory_xact_lock(4243)');
    const { rows: aj } = await c.query(
      `INSERT INTO ajuste_inventario (numero, empresa_id, bodega_id, fecha, observacion)
       VALUES ((SELECT coalesce(max(numero), 0) + 1 FROM ajuste_inventario), $1, $2, $3, $4) RETURNING id`,
      [empresaId, bodegaId, p.fecha, `Bebidas vendidas en el restaurante, pedido ${p.codigo}${p.turno ? ` (turno ${p.turno})` : ''}`]);
    ajusteId = aj[0].id;
    for (const [productoId, cant] of lineas) {
      const { rows: e } = await c.query('SELECT cantidad, costo_promedio FROM existencia WHERE bodega_id=$1 AND producto_id=$2 FOR UPDATE', [bodegaId, productoId]);
      const sistema = r3(e[0]?.cantidad || 0);
      const sale = Math.min(r3(cant), sistema);
      if (!(sale > 0)) continue;
      const costo = Number(e[0].costo_promedio || 0);
      await c.query(
        `INSERT INTO ajuste_inventario_item (ajuste_id, producto_id, cantidad_sistema, cantidad_contada, diferencia, costo_unitario, motivo)
         VALUES ($1, $2, $3, $4, $5, $6, 'merma')`, [ajusteId, productoId, sistema, r3(sistema - sale), -sale, costo]);
      await registrarMovimiento(c, { tipo: 'ajuste_salida', producto_id: productoId, bodega_id: bodegaId, cantidad: sale, costo_unitario: costo,
        referencia_tipo: 'ajuste_inventario', referencia_id: ajusteId });
    }
    await c.query('UPDATE pedidos SET inventario_ajuste_id=$2, inventario_nota=$3 WHERE id=$1', [p.id, ajusteId, nota]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    console.error(`[pedidos] inventario del pedido ${pedidoId}:`, e.message);
    return null;
  } finally { c.release(); }
  await contabilizar('ajuste_inventario', ajusteId);
  return ajusteId;
}

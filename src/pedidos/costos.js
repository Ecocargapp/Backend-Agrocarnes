// Costo de la carne de cada plato del restaurante.
//
// Un plato puede tener un costo fijo (pedidos_menu.costo) o una regla
// (pedidos_menu.costo_regla) que lo calcula con el precio de venta del corte en
// el software de Agrocarnes (la carnicería):
//   { "productos": ["Corte preferido", "Corte de respaldo", ...], "cantidad": 0.2 }
// Se usa el primer producto de la lista que tenga existencia; si ninguno tiene,
// el último. cantidad va en la unidad del producto (kg o un).
// costo = precio_venta × cantidad, redondeado a pesos.
//
// Las bebidas usan { "fuente": "compra", "productos": [...], "cantidad": 1 }:
// el costo es el de la última compra del producto en Agrocarnes (costo unitario
// más su IVA, que es lo que se pagó por unidad) × cantidad. Las compras anuladas
// y las líneas con costo 0 (bonificaciones) no cuentan.
//
// La consulta lee productos de la empresa Agrocarnes aunque el usuario esté
// limitado a otras empresas (por eso corre fuera del contexto de la petición).
import { pool } from '../db/pool.js';
import { contexto } from '../db/contexto.js';

async function cortesAgrocarnes() {
  const { rows } = await contexto.exit(() => pool.query(
    `SELECT lower(p.nombre) AS nombre, p.nombre AS original, p.precio_venta,
            coalesce((SELECT sum(x.cantidad) FROM existencia x WHERE x.producto_id = p.id), 0) AS existencia
       FROM producto p JOIN empresa e ON e.id = p.empresa_id
      WHERE e.nombre ILIKE 'agrocarnes%'`));
  return new Map(rows.map(r => [r.nombre, r]));
}

async function ultimasCompras() {
  const { rows } = await contexto.exit(() => pool.query(
    `SELECT DISTINCT ON (p.id) lower(p.nombre) AS nombre, p.nombre AS original,
            ci.costo_unitario * (1 + ci.iva_pct / 100) AS costo_pagado
       FROM compra_item ci
       JOIN compra c ON c.id = ci.compra_id AND c.estado = 'vigente'
       JOIN producto p ON p.id = ci.producto_id
       JOIN empresa e ON e.id = p.empresa_id
      WHERE e.nombre ILIKE 'agrocarnes%' AND ci.costo_unitario > 0
      ORDER BY p.id, c.fecha DESC, c.creado_en DESC`));
  return new Map(rows.map(r => [r.nombre, r]));
}

function aplicarCompra(regla, compras) {
  const c = (regla?.productos || []).map(n => compras.get(String(n).toLowerCase())).find(Boolean);
  if (!c) return null;
  return { costo: Math.round(Number(c.costo_pagado) * Number(regla.cantidad || 1)), corte: c.original };
}

function aplicarRegla(regla, cortes) {
  const lista = (regla?.productos || []).map(n => cortes.get(String(n).toLowerCase())).filter(Boolean);
  if (!lista.length) return null;
  const elegido = lista.find(c => Number(c.existencia) > 0) || lista[lista.length - 1];
  if (elegido.precio_venta == null) return null;
  return { costo: Math.round(Number(elegido.precio_venta) * Number(regla.cantidad || 0)), corte: elegido.original };
}

// Recibe filas de pedidos_menu y devuelve Map id -> { costo, corte } con el costo vigente.
export async function costosVigentes(menu) {
  const porCompra = m => m.costo_regla?.fuente === 'compra';
  const conCorte = menu.filter(m => m.costo_regla && !porCompra(m));
  const cortes = conCorte.length ? await cortesAgrocarnes() : new Map();
  const compras = menu.some(porCompra) ? await ultimasCompras() : new Map();
  const out = new Map();
  for (const m of menu) {
    const r = !m.costo_regla ? null : porCompra(m) ? aplicarCompra(m.costo_regla, compras) : aplicarRegla(m.costo_regla, cortes);
    out.set(m.id, r || { costo: m.costo ?? null, corte: null });
  }
  return out;
}

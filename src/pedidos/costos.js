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

function aplicarRegla(regla, cortes) {
  const lista = (regla?.productos || []).map(n => cortes.get(String(n).toLowerCase())).filter(Boolean);
  if (!lista.length) return null;
  const elegido = lista.find(c => Number(c.existencia) > 0) || lista[lista.length - 1];
  if (elegido.precio_venta == null) return null;
  return { costo: Math.round(Number(elegido.precio_venta) * Number(regla.cantidad || 0)), corte: elegido.original };
}

// Recibe filas de pedidos_menu y devuelve Map id -> { costo, corte } con el costo vigente.
export async function costosVigentes(menu) {
  const conRegla = menu.filter(m => m.costo_regla);
  const cortes = conRegla.length ? await cortesAgrocarnes() : new Map();
  const out = new Map();
  for (const m of menu) {
    const r = m.costo_regla ? aplicarRegla(m.costo_regla, cortes) : null;
    out.set(m.id, r || { costo: m.costo ?? null, corte: null });
  }
  return out;
}

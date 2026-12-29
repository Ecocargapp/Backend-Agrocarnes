// Pone en cada línea de los pedidos guardados el costo vigente de la carne del plato
// (precio de venta del corte en Agrocarnes × gramaje, o el costo fijo del plato).
// Se corre una vez al cambiar la forma de calcular el costo, para que la
// liquidación de días pasados quede fija y no cambie con el inventario.
// Uso: node scripts/costos-pedidos-pasados.js [desde AAAA-MM-DD]
import { pool } from '../src/db/pool.js';
import { costosVigentes } from '../src/pedidos/costos.js';

const desde = process.argv[2] || '2000-01-01';
const { rows: menu } = await pool.query('SELECT id, costo, costo_regla FROM pedidos_menu');
const vig = await costosVigentes(menu);
const { rows } = await pool.query('SELECT id, items FROM pedidos WHERE fecha >= $1', [desde]);
let n = 0;
for (const p of rows) {
  const items = (p.items || []).map(i => ({ ...i, costo: vig.get(i.menu_id)?.costo ?? null }));
  await pool.query('UPDATE pedidos SET items = $2 WHERE id = $1', [p.id, JSON.stringify(items)]);
  n++;
}
console.log(`Costos puestos en ${n} pedidos desde ${desde}.`);
await pool.end();

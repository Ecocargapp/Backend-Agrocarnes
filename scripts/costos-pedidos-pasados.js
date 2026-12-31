// Pone en cada línea de los pedidos guardados el costo vigente de la carne del plato
// (precio de venta del corte en Agrocarnes × gramaje, o el costo fijo del plato).
// Se corre una vez al cambiar la forma de calcular el costo, para que la
// liquidación de días pasados quede fija y no cambie con el inventario.
// Uso: node scripts/costos-pedidos-pasados.js [desde AAAA-MM-DD] [--solo-bebidas]
// Con --solo-bebidas cambia solo las líneas de platos que se costean por compra
// (bebidas) y deja la carne con el costo que ya tenía.
// Con --plato "Nombre" (se puede repetir) cambia solo esos platos.
import { pool } from '../src/db/pool.js';
import { costosVigentes } from '../src/pedidos/costos.js';

const args = process.argv.slice(2);
const soloBebidas = args.includes('--solo-bebidas');
const desde = args.find(a => /^\d{4}-\d{2}-\d{2}$/.test(a)) || '2000-01-01';
const platos = args.flatMap((a, i) => (a === '--plato' && args[i + 1] ? [args[i + 1].toLowerCase()] : []));
const { rows: menu } = await pool.query('SELECT id, costo, costo_regla FROM pedidos_menu');
const vig = await costosVigentes(menu);
const bebidas = new Set(menu.filter(m => m.costo_regla?.fuente === 'compra').map(m => m.id));
const { rows: nombres } = await pool.query('SELECT id, lower(nombre) AS nombre FROM pedidos_menu');
const elegidos = new Set(nombres.filter(m => platos.includes(m.nombre)).map(m => m.id));
const tocar = id => (platos.length ? elegidos.has(id) : soloBebidas ? bebidas.has(id) : true);
const { rows } = await pool.query('SELECT id, items FROM pedidos WHERE fecha >= $1', [desde]);
let n = 0;
for (const p of rows) {
  const items = (p.items || []).map(i => (!tocar(i.menu_id) ? i : { ...i, costo: vig.get(i.menu_id)?.costo ?? null }));
  await pool.query('UPDATE pedidos SET items = $2 WHERE id = $1', [p.id, JSON.stringify(items)]);
  n++;
}
console.log(`Costos puestos en ${n} pedidos desde ${desde}.`);
await pool.end();

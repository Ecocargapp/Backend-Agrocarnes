// Muestra, por cada informe recibido de arco, los encabezados y la primera fila
// con su posición, para mapear las columnas antes de importar.
//   node scripts/arco-inspeccionar.js [empresa] [tipo]
import 'dotenv/config';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const [empresa, tipo] = process.argv.slice(2);
const { rows } = await pool.query(
  `select distinct on (empresa, tipo) empresa, tipo, filas, datos from importacion_arco
   where ($1::text is null or empresa = $1) and ($2::text is null or tipo = $2) order by empresa, tipo, id desc`,
  [empresa || null, tipo || null]
);
for (const r of rows) {
  const lineas = r.datos.split('\n');
  const h = lineas[0].replace(/^#/, '').split('|');
  const f = (lineas[1] || '').split('|');
  console.log(`== ${r.empresa}/${r.tipo} filas=${r.filas} cols h=${h.length} f=${f.length}`);
  const n = Math.max(h.length, f.length);
  const partes = [];
  for (let i = 0; i < n; i++) if (h[i] || f[i]) partes.push(`${i}:${(h[i] || '').slice(0, 14)}=${(f[i] || '').slice(0, 22)}`);
  console.log('  ' + partes.join(' · '));
}
await pool.end();

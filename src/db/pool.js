import 'dotenv/config';
import pg from 'pg';
import { empresasDelContexto } from './contexto.js';

const { Pool } = pg;

// Pool propio de Agrocarnes: apunta a PGDATABASE=agrocarnes, una base de
// datos separada de la que usa AgroSoft en el mismo servidor Postgres.
export const pool = new Pool({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
});

// Cada conexión que sale del pool lleva las empresas que puede ver el usuario
// de la petición en curso (app.empresas); '' = sin restricción. Se fija en
// cada préstamo porque las conexiones se reutilizan entre peticiones.
const conectarOriginal = pool.connect.bind(pool);
pool.connect = async () => {
  const client = await conectarOriginal();
  try {
    const empresas = empresasDelContexto();
    await client.query("select set_config('app.empresas', $1, false)", [empresas ? empresas.join(',') : '']);
  } catch (err) {
    client.release(err);
    throw err;
  }
  return client;
};
pool.query = async (text, params) => {
  const client = await pool.connect();
  try {
    return await client.query(text, params);
  } finally {
    client.release();
  }
};

export async function query(text, params) {
  return pool.query(text, params);
}

pool.on('error', (err) => {
  console.error('Error inesperado en el pool de Postgres (agrocarnes-api):', err);
});

// Recepción de informes de arco365 para la migración de saldos iniciales.
// Se habilita solo si IMPORTACION_ARCO_CLAVE está en el .env; se llama desde
// la página de arco (otro dominio), por eso acepta texto plano sin token de
// sesión y valida la clave. Quitar la clave del .env al terminar la migración.
import express from 'express';
import { pool } from '../db/pool.js';

export const router = express.Router();

router.post('/:clave/:empresa/:tipo', express.text({ type: '*/*', limit: '20mb' }), async (req, res) => {
  const clave = process.env.IMPORTACION_ARCO_CLAVE;
  if (!clave || clave.length < 20 || req.params.clave !== clave) return res.status(404).end();
  const { empresa, tipo } = req.params;
  if (!/^(franpabel|dmonsa)$/.test(empresa) || !/^[a-z_]{3,30}$/.test(tipo)) return res.status(400).json({ error: 'empresa o tipo inválido' });
  const datos = String(req.body || '');
  const filas = datos ? datos.split('\n').length : 0;
  await pool.query('insert into importacion_arco (empresa, tipo, datos, filas) values ($1, $2, $3, $4)', [empresa, tipo, datos, filas]);
  res.set('Access-Control-Allow-Origin', '*').json({ ok: true, filas });
});

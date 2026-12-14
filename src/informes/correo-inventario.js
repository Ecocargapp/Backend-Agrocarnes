// Correo diario con el inventario valorizado de res y cerdo de Agrocarnes.
//
// Un job dentro de la API revisa cada 5 minutos si ya pasó la hora de envío
// (hora de Colombia, por defecto 06:30) y si el correo del día no se ha
// enviado. El envío del día queda registrado en `envio_reporte`, así un
// reinicio de pm2 no lo duplica y, si el servidor estuvo apagado a la hora de
// envío, sale apenas vuelva a arrancar (hasta las 20:00).
//
// Solo lee existencias: no mueve inventario ni contabilidad.
//
// Variables (.env):
//   INVENTARIO_CORREO_PARA     destinatario(s), separados por coma. Vacío = job apagado.
//   INVENTARIO_CORREO_HORA     HH:MM hora de Colombia (por defecto 06:30).
//   INVENTARIO_CORREO_EMPRESA  empresa cuyas bodegas se reportan (por defecto Agrocarnes).
//   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM  cuenta que envía.
//
// Clasificación por código de producto:
//   res   = 2xxx (ej. 2001 Posta … 2010 Costilla de Res) y R1xxx (R1001…)
//   cerdo = 1xxx (ej. 1001 Cañón … 1036 Cuero de cerdo)

import nodemailer from 'nodemailer';
import { pool } from '../db/pool.js';

const REPORTE = 'inventario_res_cerdo';
const HORA_LIMITE_MIN = 20 * 60; // después de las 20:00 ya no se envía el del día
const MAX_INTENTOS_DIA = 6;

export const GRUPOS = [
  { clave: 'res', titulo: 'Res', prueba: (codigo) => /^(2\d{3}|R\d{4})$/i.test(codigo || '') },
  { clave: 'cerdo', titulo: 'Cerdo', prueba: (codigo) => /^1\d{3}$/.test(codigo || '') },
];

// Colombia no tiene horario de verano: UTC-5 fijo, igual que el resto del código.
export function ahoraBogota(ms = Date.now()) {
  const d = new Date(ms - 5 * 3600e3);
  return { fecha: d.toISOString().slice(0, 10), minutos: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

const fmtNum = (v, dec = 3) => new Intl.NumberFormat('es-CO', { maximumFractionDigits: dec }).format(v);
const fmtPeso = (v) => '$ ' + new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(Math.round(v));
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fechaLarga = (ymd) => { const [a, m, d] = ymd.split('-').map(Number); return `${d} ${MESES[m - 1]} ${a}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Lee las existencias con saldo de las bodegas de la empresa.
export async function leerInventario(empresa = process.env.INVENTARIO_CORREO_EMPRESA || 'Agrocarnes') {
  const { rows } = await pool.query(
    `select b.nombre as bodega, p.codigo, p.nombre, p.unidad_medida,
            e.cantidad::float8 as cantidad, e.costo_promedio::float8 as costo_promedio
       from existencia e
       join producto p on p.id = e.producto_id
       join bodega b on b.id = e.bodega_id
       join empresa em on em.id = b.empresa_id
      where lower(em.nombre) = lower($1) and e.cantidad > 0
      order by p.codigo nulls last, p.nombre, b.nombre`,
    [empresa]
  );
  return { empresa, filas: rows };
}

// Arma el informe (agrupado por res y cerdo) a partir de las filas.
export function armarInforme({ empresa, filas }, fecha) {
  const grupos = GRUPOS.map((g) => {
    const items = filas.filter((f) => g.prueba(f.codigo)).map((f) => ({
      ...f, valor: Number(f.cantidad) * Number(f.costo_promedio),
    }));
    return {
      ...g,
      items,
      kg: items.filter((i) => i.unidad_medida === 'kg').reduce((s, i) => s + Number(i.cantidad), 0),
      valor: items.reduce((s, i) => s + i.valor, 0),
    };
  });
  const total = grupos.reduce((s, g) => s + g.valor, 0);
  const variasBodegas = new Set(filas.map((f) => f.bodega)).size > 1;
  const titulo = `Inventario valorizado res y cerdo · ${empresa} · ${fechaLarga(fecha)}`;

  const texto = [
    titulo, '',
    ...grupos.flatMap((g) => [
      `${g.titulo}: ${fmtNum(g.kg)} kg, ${fmtPeso(g.valor)}`,
      ...(g.items.length ? g.items.map((i) =>
        `  ${i.codigo} ${i.nombre}${variasBodegas ? ` (${i.bodega})` : ''}: ${fmtNum(i.cantidad)} ${i.unidad_medida} a ${fmtPeso(i.costo_promedio)} = ${fmtPeso(i.valor)}`)
        : ['  Sin existencias']),
      '',
    ]),
    `Total res y cerdo: ${fmtPeso(total)}`,
    '', 'Valores al costo promedio del programa Agrocarnes a la hora del envío.',
  ].join('\n');

  const celda = 'padding:6px 10px;border-bottom:1px solid #e5e5e5;';
  const num = celda + 'text-align:right;white-space:nowrap;';
  const tabla = (g) => `
    <h3 style="margin:22px 0 6px;font-size:16px;">${esc(g.titulo)}: ${esc(fmtNum(g.kg))} kg · ${esc(fmtPeso(g.valor))}</h3>
    ${g.items.length ? `<table style="border-collapse:collapse;width:100%;font-size:14px;">
      <tr style="background:#f6f6f6;">
        <th style="${celda}text-align:left;">Producto</th>
        ${variasBodegas ? `<th style="${celda}text-align:left;">Bodega</th>` : ''}
        <th style="${num}">Cantidad</th><th style="${num}">Costo prom.</th><th style="${num}">Valor</th>
      </tr>
      ${g.items.map((i) => `<tr>
        <td style="${celda}">${esc(i.codigo)} · ${esc(i.nombre)}</td>
        ${variasBodegas ? `<td style="${celda}">${esc(i.bodega)}</td>` : ''}
        <td style="${num}">${esc(fmtNum(i.cantidad))} ${esc(i.unidad_medida)}</td>
        <td style="${num}">${esc(fmtPeso(i.costo_promedio))}</td>
        <td style="${num}">${esc(fmtPeso(i.valor))}</td>
      </tr>`).join('')}
    </table>` : '<p style="margin:0;color:#666;">Sin existencias.</p>'}`;

  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#222;max-width:720px;">
    <h2 style="margin:0 0 4px;font-size:19px;">${esc(titulo)}</h2>
    <p style="margin:0 0 4px;font-size:15px;"><b>Total res y cerdo: ${esc(fmtPeso(total))}</b></p>
    <p style="margin:0;font-size:14px;color:#555;">${grupos.map((g) => `${esc(g.titulo)} ${esc(fmtPeso(g.valor))}`).join(' · ')}</p>
    ${grupos.map(tabla).join('')}
    <p style="margin:22px 0 0;font-size:12px;color:#888;">Valores al costo promedio del programa Agrocarnes a la hora del envío.</p>
  </div>`;

  return { asunto: titulo, texto, html, total, grupos };
}

function crearTransporte() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: Number(process.env.SMTP_PORT || 465) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

export async function enviarInforme({ fecha = ahoraBogota().fecha, transporte = crearTransporte() } = {}) {
  const para = process.env.INVENTARIO_CORREO_PARA;
  if (!para) throw new Error('Falta INVENTARIO_CORREO_PARA en .env');
  const informe = armarInforme(await leerInventario(), fecha);
  await transporte.sendMail({
    from: process.env.SMTP_FROM || `Agrocarnes <${process.env.SMTP_USER}>`,
    to: para,
    subject: informe.asunto,
    text: informe.texto,
    html: informe.html,
  });
  return informe;
}

export function iniciarJobCorreoInventario({ cadaMs = 5 * 60_000 } = {}) {
  const { INVENTARIO_CORREO_PARA: para, SMTP_USER, SMTP_PASS } = process.env;
  if (!para || !SMTP_USER || !SMTP_PASS) {
    console.log('Correo diario de inventario: apagado (faltan INVENTARIO_CORREO_PARA, SMTP_USER o SMTP_PASS en .env)');
    return null;
  }
  const [hh, mm] = (process.env.INVENTARIO_CORREO_HORA || '06:30').split(':').map(Number);
  const horaMin = (Number.isFinite(hh) ? hh : 6) * 60 + (Number.isFinite(mm) ? mm : 30);
  const intentos = new Map(); // fecha -> intentos fallidos (en memoria)
  let corriendo = false;

  const tick = async () => {
    if (corriendo) return;
    const { fecha, minutos } = ahoraBogota();
    if (minutos < horaMin || minutos >= HORA_LIMITE_MIN) return;
    if ((intentos.get(fecha) || 0) >= MAX_INTENTOS_DIA) return;
    corriendo = true;
    try {
      const { rowCount } = await pool.query(
        `insert into envio_reporte (reporte, fecha, destinatario) values ($1, $2, $3)
         on conflict (reporte, fecha) do nothing`,
        [REPORTE, fecha, para]
      );
      if (!rowCount) return; // ya se envió (o se está enviando) el de hoy
      try {
        const inf = await enviarInforme({ fecha });
        await pool.query('update envio_reporte set enviado_en = now() where reporte = $1 and fecha = $2', [REPORTE, fecha]);
        console.log(`Correo diario de inventario ${fecha} enviado a ${para} (total ${fmtPeso(inf.total)})`);
      } catch (err) {
        await pool.query('delete from envio_reporte where reporte = $1 and fecha = $2', [REPORTE, fecha]);
        intentos.set(fecha, (intentos.get(fecha) || 0) + 1);
        console.error(`Correo diario de inventario ${fecha}: no se pudo enviar (intento ${intentos.get(fecha)}):`, err.message);
      }
    } catch (err) {
      console.error('Correo diario de inventario:', err.message);
    } finally {
      corriendo = false;
    }
  };
  console.log(`Correo diario de inventario: activo, ${String(Math.floor(horaMin / 60)).padStart(2, '0')}:${String(horaMin % 60).padStart(2, '0')} hora de Colombia, a ${para}`);
  setTimeout(tick, 20_000);
  return setInterval(tick, cadaMs);
}

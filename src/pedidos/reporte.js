// Reporte diario de ventas del restaurante por correo.
// Cada día, a la hora REPORTE_PEDIDOS_HORA (hora de Bogotá, por defecto 18:00), manda a
// REPORTE_PEDIDOS_PARA (correos separados por coma) el resumen del día y el detalle de
// cada pedido pagado. Queda anotado en pedidos_config ('reporte_enviado') para no mandarlo
// dos veces aunque el servidor se reinicie. Si el servidor estaba apagado a la hora, lo
// manda apenas vuelve a arrancar ese mismo día.
import { pool } from '../db/pool.js';
import { enviarCorreo, smtpConfigurado } from './smtp.js';

const PAGADOS = ['pagado', 'preparando', 'listo', 'entregado'];
const TZ = 'America/Bogota';

const peso = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hora = (d) => (d ? new Date(d).toLocaleTimeString('es-CO', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }) : '');

export function destinatarios() {
  return String(process.env.REPORTE_PEDIDOS_PARA || '').split(',').map((x) => x.trim()).filter(Boolean);
}

async function ahoraBogota() {
  const { rows } = await pool.query(
    `SELECT (now() AT TIME ZONE '${TZ}')::date::text AS fecha, to_char(now() AT TIME ZONE '${TZ}', 'HH24:MI') AS hhmm`);
  return rows[0];
}

export async function datosDelDia(fecha) {
  const { rows } = await pool.query(
    `SELECT turno, codigo, nombre, llevar, comentario, items, total, medio, estado, pagado_en
       FROM pedidos WHERE fecha = $1 AND estado = ANY($2) ORDER BY turno`, [fecha, PAGADOS]);
  const { rows: rech } = await pool.query(
    `SELECT count(*)::int AS n FROM pedidos WHERE fecha = $1 AND estado = 'rechazado'`, [fecha]);
  const { rows: pend } = await pool.query(
    `SELECT count(*)::int AS n FROM pedidos WHERE fecha = $1 AND estado = 'pendiente'`, [fecha]);

  const total = rows.reduce((s, p) => s + Number(p.total), 0);
  const porMedio = { transferencia: 0, efectivo: 0 };
  const platos = new Map();
  for (const p of rows) {
    porMedio[p.medio] = (porMedio[p.medio] || 0) + Number(p.total);
    for (const i of p.items || []) {
      const k = i.nombre;
      const v = platos.get(k) || { nombre: k, cant: 0, valor: 0 };
      v.cant += Number(i.cant) || 0;
      v.valor += (Number(i.cant) || 0) * (Number(i.precio) || 0);
      platos.set(k, v);
    }
  }
  return {
    fecha,
    pedidos: rows,
    total,
    porMedio,
    platos: [...platos.values()].sort((a, b) => b.cant - a.cant || b.valor - a.valor),
    rechazados: rech[0].n,
    sinConfirmar: pend[0].n,
  };
}

export function armarHtml(d) {
  const fechaTxt = new Date(d.fecha + 'T12:00:00Z').toLocaleDateString('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const td = 'style="padding:6px 8px;border-bottom:1px solid #e5e0da;vertical-align:top"';
  const tdr = 'style="padding:6px 8px;border-bottom:1px solid #e5e0da;text-align:right;white-space:nowrap"';
  const th = 'style="padding:6px 8px;border-bottom:2px solid #8b1a1a;text-align:left;font-size:13px;color:#555"';
  const thr = 'style="padding:6px 8px;border-bottom:2px solid #8b1a1a;text-align:right;font-size:13px;color:#555"';
  const promedio = d.pedidos.length ? d.total / d.pedidos.length : 0;

  const resumen = `
    <table style="border-collapse:collapse;margin:8px 0 18px">
      <tr><td ${td}>Pedidos pagados</td><td ${tdr}><b>${d.pedidos.length}</b></td></tr>
      <tr><td ${td}>Ventas del día</td><td ${tdr}><b>${peso(d.total)}</b></td></tr>
      <tr><td ${td}>Por transferencia</td><td ${tdr}>${peso(d.porMedio.transferencia)}</td></tr>
      <tr><td ${td}>En efectivo</td><td ${tdr}>${peso(d.porMedio.efectivo)}</td></tr>
      <tr><td ${td}>Valor promedio por pedido</td><td ${tdr}>${peso(promedio)}</td></tr>
      ${d.rechazados ? `<tr><td ${td}>Pagos rechazados</td><td ${tdr}>${d.rechazados}</td></tr>` : ''}
      ${d.sinConfirmar ? `<tr><td ${td}>Pedidos que quedaron sin confirmar el pago</td><td ${tdr}>${d.sinConfirmar}</td></tr>` : ''}
    </table>`;

  const platos = d.platos.length ? `
    <h3 style="margin:18px 0 6px">Platos vendidos</h3>
    <table style="border-collapse:collapse;width:100%;max-width:560px">
      <tr><th ${th}>Plato</th><th ${thr}>Cantidad</th><th ${thr}>Valor</th></tr>
      ${d.platos.map((p) => `<tr><td ${td}>${esc(p.nombre)}</td><td ${tdr}>${p.cant}</td><td ${tdr}>${peso(p.valor)}</td></tr>`).join('')}
    </table>` : '';

  const detalle = d.pedidos.length ? `
    <h3 style="margin:18px 0 6px">Detalle por turno</h3>
    <table style="border-collapse:collapse;width:100%">
      <tr><th ${th}>Turno</th><th ${th}>Hora</th><th ${th}>Cliente</th><th ${th}>Pedido</th><th ${th}>Medio</th><th ${thr}>Total</th></tr>
      ${d.pedidos.map((p) => {
        const items = (p.items || []).map((i) => {
          const extra = [i.acomp, i.termino, i.nota].filter(Boolean).join(', ');
          return `${i.cant} × ${esc(i.nombre)}${extra ? ` <span style="color:#777">(${esc(extra)})</span>` : ''}`;
        }).join('<br>');
        const com = p.comentario ? `<br><span style="color:#777">Comentario: ${esc(p.comentario)}</span>` : '';
        return `<tr><td ${td}><b>${esc(p.turno)}</b></td><td ${td}>${esc(hora(p.pagado_en))}</td><td ${td}>${esc(p.nombre || '—')}${p.llevar ? '<br><span style="color:#777">Para llevar</span>' : ''}</td><td ${td}>${items}${com}</td><td ${td}>${esc(p.medio)}</td><td ${tdr}>${peso(p.total)}</td></tr>`;
      }).join('')}
    </table>` : '<p>Hoy no hubo pedidos pagados por la app.</p>';

  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:15px">
    <h2 style="color:#8b1a1a;margin:0 0 4px">Ventas del restaurante</h2>
    <p style="margin:0 0 10px;color:#555">${esc(fechaTxt)}</p>
    ${resumen}${platos}${detalle}
    <p style="color:#999;font-size:12px;margin-top:24px">Reporte automático de la app de pedidos de Agrocarnes.</p>
  </body></html>`;
}

export async function enviarReporte(fecha, para = destinatarios()) {
  const d = await datosDelDia(fecha);
  const asunto = `Ventas del restaurante ${fecha}: ${d.pedidos.length} pedidos, ${peso(d.total)}`;
  await enviarCorreo({ para, asunto, html: armarHtml(d) });
  return { fecha, pedidos: d.pedidos.length, total: d.total, para };
}

async function yaEnviado(fecha) {
  const { rows } = await pool.query(`SELECT valor FROM pedidos_config WHERE clave = 'reporte_enviado'`);
  return rows[0]?.valor?.fecha === fecha;
}

async function marcarEnviado(fecha) {
  await pool.query(
    `INSERT INTO pedidos_config (clave, valor) VALUES ('reporte_enviado', $1::jsonb)
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`,
    [JSON.stringify({ fecha, en: new Date().toISOString() })]);
}

let corriendo = false;
let reintentarDesde = 0; // tras un fallo espera 30 min antes de volver a intentar
async function revisar() {
  if (corriendo || Date.now() < reintentarDesde) return;
  corriendo = true;
  try {
    const para = destinatarios();
    if (!para.length || !smtpConfigurado()) return;
    const { fecha, hhmm } = await ahoraBogota();
    const horaReporte = /^\d{2}:\d{2}$/.test(process.env.REPORTE_PEDIDOS_HORA || '') ? process.env.REPORTE_PEDIDOS_HORA : '18:00';
    if (hhmm < horaReporte || (await yaEnviado(fecha))) return;
    await enviarReporte(fecha, para);
    await marcarEnviado(fecha);
    console.log(`[reporte pedidos] enviado ${fecha} a ${para.length} correo(s)`);
  } catch (e) {
    reintentarDesde = Date.now() + 30 * 60_000;
    console.error('[reporte pedidos] no se pudo enviar (reintenta en 30 min):', e.message);
  } finally {
    corriendo = false;
  }
}

export function iniciarReportePedidos(cadaMs = 60_000) {
  if (!destinatarios().length) {
    console.log('[reporte pedidos] sin REPORTE_PEDIDOS_PARA en el .env; no se mandará el reporte diario');
  } else if (!smtpConfigurado()) {
    console.log('[reporte pedidos] falta SMTP_HOST, SMTP_USUARIO o SMTP_CLAVE en el .env; no se mandará el reporte diario');
  }
  setTimeout(revisar, 5_000);
  return setInterval(revisar, cadaMs);
}

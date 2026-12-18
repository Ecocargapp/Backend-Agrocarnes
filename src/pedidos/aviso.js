// Aviso por correo de cada pedido nuevo del restaurante.
// Cuando un cliente envía un pedido desde su celular, manda un correo a AVISO_PEDIDOS_PARA
// (correos separados por coma) con el nombre, el código, los platos, los comentarios, el total
// y cómo va a pagar. Usa la misma configuración SMTP del reporte diario. El turno todavía no
// existe en ese momento: se asigna cuando Caja confirma el pago.
// Nunca frena ni hace fallar el pedido: si el correo no sale, solo queda en el log.
import { enviarCorreo, smtpConfigurado } from './smtp.js';

const TZ = 'America/Bogota';
const peso = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function destinatariosAviso() {
  return String(process.env.AVISO_PEDIDOS_PARA || '').split(',').map((x) => x.trim()).filter(Boolean);
}

let avisoFaltaConfig = false;

function estadoPago(p) {
  if (p.medio === 'efectivo') return 'Paga en efectivo en Caja. Pendiente de confirmar.';
  if (p.whatsapp) return 'Transferencia: dice que manda el comprobante por WhatsApp. Pendiente de confirmar.';
  return 'Transferencia: subió el comprobante. Pendiente de confirmar en Caja.';
}

export function armarAviso(p) {
  const td = 'padding:6px 8px;border-bottom:1px solid #eee;vertical-align:top';
  const filas = (p.items || []).map((i) => {
    const extra = [i.acomp, i.termino].filter(Boolean).join(' · ');
    return `<tr><td style="${td}">${esc(i.cant)} ×</td><td style="${td}"><b>${esc(i.nombre)}</b>`
      + `${extra ? `<br><span style="color:#8a5a00">${esc(extra)}</span>` : ''}`
      + `${i.nota ? `<br><i style="color:#b0283d">${esc(i.nota)}</i>` : ''}</td>`
      + `<td style="${td};text-align:right">${peso(i.precio * i.cant)}</td></tr>`;
  }).join('');
  const cuando = new Date(p.creado || Date.now()).toLocaleTimeString('es-CO', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  const caja = (process.env.PEDIDOS_URL || 'https://api-agrocarnes.agrofranpabel.com/pedidos/') + '#caja';
  return `<div style="font-family:Arial,sans-serif;font-size:15px;color:#222;max-width:560px">
<h2 style="margin:0 0 4px">Pedido nuevo de ${esc(p.nombre)}</h2>
<p style="margin:0 0 12px;color:#666">Código ${esc(p.codigo)} · ${esc(cuando)}${p.llevar ? ' · <b>PARA LLEVAR</b>' : ' · para comer aquí'}</p>
<table style="border-collapse:collapse;width:100%">${filas}
<tr><td></td><td style="padding:8px;text-align:right"><b>Total</b></td><td style="padding:8px;text-align:right"><b>${peso(p.total)}</b></td></tr></table>
${p.comentario ? `<p style="background:#fff4dc;border-left:4px solid #f2b14d;padding:8px 10px"><b>Comentario:</b> ${esc(p.comentario)}</p>` : ''}
<p><b>Pago:</b> ${esc(estadoPago(p))}</p>
<p style="color:#666">El turno se asigna cuando Caja confirme el pago, en <a href="${esc(caja)}">${esc(caja)}</a>.</p>
</div>`;
}

export function avisarPedidoNuevo(p) {
  const para = destinatariosAviso();
  if (!para.length) return;
  if (!smtpConfigurado()) {
    if (!avisoFaltaConfig) { avisoFaltaConfig = true; console.warn('[aviso pedidos] falta SMTP_HOST, SMTP_USUARIO o SMTP_CLAVE; no se mandan avisos de pedidos nuevos'); }
    return;
  }
  const asunto = `Pedido nuevo ${p.codigo}: ${p.nombre}, ${peso(p.total)}`;
  enviarCorreo({ para, asunto, html: armarAviso(p) })
    .catch((e) => console.error(`[aviso pedidos] no se pudo mandar el aviso del pedido ${p.codigo}: ${e.message}`));
}

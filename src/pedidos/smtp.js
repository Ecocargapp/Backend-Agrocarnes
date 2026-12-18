// Cliente SMTP mínimo, sin dependencias, para mandar el reporte diario del restaurante.
// Sirve con Gmail (smtp.gmail.com, puerto 465, TLS directo) usando una "contraseña de
// aplicación" de la cuenta que envía. Configuración en .env:
//   SMTP_HOST=smtp.gmail.com   SMTP_PUERTO=465   SMTP_USUARIO=cuenta@gmail.com   SMTP_CLAVE=...
//   SMTP_SEGURO=false solo para pruebas locales sin TLS.
import tls from 'node:tls';
import net from 'node:net';
import os from 'node:os';

export function smtpConfigurado() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USUARIO && process.env.SMTP_CLAVE);
}

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const encabezado = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const lineas76 = (s) => s.replace(/.{1,76}/g, '$&\r\n');

function conectar({ host, puerto, seguro }) {
  return new Promise((resolve, reject) => {
    const sock = seguro
      ? tls.connect({ host, port: puerto, servername: host })
      : net.connect({ host, port: puerto });
    sock.setTimeout(30000, () => sock.destroy(new Error('SMTP: tiempo de espera agotado')));
    sock.once(seguro ? 'secureConnect' : 'connect', () => resolve(sock));
    sock.once('error', reject);
  });
}

// Lee respuestas completas del servidor (incluye las de varias líneas "250-...").
function lector(sock) {
  let buf = '';
  const cola = [];
  let espera = null;
  let fallo = null;
  const avisar = (err) => { fallo = fallo || err; if (espera) { const e = espera; espera = null; e.reject(fallo); } };
  sock.on('error', avisar);
  sock.on('close', () => avisar(new Error('SMTP: el servidor cerró la conexión')));
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    let m;
    while ((m = buf.match(/^(?:\d{3}-[^\r\n]*\r\n)*\d{3}(?: [^\r\n]*)?\r\n/))) {
      buf = buf.slice(m[0].length);
      const ultima = m[0].trimEnd().split('\r\n').pop();
      const resp = { codigo: Number(ultima.slice(0, 3)), texto: m[0].trim() };
      if (espera) { const e = espera; espera = null; e.resolve(resp); } else cola.push(resp);
    }
  });
  return () => new Promise((resolve, reject) => {
    if (cola.length) return resolve(cola.shift());
    if (fallo) return reject(fallo);
    espera = { resolve, reject };
  });
}

export async function enviarCorreo({ para, asunto, html }) {
  if (!smtpConfigurado()) throw new Error('Falta configurar SMTP_HOST, SMTP_USUARIO y SMTP_CLAVE en el .env');
  const destinos = (Array.isArray(para) ? para : String(para).split(',')).map((x) => x.trim()).filter(Boolean);
  if (!destinos.length) throw new Error('No hay destinatarios para el correo');
  for (const d of destinos) if (!/^[^\s<>@,]+@[^\s<>@,]+\.[^\s<>@,]+$/.test(d)) throw new Error(`Correo inválido: ${d}`);

  const host = process.env.SMTP_HOST;
  const puerto = Number(process.env.SMTP_PUERTO || 465);
  const seguro = process.env.SMTP_SEGURO !== 'false';
  const usuario = process.env.SMTP_USUARIO;
  const remitente = process.env.SMTP_REMITENTE || usuario;
  const nombre = process.env.SMTP_NOMBRE || 'Agrocarnes restaurante';

  const sock = await conectar({ host, puerto, seguro });
  const leer = lector(sock);
  const enviar = async (cmd, esperado) => {
    if (cmd !== null) sock.write(cmd + '\r\n');
    const r = await leer();
    const ok = Array.isArray(esperado) ? esperado.includes(r.codigo) : r.codigo === esperado;
    if (!ok && (r.codigo === 535 || r.codigo === 534)) throw new Error('el servidor de correo rechazó SMTP_USUARIO o SMTP_CLAVE (en Gmail, usa una contraseña de aplicación)');
    if (!ok) throw new Error(`SMTP respondió ${r.codigo} a ${cmd ? cmd.split(' ')[0] : 'la conexión'}`);
    return r;
  };
  try {
    await enviar(null, 220);
    await enviar(`EHLO ${os.hostname() || 'agrocarnes'}`, 250);
    await enviar('AUTH LOGIN', 334);
    await enviar(b64(usuario), 334);
    await enviar(b64(process.env.SMTP_CLAVE), 235);
    await enviar(`MAIL FROM:<${remitente}>`, 250);
    for (const d of destinos) await enviar(`RCPT TO:<${d}>`, [250, 251]);
    await enviar('DATA', 354);
    const msg = [
      `From: ${encabezado(nombre)} <${remitente}>`,
      `To: ${destinos.join(', ')}`,
      `Subject: ${encabezado(asunto)}`,
      `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@agrocarnes>`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      lineas76(b64(html)),
    ].join('\r\n');
    await enviar(msg + '\r\n.', 250);
    await enviar('QUIT', [221, 250]).catch(() => {});
  } finally {
    sock.end();
  }
  return { enviados: destinos.length };
}

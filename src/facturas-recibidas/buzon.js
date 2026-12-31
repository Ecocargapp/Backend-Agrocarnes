// Revisa el buzón de facturas por IMAP (solo lectura: no borra ni marca nada).
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { pool } from '../db/pool.js';
import { descifrar } from './clave.js';
import { guardarAdjuntos, contabilizarAutomaticas } from './servicio.js';

const MAX_CORREO = 30 * 1024 * 1024;

function cliente({ correo, clave, servidor }) {
  const [host, puerto] = String(servidor).split(':');
  const c = new ImapFlow({
    host, port: Number(puerto) || 993, secure: process.env.BUZON_INSEGURO !== 'si', auth: { user: correo, pass: clave }, logger: false,
    connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 120000,
  });
  c.on('error', () => {}); // el error llega por la promesa en curso
  return c;
}
const explicar = (err) => (err.authenticationFailed
  ? 'Gmail rechazó el correo o la contraseña de aplicación. Revisa que la verificación en dos pasos esté activa y crea otra contraseña de aplicación.'
  : err.responseText || err.message);

export async function probarBuzon(datos) {
  const c = cliente(datos);
  try {
    await c.connect();
    const m = await c.status('INBOX', { messages: true });
    return { mensajes: m.messages };
  } catch (err) { throw Object.assign(new Error(explicar(err)), { status: 400 }); } finally { await c.logout().catch(() => c.close()); }
}

// Adjuntos del correo y de los correos que vengan adjuntos (reenvíos).
async function adjuntosDe(correo, nivel = 0) {
  const res = [];
  for (const a of correo.attachments || []) {
    if (a.contentType === 'message/rfc822' && nivel < 3) res.push(...await adjuntosDe(await simpleParser(a.content), nivel + 1));
    else res.push({ nombre: a.filename || '', contenido: a.content });
  }
  return res;
}

// El buzón puede ser el correo normal de una empresa: solo se descargan los
// mensajes que por su estructura pueden traer una factura; los demás no se abren
// ni se anotan.
export function puedeTraerFactura(parte, asunto = '') {
  if (!parte) return true; // el servidor no dio la estructura: se abre
  let pdf = false;
  const mirar = (p) => {
    const tipo = String(p.type || '').toLowerCase();
    const nombre = String(p.dispositionParameters?.filename || p.parameters?.name || '').toLowerCase();
    if (tipo === 'message/rfc822' || /zip|\/xml$/.test(tipo) || /\.(zip|xml)$/.test(nombre)) return true;
    if (tipo === 'application/octet-stream' && !/\.\w{2,4}$/.test(nombre)) return true; // adjunto sin nombre claro
    if (tipo === 'application/pdf' || nombre.endsWith('.pdf')) pdf = true;
    return (p.childNodes || []).some(mirar);
  };
  return mirar(parte) || (pdf && /factura|;\s*\d{2}\s*;/i.test(asunto)); // factura solo en PDF: queda anotada
}

let enCurso = null;
export function revisarBuzon() { enCurso ??= revisar().finally(() => { enCurso = null; }); return enCurso; }

async function revisar() {
  const { rows: [b] } = await pool.query('select * from buzon_facturas where id = 1');
  if (!b || !b.activo) return { configurado: Boolean(b), nuevas: 0 };
  // Si el servidor se reinició a mitad de una factura, vuelve a la lista.
  await pool.query(`update factura_recibida set estado = 'por_revisar' where estado = 'procesando' and procesada_en < now() - interval '10 minutes'`);
  const res = { configurado: true, correos: 0, nuevas: 0, automaticas: 0 };
  let c;
  try {
    c = cliente({ ...b, clave: descifrar(b.clave_cifrada) });
    await c.connect();
    const carpetas = ['INBOX', ...(await c.list()).filter((m) => m.specialUse === '\\Junk').map((m) => m.path)];
    const posicion = { ...b.posicion };
    // Lo que llegó antes de la primera fecha de inicio no se lee.
    const { rows: [{ desde }] } = await pool.query('select min(facturas_desde) - 1 as desde from empresa where nit_compras is not null');
    for (const carpeta of carpetas) {
      const lock = await c.getMailboxLock(carpeta, { readOnly: true });
      try {
        const validez = String(c.mailbox.uidValidity);
        let ultimo = posicion[carpeta]?.uidvalidity === validez ? posicion[carpeta].uid : 0;
        const uids = c.mailbox.exists ? (await c.search({ uid: `${ultimo + 1}:*`, ...(desde && { since: new Date(desde) }) }, { uid: true }) || []).filter((u) => u > ultimo).sort((x, y) => x - y) : [];
        for (const uid of uids) {
          await procesar(c, uid, carpeta, res);
          ultimo = uid;
          posicion[carpeta] = { uidvalidity: validez, uid };
          await pool.query('update buzon_facturas set posicion = $1 where id = 1', [JSON.stringify(posicion)]);
        }
      } finally { lock.release(); }
    }
    if (b.modo === 'automatico') res.automaticas = await contabilizarAutomaticas();
    await pool.query('update buzon_facturas set ultima_revision = now(), ultimo_error = null where id = 1');
  } catch (err) {
    res.error = explicar(err);
    await pool.query('update buzon_facturas set ultimo_error = $1 where id = 1', [res.error]);
  } finally { if (c) await c.logout().catch(() => c.close()); }
  return res;
}

async function procesar(c, uid, carpeta, res) {
  const cab = await c.fetchOne(String(uid), { size: true, envelope: true, bodyStructure: true }, { uid: true });
  if (!cab || !puedeTraerFactura(cab.bodyStructure, cab.envelope?.subject)) return;
  res.correos++;
  const info = { de: cab.envelope?.from?.[0]?.address || '', asunto: cab.envelope?.subject || '', fecha: cab.envelope?.date || null };
  let motivo = null;
  if (cab.size > MAX_CORREO) motivo = 'El correo es demasiado pesado';
  else {
    const msg = await c.fetchOne(String(uid), { source: true }, { uid: true }); // si falla la red, se reintenta en la próxima revisión
    try {
      const adj = await adjuntosDe(await simpleParser(msg.source));
      const r = await guardarAdjuntos(adj, info);
      res.nuevas += r.guardadas.length;
      if (!r.encontradas) motivo = r.errores[0] || (adj.length ? 'Los adjuntos no traen el XML de una factura' : 'No trae adjuntos');
    } catch (err) {
      if (!err.code || !/^(08|53|57)/.test(err.code)) motivo = `No se pudo leer: ${err.message}`;
      else throw err; // base de datos caída: se reintenta
    }
  }
  if (motivo && carpeta === 'INBOX') {
    await pool.query('insert into buzon_correo (de, asunto, fecha, motivo) values ($1, $2, $3, $4)', [info.de, info.asunto, info.fecha, motivo]);
  }
}

export function iniciarBuzonFacturas() {
  const correr = () => revisarBuzon().then((r) => {
    if (r.nuevas || r.error) console.log('[facturas recibidas]', JSON.stringify(r));
  }).catch((err) => console.error('[facturas recibidas]', err.message));
  setTimeout(correr, 30e3).unref();
  setInterval(correr, 60 * 60e3).unref();
}

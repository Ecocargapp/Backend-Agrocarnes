// Pedidos del restaurante desde el celular del cliente.
// Montado en /pedidos:
//   /pedidos/            página (cliente, #caja, #cocina) — es la dirección del QR
//   /pedidos/api/...     API pública del cliente (menú, crear pedido, ver su pedido con su token)
//   /pedidos/api/staff/  Caja y Cocina, con la sesión normal de Agrocarnes (JWT); menú y datos de pago solo admin
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../db/pool.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { enviarReporte, destinatarios } from '../pedidos/reporte.js';
import { avisarPedidoNuevo } from '../pedidos/aviso.js';
import { costosVigentes } from '../pedidos/costos.js';
import { descargarBebidas } from '../pedidos/inventario.js';

const CATS = ['Parrilla', 'Picadas', 'Adiciones', 'Bebidas'];
const ACOMP = ['Papa francesa', 'Papa al vapor'];
const TERM = ['Término medio', 'Tres cuartos', 'Bien asado'];
const MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMG = 900 * 1024; // bytes del comprobante (el celular lo reduce antes de enviarlo)
const CAMPOS_PAGO = ['titular', 'nit', 'banco', 'tipo', 'numero', 'llave', 'nequi', 'wa'];

// Cambios de estado permitidos desde Caja y Cocina
const PASOS = {
  pendiente: ['pagado', 'rechazado'],
  pagado: ['preparando', 'listo', 'entregado'],
  preparando: ['listo', 'entregado'],
  listo: ['entregado'],
  entregado: [],
  rechazado: [],
};
const COL_TIEMPO = { preparando: 'preparando_en', listo: 'listo_en', entregado: 'entregado_en', rechazado: 'rechazado_en' };

const txt = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function limitador(max, ventanaMs) {
  const golpes = new Map();
  return (req, res, next) => {
    const k = req.ip, ahora = Date.now();
    const l = (golpes.get(k) || []).filter(t => ahora - t < ventanaMs);
    if (l.length >= max) return res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
    l.push(ahora); golpes.set(k, l);
    if (golpes.size > 5000) golpes.clear();
    next();
  };
}

function leerImagen(img) {
  if (!img) return null;
  const mime = String(img.mime || '');
  if (!MIMES.includes(mime)) throw Object.assign(new Error('La imagen debe ser JPG, PNG o WEBP.'), { status: 400 });
  const datos = Buffer.from(String(img.base64 || ''), 'base64');
  if (!datos.length || datos.length > MAX_IMG) throw Object.assign(new Error('La imagen es muy pesada.'), { status: 400 });
  return { mime, datos };
}

const ZONA = 'America/Bogota';
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/pedidos');

export const router = express.Router();
const r = express.Router();
router.use('/api', express.json({ limit: '1.3mb' }), r);
router.use(express.static(WEB, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
{

  const hoy = async (c = pool) => (await c.query('SELECT (now() AT TIME ZONE $1)::date::text AS d', [ZONA])).rows[0].d;

  const menuPublico = m => ({ id: m.id, nombre: m.nombre, cat: m.cat, precio: m.precio, desc: m.descr, gramaje: m.gramaje || '', activo: m.activo, acomp: m.acomp, termino: m.termino, orden: m.orden });
  // El costo de los platos solo lo ve el administrador.
  // c = { costo, corte } vigente (costosVigentes); corte dice de qué corte de Agrocarnes sale el costo.
  const menuStaff = (m, rol, c) => (rol === 'admin'
    ? { ...menuPublico(m), costo: c ? c.costo : (m.costo ?? null), costoFijo: m.costo ?? null, costoCorte: c?.corte || null }
    : menuPublico(m));
  const unoStaff = async (m, rol) => menuStaff(m, rol, rol === 'admin' ? (await costosVigentes([m])).get(m.id) : null);
  // Cada línea del pedido guarda el costo del plato al momento de pedirlo; nunca se devuelve fuera de la liquidación.
  const sinCosto = items => (items || []).map(({ costo, ...i }) => i);
  const pedidoCaja = p => ({
    id: String(p.id), codigo: p.codigo, creado: +p.creado, nombre: p.nombre, llevar: p.llevar, comentario: p.comentario,
    items: sinCosto(p.items), total: p.total, medio: p.medio, whatsapp: p.whatsapp, estado: p.estado, turno: p.turno, comprobante: !!p.tiene_comp,
    pagadoEn: p.pagado_en && +p.pagado_en, preparandoEn: p.preparando_en && +p.preparando_en, listoEn: p.listo_en && +p.listo_en, entregadoEn: p.entregado_en && +p.entregado_en,
  });

  /* ---------------- Público: celular del cliente ---------------- */

  r.get('/menu', async (req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT * FROM pedidos_menu WHERE activo ORDER BY orden, id');
      res.set('Cache-Control', 'no-store').json(rows.map(menuPublico));
    } catch (e) { next(e); }
  });

  r.get('/config', async (req, res, next) => {
    try {
      const { rows } = await pool.query("SELECT valor FROM pedidos_config WHERE clave='pago'");
      res.set('Cache-Control', 'no-store').json(rows[0]?.valor || {});
    } catch (e) { next(e); }
  });

  // Crear pedido. El precio y el total se calculan aquí con el menú de la base de datos, nunca con lo que mande el celular.
  r.post('/', limitador(60, 10 * 60 * 1000), async (req, res, next) => {
    const c = await pool.connect();
    try {
      const b = req.body || {};
      const medio = b.medio === 'efectivo' ? 'efectivo' : 'transferencia';
      const pedidos = Array.isArray(b.items) ? b.items.slice(0, 40) : [];
      if (!pedidos.length) return res.status(400).json({ error: 'El pedido está vacío.' });
      const nombre = txt(b.nombre, 60);
      if (nombre.length < 2) return res.status(400).json({ error: 'Escribe tu nombre para que el chef te llame cuando tu pedido esté listo.' });
      const ids = [...new Set(pedidos.map(i => Number(i.id)).filter(Number.isInteger))];
      const { rows: menu } = await c.query('SELECT * FROM pedidos_menu WHERE id = ANY($1) AND activo', [ids]);
      const porId = new Map(menu.map(m => [m.id, m]));
      const costos = await costosVigentes(menu);
      const items = [];
      for (const i of pedidos) {
        const m = porId.get(Number(i.id));
        if (!m) return res.status(409).json({ error: 'Un plato ya no está disponible. Revisa tu pedido.' });
        const cant = Math.max(1, Math.min(30, Math.floor(Number(i.cant) || 1)));
        items.push({
          menu_id: m.id, nombre: m.nombre, precio: m.precio, cant,
          acomp: m.acomp ? (ACOMP.includes(i.acomp) ? i.acomp : ACOMP[0]) : '',
          termino: m.termino ? (TERM.includes(i.termino) ? i.termino : TERM[0]) : '',
          nota: txt(i.nota, 200),
          costo: costos.get(m.id)?.costo ?? null,
        });
      }
      const total = items.reduce((s, i) => s + i.precio * i.cant, 0);
      const comp = medio === 'transferencia' ? leerImagen(b.comprobante) : null;
      if (medio === 'transferencia' && !comp) return res.status(400).json({ error: 'Sube la foto o el pantallazo del comprobante de la transferencia.' });
      const whatsapp = false;
      const L = 'ABCDEFGHJKMNPRSTUVWXYZ';
      const codigo = L[crypto.randomInt(L.length)] + String(crypto.randomInt(100, 1000));
      const token = crypto.randomBytes(24).toString('hex');

      await c.query('BEGIN');
      const fecha = await hoy(c);
      const { rows } = await c.query(
        `INSERT INTO pedidos (codigo, token, fecha, nombre, llevar, comentario, items, total, medio, whatsapp)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [codigo, token, fecha, nombre, !!b.llevar, txt(b.comentario, 300), JSON.stringify(items), total, medio, whatsapp]);
      if (comp) await c.query('INSERT INTO pedidos_comprobantes (pedido_id, mime, datos) VALUES ($1,$2,$3)', [rows[0].id, comp.mime, comp.datos]);
      await c.query('COMMIT');
      res.status(201).json({ id: String(rows[0].id), token, codigo, total });
      avisarPedidoNuevo({ codigo, nombre, llevar: !!b.llevar, comentario: txt(b.comentario, 300), items, total, medio, whatsapp, creado: Date.now() });
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); next(e); } finally { c.release(); }
  });

  // El celular consulta su propio pedido con el token que recibió al crearlo.
  r.get('/:id(\\d+)', async (req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT * FROM pedidos WHERE id=$1', [req.params.id]);
      const p = rows[0];
      const t = String(req.query.token || '');
      if (!p || t.length !== p.token.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(p.token)))
        return res.status(404).json({ error: 'Pedido no encontrado.' });
      res.set('Cache-Control', 'no-store').json({
        id: String(p.id), codigo: p.codigo, nombre: p.nombre, items: sinCosto(p.items), total: p.total,
        medio: p.medio, whatsapp: p.whatsapp, estado: p.estado, turno: p.turno,
      });
    } catch (e) { next(e); }
  });

  /* ---------------- Personal: Caja y Cocina ---------------- */

  const staff = express.Router();
  staff.use(requireAuth);
  // Caja y Cocina son del Restaurante: un usuario limitado a otras empresas no entra.
  staff.use(async (req, res, next) => {
    if (!req.usuario.empresas) return next();
    try {
      const { rows } = await pool.query("select 1 from empresa where nombre ilike 'restaurante%' limit 1");
      if (!rows.length) return res.status(403).json({ error: 'Tu usuario no tiene acceso al Restaurante' });
      next();
    } catch (e) { next(e); }
  });
  const soloAdmin = requireRole('admin');

  staff.get('/ping', (req, res) => res.json({ ok: true, rol: req.usuario.rol }));

  staff.get('/pedidos', async (req, res, next) => {
    try {
      const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : await hoy();
      const { rows } = await pool.query(
        `SELECT p.*, (c.pedido_id IS NOT NULL) AS tiene_comp FROM pedidos p
         LEFT JOIN pedidos_comprobantes c ON c.pedido_id = p.id WHERE p.fecha = $1 ORDER BY p.creado`, [fecha]);
      res.set('Cache-Control', 'no-store').json({ fecha, pedidos: rows.map(pedidoCaja) });
    } catch (e) { next(e); }
  });

  staff.get('/pedidos/:id(\\d+)/comprobante', async (req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT mime, datos FROM pedidos_comprobantes WHERE pedido_id=$1', [req.params.id]);
      if (!rows[0]) return res.status(404).end();
      res.set('Content-Type', rows[0].mime).set('Cache-Control', 'private, max-age=3600').send(rows[0].datos);
    } catch (e) { next(e); }
  });

  // Cambiar estado. Al confirmar el pago (pendiente → pagado) se asigna el turno siguiente del día en la misma transacción.
  staff.post('/pedidos/:id(\\d+)/estado', async (req, res, next) => {
    const nuevo = String(req.body?.estado || '');
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query('SELECT id, fecha, estado FROM pedidos WHERE id=$1 FOR UPDATE', [req.params.id]);
      const p = rows[0];
      if (!p) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Pedido no encontrado.' }); }
      if (!PASOS[p.estado]?.includes(nuevo)) { await c.query('ROLLBACK'); return res.status(409).json({ error: 'Este pedido ya cambió de estado. Actualiza la pantalla.' }); }
      if (nuevo === 'pagado') {
        const t = await c.query(
          `INSERT INTO pedidos_turnos (fecha, ultimo) VALUES ($1, 1)
           ON CONFLICT (fecha) DO UPDATE SET ultimo = pedidos_turnos.ultimo + 1 RETURNING ultimo`, [p.fecha]);
        await c.query(`UPDATE pedidos SET estado='pagado', turno=$2, pagado_en=now(), confirmado_por=$3 WHERE id=$1`,
          [p.id, t.rows[0].ultimo, String(req.usuario.sub)]);
      } else {
        await c.query(`UPDATE pedidos SET estado=$2, ${COL_TIEMPO[nuevo]}=now() WHERE id=$1`, [p.id, nuevo]);
      }
      await c.query('COMMIT');
      // Al confirmar el pago, las bebidas salen del inventario de Agrocarnes (nunca bloquea el pago).
      if (nuevo === 'pagado') await descargarBebidas(p.id);
      const { rows: out } = await pool.query(
        `SELECT p.*, (c.pedido_id IS NOT NULL) AS tiene_comp FROM pedidos p LEFT JOIN pedidos_comprobantes c ON c.pedido_id=p.id WHERE p.id=$1`, [p.id]);
      res.json(pedidoCaja(out[0]));
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); next(e); } finally { c.release(); }
  });

  staff.get('/menu', async (req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT * FROM pedidos_menu ORDER BY orden, id');
      const costos = req.usuario.rol === 'admin' ? await costosVigentes(rows) : new Map();
      res.set('Cache-Control', 'no-store').json(rows.map(m => menuStaff(m, req.usuario.rol, costos.get(m.id))));
    } catch (e) { next(e); }
  });

  staff.post('/menu', soloAdmin, async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `INSERT INTO pedidos_menu (nombre, cat, precio, activo, acomp) VALUES ('Plato nuevo','Parrilla',0,false,true) RETURNING *`);
      res.status(201).json(await unoStaff(rows[0], 'admin'));
    } catch (e) { next(e); }
  });

  staff.patch('/menu/:id(\\d+)', soloAdmin, async (req, res, next) => {
    try {
      const b = req.body || {}, set = [], val = [req.params.id];
      const poner = (col, v) => { val.push(v); set.push(`${col}=$${val.length}`); };
      if ('nombre' in b) poner('nombre', txt(b.nombre, 80) || 'Sin nombre');
      if ('cat' in b) { if (!CATS.includes(b.cat)) return res.status(400).json({ error: 'Categoría no válida.' }); poner('cat', b.cat); }
      if ('precio' in b) poner('precio', Math.max(0, Math.round(Number(String(b.precio).replace(/[^\d]/g, '')) || 0)));
      if ('desc' in b) poner('descr', txt(b.desc, 200));
      if ('orden' in b) poner('orden', Math.round(Number(b.orden) || 99));
      if ('gramaje' in b) poner('gramaje', txt(b.gramaje, 40));
      if ('costo' in b) { const v = String(b.costo ?? '').replace(/[^\d]/g, ''); poner('costo', v === '' ? null : Math.round(Number(v))); }
      for (const k of ['activo', 'acomp', 'termino']) if (k in b) poner(k, !!b[k]);
      if (!set.length) return res.status(400).json({ error: 'Nada que cambiar.' });
      const { rows } = await pool.query(`UPDATE pedidos_menu SET ${set.join(', ')}, actualizado=now() WHERE id=$1 RETURNING *`, val);
      if (!rows[0]) return res.status(404).json({ error: 'Plato no encontrado.' });
      res.json(await unoStaff(rows[0], 'admin'));
    } catch (e) { next(e); }
  });

  // Cocina (cualquier usuario del personal, también operador) marca un plato como agotado o disponible.
  // Un plato desactivado deja de salir en el menú del cliente y no se puede pedir.
  staff.post('/menu/:id(\\d+)/disponible', async (req, res, next) => {
    try {
      const activo = !!(req.body || {}).activo;
      const { rows } = await pool.query('UPDATE pedidos_menu SET activo=$2, actualizado=now() WHERE id=$1 RETURNING *', [req.params.id, activo]);
      if (!rows[0]) return res.status(404).json({ error: 'Plato no encontrado.' });
      console.log(`[menu] ${req.usuario.email || req.usuario.sub} ${activo ? 'activó' : 'desactivó'} "${rows[0].nombre}"`);
      res.json(await unoStaff(rows[0], req.usuario.rol));
    } catch (e) { next(e); }
  });

  staff.delete('/menu/:id(\\d+)', soloAdmin, async (req, res, next) => {
    try { await pool.query('DELETE FROM pedidos_menu WHERE id=$1', [req.params.id]); res.status(204).end(); } catch (e) { next(e); }
  });

  // Mandar ya el reporte de ventas de un día (por defecto hoy), para probar el correo. Solo admin.
  // Liquidación diaria (solo administrador): ventas, costo de los platos y utilidad bruta del día.
  // El costo de cada línea es el que tenía el plato al pedirlo; si el pedido es anterior a los costos,
  // se usa el costo actual del plato.
  // Liquidación: la ven el administrador y el chef (operador).
  staff.get('/liquidacion', async (req, res, next) => {
    try {
      const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : await hoy();
      const PAG = ['pagado', 'preparando', 'listo', 'entregado'];
      const { rows } = await pool.query('SELECT items, total, medio FROM pedidos WHERE fecha = $1 AND estado = ANY($2)', [fecha, PAG]);
      const { rows: otros } = await pool.query(
        `SELECT count(*) FILTER (WHERE estado='rechazado')::int AS rechazados, count(*) FILTER (WHERE estado='pendiente')::int AS pendientes
           FROM pedidos WHERE fecha = $1`, [fecha]);
      const { rows: menu } = await pool.query('SELECT id, costo, costo_regla FROM pedidos_menu');
      const vig = await costosVigentes(menu);
      const costoActual = new Map([...vig].map(([id, c]) => [id, c.costo]));
      const platos = new Map();
      const porMedio = {};
      let ventas = 0;
      for (const p of rows) {
        ventas += Number(p.total);
        porMedio[p.medio] = (porMedio[p.medio] || 0) + Number(p.total);
        for (const i of p.items || []) {
          const cu = i.costo ?? costoActual.get(i.menu_id) ?? null;
          const k = i.nombre;
          const x = platos.get(k) || { plato: k, und: 0, venta: 0, costo: 0, sinCosto: 0 };
          x.und += i.cant; x.venta += i.precio * i.cant;
          if (cu == null) x.sinCosto += i.cant; else x.costo += cu * i.cant;
          platos.set(k, x);
        }
      }
      const lista = [...platos.values()].map(x => ({ ...x, utilidad: x.venta - x.costo })).sort((a, b) => b.venta - a.venta);
      const costo = lista.reduce((s, x) => s + x.costo, 0);
      const ventaSinCosto = lista.filter(x => x.sinCosto).reduce((s, x) => s + Math.round(x.venta * x.sinCosto / x.und), 0);
      res.set('Cache-Control', 'no-store').json({
        fecha, pedidos: rows.length, ventas, costo, utilidad: ventas - costo,
        ventaSinCosto, porMedio, ...otros[0], platos: lista,
      });
    } catch (e) { next(e); }
  });

  staff.post('/reporte', soloAdmin, async (req, res) => {
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.fecha || '') ? req.body.fecha : await hoy();
    if (!destinatarios().length) return res.status(400).json({ error: 'Falta REPORTE_PEDIDOS_PARA en el .env del servidor.' });
    try {
      res.json(await enviarReporte(fecha));
    } catch (e) {
      res.status(502).json({ error: 'No se pudo enviar el correo: ' + e.message });
    }
  });

  staff.put('/config', soloAdmin, async (req, res, next) => {
    try {
      const b = req.body || {};
      const { rows } = await pool.query("SELECT valor FROM pedidos_config WHERE clave='pago'");
      const v = { ...(rows[0]?.valor || {}) };
      for (const k of CAMPOS_PAGO) if (k in b) v[k] = txt(b[k], 120);
      if (b.qr === null) v.qr = '';
      else if (b.qr) { const img = leerImagen(b.qr); v.qr = `data:${img.mime};base64,${img.datos.toString('base64')}`; }
      await pool.query(`INSERT INTO pedidos_config (clave, valor) VALUES ('pago', $1)
                        ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor`, [v]);
      res.json(v);
    } catch (e) { next(e); }
  });

  r.use('/staff', staff);

  r.use((err, req, res, next) => {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La imagen es muy pesada.' });
    console.error('[pedidos]', err);
    res.status(500).json({ error: 'Error del servidor. Intenta otra vez.' });
  });
}

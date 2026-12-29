// Facturas electrónicas recibidas por correo (ver facturas-recibidas/).
import { Router } from 'express';
import { pool } from '../db/pool.js';
import { contexto } from '../db/contexto.js';
import { requireAdminGeneral } from '../middleware/auth.js';
import { cifrar, descifrar } from '../facturas-recibidas/clave.js';
import { probarBuzon, revisarBuzon } from '../facturas-recibidas/buzon.js';
import { propuesta, contabilizarRecibida } from '../facturas-recibidas/servicio.js';

export const router = Router();
// El buzón trae facturas de todas las empresas: se revisa sin la restricción del usuario.
const comoSistema = (fn) => contexto.run({ empresas: null }, fn);
const ESTADOS = ['por_revisar', 'contabilizada', 'ya_registrada', 'anterior', 'descartada'];

router.get('/', async (req, res) => {
  const estado = ESTADOS.includes(req.query.estado) ? req.query.estado : 'por_revisar';
  const [{ rows }, { rows: cuentas }] = await Promise.all([
    pool.query(
      `select f.id, f.clase, f.numero, f.fecha, f.vencimiento, f.proveedor_nit, f.proveedor_nombre, f.receptor_nit, f.subtotal, f.iva, f.otros_impuestos, f.total,
              f.estado, f.aviso, f.automatica, f.recibida_en, f.compra_id, (f.pdf is not null) as tiene_pdf, e.nombre as empresa, c.clase as registrada_como, c.estado as estado_compra,
              r.clase as regla_clase, r.categoria as regla_categoria, coalesce(re.nombre, e.nombre) as empresa_destino
       from factura_recibida f left join empresa e on e.id = f.empresa_id left join compra c on c.id = f.compra_id
            left join regla_proveedor r on r.receptor_nit = f.receptor_nit and r.proveedor_nit = f.proveedor_nit left join empresa re on re.id = r.empresa_id
       where f.estado = $1 or ($1 = 'por_revisar' and f.estado = 'procesando')
       order by f.fecha desc, f.recibida_en desc limit 500`, [estado]
    ),
    pool.query('select estado, count(*)::int as n from factura_recibida group by 1'),
  ]);
  res.json({ facturas: rows, cuentas: Object.fromEntries(cuentas.map((c) => [c.estado, c.n])) });
});

// ------------------------------------------------------------- buzón
router.get('/buzon', requireAdminGeneral, async (_req, res) => {
  const { rows: [b] } = await pool.query('select correo, servidor, modo, activo, ultima_revision, ultimo_error from buzon_facturas where id = 1');
  const { rows: empresas } = await comoSistema(() => pool.query('select id, nombre, nit_compras, facturas_desde::text from empresa order by nombre'));
  const { rows: correos } = await pool.query('select de, asunto, fecha, motivo from buzon_correo order by id desc limit 30');
  res.json({ buzon: b || null, empresas, correos });
});

router.put('/buzon', requireAdminGeneral, async (req, res) => {
  const { rows: [previo] } = await pool.query('select * from buzon_facturas where id = 1');
  const correo = String(req.body?.correo || '').trim().toLowerCase();
  const clave = String(req.body?.clave || '').replace(/\s/g, '');
  const modo = req.body?.modo === 'automatico' ? 'automatico' : 'aprobar';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)) return res.status(400).json({ error: 'Escribe el correo del buzón' });
  if (!clave && (!previo || previo.correo !== correo)) return res.status(400).json({ error: 'Pega la contraseña de aplicación de ese correo' });
  const servidor = previo?.servidor || process.env.BUZON_SERVIDOR || 'imap.gmail.com';
  const r = await probarBuzon({ correo, clave: clave || descifrar(previo.clave_cifrada), servidor });
  await pool.query(
    `insert into buzon_facturas (id, correo, clave_cifrada, servidor, modo) values (1, $1, $2, $3, $4)
     on conflict (id) do update set correo = $1, clave_cifrada = $2, modo = $4, activo = true, ultimo_error = null,
       posicion = case when buzon_facturas.correo = $1 then buzon_facturas.posicion else '{}' end`,
    [correo, clave ? cifrar(clave) : previo.clave_cifrada, servidor, modo]
  );
  for (const e of Array.isArray(req.body?.empresas) ? req.body.empresas : []) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(e.facturas_desde || '')) await pool.query('update empresa set facturas_desde = $2 where id = $1', [e.id, e.facturas_desde]);
  }
  res.json({ ok: true, ...r });
});

router.post('/revisar', async (_req, res) => {
  const r = await comoSistema(() => revisarBuzon());
  if (r.error) return res.status(400).json({ error: r.error });
  if (!r.configurado) return res.status(400).json({ error: 'Falta configurar el buzón' });
  res.json(r);
});

// ------------------------------------------------------------ una factura
router.get('/:id', async (req, res) => {
  const { rows: [f] } = await pool.query(
    `select f.id, f.empresa_id, f.clase, f.numero, f.fecha, f.vencimiento, f.proveedor_nit, f.proveedor_nombre, f.receptor_nit, f.subtotal, f.iva, f.otros_impuestos, f.total,
            f.datos, f.estado, f.aviso, f.compra_id, f.correo_de, f.correo_fecha, (f.pdf is not null) as tiene_pdf, c.estado as estado_compra
     from factura_recibida f left join compra c on c.id = f.compra_id where f.id = $1`, [req.params.id]
  );
  if (!f) return res.status(404).json({ error: 'Factura no encontrada' });
  const { rows: destinos } = await pool.query('select id, nombre from empresa where nit_compras = $1 order by nombre', [f.receptor_nit]);
  res.json({ ...f, destinos, propuesta: await propuesta(f) });
});

router.get('/:id/pdf', async (req, res) => {
  const { rows: [f] } = await pool.query('select pdf from factura_recibida where id = $1', [req.params.id]);
  if (!f?.pdf) return res.status(404).json({ error: 'El correo no trajo el PDF' });
  res.type('application/pdf').send(f.pdf);
});

router.post('/:id/contabilizar', async (req, res) => {
  res.json(await contabilizarRecibida(req.params.id, req.body || {}, req.usuario?.sub));
});

router.post('/:id/descartar', async (req, res) => {
  const { rows } = await pool.query(
    `update factura_recibida set estado = 'descartada', aviso = coalesce($2, aviso), procesada_por = $3, procesada_en = now()
     where id = $1 and estado in ('por_revisar', 'anterior') returning id`, [req.params.id, String(req.body?.motivo || '').trim() || null, req.usuario?.sub]
  );
  if (!rows[0]) return res.status(409).json({ error: 'Esta factura ya se procesó' });
  res.json({ ok: true });
});

// Vuelve a la lista: descartadas, anteriores, o contabilizadas cuyo registro se anuló.
router.post('/:id/revisar', async (req, res) => {
  const { rows } = await pool.query(
    `update factura_recibida f set estado = 'por_revisar', compra_id = null where f.id = $1 and (f.estado in ('descartada', 'anterior')
       or (f.estado in ('contabilizada', 'ya_registrada') and not exists (select 1 from compra c where c.id = f.compra_id and c.estado <> 'anulado'))) returning id`, [req.params.id]
  );
  if (!rows[0]) return res.status(409).json({ error: 'Para volver a revisarla, primero anula su registro en Gastos o Compras' });
  res.json({ ok: true });
});

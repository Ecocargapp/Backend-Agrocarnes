import { Router } from 'express';
import { pool } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';

export const router = Router();

export const DIAS_AVISO = 10;

// Reparte la existencia actual de cada producto entre sus lotes activos,
// del vencimiento más lejano al más cercano (se vende primero lo que vence
// primero). Un lote con cantidad_en_inventario > 0 sigue en la bodega.
const SQL_LOTES = `
  with l as (
    select l.*, sum(l.cantidad) over (partition by l.bodega_id, l.producto_id
                                      order by l.fecha_vencimiento desc, l.creado_en desc
                                      rows unbounded preceding) as acumulado
    from lote_inventario l
    where l.activo
  )
  select l.id, l.empresa_id, l.bodega_id, l.producto_id, l.origen, l.cantidad, l.fecha_empaque, l.fecha_vencimiento, l.observacion,
         to_char(l.fecha_vencimiento, 'YYYY-MM-DD') as vence, to_char(l.fecha_empaque, 'YYYY-MM-DD') as empaque,
         greatest(0, least(l.cantidad, coalesce(x.cantidad, 0) - (l.acumulado - l.cantidad))) as en_inventario,
         (l.fecha_vencimiento - (now() at time zone 'America/Bogota')::date) as dias,
         coalesce(x.costo_promedio, 0) as costo_promedio,
         coalesce(p.codigo || ' · ', '') || p.nombre as producto, p.unidad_medida, b.nombre as bodega, e.nombre as empresa,
         c.numero_factura_proveedor, t.nombre as proveedor
  from l
  join producto p on p.id = l.producto_id
  join bodega b on b.id = l.bodega_id
  join empresa e on e.id = l.empresa_id
  left join existencia x on x.bodega_id = l.bodega_id and x.producto_id = l.producto_id
  left join compra c on c.id = l.compra_id
  left join tercero t on t.id = c.proveedor_id
`;

function estado(dias, aviso) {
  if (dias < 0) return 'vencido';
  if (dias <= aviso) return 'por_vencer';
  return 'vigente';
}

async function lotesEnInventario({ empresa_id, bodega_id } = {}) {
  const params = [];
  let where = '';
  if (empresa_id) { params.push(empresa_id); where += ` and empresa_id = $${params.length}`; }
  if (bodega_id) { params.push(bodega_id); where += ` and bodega_id = $${params.length}`; }
  const { rows } = await pool.query(
    `select * from (${SQL_LOTES}) z where en_inventario > 0 ${where} order by fecha_vencimiento, producto`, params
  );
  return rows;
}

// Lotes que siguen en inventario, con su estado: vencido, por_vencer (dentro
// de los próximos N días) o vigente; más los productos con existencia que no
// tienen fecha de vencimiento registrada.
router.get('/', async (req, res) => {
  const aviso = Number(req.query.dias) >= 0 && req.query.dias !== undefined && req.query.dias !== '' ? Number(req.query.dias) : DIAS_AVISO;
  const { empresa_id, bodega_id } = req.query;
  const lotes = (await lotesEnInventario({ empresa_id, bodega_id })).map((l) => ({ ...l, estado: estado(Number(l.dias), aviso) }));

  const params = [];
  let where = 'where x.cantidad > 0 and p.maneja_inventario is not false';
  if (empresa_id) { params.push(empresa_id); where += ` and b.empresa_id = $${params.length}`; }
  if (bodega_id) { params.push(bodega_id); where += ` and x.bodega_id = $${params.length}`; }
  const { rows: sinFecha } = await pool.query(
    `select x.bodega_id, x.producto_id, coalesce(p.codigo || ' · ', '') || p.nombre as producto, p.unidad_medida, b.nombre as bodega,
            x.cantidad - coalesce((select sum(l.cantidad) from lote_inventario l where l.activo and l.bodega_id = x.bodega_id and l.producto_id = x.producto_id), 0) as sin_fecha
     from existencia x join producto p on p.id = x.producto_id join bodega b on b.id = x.bodega_id
     ${where}
     order by p.codigo nulls last, p.nombre`, params
  );
  res.json({
    dias_aviso: aviso,
    lotes,
    sin_fecha: sinFecha.filter((r) => Number(r.sin_fecha) > 0.0005),
  });
});

// Conteo para el aviso del encabezado.
router.get('/resumen', async (req, res) => {
  const lotes = await lotesEnInventario({ empresa_id: req.query.empresa_id });
  const r = { dias_aviso: DIAS_AVISO, vencidos: 0, por_vencer: 0, valor_vencido: 0, valor_por_vencer: 0, proximo: null };
  for (const l of lotes) {
    const e = estado(Number(l.dias), DIAS_AVISO);
    const valor = Number(l.en_inventario) * Number(l.costo_promedio);
    if (e === 'vencido') { r.vencidos++; r.valor_vencido += valor; }
    if (e === 'por_vencer') { r.por_vencer++; r.valor_por_vencer += valor; if (!r.proximo) r.proximo = { producto: l.producto, vence: l.vence, dias: Number(l.dias) }; }
  }
  r.valor_vencido = Math.round(r.valor_vencido);
  r.valor_por_vencer = Math.round(r.valor_por_vencer);
  res.json(r);
});

// Registra un lote de inventario que ya estaba en la bodega (sin compra).
// body: { bodega_id, producto_id, cantidad, fecha_empaque, fecha_vencimiento, observacion }
router.post('/lotes', async (req, res) => {
  const { bodega_id, producto_id, cantidad, fecha_empaque, fecha_vencimiento, observacion } = req.body || {};
  const cant = Number(cantidad);
  if (!bodega_id || !producto_id) return res.status(400).json({ error: 'Faltan bodega o producto' });
  if (!(cant > 0)) return res.status(400).json({ error: 'La cantidad debe ser mayor que cero' });
  const err = validarFechas(fecha_empaque, fecha_vencimiento, true);
  if (err) return res.status(400).json({ error: err });
  const { rows: b } = await pool.query('select empresa_id from bodega where id = $1', [bodega_id]);
  if (!b[0]) return res.status(400).json({ error: 'Bodega no encontrada' });
  const { rows } = await pool.query(
    `insert into lote_inventario (empresa_id, bodega_id, producto_id, origen, cantidad, fecha_empaque, fecha_vencimiento, observacion, creado_por)
     values ($1, $2, $3, 'manual', $4, $5, $6, $7, $8) returning id`,
    [b[0].empresa_id, bodega_id, producto_id, cant, fecha_empaque || null, fecha_vencimiento, observacion || null, req.usuario?.sub]
  );
  res.status(201).json({ id: rows[0].id });
});

// Corrige las fechas de un lote (p. ej. si se digitaron mal en la compra).
router.patch('/lotes/:id', requireRole('admin'), async (req, res) => {
  const { fecha_empaque, fecha_vencimiento } = req.body || {};
  const err = validarFechas(fecha_empaque, fecha_vencimiento, true);
  if (err) return res.status(400).json({ error: err });
  const { rows } = await pool.query(
    `update lote_inventario set fecha_empaque = $2, fecha_vencimiento = $3 where id = $1 and activo returning id, compra_item_id`,
    [req.params.id, fecha_empaque || null, fecha_vencimiento]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Lote no encontrado' });
  if (rows[0].compra_item_id) {
    await pool.query('update compra_item set fecha_empaque = $2, fecha_vencimiento = $3 where id = $1', [rows[0].compra_item_id, fecha_empaque || null, fecha_vencimiento]);
  }
  res.json({ ok: true });
});

// Saca un lote del control de vencimientos (no mueve inventario: para dar de
// baja la carne vencida se usa Ajuste inv. con motivo merma o pérdida).
router.delete('/lotes/:id', requireRole('admin'), async (req, res) => {
  const { rowCount } = await pool.query('update lote_inventario set activo = false where id = $1 and activo', [req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'Lote no encontrado' });
  res.json({ ok: true });
});

export function validarFechas(empaque, vence, obligatoria) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s));
  if (!vence) return obligatoria ? 'Falta la fecha de vencimiento' : null;
  if (!ok(vence)) return 'La fecha de vencimiento no es válida';
  if (empaque && !ok(empaque)) return 'La fecha de empaque no es válida';
  if (empaque && empaque > vence) return 'La fecha de empaque no puede ser posterior a la de vencimiento';
  return null;
}

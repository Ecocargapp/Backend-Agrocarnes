// Facturas recibidas: guardar, proponer y contabilizar.
import { pool } from '../db/pool.js';
import { registrarGasto } from '../routes/gastos.js';
import { registrarCompra } from '../routes/compras.js';
import { CATEGORIAS_GASTO } from '../contabilidad/catalogos.js';
import { leerAdjuntos } from './leer-xml.js';

const malo = (mensaje, status = 400) => Object.assign(new Error(mensaje), { status });
const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const normal = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[^A-Z0-9]/g, '');
export const claveLinea = (l) => normal(l.codigo) || normal(l.descripcion).slice(0, 120);

// ¿Ya está registrada a mano (o venía en los saldos de arco)? Se compara el
// número sin guiones ni espacios, o solo sus dígitos ("E254664" = "254664").
async function buscarRegistrada({ receptor_nit, proveedor_nit, numero }) {
  const { rows } = await pool.query(
    `select c.id from compra c join tercero t on t.id = c.proveedor_id join empresa e on e.id = c.empresa_id
     where c.estado <> 'anulado' and e.nit_compras = $1
       and split_part(regexp_replace(t.numero_documento, '[.\\s]', '', 'g'), '-', 1) = $2
       and c.numero_factura_proveedor is not null
       and (regexp_replace(upper(c.numero_factura_proveedor), '[^A-Z0-9]', '', 'g') = $3
         or ltrim(regexp_replace(c.numero_factura_proveedor, '\\D', '', 'g'), '0') = $4)
     order by c.creado_en limit 1`,
    [receptor_nit, proveedor_nit, normal(numero), String(numero).replace(/\D/g, '').replace(/^0+/, '') || '-']
  );
  return rows[0]?.id || null;
}

// Mismo proveedor y mismo valor en fechas cercanas, con otro número o sin número.
async function buscarParecida({ receptor_nit, proveedor_nit, fecha, total }) {
  const { rows } = await pool.query(
    `select c.fecha::text, c.numero_factura_proveedor as numero from compra c join tercero t on t.id = c.proveedor_id join empresa e on e.id = c.empresa_id
     where c.estado <> 'anulado' and e.nit_compras = $1 and split_part(regexp_replace(t.numero_documento, '[.\\s]', '', 'g'), '-', 1) = $2
       and abs(c.subtotal + c.iva - $3) < 2 and abs(c.fecha - $4::date) <= 5
       and not exists (select 1 from factura_recibida f where f.compra_id = c.id) limit 1`,
    [receptor_nit, proveedor_nit, total, fecha]
  );
  return rows[0] || null;
}

// Guarda un documento leído del correo. Devuelve { id, estado } o null si ya estaba.
export async function guardarDocumento({ datos: d, xml, pdf }, correo = {}) {
  if (d.pruebas) return { estado: 'pruebas' };
  const { rows: ya } = await pool.query('select id from factura_recibida where cufe = $1', [d.cufe]);
  if (ya[0]) return null;
  const { rows: empresas } = await pool.query('select id, nit_compras, facturas_desde::text as desde from empresa where nit_compras is not null order by nombre');
  const destino = empresas.find((e) => e.nit_compras === d.receptor.nit);
  let estado = 'por_revisar'; let compraId = null; const avisos = [];
  if (!destino) {
    if (empresas.some((e) => e.nit_compras === d.emisor.nit)) { estado = 'descartada'; avisos.push('Es una factura de venta propia'); }
    else avisos.push(`El comprador (${d.receptor.nombre}, NIT ${d.receptor.nit}) no es ninguna de tus empresas`);
  } else {
    const llave = { receptor_nit: d.receptor.nit, proveedor_nit: d.emisor.nit, numero: d.numero, fecha: d.fecha, total: r2(d.total + d.anticipo) };
    if (d.clase === 'factura') compraId = await buscarRegistrada(llave);
    if (compraId) estado = 'ya_registrada';
    else if (destino.desde && d.fecha < destino.desde) estado = 'anterior';
    else if (d.clase === 'factura') {
      const p = await buscarParecida(llave);
      if (p) avisos.push(`Ojo: ya hay un registro de este proveedor por el mismo valor (${p.numero || 'sin número'}, ${p.fecha}). Puede ser esta misma factura`);
    }
  }
  if (d.clase !== 'factura') avisos.push(`${d.clase === 'nota_credito' ? 'Nota crédito' : 'Nota débito'}${d.factura_referencia ? ` de la factura ${d.factura_referencia}` : ''}: hay que registrarla a mano`);
  if (d.moneda !== 'COP') avisos.push(`Está en ${d.moneda}: hay que registrarla a mano en pesos`);
  if (d.validada_dian === false) avisos.push('La DIAN no la validó');
  if (d.validada_dian === null) avisos.push('No trae la validación de la DIAN');
  const { rows } = await pool.query(
    `insert into factura_recibida (empresa_id, cufe, clase, numero, fecha, vencimiento, proveedor_nit, proveedor_nombre, receptor_nit,
        subtotal, iva, otros_impuestos, total, datos, xml, pdf, estado, aviso, compra_id, correo_de, correo_asunto, correo_fecha)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
     on conflict (cufe) do nothing returning id, estado`,
    [destino?.id || null, d.cufe, d.clase, d.numero, d.fecha, d.vencimiento, d.emisor.nit, d.emisor.nombre, d.receptor.nit,
      d.subtotal, d.iva, d.otros_impuestos, d.total, JSON.stringify(d), xml, pdf, estado, avisos.join('. ') || null, compraId,
      correo.de || null, correo.asunto || null, correo.fecha || null]
  );
  return rows[0] || null;
}

export async function guardarAdjuntos(adjuntos, correo) {
  const { documentos, errores } = leerAdjuntos(adjuntos);
  const guardadas = [];
  for (const doc of documentos) {
    const r = await guardarDocumento(doc, correo);
    if (r?.id) guardadas.push(r);
  }
  return { encontradas: documentos.length, guardadas, errores };
}

// Cómo se contabilizaría, según lo aprendido del proveedor.
export async function propuesta(f) {
  const { rows: [regla] } = await pool.query('select * from regla_proveedor where receptor_nit = $1 and proveedor_nit = $2', [f.receptor_nit, f.proveedor_nit]);
  const empresaId = regla?.empresa_id || f.empresa_id;
  const { rows: prods } = await pool.query('select clave, producto_id, factor from regla_producto where empresa_id = $1 and proveedor_nit = $2', [empresaId, f.proveedor_nit]);
  const mapa = new Map(prods.map((p) => [p.clave, p]));
  const lineas = f.datos.lineas.map((l) => {
    const p = mapa.get(claveLinea(l));
    return { conocida: Boolean(p), producto_id: p ? p.producto_id || 'repartir' : null, factor: p ? Number(p.factor) : 1 };
  });
  return {
    conocido: Boolean(regla), empresa_id: empresaId, clase: regla?.clase || 'gasto', categoria: regla?.categoria || null,
    concepto_retencion: regla?.concepto_retencion || null, bodega_id: regla?.bodega_id || null, lineas,
    completa: Boolean(regla) && (regla.clase === 'gasto' || (Boolean(regla.bodega_id) && lineas.every((l) => l.conocida))),
  };
}

// Reparte descuentos/cargos generales y lleva los impuestos distintos al IVA al
// costo. Lo que sale de aquí, más el IVA, da exactamente el total de la factura.
function renglones(d) {
  const lineas = d.lineas.map((l, i) => ({ i, iva_pct: l.iva_pct, valor: l.valor, otros: l.otros_impuestos }));
  const suma = lineas.reduce((a, l) => a + l.valor, 0);
  const ajuste = d.cargos - d.descuentos;
  if (ajuste && suma > 0) lineas.forEach((l) => { l.valor = r2(l.valor * (1 + ajuste / suma)); });
  // Impuestos que solo vienen en el encabezado.
  const otrosLineas = r2(lineas.reduce((a, l) => a + l.otros, 0));
  const faltan = r2(d.otros_impuestos - otrosLineas);
  if (Math.abs(faltan) > 0.01 && suma > 0) lineas.forEach((l) => { l.otros += faltan * (l.valor / (suma + ajuste)); });
  return lineas;
}
// Corrige centavos en el renglón más grande; si la diferencia es mayor, no adivina.
// Con IVA no siempre hay una base que dé el total exacto: el centavo que falte va
// a un renglón sin IVA (devuelve ese resto si no hay ninguno).
const conIva = (items) => r2(items.reduce((a, i) => a + i.valor + r2(i.valor * i.iva_pct / 100), 0));
function cuadrar(items, d) {
  const meta = r2(d.total + d.anticipo);
  const dif = r2(meta - conIva(items));
  if (Math.abs(dif) > Math.max(50, d.total * 0.002)) {
    throw malo(`Los renglones suman ${conIva(items)} y la factura dice ${meta}. Regístrala a mano y descártala aquí.`);
  }
  if (!dif) return 0;
  const mayor = items.reduce((a, b) => (b.valor > a.valor ? b : a));
  mayor.valor = r2(mayor.valor + dif / (1 + mayor.iva_pct / 100));
  while (conIva(items) > meta) mayor.valor = r2(mayor.valor - 0.01);
  const resto = r2(meta - conIva(items));
  const exento = items.find((i) => !i.iva_pct);
  if (resto && exento) { exento.valor = r2(exento.valor + resto); return 0; }
  return resto;
}

async function proveedor(client, e) {
  const { rows } = await client.query(
    `select id, tipo from tercero where split_part(regexp_replace(numero_documento, '[.\\s]', '', 'g'), '-', 1) = $1 order by creado_en limit 1`, [e.nit]
  );
  if (rows[0]) {
    if (rows[0].tipo === 'cliente') await client.query(`update tercero set tipo = 'ambos' where id = $1`, [rows[0].id]);
    return rows[0].id;
  }
  // Muchos emisores marcan a las personas naturales como jurídicas: manda el NIT.
  const juridica = /^[89]\d{8}$/.test(e.nit);
  const partes = e.nombre.split(/\s+/);
  const { rows: n } = await client.query(
    `insert into tercero (tipo, nombre, tipo_persona, tipo_documento, numero_documento, razon_social, primer_nombre, primer_apellido,
                          direccion, ciudad_id, email, telefono, autorretenedor_renta, regimen_renta, regimen_iva, activo)
     values ('proveedor', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, true) returning id`,
    [e.nombre, juridica ? 'juridica' : 'natural', juridica ? 'NIT' : (e.tipo_documento === 'NIT' ? 'CC' : e.tipo_documento), e.nit,
      juridica ? e.nombre : null, juridica ? null : partes.slice(0, -1).join(' ') || e.nombre, juridica ? null : partes.at(-1),
      e.direccion || null, /^\d{5}$/.test(e.ciudad_id) ? e.ciudad_id : null, /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.email) ? e.email : null, e.telefono || null,
      juridica && e.autorretenedor, e.regimen_simple ? '10' : null, null]
  );
  return n[0].id;
}

// op: { empresa_id, clase, categoria, concepto_retencion, bodega_id,
//       lineas: [{ producto_id | 'repartir', factor, fecha_empaque, fecha_vencimiento }] }
export async function contabilizarRecibida(id, op, usuarioId, automatica = false) {
  // Se aparta primero, para que dos clics o el proceso automático no la registren dos veces.
  const { rows } = await pool.query(
    `update factura_recibida set estado = 'procesando', procesada_en = now() where id = $1 and estado in ('por_revisar', 'anterior') returning *, (select estado from factura_recibida where id = $1) as previo`, [id]
  );
  const f = rows[0];
  if (!f) throw malo('Esta factura ya se procesó o no existe', 409);
  try {
    const d = f.datos;
    if (d.clase !== 'factura') throw malo('Las notas crédito y débito se registran a mano');
    if (d.moneda !== 'COP') throw malo('Las facturas en otra moneda se registran a mano');
    const { rows: [e] } = await pool.query('select id, nombre, nit_compras from empresa where id = $1', [op.empresa_id]);
    if (!e || e.nit_compras !== f.receptor_nit) throw malo('La empresa elegida no es la del NIT de la factura');
    const ya = await buscarRegistrada(f);
    if (ya) {
      await pool.query(`update factura_recibida set estado = 'ya_registrada', compra_id = $2 where id = $1`, [id, ya]);
      return { estado: 'ya_registrada', compra_id: ya };
    }
    const lineas = renglones(d);
    const provId = await proveedor(pool, d.emisor);
    const comun = {
      empresa_id: e.id, proveedor_id: provId, numero_factura_proveedor: d.numero, fecha: d.fecha, forma_pago: 'credito', fecha_vencimiento: d.vencimiento,
      concepto_retencion: op.concepto_retencion || 'ninguna',
    };
    let compra;
    if (op.clase === 'gasto') {
      if (!CATEGORIAS_GASTO[op.categoria]) throw malo('Elige el tipo de gasto');
      const porIva = new Map();
      for (const l of lineas) {
        if (l.valor) porIva.set(l.iva_pct, (porIva.get(l.iva_pct) || 0) + l.valor);
        if (l.otros) porIva.set(0, (porIva.get(0) || 0) + l.otros);
      }
      const items = [...porIva].map(([iva_pct, valor]) => ({ tipo: 'gasto', categoria: op.categoria, iva_pct, valor: r2(valor) })).filter((i) => i.valor > 0);
      if (!items.length) throw malo('La factura no tiene valor');
      const resto = cuadrar(items, d);
      if (resto) items.push({ tipo: 'gasto', categoria: op.categoria, iva_pct: 0, valor: resto });
      const detalle = [...new Set(d.lineas.map((l) => l.descripcion))].join(', ').slice(0, 160);
      items.forEach((i) => { i.descripcion = detalle; });
      compra = await registrarGasto({ ...comun, descripcion: detalle, items }, usuarioId);
    } else if (op.clase === 'inventario') {
      const { rows: [bod] } = await pool.query('select id from bodega where id = $1 and empresa_id = $2', [op.bodega_id, e.id]);
      if (!bod) throw malo('Elige la bodega donde entra la mercancía');
      const items = []; let repartir = 0; let ivaRepartir = 0;
      for (const l of lineas) {
        const o = op.lineas?.[l.i] || {}; const orig = d.lineas[l.i];
        if (!o.producto_id) throw malo(`Falta elegir el producto de "${orig.descripcion}"`);
        if (o.producto_id === 'repartir') { repartir += l.valor + l.otros; ivaRepartir += l.valor * l.iva_pct / 100; continue; }
        const { rows: [p] } = await pool.query('select id from producto where id = $1 and empresa_id = $2', [o.producto_id, e.id]);
        if (!p) throw malo(`El producto de "${orig.descripcion}" no es de ${e.nombre}`);
        const factor = Number(o.factor) || 1;
        items.push({ producto_id: p.id, bodega_id: bod.id, cantidad: Math.round(orig.cantidad * factor * 1000) / 1000, iva_pct: l.iva_pct,
          valor: r2(l.valor + l.otros), fecha_empaque: o.fecha_empaque || null, fecha_vencimiento: o.fecha_vencimiento || null });
      }
      if (!items.length) throw malo('Al menos un renglón debe ser un producto');
      if (ivaRepartir > 0) throw malo('Un renglón con IVA no se puede repartir en el costo. Asígnalo a un producto.');
      const base = items.reduce((a, i) => a + i.valor, 0);
      if (repartir) items.forEach((i) => { i.valor = r2(i.valor + repartir * (base ? i.valor / base : 1 / items.length)); });
      cuadrar(items, d);
      items.forEach((i) => { i.costo_unitario = Math.round(i.valor / i.cantidad * 1e6) / 1e6; });
      compra = await registrarCompra({ ...comun, items }, usuarioId);
    } else throw malo('Elige si es gasto o inventario');

    await pool.query(
      `update factura_recibida set estado = 'contabilizada', compra_id = $2, empresa_id = $3, automatica = $4, procesada_por = $5, procesada_en = now() where id = $1`,
      [id, compra.id, e.id, automatica, usuarioId || null]
    );
    if (!automatica) await aprender(f, op, e.id);
    return { estado: 'contabilizada', compra_id: compra.id, total: compra.total, retefuente: compra.retefuente };
  } catch (err) {
    await pool.query(`update factura_recibida set estado = $2 where id = $1 and estado = 'procesando'`, [id, f.previo === 'procesando' ? 'por_revisar' : f.previo]);
    throw err;
  }
}

async function aprender(f, op, empresaId) {
  await pool.query(
    `insert into regla_proveedor (receptor_nit, proveedor_nit, empresa_id, clase, categoria, concepto_retencion, bodega_id)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (receptor_nit, proveedor_nit) do update set empresa_id = $3, clase = $4, categoria = $5, concepto_retencion = $6, bodega_id = $7, actualizado_en = now()`,
    [f.receptor_nit, f.proveedor_nit, empresaId, op.clase, op.clase === 'gasto' ? op.categoria : null, op.concepto_retencion || 'ninguna', op.clase === 'inventario' ? op.bodega_id : null]
  );
  if (op.clase !== 'inventario') return;
  for (const [i, l] of f.datos.lineas.entries()) {
    const o = op.lineas[i];
    await pool.query(
      `insert into regla_producto (empresa_id, proveedor_nit, clave, producto_id, factor) values ($1, $2, $3, $4, $5)
       on conflict (empresa_id, proveedor_nit, clave) do update set producto_id = $4, factor = $5`,
      [empresaId, f.proveedor_nit, claveLinea(l), o.producto_id === 'repartir' ? null : o.producto_id, Number(o.factor) || 1]
    );
  }
}

// Modo automático: solo GASTOS de proveedores ya conocidos y sin avisos. La
// mercancía siempre la aprueba una persona (hay que verificar peso y vencimiento).
export async function contabilizarAutomaticas() {
  const { rows } = await pool.query(`select * from factura_recibida where estado = 'por_revisar' and aviso is null and clase = 'factura' and empresa_id is not null order by fecha`);
  let n = 0;
  for (const f of rows) {
    const p = await propuesta(f);
    if (!p.completa || p.clase !== 'gasto') continue;
    try { await contabilizarRecibida(f.id, p, null, true); n++; }
    catch (err) { await pool.query('update factura_recibida set aviso = $2 where id = $1', [f.id, `No se pudo contabilizar sola: ${err.message}`]); }
  }
  return n;
}

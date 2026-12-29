// Carga en el sistema los datos de arco365 recibidos en `importacion_arco`
// (ver routes/importacion-arco.js) para empezar a operar Agro Franpabel y
// D'Monsa con los saldos al corte:
//
//   terceros · cuentas del PUC · bodegas y productos · inventario inicial ·
//   cartera (facturas pendientes) · cuentas por pagar · asiento de apertura ·
//   trabajadores activos
//
//   node scripts/importar-arco.js franpabel            → simulación (no guarda nada)
//   node scripts/importar-arco.js franpabel --aplicar  → guarda
//   opciones: --corte 2026-12-31
//
// Se puede repetir: borra lo que cargó la vez anterior para esa empresa
// (documentos marcados saldo_inicial, movimientos 'saldo_inicial', asiento
// APERTURA-ARCO) y lo vuelve a cargar con los datos más recientes.
import 'dotenv/config';
import pg from 'pg';
import { clasificar } from '../src/contabilidad/puc.js';

const args = process.argv.slice(2);
const clave = args.find((a) => !a.startsWith('--'));
const APLICAR = args.includes('--aplicar');
const CORTE = (args[args.indexOf('--corte') + 1] && args.includes('--corte')) ? args[args.indexOf('--corte') + 1] : '2026-12-31';

const EMPRESAS = {
  franpabel: { nombre: 'Agro Franpabel', nit: '901236879', patron: /FRANPABEL/i, usuario: 'agrofranpabel@outlook.com' },
  dmonsa: { nombre: "D'Monsa Alimentos", nit: null, patron: /D.?MONSA/i, usuario: 'dmonsa@outlook.com' },
};
if (!EMPRESAS[clave]) {
  console.error('Uso: node scripts/importar-arco.js franpabel|dmonsa [--aplicar] [--corte AAAA-MM-DD]');
  process.exit(1);
}
const conf = EMPRESAS[clave];

// --------------------------------------------------------------- utilidades
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
function num(v) {
  const s = String(v ?? '').trim().replace(/\s/g, '');
  if (!s) return 0;
  if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.')) || 0; // 3.093.750,00
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, '')); // 2.600.000
  return Number(s) || 0; // -551409.0000
}
function fecha(v) {
  const m = String(v || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return null;
  const a = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
const masDias = (f, d) => { const x = new Date(`${f}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + (Number(d) || 0)); return x.toISOString().slice(0, 10); };
const soloDigitos = (v) => String(v || '').replace(/\D/g, '');
const limpiarNit = (v) => { const t = String(v || '').trim(); return /^\d[\d.\-\s]*$/.test(t) ? soloDigitos(t) : t.replace(/\s+/g, ''); };
const norm = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]/g, '');
const texto = (v) => { const t = String(v ?? '').trim(); return t && t !== '/ /' ? t : null; };

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
const avisos = [];
const aviso = (m) => { avisos.push(m); };

// Último informe recibido de cada tipo.
async function informe(tipo, empresa = clave) {
  const { rows } = await client.query(
    'select datos from importacion_arco where empresa = $1 and tipo = $2 order by id desc limit 1', [empresa, tipo]
  );
  if (!rows[0]) return null;
  const lineas = rows[0].datos.split('\n').filter((l) => l.trim() !== '');
  const encabezado = lineas[0].replace(/^#/, '').split('|').map((h) => h.trim());
  const filas = lineas.slice(1).map((l) => l.split('|'));
  // c('NOMBRE') → valor de esa columna (n = ocurrencia, para encabezados repetidos)
  const indice = (nombre, n = 1) => { let k = 0; for (let i = 0; i < encabezado.length; i++) if (encabezado[i] === nombre && ++k === n) return i; return -1; };
  return { encabezado, filas, lineas, col: (fila, nombre, n = 1) => { const i = indice(nombre, n); return i < 0 ? '' : (fila[i] ?? '').trim(); } };
}
async function informes(patron) {
  const { rows } = await client.query(
    `select distinct on (tipo) tipo from importacion_arco where empresa = $1 and tipo ~ $2 order by tipo, id desc`, [clave, patron]
  );
  const res = [];
  for (const r of rows) res.push({ tipo: r.tipo, ...(await informe(r.tipo)) });
  return res;
}

try {
  await client.query('begin');
  // El script trabaja sobre todas las empresas (sin restricción de RLS).
  await client.query(`select set_config('app.empresas', '', true)`);

  // ------------------------------------------------------------ terceros
  const ter = await informe('terceros');
  if (!ter) throw new Error(`No hay terceros de ${clave} en importacion_arco`);
  const { rows: existentes } = await client.query('select id, numero_documento, nombre from tercero');
  const porNit = new Map(existentes.filter((t) => t.numero_documento).map((t) => [limpiarNit(t.numero_documento), t.id]));
  const porNombre = new Map();
  const idPorNombre = new Map(existentes.map((t) => [norm(t.nombre), t.id]));
  let tercerosNuevos = 0;
  for (const f of ter.filas) {
    const nit = limpiarNit(ter.col(f, 'NIT'));
    const nombre = ter.col(f, 'NOMBRE');
    if (!nit || !nombre) continue;
    if (!porNombre.has(norm(nombre))) porNombre.set(norm(nombre), nit);
    if (porNit.has(nit)) continue;
    const juridica = /jur/i.test(ter.col(f, 'TIPO PERSONA')) || /^31/.test(ter.col(f, 'TIPO NIT'));
    const tipoDoc = { 13: 'CC', 31: 'NIT', 22: 'CE', 41: 'PA', 12: 'TI', 42: 'DE', 43: 'EX', 11: 'RC', 21: 'TE' }[(ter.col(f, 'TIPO NIT').match(/^\d+/) || [])[0]] || (juridica ? 'NIT' : 'CC');
    const ciudad = soloDigitos(ter.col(f, 'COD CIUDAD'));
    const { rows } = await client.query(
      `insert into tercero (tipo, nombre, tipo_persona, tipo_documento, numero_documento, telefono, direccion, email, ciudad_id,
                            nombre_comercial, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, razon_social, activo)
       values ('ambos', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, true) returning id`,
      [nombre, juridica ? 'juridica' : 'natural', tipoDoc, nit, texto(ter.col(f, 'TELÉFONO')), texto(ter.col(f, 'DIRECCION')),
        texto(ter.col(f, 'Email'))?.toLowerCase() || null, ciudad.length === 5 ? ciudad : null, texto(ter.col(f, 'NOMBRE COMERCIAL')),
        juridica ? null : texto(ter.col(f, 'Primer Nombre')), juridica ? null : texto(ter.col(f, 'Segundo Nombre')),
        juridica ? null : texto(ter.col(f, 'Primer Apellido')), juridica ? null : texto(ter.col(f, 'Segundo Apellido')),
        juridica ? nombre : null]
    );
    porNit.set(nit, rows[0].id);
    tercerosNuevos++;
  }
  async function tercero(nit, nombre) {
    let n = limpiarNit(nit);
    if (!n && nombre) n = porNombre.get(norm(nombre)) || '';
    if (n && porNit.has(n)) return porNit.get(n);
    if (!n && idPorNombre.has(norm(nombre))) return idPorNombre.get(norm(nombre));
    if (!nombre) return null;
    const { rows } = await client.query(
      `insert into tercero (tipo, nombre, tipo_persona, tipo_documento, numero_documento, activo)
       values ('ambos', $1, $2, $3, $4, true) returning id`,
      [nombre, n.length === 9 ? 'juridica' : 'natural', n.length === 9 ? 'NIT' : 'CC', n || null]
    );
    aviso(`Tercero creado sin ficha completa: ${nombre} (${n || 'sin NIT'})`);
    if (n) porNit.set(n, rows[0].id);
    idPorNombre.set(norm(nombre), rows[0].id);
    tercerosNuevos++;
    return rows[0].id;
  }

  // ------------------------------------------------------------- empresa
  let { rows: emp } = await client.query(
    `select * from empresa where ($1::text is not null and regexp_replace(coalesce(nit, ''), '\\D', '', 'g') = $1) or nombre ~* $2 order by creado_en limit 1`,
    [conf.nit, conf.patron.source]
  );
  if (!conf.nit) {
    // NIT de D'Monsa: está como cliente en los terceros de arco.
    const t = ter.filas.find((f) => conf.patron.test(ter.col(f, 'NOMBRE')) && /^\d{9}$/.test(limpiarNit(ter.col(f, 'NIT'))));
    const { rows: otro } = t ? { rows: [] } : await client.query(`select numero_documento from tercero where nombre ~* $1 and length(numero_documento) = 9 limit 1`, [conf.patron.source]);
    conf.nit = t ? limpiarNit(ter.col(t, 'NIT')) : otro[0]?.numero_documento || null;
  }
  if (!emp[0]) {
    ({ rows: emp } = await client.query(
      `insert into empresa (nombre, nit, es_facturador_dian) values ($1, $2, false) returning *`, [conf.nombre, conf.nit]
    ));
    console.log(`Empresa creada: ${conf.nombre} (NIT ${conf.nit})`);
  } else if (!emp[0].nit && conf.nit) {
    await client.query('update empresa set nit = $2 where id = $1', [emp[0].id, conf.nit]);
    console.log(`NIT de ${emp[0].nombre} completado: ${conf.nit}`);
  }
  const empresa = emp[0];
  const E = empresa.id;
  console.log(`Empresa: ${empresa.nombre} ${E} NIT ${conf.nit || empresa.nit}`);

  // Lo que ya tiene la empresa en el sistema (para no duplicar).
  const { rows: [antes] } = await client.query(
    `select (select count(*) from producto where empresa_id = $1) as productos,
            (select count(*) from bodega where empresa_id = $1) as bodegas,
            (select count(*) from existencia x join bodega b on b.id = x.bodega_id where b.empresa_id = $1 and x.cantidad <> 0) as existencias,
            (select count(*) from factura_venta where empresa_id = $1 and not saldo_inicial) as facturas,
            (select count(*) from compra where empresa_id = $1 and not saldo_inicial) as compras,
            (select count(*) from asiento where empresa_id = $1) as asientos,
            (select count(*) from empleado where empresa_id = $1) as empleados`, [E]
  );
  console.log('Ya en el sistema:', antes);

  // Repetible: quitar la carga anterior.
  await client.query(`delete from factura_venta where empresa_id = $1 and saldo_inicial and not exists (select 1 from recibo_caja_aplicacion a where a.factura_venta_id = factura_venta.id)`, [E]);
  await client.query(`delete from compra where empresa_id = $1 and saldo_inicial and not exists (select 1 from pago_proveedor_aplicacion a where a.compra_id = compra.id)`, [E]);
  await client.query(`delete from asiento where empresa_id = $1 and origen = 'manual' and documento = 'APERTURA-ARCO'`, [E]);
  const { rows: movsPrev } = await client.query(
    `select m.id, m.producto_id, m.bodega_id, m.cantidad from movimiento_inventario m join bodega b on b.id = m.bodega_id
     where b.empresa_id = $1 and m.referencia_tipo = 'saldo_inicial'`, [E]
  );
  for (const m of movsPrev) {
    await client.query('update existencia set cantidad = cantidad - $3 where bodega_id = $1 and producto_id = $2', [m.bodega_id, m.producto_id, m.cantidad]);
    await client.query('delete from movimiento_inventario where id = $1', [m.id]);
  }

  // ---------------------------------------------------- bodegas y productos
  const inv = await informe('inventario');
  const prod = await informe('productos');
  const { rows: bods } = await client.query('select id, nombre from bodega where empresa_id = $1', [E]);
  const bodegas = new Map(bods.map((b) => [norm(b.nombre), b.id]));
  async function bodega(nombre) {
    const limpio = String(nombre || 'PRINCIPAL').replace(/^\d+\.\s*/, '').trim() || 'PRINCIPAL';
    const k = norm(limpio);
    if (!bodegas.has(k)) {
      const { rows } = await client.query('insert into bodega (empresa_id, nombre) values ($1, $2) returning id', [E, limpio]);
      bodegas.set(k, rows[0].id);
      console.log(`Bodega creada: ${limpio}`);
    }
    return bodegas.get(k);
  }
  const { rows: prods } = await client.query('select id, codigo, nombre from producto where empresa_id = $1', [E]);
  const productos = new Map(prods.filter((p) => p.codigo).map((p) => [p.codigo.toUpperCase(), p.id]));
  const nombresUsados = new Set(prods.map((p) => norm(p.nombre)));
  const fichas = new Map((prod?.filas || []).map((f) => [prod.col(f, 'CODIGO').toUpperCase(), f]));
  const conSaldo = new Set(inv ? inv.filas.filter((f) => num(inv.col(f, 'SALDO')) > 0).map((f) => inv.col(f, 'CODIGO').toUpperCase()) : []);
  const bodegaDe = new Map(inv ? inv.filas.map((f) => [inv.col(f, 'CODIGO').toUpperCase(), inv.col(f, 'BODEGA')]) : []);
  let productosNuevos = 0;
  async function producto(codigo, nombreAlterno) {
    const k = String(codigo).toUpperCase();
    if (productos.has(k)) return productos.get(k);
    const f = fichas.get(k);
    let nombre = (f ? prod.col(f, 'CONCEPTO') : nombreAlterno) || k;
    if (nombresUsados.has(norm(nombre))) nombre = `${nombre} (${codigo})`;
    nombresUsados.add(norm(nombre));
    const und = f ? (prod.col(f, 'Und Compra') || prod.col(f, 'Und Venta')) : '';
    const bod = norm(bodegaDe.get(k) || '');
    const tipo = /INSUMO|MATERIA|EMPAQUE|MATPRIMA/.test(bod) ? 'materia_prima' : /PROCESO|INTERMED/.test(bod) ? 'intermedio' : 'terminado';
    const servicio = /^SERV|^BIE|^GAS/.test(k) || /^SERVICIO/i.test(nombre);
    const iva = f ? num(prod.col(f, '%IVA')) : 0;
    const { rows } = await client.query(
      `insert into producto (empresa_id, nombre, tipo, unidad_medida, arco_producto_id, impuesto_pct, precio_venta, maneja_inventario, tipo_impuesto, codigo, factus_estandar_code)
       values ($1, $2, $3, $4, $5, $6, 0, $7, 'IVA', $8, '999') returning id`,
      [E, nombre, tipo, /K/i.test(und) ? 'kg' : 'un', codigo, iva, !servicio, codigo]
    );
    productos.set(k, rows[0].id);
    productosNuevos++;
    return rows[0].id;
  }
  // Productos activos o con existencias.
  for (const [k, f] of fichas) {
    const activo = /activo/i.test(prod.col(f, 'ESTADO'));
    if (activo || conSaldo.has(k)) await producto(prod.col(f, 'CODIGO'));
  }

  // ----------------------------------------------------- inventario inicial
  let valorInventario = 0; let lineasInv = 0;
  const momento = `${CORTE} 23:59:00-05`;
  for (const f of inv?.filas || []) {
    const cant = r2(num(inv.col(f, 'SALDO')) * 1000) / 1000;
    const codigo = inv.col(f, 'CODIGO');
    if (!codigo) continue;
    if (cant < 0) { aviso(`Saldo negativo en arco, no se carga: ${codigo} ${inv.col(f, 'CONCEPTO')} ${cant}`); continue; }
    if (cant === 0) continue;
    const costo = num(inv.col(f, 'COSTO UNT.'));
    const p = await producto(codigo, inv.col(f, 'CONCEPTO'));
    const b = await bodega(inv.col(f, 'BODEGA'));
    await client.query(
      `insert into movimiento_inventario (tipo, producto_id, bodega_id, cantidad, costo_unitario, referencia_tipo, creado_en)
       values ('ajuste_entrada', $1, $2, $3, $4, 'saldo_inicial', $5)`, [p, b, cant, costo, momento]
    );
    const { rows: ex } = await client.query('select cantidad, costo_promedio from existencia where bodega_id = $1 and producto_id = $2 for update', [b, p]);
    if (!ex[0]) {
      await client.query('insert into existencia (bodega_id, producto_id, cantidad, costo_promedio) values ($1, $2, $3, $4)', [b, p, cant, costo]);
    } else {
      const q0 = Number(ex[0].cantidad); const q = q0 + cant;
      const c = q > 0 ? (Math.max(q0, 0) * Number(ex[0].costo_promedio) + cant * costo) / (Math.max(q0, 0) + cant) : costo;
      await client.query('update existencia set cantidad = $3, costo_promedio = $4, actualizado_en = now() where bodega_id = $1 and producto_id = $2', [b, p, q, c]);
    }
    valorInventario += cant * costo; lineasInv++;
  }

  // ------------------------------------------------------------- cartera
  let carteraTotal = 0; let facturas = 0;
  const carteraTd = await informe('cartera_td');
  const carteraSimple = carteraTd ? null : await informe('cartera');
  const filasCartera = carteraTd
    ? carteraTd.filas.map((f) => ({
      factura: carteraTd.col(f, 'Factura'), fecha: fecha(carteraTd.col(f, 'Fecha')), plazo: num(carteraTd.col(f, 'Plazo')),
      nit: carteraTd.col(f, 'Nit'), nombre: carteraTd.col(f, 'Cliente'),
      total: num(carteraTd.col(f, 'VrBase')) + num(carteraTd.col(f, 'FacturaVrIVA')), saldo: num(carteraTd.col(f, 'VrSaldo')),
    }))
    : (carteraSimple?.lineas || []).map((l) => l.replace(/^#/, '').split('|')).filter((c) => fecha(c[0]))
      .map((c) => ({ fecha: fecha(c[0]), factura: c[1], nombre: c[2], nit: '', total: num(c[3]), saldo: num(c[4]), plazo: num(c[5]) }));
  for (const c of filasCartera) {
    if (!(c.saldo > 0)) continue;
    const cliente = await tercero(c.nit, c.nombre);
    await client.query(
      `insert into factura_venta (empresa_id, cliente_id, consecutivo, fecha, total, saldo, forma_pago, fecha_vencimiento, estado, estado_dian, dian_mensaje, saldo_inicial)
       values ($1, $2, $3, ($4::date + time '12:00') at time zone 'America/Bogota', $5, $6, 'credito', $7, 'vigente', 'saldo_inicial', 'Saldo inicial traído de arco365', true)`,
      [E, cliente, c.factura, c.fecha, r2(Math.max(c.total, c.saldo)), r2(c.saldo), masDias(c.fecha, c.plazo)]
    );
    carteraTotal += c.saldo; facturas++;
  }

  // ---------------------------------------------------- cuentas por pagar
  let cxpTotal = 0; let cuentasPagar = 0;
  const cxp = await informe('cxp');
  for (const c of (cxp?.lineas || []).map((l) => l.replace(/^#/, '').split('|'))) {
    if (!fecha(c[1])) continue; // encabezado
    const saldo = num(c[6]);
    if (!(saldo > 0)) continue;
    const prov = await tercero(c[3], c[2]);
    const f = fecha(c[1]);
    await client.query(
      `insert into compra (empresa_id, proveedor_id, numero_factura_proveedor, fecha, total, subtotal, iva, saldo, forma_pago, fecha_vencimiento,
                           clase, descripcion, estado, saldo_inicial)
       values ($1, $2, $3, $4, $5, $5, 0, $6, 'credito', $7, $8, $9, 'vigente', true)`,
      [E, prov, texto(c[4]) || c[0], f, r2(Math.max(num(c[5]), saldo)), r2(saldo), masDias(f, num(c[9])),
        /GASTO/i.test(c[8]) ? 'gasto' : 'inventario', `Saldo inicial arco ${c[0]}`]
    );
    cxpTotal += saldo; cuentasPagar++;
  }

  // -------------------------------------------------- asiento de apertura
  const balances = await informes('^balance');
  const lineas = []; let pyg = 0;
  const nombresCuenta = new Map();
  for (const b of balances) {
    for (const f of b.filas) {
      const aux = b.col(f, 'Auxiliar');
      const m = aux.match(/^(\d{8})\s*(.*)$/);
      if (!m) continue;
      const saldo = num(b.col(f, 'Saldo'));
      if (Math.abs(saldo) < 0.005) continue;
      if (!'123'.includes(m[1][0])) { pyg += saldo; continue; }
      nombresCuenta.set(m[1], m[2]);
      lineas.push({ cuenta: m[1], saldo, nit: limpiarNit(b.col(f, 'Nit')), nombre: b.col(f, 'Tercero') });
    }
  }
  const sumaBalance = r2(lineas.reduce((a, l) => a + l.saldo, 0));
  const utilidad = r2(-pyg); // ingresos (crédito) − costos y gastos (débito)
  const acumuladas = r2(sumaBalance - utilidad); // resultados de años anteriores que arco no ha cerrado
  if (Math.abs(utilidad) >= 0.01) {
    nombresCuenta.set('36050501', 'UTILIDAD DEL EJERCICIO');
    lineas.push({ cuenta: '36050501', saldo: -utilidad, nit: '', nombre: '' });
  }
  if (Math.abs(acumuladas) >= 0.01) {
    nombresCuenta.set('37050501', 'UTILIDADES ACUMULADAS');
    lineas.push({ cuenta: '37050501', saldo: -acumuladas, nit: '', nombre: '' });
  }
  for (const [codigo, nombre] of nombresCuenta) {
    const { naturaleza, grupo } = clasificar(codigo);
    await client.query(
      'insert into cuenta (codigo, nombre, naturaleza, grupo) values ($1, $2, $3, $4) on conflict (codigo) do nothing',
      [codigo, (nombre || codigo).toUpperCase().slice(0, 120), naturaleza, grupo]
    );
  }
  let deb = 0; let cre = 0;
  if (lineas.length) {
    const { rows: [a] } = await client.query(
      `insert into asiento (empresa_id, fecha, origen, descripcion, documento) values ($1, $2, 'manual', $3, 'APERTURA-ARCO') returning id`,
      [E, CORTE, `Saldos iniciales traídos de arco365 al ${CORTE}`]
    );
    for (const l of lineas) {
      const terceroId = l.nit ? await tercero(l.nit, l.nombre) : null;
      const d = l.saldo > 0 ? r2(l.saldo) : 0; const c = l.saldo < 0 ? r2(-l.saldo) : 0;
      deb += d; cre += c;
      await client.query(
        `insert into asiento_linea (asiento_id, cuenta, tercero_id, descripcion, debito, credito, nit, nit_nombre) values ($1, $2, $3, 'Saldo inicial', $4, $5, $6, $7)`,
        [a.id, l.cuenta, terceroId, d, c, l.nit || null, l.nombre || null]
      );
    }
  }
  const cuadre = r2(deb - cre);
  if (Math.abs(cuadre) > 0.05) throw new Error(`El asiento de apertura no cuadra: ${cuadre}`);

  // -------------------------------------------------------- trabajadores
  const emps = await informe('empleados');
  let trabajadores = 0;
  const vistos = new Set();
  for (const f of emps?.filas || []) {
    const doc = soloDigitos(emps.col(f, 'CEDULA'));
    const estado = emps.col(f, 'ESTADO');
    const retiro = texto(emps.col(f, 'RETIRO'));
    if (!doc || vistos.has(doc) || /liquid|retir|termin|anul/i.test(estado) || retiro) continue;
    vistos.add(doc);
    const partes = emps.col(f, 'NOMBRE COMPLETO').split(/\s+/).filter(Boolean);
    let pn; let on = null; let pa; let sa = null;
    if (partes.length >= 4) { [pn, on] = [partes[0], partes.slice(1, partes.length - 2).join(' ')]; [pa, sa] = partes.slice(-2); }
    else if (partes.length === 3) { [pn, pa, sa] = partes; }
    else { [pn, pa] = [partes[0], partes[1] || partes[0]]; }
    const salario = num(emps.col(f, 'Salario Actual'));
    const ingreso = fecha(emps.col(f, 'CONTRATO EL DIA'));
    if (!(salario > 0) || !ingreso) { aviso(`Trabajador sin salario o fecha de ingreso, no se carga: ${partes.join(' ')}`); continue; }
    const clase = emps.col(f, 'CLASE DE CONTRATO');
    const tipoContrato = /indef/i.test(clase) ? '2' : /fijo/i.test(clase) ? '1' : /obra|labor/i.test(clase) ? '3' : /aprend/i.test(clase) ? '4' : '2';
    const { rowCount } = await client.query(
      `insert into empleado (empresa_id, tipo_documento, numero_documento, primer_nombre, otros_nombres, primer_apellido, segundo_apellido,
                             direccion, email, telefono, cargo, tipo_trabajador, subtipo_trabajador, tipo_contrato, salario, salario_integral,
                             alto_riesgo, clase_riesgo_arl, periodo_pago, fecha_ingreso, medio_pago, activo)
       values ($1, '13', $2, $3, $4, $5, $6, $7, $8, $9, $10, '01', '00', $11, $12, false, false, 1, $13, $14, 'efectivo', true)
       on conflict (empresa_id, tipo_documento, numero_documento) do nothing`,
      [E, doc, pn, on || null, pa, sa, texto(emps.col(f, 'Dirección')), texto(emps.col(f, 'Email'))?.toLowerCase() || null,
        texto(emps.col(f, 'Teléfono')), texto(emps.col(f, 'CARGO')), tipoContrato, salario,
        /mens/i.test(emps.col(f, 'PERIODO PAGO')) ? '5' : '4', ingreso]
    );
    trabajadores += rowCount;
  }

  // ------------------------------------------------------------- usuario
  const { rows: u } = await client.query('select id, empresas_permitidas from usuario where lower(email) = $1', [conf.usuario]);
  if (!u[0]) {
    const bcrypt = (await import('bcryptjs')).default;
    const hash = await bcrypt.hash(`${Math.random().toString(36)}${Date.now()}`, 10); // la clave la pone el administrador en Usuarios
    await client.query(
      `insert into usuario (nombre, email, password_hash, rol, empresa_id, empresas_permitidas, activo) values ($1, $2, $3, 'admin', $4, $5, true)`,
      [empresa.nombre, conf.usuario, hash, E, [E]]
    );
    console.log(`Usuario creado: ${conf.usuario} (solo ve ${empresa.nombre}; la contraseña se asigna en Usuarios)`);
  }

  // ------------------------------------------------------------- resumen
  const { rows: [b14] } = await client.query(
    `select coalesce(sum(l.debito - l.credito), 0) as v from asiento_linea l join asiento a on a.id = l.asiento_id
     where a.empresa_id = $1 and a.documento = 'APERTURA-ARCO' and l.cuenta like '14%'`, [E]
  );
  const { rows: [b13] } = await client.query(
    `select coalesce(sum(l.debito - l.credito), 0) as v from asiento_linea l join asiento a on a.id = l.asiento_id
     where a.empresa_id = $1 and a.documento = 'APERTURA-ARCO' and l.cuenta like '1305%'`, [E]
  );
  const { rows: [b22] } = await client.query(
    `select coalesce(sum(l.credito - l.debito), 0) as v from asiento_linea l join asiento a on a.id = l.asiento_id
     where a.empresa_id = $1 and a.documento = 'APERTURA-ARCO' and (l.cuenta like '2205%' or l.cuenta like '2335%')`, [E]
  );
  const fmt = (n) => Math.round(n).toLocaleString('es-CO');
  console.log(`
Terceros nuevos ............ ${tercerosNuevos}
Productos nuevos ........... ${productosNuevos}
Inventario ................. ${lineasInv} líneas · $${fmt(valorInventario)}   (balance 14xx: $${fmt(b14.v)})
Cartera .................... ${facturas} facturas · $${fmt(carteraTotal)}   (balance 1305: $${fmt(b13.v)})
Cuentas por pagar .......... ${cuentasPagar} documentos · $${fmt(cxpTotal)}   (balance 2205+2335: $${fmt(b22.v)})
Asiento de apertura ........ ${lineas.length} líneas · débitos $${fmt(deb)} = créditos $${fmt(cre)}
   utilidad ${CORTE.slice(0, 4)} (3605) .... $${fmt(utilidad)}
   resultados sin cerrar (3705) $${fmt(acumuladas)}
Trabajadores activos ....... ${trabajadores}`);
  if (avisos.length) console.log(`\nAvisos (${avisos.length}):\n  ${avisos.slice(0, 40).join('\n  ')}${avisos.length > 40 ? '\n  …' : ''}`);

  if (APLICAR) { await client.query('commit'); console.log('\nGUARDADO.'); }
  else { await client.query('rollback'); console.log('\nSimulación: no se guardó nada. Para guardar: --aplicar'); }
} catch (err) {
  await client.query('rollback');
  console.error('ERROR:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}

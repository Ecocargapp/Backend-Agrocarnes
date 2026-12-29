// Lee facturas electrónicas de la DIAN (UBL 2.1). Lo normal es que llegue un
// ZIP con un PDF y un AttachedDocument (que trae adentro, como texto, la
// factura y la respuesta de validación de la DIAN); algunos emisores mandan
// la factura suelta. Devuelve datos simples, sin depender del emisor.
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';

const MAX_DESCOMPRIMIDO = 25 * 1024 * 1024; // protege contra ZIP maliciosos
const LISTAS = new Set(['InvoiceLine', 'CreditNoteLine', 'DebitNoteLine', 'TaxTotal', 'TaxSubtotal', 'AllowanceCharge', 'PaymentMeans', 'Note', 'PartyTaxScheme', 'Description', 'DocumentReference', 'PartyIdentification']);
const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false,
  trimValues: true, processEntities: true, isArray: (n) => LISTAS.has(n),
});

const r2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const txt = (v) => {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return txt(v[0]);
  if (typeof v === 'object') return String(v['#text'] ?? '').trim();
  return String(v).trim();
};
const num = (v) => Number(txt(v)) || 0;
const digitos = (v) => txt(v).replace(/\D/g, '');

// NIT sin dígito de verificación (algunos emisores lo pegan con guion).
function documento(company) {
  const crudo = txt(company);
  return crudo.includes('-') ? digitos(crudo.split('-')[0]) : digitos(crudo) || crudo;
}

function tercero(party) {
  const p = party?.Party || {};
  const esquema = p.PartyTaxScheme?.[0] || {};
  const legal = Array.isArray(p.PartyLegalEntity) ? p.PartyLegalEntity[0] : p.PartyLegalEntity || {};
  const id = esquema.CompanyID ?? legal.CompanyID ?? p.PartyIdentification?.[0]?.ID;
  const persona = p.Person || {};
  const dir = esquema.RegistrationAddress || p.PhysicalLocation?.Address || {};
  const linea = Array.isArray(dir.AddressLine) ? dir.AddressLine[0] : dir.AddressLine;
  const nivel = txt(esquema.TaxLevelCode);
  const contacto = Array.isArray(p.Contact) ? p.Contact[0] : p.Contact || {};
  return {
    nit: documento(id),
    tipo_documento: { 13: 'CC', 31: 'NIT', 22: 'CE', 41: 'PA', 12: 'TI', 42: 'DE' }[String(id?.['@schemeName'] || '')] || 'NIT',
    nombre: txt(esquema.RegistrationName) || txt(legal.RegistrationName) || txt(p.PartyName?.Name ?? p.PartyName?.[0]?.Name) || [txt(persona.FirstName), txt(persona.FamilyName)].filter(Boolean).join(' '),
    juridica: txt(party?.AdditionalAccountID) === '1',
    autorretenedor: /O-15/.test(nivel),
    regimen_simple: /O-47/.test(nivel),
    responsable_iva: txt(esquema.TaxScheme?.ID) === '01',
    direccion: txt(linea?.Line), ciudad_id: txt(dir.ID),
    email: txt(contacto.ElectronicMail).split(/[;,\s]/)[0].toLowerCase(), telefono: txt(contacto.Telephone),
  };
}

const TIPO_IMPUESTO = { '01': 'IVA', '04': 'INC' };
function impuestos(totales = []) {
  const res = [];
  for (const t of totales) {
    for (const s of t.TaxSubtotal || []) {
      const cat = s.TaxCategory || {};
      const id = txt(cat.TaxScheme?.ID);
      res.push({ id, nombre: TIPO_IMPUESTO[id] || txt(cat.TaxScheme?.Name) || `Impuesto ${id}`, base: num(s.TaxableAmount), valor: num(s.TaxAmount), pct: num(cat.Percent ?? s.Percent) });
    }
  }
  return res;
}

// Convierte el nodo Invoice / CreditNote / DebitNote en datos planos.
function documentoUbl(raiz, clase, validacion) {
  const lineasXml = raiz.InvoiceLine || raiz.CreditNoteLine || raiz.DebitNoteLine || [];
  const tot = raiz.LegalMonetaryTotal || raiz.RequestedMonetaryTotal || {};
  const lineas = lineasXml.map((l) => {
    const cant = l.InvoicedQuantity ?? l.CreditedQuantity ?? l.DebitedQuantity;
    const imps = impuestos(l.TaxTotal);
    const iva = imps.find((i) => i.id === '01');
    const item = l.Item || {};
    const neto = num(l.LineExtensionAmount);
    const cantidad = num(cant) || 1;
    return {
      descripcion: (item.Description || []).map(txt).filter(Boolean).join(' ').slice(0, 300) || 'Sin descripción',
      codigo: txt(item.SellersItemIdentification?.ID) || txt(item.StandardItemIdentification?.ID),
      cantidad, unidad: String(cant?.['@unitCode'] || ''), valor: r2(neto), costo_unitario: neto / cantidad,
      iva_pct: iva ? iva.pct : 0,
      otros_impuestos: r2(imps.filter((i) => i.id !== '01').reduce((a, i) => a + i.valor, 0)),
    };
  });
  const imps = impuestos(raiz.TaxTotal);
  const suma = (f) => r2(imps.filter(f).reduce((a, i) => a + i.valor, 0));
  const medio = raiz.PaymentMeans?.[0] || {};
  const fecha = txt(raiz.IssueDate).slice(0, 10);
  const venc = (txt(medio.PaymentDueDate) || txt(raiz.DueDate) || fecha).slice(0, 10);
  const ref = Array.isArray(raiz.BillingReference) ? raiz.BillingReference[0] : raiz.BillingReference;
  return {
    clase, // factura | nota_credito | nota_debito
    numero: txt(raiz.ID), cufe: txt(raiz.UUID).toLowerCase(), fecha, vencimiento: venc < fecha ? fecha : venc,
    contado: txt(medio.ID) === '1', moneda: txt(raiz.DocumentCurrencyCode) || 'COP', pruebas: txt(raiz.ProfileExecutionID) === '2',
    emisor: tercero(raiz.AccountingSupplierParty), receptor: tercero(raiz.AccountingCustomerParty),
    subtotal: r2(num(tot.LineExtensionAmount)), descuentos: r2(num(tot.AllowanceTotalAmount)), cargos: r2(num(tot.ChargeTotalAmount)),
    iva: suma((i) => i.id === '01'), otros_impuestos: suma((i) => i.id !== '01'), anticipo: r2(num(tot.PrepaidAmount)),
    total: r2(num(tot.PayableAmount)), lineas,
    validada_dian: validacion, // true | false | null (no trae la respuesta)
    factura_referencia: txt(ref?.InvoiceDocumentReference?.ID) || null,
  };
}

export function leerXml(xml, validacion = null, nivel = 0) {
  if (nivel > 3 || !/<\w/.test(xml)) return null;
  const doc = parser.parse(xml.replace(/^\uFEFF/, ''));
  if (doc.AttachedDocument) {
    const a = doc.AttachedDocument;
    const cuerpo = (x) => txt(x?.ExternalReference?.Description);
    let valida = null;
    const refs = Array.isArray(a.ParentDocumentLineReference) ? a.ParentDocumentLineReference : [a.ParentDocumentLineReference];
    for (const r of refs) {
      const dr = r?.DocumentReference?.[0] || {};
      const resp = cuerpo(dr.Attachment);
      const cod = resp.match(/<(?:\w+:)?ResponseCode[^>]*>\s*(\w+)\s*</)?.[1] || txt(dr.ResultOfVerification?.ValidationResultCode);
      if (cod) valida = cod === '02';
    }
    const adj = Array.isArray(a.Attachment) ? a.Attachment[0] : a.Attachment;
    const interno = cuerpo(adj);
    return interno ? leerXml(interno, valida, nivel + 1) : null;
  }
  if (doc.Invoice) return documentoUbl(doc.Invoice, 'factura', validacion);
  if (doc.CreditNote) return documentoUbl(doc.CreditNote, 'nota_credito', validacion);
  if (doc.DebitNote) return documentoUbl(doc.DebitNote, 'nota_debito', validacion);
  return null; // ApplicationResponse u otro XML
}

// Saca los documentos de los adjuntos de un correo: [{ nombre, contenido }].
// Devuelve [{ datos, xml, pdf }], sin repetir CUFE dentro del mismo correo.
export function leerAdjuntos(adjuntos) {
  const archivos = []; const errores = [];
  let usados = 0;
  const abrir = (nombre, buf, nivel) => {
    if (buf.length > 3 && buf[0] === 0x50 && buf[1] === 0x4b && nivel < 3) {
      for (const e of new AdmZip(buf).getEntries()) {
        if (e.isDirectory) continue;
        usados += e.header.size;
        if (usados > MAX_DESCOMPRIMIDO) throw new Error('El ZIP es demasiado grande');
        abrir(e.entryName, e.getData(), nivel + 1);
      }
    } else archivos.push({ nombre, buf });
  };
  for (const a of adjuntos) {
    try { abrir(a.nombre || '', a.contenido, 0); } catch (err) { errores.push(`${a.nombre}: ${err.message}`); }
  }
  const pdfs = archivos.filter((f) => f.buf.subarray(0, 1024).includes('%PDF'));
  const docs = new Map();
  for (const f of archivos) {
    const cabeza = f.buf.subarray(0, 300).toString('latin1');
    if (!/^[\s\uFEFF\xEF\xBB\xBF]*</.test(cabeza)) continue;
    try {
      const xml = f.buf.toString(/encoding=["']iso-8859-1/i.test(cabeza) ? 'latin1' : 'utf8');
      const datos = leerXml(xml);
      if (!datos?.cufe || !datos.numero) continue;
      const previo = docs.get(datos.cufe);
      if (!previo || (previo.datos.validada_dian === null && datos.validada_dian !== null)) docs.set(datos.cufe, { datos, xml });
    } catch (err) { errores.push(`${f.nombre}: ${err.message}`); }
  }
  const lista = [...docs.values()];
  return { documentos: lista.map((d) => ({ ...d, pdf: lista.length === 1 ? pdfs[0]?.buf || null : pdfs.find((p) => p.nombre.includes(d.datos.numero))?.buf || null })), errores };
}

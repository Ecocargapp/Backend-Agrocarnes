# Bitácora de cambios — Agrocarnes

Registro cronológico de todas las versiones del software. Cada entrada
corresponde a uno o más commits en GitHub (Backend-Agrocarnes y
Frontend-Agrocarnes), verificables con `git log`. Formato: fecha · versión ·
qué cambió · por qué · migraciones de base de datos.

Convención de versiones: `AAAA.MM.DD.n` (fecha de la entrega y número de
entrega del día).

---

## 2026.12.31.4 — Las bebidas pagadas en la app salen del inventario de Agrocarnes
- Al confirmar el pago de un pedido, sus bebidas se descargan de la bodega de Agrocarnes con un ajuste de inventario (motivo merma, costo de ventas). Migración 029 y opción `--plato` en `scripts/costos-pedidos-pasados.js`.

## 2026.12.31.3 — El costo de las bebidas sale de la última compra en Agrocarnes
- La liquidación del día costea cada bebida con su última compra vigente en Agrocarnes (costo unitario más IVA). Migración 028 y opción `--solo-bebidas` en `scripts/costos-pedidos-pasados.js`.

## 2026.12.31.2 — El buzón de facturas puede ser un correo de uso diario
- El buzón pasa a ser unionavicolaagropollosas@gmail.com, porque Google no dejó crear la contraseña de aplicación del correo exclusivo. Solo se descargan los mensajes que traen ZIP, XML o un correo adjunto, y solo desde la primera fecha de inicio de las empresas. Sin migraciones.

## 2026.12.31.1 — La liquidación del día también para el chef
- Caja → Liquidación del día aparece para el chef (operador), no solo para el administrador, y `GET /pedidos/api/staff/liquidacion` ya no exige el rol admin. Menú y precios y Datos de pago siguen siendo solo del administrador. Sin migraciones.

## 2026.12.29.5 — Facturas de proveedores por correo
- Buzón único de facturas electrónicas: lee el XML, asigna la empresa por el NIT del comprador, descarta duplicados y contabiliza como gasto o inventario según lo aprendido del proveedor (`docs/09-facturas-recibidas.md`). Migración 027.
- Costo unitario de compras y movimientos con 6 decimales, para que el renglón cuadre al peso con la factura.
- Dependencias nuevas: imapflow, mailparser, adm-zip, fast-xml-parser. Actualizadas body-parser, qs y semver por seguridad.

## 2026.12.29.4 — Filtro por empresa en todas las pantallas
- Las consultas aceptan el encabezado `X-Empresas` (ids separados por coma) y muestran solo esas empresas, siempre dentro de las que el usuario puede ver. No aplica al guardar.

## 2026.12.29.3 — Saldos iniciales de arco (Agro Franpabel y D'Monsa)
- Facturas de venta y cuentas por pagar pendientes al corte se cargan como "saldo inicial": se pueden abonar con recibos y egresos, pero no generan asiento, no van a la DIAN y no salen en los informes de ventas.
- `scripts/importar-arco.js <empresa> [--aplicar]`: terceros, productos, bodegas, inventario inicial, cartera, cuentas por pagar, asiento de apertura (con la utilidad del año en 3605 y los resultados que arco no ha cerrado en 3705), trabajadores activos y el usuario de la empresa. Se puede repetir.
- `scripts/arco-inspeccionar.js`: muestra las columnas de cada informe recibido.

## 2026.12.29.3 — Respaldo diario de nuevo funcionando

- `scripts/respaldo-bd.sh` corre `pg_dump` como el usuario `postgres`: desde
  el aislamiento por empresa (migración 023) el usuario de la app no puede
  volcar las tablas y el respaldo fallaba.
- Escribe a un archivo temporal, verifica el gzip y solo entonces lo deja con
  su nombre final; si falla no queda un respaldo a medias.
- Por qué: el respaldo de las 02:30 fallaba desde el 29 de diciembre.

## 2026.12.29.2 — Cada usuario ve solo sus empresas; recepción de datos de arco

- Aislamiento por empresa con Row Level Security de PostgreSQL: cada usuario
  tiene una lista de empresas permitidas (Usuarios → "Empresas que ve"); la
  base de datos solo le devuelve y le deja escribir filas de esas empresas
  (productos, bodegas, inventario, ventas, compras, gastos, cartera, bancos,
  contabilidad, nómina, informes). Sin lista = ve todas (administrador general).
  Terceros y plan de cuentas siguen compartidos.
- Usuarios y reconstruir contabilidad quedan solo para el administrador general.
  Caja y Cocina (pedidos) solo para usuarios con acceso al Restaurante.
- Los errores de rutas ya no reinician el servidor (express-async-errors): se
  responden como error y el proceso sigue.
- Recepción temporal de informes de arco365 (/importacion-arco, protegida con
  clave en el .env) para migrar D'Monsa y Agro Franpabel.
- Por qué: D'Monsa y Agro Franpabel entran al sistema y tienen socios distintos.
- Migraciones: `023_aislamiento_empresas.sql`, `024_importacion_arco.sql`.

## 2026.12.21.2 — Control de vencimientos de la carne

- En Compras, cada línea tiene fecha de empaque y fecha de vencimiento
  (opcionales; si se pone la de empaque, la de vencimiento es obligatoria y no
  puede ser anterior). Cada línea con vencimiento crea un lote.
- Nueva pantalla Vencimientos: lotes que siguen en inventario con su estado
  (vencido, vence en 10 días o menos, vigente), cantidad, valor y origen;
  inventario sin fecha; registro de fechas del inventario que ya existía;
  el administrador puede corregir fechas o quitar un lote del control; Excel.
- Aviso arriba de todas las pantallas y contador en el menú cuando hay carne
  vencida o que vence en 10 días o menos.
- Cómo se calcula: se asume que se vende primero lo que vence primero; la
  existencia actual de cada producto se reparte entre sus lotes más nuevos.
  Así ventas, ajustes, notas crédito y traslados no necesitan escoger lote.
- Al anular una compra sus lotes salen del control.
- Por qué: pedido del administrador, saber cuándo se vence la carne y que el
  sistema avise 10 días antes.
- Migración: `021_lotes_vencimiento.sql` (tabla `lote_inventario`, columnas
  `fecha_empaque` y `fecha_vencimiento` en `compra_item`).

## 2026.12.29.2 — Costo de los platos con el precio de venta de Agrocarnes

- El costo de la carne de los platos de corte sale del precio de venta del
  corte en el software de Agrocarnes × el gramaje, con el corte que tenga
  existencia (punta de anca estancia o económica; pechuga amarilla o PECHUGA).
  Chuzos, punta de anca de cerdo y picadas siguen con costo fijo.
- El editor del menú muestra de qué corte sale el costo.
- Script para poner el costo vigente en los pedidos guardados.
- Por qué: el administrador pidió costear con el precio de venta de la carnicería.
- Migración 025: columna `costo_regla` en `pedidos_menu`.

## 2026.12.29.1 — Ajustes de la app de pedidos y liquidación diaria

- Menú con botones − y + en cada plato, gramaje, texto de Parrilla (ensalada y
  una opción de papa), Chorizo x 1 y x 2, Té limón, Kola y Agua saborizada de
  limón.
- Observaciones con hora de servir o recoger, visibles antes de enviar.
- Se quita el envío del comprobante por WhatsApp.
- Caja → Platos disponibles para chef y administrador.
- Caja → Liquidación del día (administrador): ventas, costo de la carne y
  utilidad por plato.
- Por qué: pedido del administrador.
- Migración 022: columnas `costo` y `gramaje` en `pedidos_menu` y ajustes del
  menú por nombre. Los costos se cargan en el servidor, no en el repositorio.

## 2026.12.21.1 — Cocina puede desactivar platos

- En Cocina, lista de platos con botón Desactivar / Activar, disponible para
  cualquier usuario del personal (también operador, la cuenta del chef).
- El plato desactivado deja de salir en el menú del cliente; el celular
  refresca el menú cada minuto y lo quita del carrito.
- Por qué: pedido del administrador, para sacar del menú lo que se acaba.
- Sin migraciones (la columna `activo` ya existía).

## 2026.12.18.5 — Aviso por correo de cada pedido nuevo

- Cada pedido nuevo manda un correo a `AVISO_PEDIDOS_PARA` con el cliente,
  el código, los platos, los comentarios, el total y el estado del pago.
- Por qué: pedido del administrador, para enterarse de cada pedido.
- Sin migraciones. Nueva variable en `.env`: `AVISO_PEDIDOS_PARA`.

## 2026.12.18.4 — Nombre del cliente obligatorio y visible en Cocina

- Al pedir, el cliente escribe su nombre (obligatorio); sin nombre el botón
  Ir a pagar no avanza y la API responde 400.
- En Cocina, el nombre sale en letra grande al lado del turno para que el
  chef llame al cliente por su nombre.
- Por qué: pedido del administrador.
- Sin migraciones (la columna `nombre` ya existía).

## 2026.12.18.3 — Cocina: lista "Próximos a entregar"

- La vista de Cocina pasa de tarjetas con estados (Empezar, Listo) a una sola
  lista de arriba hacia abajo por turno, con el siguiente a entregar arriba y
  un botón **Entregado** al lado de cada pedido que lo saca de la lista.
- Por qué: pedido del administrador; el chef necesita ver de un vistazo cuál
  despachar primero.
- Sin cambios en la API ni migraciones (pagado → entregado ya estaba
  permitido).

## 2026.12.18.2 — Reporte diario de ventas del restaurante por correo

- A las 6 pm (hora de Bogotá) el servidor manda por correo el resumen de
  ventas del día de la app de pedidos y el detalle por turno.
- Por qué: que la administración y el chef reciban el cierre del día sin
  entrar al sistema.
- Configuración nueva en `.env`: `REPORTE_PEDIDOS_PARA`,
  `REPORTE_PEDIDOS_HORA`, `SMTP_*`. Sin migraciones; usa `pedidos_config`.
- Ruta nueva solo admin: `POST /pedidos/api/staff/reporte` para mandarlo ya.

## 2026.12.18.1 — Pedidos del restaurante desde el celular (menú por QR)

- Nuevo módulo `/pedidos`: el cliente escanea un QR, ve el menú en su
  celular, pide con **comentarios por plato y por pedido** (término,
  acompañante, "sin sal"), paga por transferencia/Bre-B subiendo el
  pantallazo o en efectivo, y ve su turno en el mismo celular.
- **Caja** (`/pedidos/#caja`, con usuario de Agrocarnes): confirma o rechaza
  pagos viendo el comprobante; el turno se asigna en el servidor, consecutivo
  por día y sin repetirse. Admin edita menú, precios y datos de pago.
- **Cocina** (`/pedidos/#cocina`): comandas en orden de turno con comentarios
  resaltados, estados En preparación → Listo → Entregado y aviso de sonido.
- Por qué: evitar la fila en el punto de venta; cada cliente pide desde su
  celular.
- Servidor: `trust proxy` en loopback (IP real del cliente para el límite de
  pedidos) y `/pedidos` lee su propio cuerpo JSON (comprobante en base64).
- Migración: `020_pedidos_restaurante.sql`.
- Documentación: `docs/08-pedidos-restaurante.md`, `docs/06-seguridad.md`.

---

## 2026.11.23.1 — Ajuste de inventario (cuadre / toma física)

- Nuevo módulo **Ajuste inv.** (solo administrador): se escoge la bodega, se
  cargan sus productos y se escribe la cantidad **contada**. El sistema calcula
  la diferencia contra la existencia del momento y deja la existencia en lo
  contado. Consecutivo AJ-0001, AJ-0002… sin huecos.
- Faltantes salen al costo promedio y se contabilizan según el motivo de la
  línea: merma → 61359502 (costo de ventas), pérdida (daño, vencido, hurto) →
  53959502, consumo interno u obsequio → 51959501, diferencia de conteo →
  53959503; contra 1435. Sobrantes entran al costo promedio (o al último costo
  conocido, o al que se escriba si el producto no tiene costo): Dr 1435 Cr
  42509501.
- Kardex: movimientos "Ajuste: sobrante" / "Ajuste: faltante". Detalle del
  ajuste con Excel. Anulación con doble confirmación (reversa inventario y
  asiento). Incluido en "Reconstruir contabilidad".
- Migración: `019_ajustes_inventario.sql`.

---

## 2026.11.05.2 — Notas crédito: número y CUDE correctos

- Se creó en Factus el rango de notas crédito NC (id 3399, documento 22).
- La primera nota aceptada (NC1, PORTO MADERO) quedó guardada con el número y
  el CUFE de la factura referenciada (AFE69): la respuesta de Factus trae la
  nota en `data.*` (`number`, `cude`) y la factura en `data.bill`, y se leía
  `data.bill` primero. Por eso el PDF daba 404. Ahora se toma `data.number` y
  `data.cude`. Script `scripts/reparar-nota-factus.js` para corregir la NC1.

---

## 2026.11.05.1 — Notas crédito con Factus: rango, vencimiento y PDF

- Todas las notas crédito enviadas a Factus estaban rechazadas (NC-AGC-000003,
  -000004 y -000005): faltaban `numbering_range_id` y, en facturas a crédito,
  `payment_details.due_date`.
- La cuenta de Factus solo tiene rangos de facturas (AFE id 2928 Agrocarnes, RFE
  id 2929 Restaurante); no hay rango de notas crédito. Ahora, si la empresa no
  tiene `numbering_range_id_nota_credito`, se toma el rango activo de "Nota
  Crédito" de Factus y se guarda; si no existe, el mensaje lo dice claro.
- `due_date` = vencimiento de la factura original (o la fecha de la nota).
- La respuesta de Factus se lee en `data.credit_note`, `data.bill` o `data`.
- Descarga del PDF de la nota (`GET v2/credit-notes/:number/download-pdf`) y
  detalle de la nota en la pantalla con el mensaje de la DIAN y reintento.
- Probado simulando Factus (con y sin rango de notas). Sin migraciones.

---

## 2026.10.28.4 — Factus: centavo de diferencia en el total del pago

- AGC-000069 fue rechazada con "La suma de todos los detalles de pago no es
  igual al total de la factura. Esperado: 50,590.50 - Enviado: 50,590.49". En el
  envío con cantidades a 2 decimales, 1,70 × 17.847,35 da 30340.494999… en
  JavaScript y se redondeaba a 30.340,49, mientras Factus calcula 30.340,50.
- El redondeo a centavos ahora elimina el ruido de coma flotante; verificado
  contra cálculo decimal exacto en 2.145 combinaciones de cantidad y precio.
- Si el reenvío con 2 decimales también falla, el mensaje guarda además el error
  del primer intento (3 decimales) para saber por qué se usó el respaldo.
- Corrección (mismo día): el cambio dejó el manejo de error en el lugar
  equivocado y al reintentar salía "e is not defined" (AGC-000069). Corregido y
  probado simulando Factus: envío normal, respaldo con 2 decimales y fallo total.
- Sin migraciones.

---

## 2026.10.28.3 — Factus: reintento de documentos rechazados

- Al reintentar una factura o nota crédito que ya había fallado, Factus
  respondía con el documento que tenía guardado con el mismo reference_code (con
  los datos viejos), así que corregir el cliente no servía: AGC-000075 seguía
  saliendo con FAK21 después de corregir el NIT.
- Ahora, antes de reenviar un documento rechazado o con error, se borra en
  Factus la versión no validada (`DELETE v2/bills/destroy/reference/…` y
  `DELETE v2/credit-notes/reference/…`) y se crea de nuevo con los datos
  actuales. Si Factus responde 409 (documento pendiente), también se borra y se
  reintenta una vez. Un documento ya validado por la DIAN no se puede borrar y
  se conserva.
- Sin migraciones.

---

## 2026.10.28.2 — Edición de terceros y validación del NIT

- Nueva pantalla **Terceros** (clientes y proveedores): búsqueda por nombre o
  documento y edición de todos los datos con el mismo formulario de creación.
  Muestra el NIT con su DV y marca "Revisar" los documentos inválidos.
- Validación del documento al crear y al editar: el NIT va **sin dígito de
  verificación** (se rechaza "900123456-7" y el NIT de empresa con el DV pegado
  al final), solo números y entre 6 y 10 dígitos; cédulas y similares, entre 5 y
  12 dígitos. El formulario muestra el DV calculado mientras se escribe.
- Al editar no se permite poner un documento que ya tiene otro tercero.
- Origen: el cliente PORTO MADERO SAS quedó con NIT "1" y la DIAN rechazó la
  factura AGC-000075 (FAK21: ID de adquiriente no informado).
- Sin migraciones.

---

## 2026.10.28.1 — Factus: razón social de clientes persona jurídica

- Facturas y notas crédito a clientes con NIT (persona jurídica) eran
  rechazadas por Factus con "El campo razón social debe ser una cadena de
  caracteres" (ej. AGC-000075 a PORTO MADERO SAS): el nombre se enviaba en
  `names` y no en `company`. Ahora persona jurídica → `company` (razón social o
  nombre) y persona natural → `names`.
- El NIT se envía sin guion y con su dígito de verificación (`dv`) calculado.
- Sin migraciones.

---

## 2026.10.27.1 — Vendedores y comisiones

- Nuevo maestro de **vendedores** (nombre, cédula, teléfono, empresa o todas,
  % de comisión). Se crea desde Configuración → Vendedores o con "+ Nuevo" en
  Ventas (solo administrador). No se borra: se desactiva y conserva su histórico.
- **Ventas**: campo Vendedor en la factura (opcional; se recuerda el último
  usado en cada punto de venta). Se ve en la lista, en el detalle y en el Excel
  de venta diaria. El administrador puede cambiar el vendedor de una factura ya
  hecha; no afecta la DIAN ni la contabilidad.
- **Informes → Ventas por vendedor** (solo administrador): facturas, total, base
  sin IVA/INC, notas crédito del periodo, base neta, recaudado, por cobrar y
  comisión (base neta × % del vendedor). Excluye anuladas y ventas internas.
  Filtro por vendedor (o "Sin vendedor"), detalle de facturas y Excel.
- API: `GET/POST /vendedores`, `PATCH /vendedores/:id`,
  `PATCH /ventas/:id/vendedor`, `GET /informes/ventas-vendedor`.
- Migración: `018_vendedores.sql`.


## 2026.10.14.3 — Formulación y producción (hamburguesa, chorizos)

- Fórmulas por tanda: "para 10 kg de producto uso estos insumos", con notas,
  resumen de kg de insumos, rendimiento y cantidad por unidad. Se puede borrar
  una fórmula.
- Producir: el sistema propone los insumos según la fórmula, muestra la
  existencia y el costo de cada uno en la bodega, y deja ajustar la cantidad
  real usada. Al registrar descarga del inventario los insumos y carga el
  producto terminado al costo de lo consumido. Lleva fecha, lote y notas.
- Si falta inventario, el mensaje dice qué insumo, cuánto se necesita y cuánto
  hay. Detalle de cada producción con fórmula vs. real.
- Factus: fecha de vencimiento AAAA-MM-DD en facturas a crédito; cantidades
  con 3 decimales y total del pago igual al que calcula Factus.
- Migración: `017_formulas_por_tanda.sql`.


## 2026.10.14.2 — Conciliación bancaria

- Nuevo módulo **Bancos → Conciliación bancaria** (solo administrador): se carga
  el extracto del banco (CSV de Bancolombia, el ZIP de la sucursal virtual o un
  CSV genérico con Fecha/Descripción/Valor). Los movimientos repetidos al cargar
  extractos que se cruzan no se duplican.
- Automático: el 4x1000 (51159501), comisiones y servicios bancarios (53051501),
  IVA de comisiones (24080201), intereses de ahorros (42100501), intereses
  pagados (53052001) y retenciones del banco (13551501) se contabilizan solos,
  con el banco o la DIAN como tercero.
- Cada movimiento se cruza con los documentos ya contabilizados contra la cuenta
  del banco (recibos de caja, ventas de contado, egresos, nómina…) por valor y
  fecha (±5 días). Lo pendiente se resuelve en pantalla: cruzar con un
  documento, cobrar una factura (crea el recibo), pagar una compra (crea el
  egreso) o contabilizar contra una contrapartida (caja, ingreso por
  identificar, anticipo, préstamo, aporte…), uno a uno o por lotes.
- Informe: saldo en libros + pendientes del banco − pendientes de los libros =
  saldo que debe mostrar el extracto (y diferencia si se da el saldo final).
  Exporta a Excel. La reconstrucción de la contabilidad conserva lo
  contabilizado desde el extracto.
- Migración: `016_conciliacion_bancaria.sql`.


## 2026.10.14.1 — Nómina quincenal y facturas sin impuesto en Factus

- **Nómina quincenal**: los trabajadores se pagan por quincenas por defecto
  (los existentes pasan a quincenal). Cada quincena se liquida, paga y
  contabiliza por separado; ante la DIAN se reporta **un solo documento por
  trabajador y por mes** (Res. 000013 de 2021, art. 3) que suma las dos
  quincenas y se envía al liquidar la segunda. Si se anula una quincena ya
  reportada, se emite la nota de ajuste de eliminación del documento mensual
  y la otra quincena queda pendiente de reenviar.
- **Factus facturas y notas crédito**: los productos sin impuesto (carne
  fresca, exenta) se envían con IVA 0 %; Factus rechazaba la factura porque
  exige `items.taxes`.
- Usuarios y rol "Punto de venta" (entrega del 2026-10-09).
- Migración: `015_nomina_quincenal.sql`.


## 2026.10.09.1 — PUC a 8 dígitos, balance de prueba, libro auxiliar e inventario

- Plan de cuentas con auxiliares de 8 dígitos (clase · grupo · cuenta ·
  subcuenta · auxiliar, `src/contabilidad/puc.js`). Todos los asientos se
  registran en auxiliares; la retención en la fuente por pagar se separa por
  concepto (compras, servicios, honorarios, arrendamientos…). Migración
  `014_puc_auxiliares.sql`: documento soporte en cada asiento, NIT en cada
  línea (consumidor final, trabajadores, la propia empresa) y caja general en
  11050501. "Reconstruir contabilidad" pasa todo lo anterior al nuevo plan.
- Informes → **Balance de prueba** (saldo inicial, débitos, créditos y saldo
  final por clase, grupo, cuenta, subcuenta y auxiliar, con "Fin División") y
  **Libro auxiliar** clasificado por cuenta y NIT (fecha, documento, detalle,
  concepto, centro de costo, debe, haber, saldo y total por NIT), con filtros
  de cuenta y NIT, Excel e impresión.
- Inventario: al anular una compra, la mercancía sale al costo con que entró
  (antes salía al costo promedio y dejaba mal valorado lo que quedaba).
  `scripts/recalcular-inventario.js` corrige las existencias reproduciendo los
  movimientos.

## 2026.10.06.3 — Nómina electrónica con Factus

- Backend (migración `013_nomina.sql`): trabajadores (`empleado`), nóminas por
  periodo mensual o quincenal (`nomina`) con novedades, liquidación, estado
  DIAN, CUNE y nota de ajuste; `empresa.nomina_config` con la cuenta de Factus
  de nómina; cuentas PUC de nómina (5105xx, 2370xx, 238030, 236505, 2505).
- Motor de liquidación con la ley 2026: SMMLV, auxilio de transporte, horas
  extra y recargos (jornada 42 h y dominical 90% desde julio), vacaciones,
  licencias, incapacidades, prima, cesantías e intereses, salud, pensión, FSP,
  retención procedimiento 1 y aportes del empleador.
- Envío a la DIAN por Factus (`v2/payrolls`), PDF, anulación con nota de ajuste
  de eliminación (`v2/adjustment-payrolls`), asiento contable automático y
  retención por salarios en el informe de retenciones.
- `scripts/habilitacion-nomina.js`: set de 20 pruebas de habilitación para el
  sandbox de Factus (sin escribir en la base de datos).
- Habilitación en el sandbox de Factus (6-oct-2026): las 20 nóminas del set
  fueron aceptadas por la DIAN (NEF1 a NEF20, cuenta de Agropollo). Ajustes que
  salieron de las pruebas: `pay_period_half` va como entero (1/2) y, si Factus
  responde 500 o 409, se reenvía con la misma referencia para que termine de
  validar la nómina pendiente.
- Frontend: módulo Nómina (liquidar con vista previa en vivo, listado con
  estado DIAN, PDF, anular, Excel), registro de trabajadores y cuenta DIAN.

## 2026.10.06.2 — Anulación de documentos con doble confirmación

- Backend (migración `012_anulaciones.sql`): compras, gastos, recibos de caja,
  comprobantes de egreso, traslados y órdenes de producción tienen `estado`
  (vigente/anulado), fecha, usuario y motivo de anulación; tabla `anulacion`
  como bitácora de todo lo anulado. Los documentos nunca se borran.
- `POST /:id/anular` (solo administradores, motivo obligatorio) en compras,
  gastos, ventas, traslados, producción y cartera (recibos y pagos). Al anular
  se reversa el inventario con movimientos `anulacion_entrada`/`anulacion_salida`,
  se elimina el asiento contable, se devuelven saldos de cartera y se dan de
  baja los activos fijos con sus depreciaciones.
- Reglas de seguridad: no se anula una compra cuyo inventario ya se vendió o
  trasladó; si un egreso o recibo cubre varios documentos hay que anularlo
  primero; el egreso o recibo exclusivo de un documento de contado se anula en
  cascada. Una factura ya enviada a la DIAN se anula con nota crédito.
- Frontend: botón **Anular** al lado de cada documento (Ventas, Compras,
  Gastos, Traslados, Producción, recibos de caja y comprobantes de egreso en
  Cartera) con doble confirmación: 1) consecuencias + motivo, 2) escribir
  ANULAR. Los anulados quedan en gris con la marca "Anulado" y el motivo.
  Nuevo listado de recibos de caja en Cartera → Por cobrar.

## 2026.10.06.1 — Cajas y cuentas bancarias, comprobante de egreso

- Backend (migración `011_cuentas_pago_egresos.sql`): `cuenta_pago` (cajas,
  cuentas bancarias y tarjetas de crédito por empresa), cada una con su
  subcuenta contable (110505 caja, 111005NN bancos, 210510NN tarjetas), así el
  balance muestra el saldo por banco. Cada empresa arranca con su "Caja general".
- Egresos: compras y gastos de contado y pagos de Cartera generan un
  **comprobante de egreso** numerado con medio de pago (efectivo,
  transferencia, PSE, consignación, cheque, tarjeta débito/crédito), cuenta de
  la que sale el dinero y referencia (N.° de transacción, cheque o
  aprobación). El sistema valida que el medio corresponda a la cuenta
  (efectivo → caja, cheque → banco…). `GET /cartera/pagos/:id/comprobante`.
- Recibos de caja y ventas de contado registran a qué caja o banco entra el dinero.
- Frontend: selector de medio y cuenta en Compras, Gastos, Ventas y Cartera;
  comprobante de egreso imprimible (valor en letras, documentos pagados con
  retenciones, imputación contable y firmas); listado de egresos en Cartera →
  Por pagar; Configuración → Cajas y cuentas bancarias.

## 2026.10.02.2 — Contabilidad automática (PUC), módulo de Gastos e Informes

- **Contabilidad automática** (migración `010_contabilidad.sql`,
  `src/contabilidad/`): plan de cuentas PUC, asientos generados desde cada
  documento (venta, nota crédito, compra, gasto, recibo, pago, traslado entre
  centros de costo, depreciación mensual). Se pueden reconstruir completos
  (`POST /informes/reconstruir`); los asientos manuales (aportes de capital)
  se conservan. Verificado: activo = pasivo + patrimonio por empresa y
  consolidado.
- **Gastos** (`/gastos`): separados de las compras de inventario; por
  categoría (nómina, honorarios, arriendo, servicios, publicidad, financieros…)
  con su cuenta 51/52/53, y **activos fijos** (cuentas 15xx) con depreciación
  en línea recta según la vida útil fiscal (construcciones 45 años, maquinaria
  y muebles 10, vehículos 10, cómputo 5). Entran a cuentas por pagar y a los
  pagos a proveedores.
- **IVA y retenciones**: compras y gastos con IVA por línea y retenciones
  automáticas por concepto (tabla del Decreto 572 de 2025, vigente desde el
  1/07/2026, UVT 2026 = $52.374), corregibles a mano; no se retiene a
  autorretenedores ni al régimen simple. Los recibos de caja registran las
  retenciones que nos practican los clientes (anticipo de impuestos).
- **Informes** (`/informes`): venta diaria, estado de resultados (utilidad
  bruta, EBITDA, utilidad operacional, utilidad antes de impuestos), balance
  general, IVA e INC a pagar, retenciones a pagar (formulario 350) frente a las
  que nos practicaron, libro diario exportable a Excel; por empresa o
  consolidado. Aportes de capital desde la misma pantalla.

## 2026.10.02.1 — Terceros con los campos de la plantilla contable

- Backend (migración `008_terceros_completos.sql`): el tercero ahora tiene
  los 28 campos de la plantilla de importación de terceros
  (Template-7580.xlsx): tipo de persona, nombres y apellidos o razón social,
  nombre comercial, dirección, ciudad DANE, teléfono, correo, autorretenedor,
  regímenes de renta/IVA/ICA, límites de retención, tarifa de rete IVA,
  cuenta bancaria, id exterior, estado y código de país. `POST /terceros`
  valida con las reglas de la plantilla (natural: primer nombre y apellido;
  jurídica: razón social; dirección ≥ 8 caracteres; ciudad de 5 dígitos;
  teléfono; regímenes según el tipo de persona; documento sin DV y sin
  repetir). Nuevo `PUT /terceros/:id`.
- Factus: el adquiriente usa el tipo de persona, nombre comercial y régimen
  de IVA del tercero; más tipos de documento (RC, TE, DE, exógena).
- Frontend: formulario único de tercero en **Ventas** (clientes) y
  **Compras** (proveedores), con la sección tributaria y bancaria plegable,
  y botón para descargar todos los terceros en el formato de la plantilla.

## 2026.09.30.2 — Venta interna entre centros de costo de la misma razón social

- Backend (migración `007_venta_interna.sql`): `factura_venta.venta_interna`.
  Una venta marcada como interna (ej. Carnicería → Restaurante, ambos de
  Unión Avícola Agropollo) descuenta inventario y genera cartera como cualquier
  venta, pero queda en `estado_dian = 'no_aplica'` y nunca se envía a la DIAN
  (una empresa no puede facturarse electrónicamente a su propio NIT).
- Frontend: casilla "Venta interna" en **Ventas**.

## 2026.09.30.1 — Menú del restaurante, INC y ajustes para facturar en producción con Factus

- Backend (migración `006_precio_venta_y_restaurante.sql`): `producto.precio_venta`
  (precio sugerido, con impuesto), `producto.maneja_inventario` (los platos del
  menú y servicios se facturan sin existencias ni movimiento de kardex) y
  `producto.tipo_impuesto` (`IVA` | `INC`, impuesto nacional al consumo, que se
  envía a Factus con el código de tributo 04).
- Backend: ventas sin cliente se facturan al consumidor final estándar de la
  DIAN (222222222222) aunque la empresa no tenga `cliente_default`; el medio
  de pago de contado se toma del recibo de caja (efectivo = 10, transferencia
  = 47, tarjeta = 48) en lugar del 42 (consignación) fijo.
- Corrección: una factura emitida por Factus (con CUFE o enviada) no se podía
  reconocer como electrónica — se podía anular localmente y sus notas crédito
  quedaban en `no_aplica` sin enviarse. Ahora ambas reglas cubren Arco y Factus.
- Frontend: en **Inventario**, precio de venta, tipo de impuesto y la marca de
  inventario por producto; en **Ventas**, los platos del menú aparecen en el
  punto de venta de su empresa aunque no tengan existencias y el precio se
  prellena con el precio de venta.

## 2026.09.28.8 — Factus como nuevo proveedor de facturación electrónica

- Backend: se agrega **Factus** (`developers.factus.com.co`) en paralelo a
  Arco, sin quitarlo: cada empresa elige su proveedor activo
  (`empresa.proveedor_dian`, `arco` | `factus`). `src/dian/factus.js`
  (cliente OAuth2), `src/dian/facturas-factus.js` y `src/dian/notas-factus.js`
  (envío de facturas y notas crédito). `src/dian/cliente.js` y `notas.js`
  ahora despachan a Arco o a Factus según la empresa; el job de reintentos
  cubre ambos proveedores.
- Backend: `GET/PUT/DELETE /empresas/:id/factus` (configuración) y
  `POST /empresas/:id/factus/probar` (prueba credenciales y lista los rangos
  de numeración disponibles); `PUT /empresas/:id/proveedor-dian` para elegir
  el proveedor activo.
- Frontend: pantalla **Configuración** ahora tiene un selector de proveedor
  por empresa y el formulario de cuenta de Factus (credenciales, entorno
  sandbox/producción, rangos de numeración, botón "Probar conexión"); en
  **Inventario**, columna editable para el código de unidad de medida de
  Factus por producto (opcional; si está vacío se infiere de la unidad).
- Migración `005_factus.sql`: `empresa.factus_config`, `empresa.proveedor_dian`,
  `producto.factus_unidad_medida_code`, `producto.factus_estandar_code`.
- Probado contra el **sandbox real de Factus** con las credenciales de
  prueba que dio Factus: login OAuth2, `GET /v2/numbering-ranges`, creación
  de una factura con CUFE real devuelto de inmediato, y una nota crédito de
  anulación referenciándola correctamente. También se verificó localmente
  (sin red, con las respuestas reales capturadas) que el payload armado por
  `cliente.js`/`notas.js` es correcto y que el estado queda bien guardado en
  la base de datos. Detalle y pendientes antes de facturar de verdad con
  Factus en docs/05.

## 2026.09.28.7 — Pantallas de cartera y notas crédito; informes a Excel

- Frontend: pantalla **Cartera** (por cobrar / por pagar) con resumen,
  antigüedad de saldos por cliente/proveedor, detalle de documentos y
  registro de recibos de caja y pagos a proveedores (aplicables a una o
  varias facturas/compras a la vez).
- Frontend: pantalla **Notas crédito**, accesible también desde el detalle
  de una factura en Ventas ("Nota crédito / Anular"): selecciona la
  factura, marca los productos y cantidades a devolver con su razón, o
  anula la factura completa con un solo botón.
- Frontend: Ventas y Compras ahora piden la forma de pago (contado/crédito)
  al registrar el documento, con medio de pago o plazo según corresponda;
  antes siempre se enviaban como "contado" sin que la pantalla lo pidiera.
- Frontend: **informe de venta diaria** (Ventas) y **detalle de cartera**
  (Cartera) descargables a Excel (.xlsx), con fecha de factura, fecha de
  vencimiento, forma y medio de pago. Se generan en el navegador con la
  librería `xlsx` (SheetJS) empaquetada localmente en `js/vendor/` — no se
  carga desde un CDN externo, para no depender de la red de cada cliente.
- Backend: `GET /ventas/reporte-diario` (ventas del día con forma y medio de
  pago) y `GET /cartera/clientes/documentos` / `GET /cartera/proveedores/documentos`
  (todos los documentos con saldo, con fecha de factura y vencimiento) para
  alimentar esos informes. `GET /ventas/:id` ahora también devuelve
  `producto_id` en cada ítem (lo necesita la pantalla de notas crédito).
- Corrección: un `[hidden]` en un `<label>` no ocultaba nada porque la regla
  propia `label { display: flex }` le ganaba a `[hidden]` del navegador (el
  origen "author" siempre gana sobre el "user-agent", sin importar
  especificidad) — afectaba a los campos que se muestran u ocultan según la
  forma de pago elegida. Se agregó `[hidden] { display: none !important; }`
  una sola vez en `styles.css`.
- Pruebas: flujo de punta a punta con un navegador real (Playwright, sin
  interfaz) contra la API local — venta de contado y a crédito, alternar
  forma de pago, descarga y verificación del contenido de los dos informes
  Excel, recibo y pago parciales con la validación de saldo, anulación de
  factura por nota crédito, y las notas crédito quedando en `no_aplica`
  cuando la factura no es electrónica.

## 2026.09.28.6 — Cartera propia y notas crédito

- Backend: cartera de cuentas por cobrar y por pagar propia del sistema (no
  depende de Arco ni del reporte del contador): recibos de caja (cobro de
  una o varias facturas de un cliente) y pagos a proveedores (una o varias
  compras), con antigüedad de saldos (por vencer, 1-30, 31-60, 61-90, más de
  90 días) y resumen por empresa (`src/routes/cartera.js`).
- Backend: notas crédito sobre facturas de venta — devolución parcial,
  anulación (reingresa todo el inventario y anula la factura), rebaja o
  descuento, ajuste de precio, descuento pronto pago y por volumen; valida
  que no se devuelva más de lo facturado descontando notas anteriores
  (`src/routes/notas-credito.js`). Envío a Arco en segundo plano cuando la
  factura original fue emitida electrónicamente (`src/dian/notas.js`, mismo
  patrón de reintentos que las facturas); si no lo fue, el efecto es solo
  local (`estado_dian = 'no_aplica'`).
- Ventas y compras ahora admiten `forma_pago` contado/crédito con plazo o
  fecha de vencimiento; de contado se cobra/paga automáticamente al
  registrar el documento.
- Corrección: el envío de `anulacion: true` sin `razon` explícita en
  `POST /notas-credito` fallaba la validación antes de inferir `razon = 2`
  (se movió la inferencia antes de validar).
- Migración `004_cartera_y_notas_credito.sql`: `factura_venta.forma_pago`,
  `fecha_vencimiento`, `saldo`, `estado`, `anulada_en`, `anulada_por`,
  `motivo_anulacion`, `creado_por`; `compra.forma_pago`, `fecha_vencimiento`,
  `saldo`, `creado_por`; tablas `recibo_caja`, `recibo_caja_aplicacion`,
  `pago_proveedor`, `pago_proveedor_aplicacion`, `nota_credito`,
  `nota_credito_item`; `empresa.ultimo_recibo`, `ultimo_pago`,
  `ultimo_nota_credito`; nuevos tipos de movimiento de inventario
  `devolucion_venta` y `anulacion_venta`.
- Pruebas: flujo completo probado de punta a punta contra una base de datos
  local (compra a crédito → pago parcial → saldo correcto; venta a crédito →
  recibo parcial → saldo correcto; nota crédito con devolución parcial →
  reingreso de inventario al costo original y reducción del saldo; nota
  crédito de anulación total → saldo en cero, factura anulada, inventario
  reingresado; rechazo de recibos/pagos que superan el saldo disponible).
  Pendiente: validar los campos de NotaCredito/Insert contra Arco antes de
  la primera nota crédito real (ver README y docs/05).
- docs/03, docs/04 y docs/05 actualizados con el modelo de datos, el proceso
  de cartera y notas crédito, y el detalle de la integración con Arco.

## 2026.09.28.5 — Documentación para auditoría y respaldos

- Se crea la carpeta `docs/` con la documentación técnica y funcional
  completa (descripción general, arquitectura, modelo de datos, procesos,
  facturación electrónica, seguridad, operación) y esta bitácora.
- Se agrega `scripts/generar-pdf.sh` para producir el PDF de la documentación.
- Se agrega el **respaldo diario automático** de la base de datos
  (`scripts/respaldo-bd.sh`, cron 02:30, 30 días de retención) y su
  instalación en `setup-servidor.sh`.
- Regla adoptada: todo cambio funcional actualiza `docs/` y esta bitácora en
  el mismo commit.
- Sin migraciones.

## 2026.09.28.4 — Corrección: conservar HTTPS en despliegues

- `setup-servidor.sh` ya no sobrescribe la configuración de nginx cuando
  Certbot la ha modificado, y reinstala el certificado si existe pero nginx
  no lo usa. Motivo: un despliegue había dejado el sitio sin HTTPS.
- Sin migraciones.

## 2026.09.28.3 — Facturación electrónica vía Arco ERP

- Backend: cliente de la API de Arco (`src/dian/arco.js`), envío de facturas
  (`Factura/Insert`), consulta de número oficial y CUFE (`Factura/Get`),
  búsqueda/alta automática de clientes en Arco, job de reintentos cada 2
  minutos, endpoints de configuración y prueba de conexión por empresa,
  reenvío manual y actualización de estado por factura.
- Frontend: pantalla **Configuración** (solo admin), código Arco y % de
  impuesto en productos (creación y edición en línea), estados DIAN, CUFE,
  mensaje y botones de reintento en Ventas; dirección y ciudad en clientes.
- Motivo: emitir factura electrónica a la DIAN a través del proveedor
  tecnológico Arco, con el que cada empresa tiene su resolución.
- Migración `003_arco.sql`: `empresa.arco_config`; `producto.arco_producto_id`,
  `producto.impuesto_pct`; `tercero.arco_tercero_id`, `arco_cliente_id`,
  `ciudad_id`, `direccion`; `factura_venta.arco_factura_id`, `dian_mensaje`,
  `dian_intentos`, `dian_ultimo_intento`, `dian_fecha`.
- Estado: probado contra un simulador de la API de Arco; pendiente la
  primera factura real cuando se configuren las credenciales de Arco de
  Agrocarnes y del Restaurante.

## 2026.09.28.2 — Módulos operativos completos

- Backend: rutas de bodegas, terceros (clientes/proveedores) y recetas;
  listados con detalle de compras, traslados, producción y ventas;
  consecutivo interno de factura por empresa (AGC-, RST-, DMS-); costo
  unitario guardado en cada orden de producción; CORS tolerante.
- Frontend: módulos **Inventario** (existencias por bodega, kardex, alta de
  productos), **Compras** (líneas múltiples, alta de proveedor),
  **Traslados** (según existencia de origen), **Formulación** (fórmulas y
  producción con vista previa de consumo) y **Ventas** (líneas, cliente
  opcional, detalle de factura).
- `setup-servidor.sh` sincroniza con `origin/main` en lugar de `git pull`
  (evitaba actualizar por un `package-lock.json` local).
- Migración `002_bodegas_y_consecutivos.sql`: bodega "Principal" por
  empresa; `orden_produccion.costo_unitario`; índice único en `receta`;
  `empresa.prefijo_factura`, `ultimo_consecutivo`.
- Pruebas: flujo completo compra → fórmula → producción → traslado → venta
  verificado en navegador y por API; rechazo de ventas sin existencia.

## 2026.09.28.1 — Puesta en producción del sistema base

- Repositorios creados en la organización Ecocargapp: `Backend-Agrocarnes`
  y `Frontend-Agrocarnes`.
- Backend: API Express + PostgreSQL con modelo multiempresa, inventario con
  costo promedio ponderado (`registrarMovimiento`), compras, traslados,
  producción por receta, ventas y punto de integración DIAN; autenticación
  JWT; migraciones con registro (`schema_migrations`).
- Frontend: inicio de sesión y esqueleto de navegación.
- Infraestructura: instalación en el servidor EC2 existente, separada de
  AgroSoft (base de datos `agrocarnes`, proceso pm2 `agrocarnes-api` en el
  puerto 4001, nginx propio); dominios `agrocarnes.agrofranpabel.com` y
  `api-agrocarnes.agrofranpabel.com`; certificado HTTPS Let's Encrypt.
- Script de instalación/actualización idempotente `setup-servidor.sh`.
- Correcciones del mismo día: `ecosystem.config` renombrado a `.cjs` (el
  proyecto es ESM); `crear_admin.js` actualiza la clave si el usuario existe.
- Migración `001_init.sql`: modelo completo (empresa, usuario, tercero,
  producto, bodega, existencia, movimiento_inventario, traslado, receta,
  orden_produccion, compra, compra_item, factura_venta, factura_venta_item)
  y las tres empresas iniciales.

## 2026.09.27 — Diseño

- Documento de diseño del sistema (alcance, flujo entre empresas, módulos,
  modelo de datos, arquitectura, alternativas de facturación electrónica,
  plan por fases). Decisión: infraestructura propia separada de AgroSoft;
  facturación electrónica a través de un proveedor tecnológico en lugar de
  desarrollo propio ante la DIAN.

---

## Pendientes conocidos (no son cambios; se documentan para trazabilidad)

| Tema | Estado |
| --- | --- |
| Tratamiento tributario de los traslados Agrocarnes → Restaurante / D'Monsa (interno vs. venta intercompañía) | Por confirmar con el contador; el sistema soporta ambos |
| Campos exactos de `NotaCredito/Insert` y `NotaCredito/Get` de Arco | Implementado con la misma convención que `Factura/Insert`; por confirmar con Arco y probar contra el simulador antes de la primera nota crédito real |
| Bitácora de inicios de sesión y consultas | Por implementar |
| Administración de usuarios desde la aplicación | Por implementar |
| Copia de respaldos fuera del servidor (S3) | Por implementar |
| Cuenta de Arco del Restaurante y de D'Monsa | Por configurar |
| Carga inicial de productos y fórmulas desde las hojas de cálculo existentes | Por hacer |

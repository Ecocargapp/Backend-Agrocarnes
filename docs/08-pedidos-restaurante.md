# 08 · Pedidos del restaurante (menú por QR)

El cliente escanea el QR del restaurante, ve el menú en su celular, arma el
pedido y paga desde su banco. La caja confirma el pago y el sistema asigna el
turno; la cocina ve la comanda. No hay tablet ni fila en el punto de venta.

## Direcciones

| Dirección | Quién | Acceso |
| --- | --- | --- |
| `https://api-agrocarnes.agrofranpabel.com/pedidos/` | Cliente (dirección del QR) | Público |
| `…/pedidos/#caja` | Caja | Usuario de Agrocarnes (cualquier rol) |
| `…/pedidos/#cocina` | Cocina | Usuario de Agrocarnes (cualquier rol) |

En Caja, las pestañas **Menú y precios** y **Datos de pago** solo aparecen
para el rol admin, y la API también las exige con `requireRole('admin')`.

## Flujo

1. El cliente elige platos. Los de Parrilla, Picadas y Adiciones abren una
   ventana con acompañante y término (si el plato los pide) y **comentarios
   para la cocina**. El carrito tiene además un **comentario del pedido** y el
   **nombre del cliente**, obligatorio (mínimo 2 letras; la API responde 400
   sin él), para que el chef lo llame cuando esté listo.
2. Elige cómo paga: transferencia o Bre-B (ve los datos de la cuenta, sube el
   pantallazo del comprobante) o efectivo en caja. Al enviar recibe un código corto (ej. H852).
3. Caja ve el pedido en **Pagos por confirmar** con el comprobante, verifica
   en el banco y pulsa **Confirmar pago y dar turno** (o Rechazar).
4. El turno sale de `pedidos_turnos` en la misma transacción: consecutivo por
   día (hora de Colombia), nunca se repite aunque dos cajeros confirmen a la vez.
   Se guarda el usuario que confirmó (`confirmado_por`).
5. El celular del cliente muestra el turno y luego "listo" sin recargar
   (consulta cada 5 s con un token secreto que solo tiene ese celular).
6. Cocina ve una sola lista, **Próximos a entregar**, de arriba hacia abajo
   por turno: arriba, marcado SIGUIENTE, el que toca entregar. Al lado del
   turno va el nombre del cliente en letra grande. Solo aparecen
   pedidos con el pago confirmado en Caja, con término, acompañante y
   comentarios resaltados. El botón **Entregado** de cada pedido lo saca de la
   lista. Suena un aviso cuando llega uno nuevo.

## Reglas de integridad

- Precio y total se calculan en el servidor con `pedidos_menu`; lo que mande
  el celular sobre precios se ignora. Un plato inactivo no se puede pedir.
- Estados permitidos: pendiente → pagado | rechazado; pagado → preparando |
  listo | entregado; preparando → listo | entregado; listo → entregado. Un
  cambio fuera de orden se rechaza (409).
- Comprobantes: JPG, PNG o WEBP, máximo 900 KB (el celular reduce la foto a
  1280 px antes de enviarla). Se guardan en `pedidos_comprobantes` y solo se
  ven con sesión iniciada.
- Límite de 60 pedidos por IP cada 10 minutos.

## Tablas (migración 020)

`pedidos_menu`, `pedidos`, `pedidos_turnos`, `pedidos_comprobantes`,
`pedidos_config` (clave `pago`: titular, NIT, banco, tipo, número, llave
Bre-B, Nequi, WhatsApp y QR de pago). La migración carga el menú con los
precios de diciembre de 2026 solo si la tabla está vacía.

## Reporte diario de ventas por correo

Todos los días a la hora `REPORTE_PEDIDOS_HORA` (hora de Bogotá, 18:00 por
defecto) el servidor manda a los correos de `REPORTE_PEDIDOS_PARA` el
resumen del día: pedidos pagados, ventas, transferencia vs. efectivo, valor
promedio, platos vendidos y el detalle por turno con comentarios. También
dice cuántos pagos se rechazaron y cuántos quedaron sin confirmar.

- Código: `src/pedidos/reporte.js` (arma y programa el reporte) y
  `src/pedidos/smtp.js` (cliente SMTP sin dependencias nuevas).
- Queda anotado en `pedidos_config` (clave `reporte_enviado`) para no
  mandarlo dos veces; si el servidor estaba apagado a la hora, lo manda al
  arrancar ese mismo día. Si el envío falla, reintenta a los 30 minutos.
- Para probar ya: `POST /pedidos/api/staff/reporte` con `{"fecha":"AAAA-MM-DD"}`
  (solo admin).
- Configuración en `.env` (ver `.env.example`): `REPORTE_PEDIDOS_PARA`,
  `REPORTE_PEDIDOS_HORA`, `SMTP_HOST`, `SMTP_PUERTO`, `SMTP_USUARIO`,
  `SMTP_CLAVE`. Con Gmail, `SMTP_CLAVE` es una contraseña de aplicación de la
  cuenta que envía (requiere verificación en dos pasos). Sin estos datos el
  reporte no se manda y el resto funciona igual. `REPORTE_PEDIDOS_JOB=off` lo
  apaga.

## Desactivar platos desde Cocina

Al final de la vista de Cocina está **Platos del menú: activar o desactivar**,
con un botón por plato. Lo puede usar cualquier usuario del personal, también
el chef con su cuenta de operador (`POST /pedidos/api/staff/menu/:id/disponible`
con `{activo}`); queda en el log de pm2 quién lo cambió (`[menu]`). Un plato
desactivado sale del menú del cliente y la API rechaza pedidos que lo traigan.
El celular del cliente vuelve a leer el menú cada minuto y quita del carrito
lo que se desactivó. Precios, nombres y platos nuevos siguen siendo solo de
administrador, en Caja → Menú y precios.

## Liquidación diaria (Caja → Liquidación del día, administrador y chef)

Para el día elegido muestra las ventas de los pedidos pagados, el costo de la
carne de cada plato y la utilidad sobre la carne, plato por plato y en total,
con el margen y lo vendido por medio de pago. `GET /pedidos/api/staff/liquidacion?fecha=AAAA-MM-DD`.

- El costo de la carne de un plato sale de una de dos fuentes:
  - **Regla por corte** (`pedidos_menu.costo_regla`, migración 025): precio de
    venta del corte en el software de Agrocarnes × la cantidad del plato
    (kg o unidades). La regla trae una lista de cortes en orden de preferencia
    y se usa el primero que tenga existencia; si ninguno tiene, el último. Así
    la punta de anca usa la estancia cuando hay y si no la económica, y la
    pechuga usa la amarilla cuando hay y si no la PECHUGA. Ver
    `src/pedidos/costos.js`.
  - **Regla por compra** (`costo_regla.fuente = "compra"`, migración 028),
    para las bebidas: el costo de la última compra vigente del producto en
    Agrocarnes (costo unitario más su IVA, lo pagado por unidad) × cantidad.
    Las compras anuladas y las líneas en 0 (bonificaciones) no cuentan.
  - **Costo fijo** (`pedidos_menu.costo`) para los platos sin regla; se edita
    en Caja → Menú y precios. Los valores no se guardan en este repositorio.
- La liquidación la ven el administrador y el chef (cualquier usuario con
  acceso al Restaurante, como el operador). Los costos del menú, en Menú y
  precios, siguen siendo solo del administrador. La lectura de los cortes de Agrocarnes
  se hace sin el filtro de empresa del usuario, solo para calcular el costo.
- `node scripts/costos-pedidos-pasados.js [desde]` pone el costo vigente en
  los pedidos ya guardados; se corre una vez cuando cambia la forma de costear.
  Con `--solo-bebidas` cambia solo las bebidas y deja la carne como estaba.
- Cada línea del pedido guarda el costo del plato al pedirse, para que un
  cambio de costo no altere días pasados. Ese dato nunca sale al cliente ni a
  la caja. Pedidos anteriores a los costos usan el costo actual.
- Los platos sin costo aparecen marcados; su venta cuenta como utilidad.
- Al confirmar el pago de un pedido, sus bebidas salen del inventario de
  Agrocarnes con un ajuste de inventario (AJ) de motivo merma: al costo
  promedio, contra costo de ventas (61359502). Si falta existencia se descuenta
  lo que haya y el faltante queda en `pedidos.inventario_nota`; el pago nunca
  falla por esto. Migración 029, `src/pedidos/inventario.js`.
- `--plato "Nombre"` en `scripts/costos-pedidos-pasados.js` recalcula solo ese plato.
- No descuenta papa, ensalada, gastos del local, nómina ni arriendo.

## Ajustes del 29 de diciembre de 2026

- Menú: cada plato tiene botones − y + con la cantidad que lleva el cliente;
  en Parrilla el + abre la ventana de acompañante y término. Se muestra el
  gramaje (`pedidos_menu.gramaje`) y un texto en Parrilla: incluyen ensalada y
  una opción de papa.
- Observaciones del pedido con sugerencia de hora de servir o de recoger; se
  ven en la pantalla de pago antes de enviar.
- Ya no se puede mandar el comprobante por WhatsApp: la transferencia exige la
  foto del comprobante (la API responde 400 sin ella).
- Caja → Platos disponibles: activar o desactivar platos, para el chef
  (operador) o el administrador.
- Menú: "Té" pasa a "Té limón", "Chorizo" a "Chorizo x 2"; nuevos
  "Chorizo x 1", "Kola" y "Agua saborizada (Limón)".

## Aviso por correo de cada pedido nuevo

Cada vez que un cliente envía un pedido, el servidor manda un correo a
`AVISO_PEDIDOS_PARA` (correos separados por coma) con el nombre, el código,
los platos con acompañante, término y nota, el comentario, el total y cómo va
a pagar. El turno aún no existe en ese momento: se asigna cuando Caja confirma
el pago. Usa la misma configuración SMTP del reporte diario. El correo sale
después de guardar el pedido y nunca lo frena: si falla, solo queda en el log
de pm2 (`[aviso pedidos]`). Si `AVISO_PEDIDOS_PARA` está vacío no manda nada.

## Pendiente

- Datos bancarios de Agropollo en Caja → Datos de pago.
- Verificación automática del pago con pasarela (Wompi) para que el turno
  salga sin revisión manual del comprobante.
- Por ahora no genera factura electrónica: la venta se sigue registrando en
  el módulo de ventas.

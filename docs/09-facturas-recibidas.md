# Facturas recibidas por correo

Los correos de las empresas reenvían las facturas electrónicas de proveedores a un buzón de Gmail exclusivo. El sistema lo revisa cada hora por IMAP, en modo de solo lectura (carpeta de entrada y Spam).

1. **Lectura.** De cada correo se abren los adjuntos (ZIP, XML, correos reenviados). Del `AttachedDocument` sale la factura UBL 2.1 y la respuesta de validación de la DIAN. Se guardan el XML y el PDF originales.
2. **Empresa.** Se asigna por el NIT del comprador (`empresa.nit_compras`), no por el correo al que llegó. Agrocarnes y Restaurante comparten NIT: el centro de costo se elige al aprobar.
3. **Duplicados.** El CUFE es único. Además se busca si ya hay una compra o gasto del mismo proveedor con ese número (incluye los saldos iniciales de arco).
4. **Clasificación.** `regla_proveedor` y `regla_producto` guardan cómo se contabilizó la última factura de cada proveedor.
5. **Contabilización.** Usa las mismas funciones de Gastos y Compras: siempre a crédito, con IVA descontable y retenciones. Los impuestos distintos al IVA van al costo. Si los valores no cuadran con el total, no se contabiliza.

**Modo automático:** solo gastos de proveedores conocidos y sin avisos. La mercancía siempre la aprueba una persona.

**A mano:** notas crédito y débito, y facturas en otra moneda.

**Seguridad:** la contraseña de aplicación se guarda cifrada (AES-256-GCM, llave derivada de `JWT_SECRET`). Si cambia `JWT_SECRET`, hay que volver a pegarla.

Código: `src/facturas-recibidas/`, `src/routes/facturas-recibidas.js`, migración 027. `BUZON_FACTURAS_JOB=off` apaga la revisión automática.

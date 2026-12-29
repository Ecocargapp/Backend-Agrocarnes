import 'dotenv/config';
import express from 'express';
// Errores de rutas async: van al manejador de errores (500) en vez de tumbar el proceso.
import 'express-async-errors';
import cors from 'cors';

import { requireAuth, requireRole, requireAdminGeneral } from './middleware/auth.js';
import { iniciarJobDian } from './dian/cliente.js';
import { iniciarJobNotasCredito } from './dian/notas.js';
import { router as authRouter } from './routes/auth.js';
import { router as facturasRecibidasRouter } from './routes/facturas-recibidas.js';
import { iniciarBuzonFacturas } from './facturas-recibidas/buzon.js';
import { router as empresasRouter } from './routes/empresas.js';
import { router as productosRouter } from './routes/productos.js';
import { router as inventarioRouter } from './routes/inventario.js';
import { router as comprasRouter } from './routes/compras.js';
import { router as trasladosRouter } from './routes/traslados.js';
import { router as ajustesRouter } from './routes/ajustes-inventario.js';
import { router as vencimientosRouter } from './routes/vencimientos.js';
import { router as produccionRouter } from './routes/produccion.js';
import { router as ventasRouter } from './routes/ventas.js';
import { router as bodegasRouter } from './routes/bodegas.js';
import { router as tercerosRouter } from './routes/terceros.js';
import { router as recetasRouter } from './routes/recetas.js';
import { router as carteraRouter } from './routes/cartera.js';
import { router as notasCreditoRouter } from './routes/notas-credito.js';
import { router as gastosRouter } from './routes/gastos.js';
import { router as informesRouter } from './routes/informes.js';
import { router as cuentasPagoRouter } from './routes/cuentas-pago.js';
import { router as nominaRouter } from './routes/nomina.js';
import { router as usuariosRouter } from './routes/usuarios.js';
import { router as bancosRouter } from './routes/bancos.js';
import { router as vendedoresRouter } from './routes/vendedores.js';
import { router as pedidosRouter } from './routes/pedidos.js';
import { router as importacionArcoRouter } from './routes/importacion-arco.js';
import { iniciarReportePedidos } from './pedidos/reporte.js';

const app = express();
// nginx corre en la misma máquina: así req.ip es la IP real del cliente (límite de pedidos por IP).
app.set('trust proxy', 'loopback');
const corsOrigin = process.env.CORS_ORIGIN;
app.use(cors({
  origin: !corsOrigin || corsOrigin === '*' ? true : corsOrigin.split(',').map((o) => o.trim()),
}));
// El logo de Factus llega en base64 (hasta ~270 KB); los extractos bancarios, hasta 15 MB.
const json1mb = express.json({ limit: '1mb' });
// /pedidos lee su propio cuerpo (comprobante de pago en base64, hasta ~1.3 MB).
app.use((req, res, next) => (req.path.startsWith('/bancos') || req.path.startsWith('/pedidos') || req.path.startsWith('/importacion-arco') ? next() : json1mb(req, res, next)));

app.get('/health', (_req, res) => res.json({ ok: true, servicio: 'agrocarnes-api' }));

app.use('/auth', authRouter);

// Pedidos del restaurante: página pública del QR + API; Caja y Cocina usan la sesión de Agrocarnes.
app.use('/pedidos', pedidosRouter);

// Migración desde arco365 (clave en el .env; ver routes/importacion-arco.js).
app.use('/importacion-arco', importacionArcoRouter);

// Todo lo demás requiere sesión iniciada.
app.use('/empresas', requireAuth, empresasRouter);
app.use('/productos', requireAuth, productosRouter);
app.use('/inventario', requireAuth, inventarioRouter);
app.use('/compras', requireAuth, comprasRouter);
app.use('/traslados', requireAuth, trasladosRouter);
app.use('/ajustes-inventario', requireAuth, ajustesRouter);
app.use('/vencimientos', requireAuth, vencimientosRouter);
app.use('/produccion', requireAuth, produccionRouter);
app.use('/ventas', requireAuth, ventasRouter);
app.use('/bodegas', requireAuth, bodegasRouter);
app.use('/terceros', requireAuth, tercerosRouter);
app.use('/vendedores', requireAuth, vendedoresRouter);
app.use('/recetas', requireAuth, recetasRouter);
app.use('/cartera', requireAuth, carteraRouter);
app.use('/notas-credito', requireAuth, notasCreditoRouter);
app.use('/gastos', requireAuth, gastosRouter);
app.use('/facturas-recibidas', requireAuth, facturasRecibidasRouter);
app.use('/informes', requireAuth, informesRouter);
app.use('/cuentas-pago', requireAuth, cuentasPagoRouter);
app.use('/nomina', requireAuth, requireRole('admin'), nominaRouter);
app.use('/usuarios', requireAuth, requireAdminGeneral, usuariosRouter);
app.use('/bancos', express.json({ limit: '15mb' }), requireAuth, requireRole('admin'), bancosRouter);

app.use((err, _req, res, _next) => {
  // 42501: la política de Row Level Security rechazó la fila (otra empresa).
  if (err.code === '42501') return res.status(403).json({ error: 'No tienes acceso a esa empresa' });
  if (err.code === '22P02') return res.status(400).json({ error: 'Identificador inválido' });
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Error interno' });
});

const port = Number(process.env.PORT || 4001);
app.listen(port, () => {
  console.log(`agrocarnes-api escuchando en el puerto ${port}`);
  if (process.env.DIAN_JOB !== 'off') {
    iniciarJobDian();
    iniciarJobNotasCredito();
  }
  if (process.env.BUZON_FACTURAS_JOB !== 'off') iniciarBuzonFacturas();
  if (process.env.REPORTE_PEDIDOS_JOB !== 'off') iniciarReportePedidos();
});

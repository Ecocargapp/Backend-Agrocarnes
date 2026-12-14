// Correo de inventario valorizado de res y cerdo, a mano (para probar la
// configuración de .env sin esperar a la hora del envío automático).
//   node scripts/enviar-inventario.js         envía el correo ya
//   node scripts/enviar-inventario.js --ver   solo muestra el informe, no envía
// No registra el envío en envio_reporte: el automático del día sale igual.
import 'dotenv/config';
import { pool } from '../src/db/pool.js';
import { ahoraBogota, armarInforme, enviarInforme, leerInventario } from '../src/informes/correo-inventario.js';

try {
  if (process.argv.includes('--ver')) {
    console.log(armarInforme(await leerInventario(), ahoraBogota().fecha).texto);
  } else {
    const inf = await enviarInforme();
    console.log(`Enviado a ${process.env.INVENTARIO_CORREO_PARA}: ${inf.asunto}`);
  }
} catch (err) {
  console.error('No se pudo:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

// Cifra la contraseña de aplicación del buzón (AES-256-GCM). La llave sale de
// JWT_SECRET, que solo está en el .env del servidor: con la base de datos o un
// respaldo no se puede leer.
import crypto from 'node:crypto';

const llave = () => crypto.createHash('sha256').update(`buzon-facturas:${process.env.JWT_SECRET}`).digest();

export function cifrar(texto) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', llave(), iv);
  const datos = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), datos].map((b) => b.toString('base64')).join('.');
}
export function descifrar(cifrado) {
  const [iv, tag, datos] = cifrado.split('.').map((p) => Buffer.from(p, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', llave(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(datos), d.final()]).toString('utf8');
}

import jwt from 'jsonwebtoken';
import { pool } from '../db/pool.js';
import { contexto } from '../db/contexto.js';

// Empresas que puede ver cada usuario (null = todas). Se leen de la base con
// un caché corto para que un cambio en Usuarios aplique en menos de un minuto.
const cacheEmpresas = new Map();
export function olvidarEmpresasUsuario(id) { cacheEmpresas.delete(id); }
async function empresasDe(usuarioId) {
  const c = cacheEmpresas.get(usuarioId);
  if (c && Date.now() - c.en < 60e3) return c;
  const { rows } = await contexto.run({ empresas: null }, () =>
    pool.query('select empresas_permitidas, activo from usuario where id = $1', [usuarioId]));
  const r = { en: Date.now(), existe: Boolean(rows[0]), activo: rows[0]?.activo !== false, empresas: rows[0]?.empresas_permitidas ?? null };
  cacheEmpresas.set(usuarioId, r);
  return r;
}

// Filtro "Empresa" de la barra superior (encabezado X-Empresas: ids separados
// por coma). Solo reduce lo que se CONSULTA: nunca amplía los permisos y no
// aplica al guardar, porque un documento puede tocar dos centros de costo.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function conFiltro(req, permitidas) {
  if (req.method !== 'GET') return permitidas;
  const pedidas = String(req.headers['x-empresas'] || '').split(',').map((e) => e.trim().toLowerCase()).filter((e) => UUID.test(e));
  const filtro = permitidas ? pedidas.filter((e) => permitidas.includes(e)) : pedidas;
  return filtro.length ? filtro : permitidas;
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Falta el token de autenticación' });

  try {
    req.usuario = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Token inválido o expirado' });
  }
  empresasDe(req.usuario.sub).then((u) => {
    if (!u.existe || !u.activo) return res.status(401).json({ error: 'Usuario inactivo' });
    req.usuario.empresas = u.empresas;
    // Todo lo que siga en esta petición corre con las empresas del usuario
    // (en consultas, solo la que tenga elegida en el filtro de arriba).
    contexto.run({ empresas: conFiltro(req, u.empresas) }, () => next());
  }).catch(next);
}

// Solo el administrador general (sin restricción de empresas).
export function requireAdminGeneral(req, res, next) {
  if (req.usuario?.rol === 'admin' && !req.usuario.empresas) return next();
  return res.status(403).json({ error: 'Solo el administrador general puede hacer esto' });
}

// Uso: requireRole('admin')
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.usuario || !roles.includes(req.usuario.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para esta acción' });
    }
    next();
  };
}

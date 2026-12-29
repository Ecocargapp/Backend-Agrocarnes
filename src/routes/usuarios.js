// Administración de usuarios (solo admin).
// Roles:
//   admin       → todo (configuración, nómina, informes contables, anulaciones).
//   operador    → punto de venta: facturar, comprar, gastos, traslados,
//                 producción, recibos de caja, egresos y la venta diaria.
//                 No anula documentos, no ve nómina ni informes contables.
// empresas_permitidas: lista de empresas que el usuario puede ver; null = todas
// (administrador general). La base de datos filtra con ella (migración 023).
// empresa_id: empresa que se le preselecciona en las pantallas.
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool } from '../db/pool.js';
import { olvidarEmpresasUsuario } from '../middleware/auth.js';

export const router = Router();
export const ROLES = ['admin', 'operador'];

const COLUMNAS = `u.id, u.nombre, u.email, u.rol, u.activo, u.empresa_id, e.nombre as empresa, u.creado_en, u.empresas_permitidas,
  (select string_agg(x.nombre, ', ' order by x.nombre) from empresa x where x.id = any(u.empresas_permitidas)) as empresas_permitidas_nombres`;

router.get('/', async (_req, res) => {
  const { rows } = await pool.query(
    `select ${COLUMNAS} from usuario u left join empresa e on e.id = u.empresa_id order by u.activo desc, u.nombre`
  );
  res.json(rows);
});

function listaEmpresas(v) {
  if (v === undefined) return undefined;
  if (v === null || (Array.isArray(v) && !v.length)) return null;
  if (!Array.isArray(v) || v.some((x) => !/^[0-9a-f-]{36}$/i.test(String(x)))) throw Object.assign(new Error('Lista de empresas inválida'), { status: 400 });
  return [...new Set(v)];
}

function validar({ email, rol, password }, nuevo) {
  if (nuevo && !/^\S+@\S+\.\S+$/.test(email || '')) return 'Correo inválido';
  if (rol !== undefined && !ROLES.includes(rol)) return 'Rol inválido';
  if ((nuevo || password) && String(password || '').length < 4) return 'La contraseña debe tener al menos 4 caracteres';
  return null;
}

router.post('/', async (req, res) => {
  const { nombre, email, password, rol = 'operador', empresa_id } = req.body;
  const error = validar({ email, rol, password }, true);
  if (error) return res.status(400).json({ error });
  let empresas;
  try { empresas = listaEmpresas(req.body.empresas_permitidas) ?? null; } catch (e) { return res.status(400).json({ error: e.message }); }
  const hash = await bcrypt.hash(String(password), 10);
  try {
    const { rows } = await pool.query(
      `insert into usuario (nombre, email, password_hash, rol, empresa_id, empresas_permitidas) values ($1, lower($2), $3, $4, $5, $6) returning id`,
      [nombre || email, email.trim(), hash, rol, empresa_id || (empresas?.length === 1 ? empresas[0] : null), empresas]
    );
    res.status(201).json({ id: rows[0].id });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Ya existe un usuario con ese correo' });
    throw err;
  }
});

router.patch('/:id', async (req, res) => {
  const { nombre, rol, empresa_id, activo, password } = req.body;
  const error = validar({ rol, password }, false);
  if (error) return res.status(400).json({ error });
  if (req.params.id === req.usuario.sub && (activo === false || (rol && rol !== 'admin'))) {
    return res.status(400).json({ error: 'No puedes desactivarte ni quitarte el rol de administrador a ti mismo' });
  }
  let empresas;
  try { empresas = listaEmpresas(req.body.empresas_permitidas); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (req.params.id === req.usuario.sub && empresas) return res.status(400).json({ error: 'No puedes quitarte a ti mismo el acceso a todas las empresas' });
  const hash = password ? await bcrypt.hash(String(password), 10) : null;
  const { rowCount } = await pool.query(
    `update usuario set
       nombre = coalesce($2, nombre),
       rol = coalesce($3, rol),
       empresa_id = case when $4::boolean then $5::uuid else empresa_id end,
       activo = coalesce($6, activo),
       password_hash = coalesce($7, password_hash),
       empresas_permitidas = case when $8::boolean then $9::uuid[] else empresas_permitidas end
     where id = $1`,
    [req.params.id, nombre || null, rol || null, empresa_id !== undefined, empresa_id || null,
      typeof activo === 'boolean' ? activo : null, hash, empresas !== undefined, empresas ?? null]
  );
  olvidarEmpresasUsuario(req.params.id);
  if (!rowCount) return res.status(404).json({ error: 'Usuario no encontrado' });
  res.json({ ok: true });
});

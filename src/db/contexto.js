import { AsyncLocalStorage } from 'node:async_hooks';

// Contexto de la petición en curso: qué empresas puede ver el usuario.
// La API lo fija en requireAuth y el pool de Postgres lo pasa a la base de
// datos (variable app.empresas) en cada consulta; las políticas de Row Level
// Security (migración 023) filtran con ella.
export const contexto = new AsyncLocalStorage();

// null = sin restricción (administrador general o proceso interno).
export function empresasDelContexto() {
  return contexto.getStore()?.empresas ?? null;
}

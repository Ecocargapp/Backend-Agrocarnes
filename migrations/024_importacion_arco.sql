-- Datos crudos traídos de arco365 (migración de D'Monsa y Agro Franpabel).
-- El navegador del administrador, con su sesión de arco abierta, envía cada
-- informe (cartera, cuentas por pagar, terceros, productos, saldos...) aquí;
-- luego scripts/importar-arco.js los carga como saldos iniciales. Se guarda
-- todo lo recibido como soporte de la migración.
create table if not exists importacion_arco (
  id bigserial primary key,
  empresa text not null,          -- franpabel | dmonsa
  tipo text not null,             -- cartera | cxp | terceros | productos | inventario | balance | empleados ...
  datos text not null,            -- filas separadas por salto de línea, columnas por |
  filas integer not null default 0,
  creado_en timestamptz not null default now()
);

-- Lotes con fecha de vencimiento (carnes y demás perecederos).
-- Cada línea de compra que traiga fecha de vencimiento crea un lote; también
-- se pueden registrar a mano lotes del inventario que ya existía.
-- El sistema no descuenta los lotes uno por uno: se asume que se vende
-- primero lo que vence primero, así que la existencia actual de cada producto
-- se reparte entre sus lotes más nuevos (los de vencimiento más lejano).
alter table compra_item add column if not exists fecha_empaque date;
alter table compra_item add column if not exists fecha_vencimiento date;

create table if not exists lote_inventario (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references empresa(id),
  bodega_id uuid not null references bodega(id),
  producto_id uuid not null references producto(id),
  compra_id uuid references compra(id),
  compra_item_id uuid references compra_item(id),
  origen text not null default 'compra' check (origen in ('compra', 'manual')),
  cantidad numeric(14, 3) not null check (cantidad > 0),
  fecha_empaque date,
  fecha_vencimiento date not null,
  observacion text,
  activo boolean not null default true,
  creado_por uuid references usuario(id),
  creado_en timestamptz not null default now(),
  check (fecha_empaque is null or fecha_empaque <= fecha_vencimiento)
);
create index if not exists lote_inventario_prod_idx on lote_inventario (bodega_id, producto_id) where activo;
create index if not exists lote_inventario_compra_idx on lote_inventario (compra_id);

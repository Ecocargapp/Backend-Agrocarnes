-- Facturas electrónicas de proveedores recibidas por correo.
-- El sistema revisa un buzón (IMAP), lee el XML de cada factura, la asigna a
-- la empresa por el NIT del comprador y la contabiliza según lo aprendido del
-- proveedor (ver docs/09-facturas-recibidas.md).

-- NIT con el que la empresa recibe facturas (Agrocarnes y Restaurante comparten
-- el de Unión Avícola Agropollo) y desde qué fecha se procesan.
alter table empresa add column if not exists nit_compras text;
alter table empresa add column if not exists facturas_desde date;
update empresa set nit_compras = regexp_replace(nit, '\D', '', 'g') where nit is not null and nit_compras is null;
update empresa set nit_compras = '902102905' where nit_compras is null and nombre in ('Agrocarnes', 'Restaurante');
update empresa set facturas_desde = date '2026-12-18' where nit_compras = '902102905' and facturas_desde is null;
update empresa set facturas_desde = date '2027-01-01' where facturas_desde is null;

create table if not exists buzon_facturas (
  id integer primary key default 1 check (id = 1),
  correo text not null,
  clave_cifrada text not null,
  servidor text not null default 'imap.gmail.com',
  modo text not null default 'aprobar' check (modo in ('aprobar', 'automatico')),
  activo boolean not null default true,
  posicion jsonb not null default '{}',      -- { carpeta: { uidvalidity, uid } }
  ultima_revision timestamptz,
  ultimo_error text
);

create table if not exists factura_recibida (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid references empresa(id),    -- null: el NIT del comprador no es de ninguna empresa
  cufe text not null unique,
  clase text not null check (clase in ('factura', 'nota_credito', 'nota_debito')),
  numero text not null,
  fecha date not null,
  vencimiento date,
  proveedor_nit text not null,
  proveedor_nombre text not null,
  receptor_nit text not null,
  subtotal numeric(16, 2) not null default 0,
  iva numeric(16, 2) not null default 0,
  otros_impuestos numeric(16, 2) not null default 0,
  total numeric(16, 2) not null default 0,
  datos jsonb not null,
  xml text not null,
  pdf bytea,
  estado text not null default 'por_revisar'
    check (estado in ('por_revisar', 'procesando', 'contabilizada', 'ya_registrada', 'anterior', 'descartada')),
  aviso text,
  compra_id uuid references compra(id) on delete set null,
  automatica boolean not null default false,
  correo_de text, correo_asunto text, correo_fecha timestamptz,
  recibida_en timestamptz not null default now(),
  procesada_por uuid references usuario(id) on delete set null,
  procesada_en timestamptz
);
create index if not exists factura_recibida_estado on factura_recibida (estado, fecha desc);
create index if not exists factura_recibida_proveedor on factura_recibida (proveedor_nit, numero);

-- Lo aprendido de cada proveedor (la última vez que se contabilizó).
create table if not exists regla_proveedor (
  receptor_nit text not null,
  proveedor_nit text not null,
  empresa_id uuid not null references empresa(id),
  clase text not null check (clase in ('gasto', 'inventario')),
  categoria text,
  concepto_retencion text not null default 'ninguna',
  bodega_id uuid references bodega(id) on delete set null,
  actualizado_en timestamptz not null default now(),
  primary key (receptor_nit, proveedor_nit)
);
-- A qué producto propio corresponde cada renglón del proveedor.
create table if not exists regla_producto (
  empresa_id uuid not null references empresa(id),
  proveedor_nit text not null,
  clave text not null,                       -- código del proveedor o descripción normalizada
  producto_id uuid references producto(id) on delete cascade, -- null: se reparte en el costo (domicilio, flete…)
  factor numeric(14, 6) not null default 1 check (factor > 0), -- unidades propias por unidad facturada
  primary key (empresa_id, proveedor_nit, clave)
);

-- Correos que llegaron sin factura legible, para que ninguno se pierda en silencio.
create table if not exists buzon_correo (
  id bigserial primary key,
  de text, asunto text, fecha timestamptz, motivo text,
  creado_en timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['factura_recibida', 'regla_proveedor', 'regla_producto'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists aislamiento_empresa on %I', t);
    -- El administrador general también ve las que no se pudieron asignar (empresa_id null).
    execute format('create policy aislamiento_empresa on %I using (app_empresas() is null or app_ve(empresa_id))', t);
  end loop;
end $$;

-- Costo unitario con más decimales: el valor del renglón de la factura dividido
-- por la cantidad debe volver a dar el mismo valor, al peso.
alter table compra_item alter column costo_unitario type numeric(18, 6);
alter table movimiento_inventario alter column costo_unitario type numeric(18, 6);

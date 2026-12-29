-- Aislamiento de datos por empresa (Row Level Security de PostgreSQL).
--
-- Cada usuario tiene una lista de empresas que puede ver
-- (usuario.empresas_permitidas). Si la lista es null ve todas (administrador
-- general). Por cada petición la API fija la variable de sesión
-- app.empresas = '<uuid>,<uuid>' y PostgreSQL filtra solo las filas de esas
-- empresas en lecturas y escrituras, en todas las tablas con datos de empresa.
-- Sin la variable (procesos internos, migraciones, login, página pública de
-- pedidos) no hay filtro.
--
-- Tablas globales, compartidas por todas las empresas: tercero, cuenta (PUC),
-- concepto_retencion, pedidos_* (solo el Restaurante; se controlan en la ruta).

alter table usuario add column if not exists empresas_permitidas uuid[];

-- Los usuarios existentes quedan con null (ven todo) hasta que el
-- administrador les asigne empresas en Usuarios.

create or replace function app_empresas() returns uuid[]
language sql stable as $$
  select case when coalesce(current_setting('app.empresas', true), '') = '' then null
              else string_to_array(current_setting('app.empresas', true), ',')::uuid[] end
$$;

create or replace function app_ve(empresa uuid) returns boolean
language sql stable as $$
  select app_empresas() is null or empresa = any(app_empresas())
$$;

do $$
declare
  t text;
  directas text[] := array['activo_fijo', 'ajuste_inventario', 'anulacion', 'asiento', 'bodega', 'compra', 'cuenta_pago',
    'empleado', 'extracto_bancario', 'factura_venta', 'lote_inventario', 'movimiento_bancario', 'nomina', 'nota_credito',
    'orden_produccion', 'pago_proveedor', 'producto', 'recibo_caja'];
begin
  foreach t in array directas loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists aislamiento_empresa on %I', t);
    execute format('create policy aislamiento_empresa on %I using (app_ve(empresa_id))', t);
  end loop;
end $$;

-- Empresa: solo las permitidas.
alter table empresa enable row level security;
alter table empresa force row level security;
drop policy if exists aislamiento_empresa on empresa;
create policy aislamiento_empresa on empresa using (app_ve(id));

-- Vendedores: los de la empresa y los compartidos (empresa_id null).
alter table vendedor enable row level security;
alter table vendedor force row level security;
drop policy if exists aislamiento_empresa on vendedor;
create policy aislamiento_empresa on vendedor using (empresa_id is null or app_ve(empresa_id));

-- Usuarios: el login busca sin filtro; dentro de la app cada uno ve los de sus empresas.
alter table usuario enable row level security;
alter table usuario force row level security;
drop policy if exists aislamiento_empresa on usuario;
create policy aislamiento_empresa on usuario using (app_ve(empresa_id));

-- Por bodega.
do $$
declare t text;
begin
  foreach t in array array['existencia', 'movimiento_inventario'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists aislamiento_empresa on %I', t);
    execute format('create policy aislamiento_empresa on %I using (app_empresas() is null or exists (select 1 from bodega b where b.id = bodega_id))', t);
  end loop;
end $$;

-- Traslados: visibles si el usuario ve la bodega de origen o la de destino.
alter table traslado enable row level security;
alter table traslado force row level security;
drop policy if exists aislamiento_empresa on traslado;
create policy aislamiento_empresa on traslado using (
  app_empresas() is null or exists (select 1 from bodega b where b.id in (bodega_origen_id, bodega_destino_id))
);

-- Detalles: siguen al documento padre (que ya está filtrado).
do $$
declare
  r record;
begin
  for r in select * from (values
      ('compra_item', 'compra', 'compra_id'),
      ('gasto_item', 'compra', 'compra_id'),
      ('factura_venta_item', 'factura_venta', 'factura_venta_id'),
      ('recibo_caja_aplicacion', 'recibo_caja', 'recibo_caja_id'),
      ('pago_proveedor_aplicacion', 'pago_proveedor', 'pago_proveedor_id'),
      ('nota_credito_item', 'nota_credito', 'nota_credito_id'),
      ('asiento_linea', 'asiento', 'asiento_id'),
      ('ajuste_inventario_item', 'ajuste_inventario', 'ajuste_id'),
      ('formula', 'producto', 'producto_terminado_id'),
      ('receta', 'producto', 'producto_terminado_id')
    ) as x(hija, padre, col)
  loop
    execute format('alter table %I enable row level security', r.hija);
    execute format('alter table %I force row level security', r.hija);
    execute format('drop policy if exists aislamiento_empresa on %I', r.hija);
    execute format('create policy aislamiento_empresa on %I using (app_empresas() is null or exists (select 1 from %I p where p.id = %I))', r.hija, r.padre, r.col);
  end loop;
end $$;

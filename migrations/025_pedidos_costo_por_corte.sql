-- Costo de la carne de los platos con el precio de venta del corte en el software
-- de Agrocarnes × el gramaje del plato (pedido del administrador, 29 dic 2026).
-- Se usa el primer corte de la lista que tenga existencia; si ninguno tiene, el último.
-- Los platos sin regla conservan su costo fijo (pedidos_menu.costo).
ALTER TABLE pedidos_menu ADD COLUMN IF NOT EXISTS costo_regla jsonb;

UPDATE pedidos_menu m SET costo_regla = v.regla::jsonb
FROM (VALUES
  ('Punta de anca de res', '{"productos":["Punta de Anca (Estancia)","Punta de anca estancia","Punta de Anca (Economica)","Punta de anca económica"],"cantidad":0.2}'),
  ('Solomito de res',      '{"productos":["Solomito","Solomito de res"],"cantidad":0.25}'),
  ('Costilla San Luis',    '{"productos":["Costilla San Luis de cerdo"],"cantidad":0.27}'),
  ('Cañón de cerdo',       '{"productos":["Cañón de cerdo"],"cantidad":0.3}'),
  ('Pechuga',              '{"productos":["Pechuga de Pollo Amarilla","PECHUGA"],"cantidad":0.3}'),
  ('Hamburguesa',          '{"productos":["Carne Hamburguesa Cruda 1 Unidad"],"cantidad":1}'),
  ('Chorizo x 1',          '{"productos":["Chorizo Crudo Unidad"],"cantidad":1}'),
  ('Chorizo x 2',          '{"productos":["Chorizo Crudo Unidad"],"cantidad":2}')
) AS v(nombre, regla)
WHERE m.nombre = v.nombre;

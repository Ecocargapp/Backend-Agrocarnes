-- Costo de las bebidas del restaurante con la última compra del producto en
-- Agrocarnes (costo unitario más IVA) × cantidad (pedido del administrador,
-- 29 y 31 dic 2026). Ver src/pedidos/costos.js.
UPDATE pedidos_menu m SET costo_regla = v.regla::jsonb
FROM (VALUES
  ('coca-cola',               '{"fuente":"compra","productos":["COCA-COLA PET 400 ML"],"cantidad":1}'),
  ('coca-cola zero',          '{"fuente":"compra","productos":["COCA-COLA ZERO PET 400 ML"],"cantidad":1}'),
  ('kola',                    '{"fuente":"compra","productos":["KOLA ROMAN PET 400 ML"],"cantidad":1}'),
  ('sprite',                  '{"fuente":"compra","productos":["SPRITE PET 400 ML"],"cantidad":1}'),
  ('quatro',                  '{"fuente":"compra","productos":["QUATRO PET 400 ML"],"cantidad":1}'),
  ('soda',                    '{"fuente":"compra","productos":["SCHWEPPES SODA PET 400 ML","SCHWEPPES SODA 10 OZ VIDRIO"],"cantidad":1}'),
  ('té limón',                '{"fuente":"compra","productos":["FUZE TEA NEGRO LIMON PET 400 ML"],"cantidad":1}'),
  ('agua natural',            '{"fuente":"compra","productos":["AGUA BRISA PET 600 ML"],"cantidad":1}'),
  ('agua saborizada manzana', '{"fuente":"compra","productos":["BRISA MANZANA PET 280 ML"],"cantidad":1}'),
  ('agua saborizada limón',   '{"fuente":"compra","productos":["BRISA LIMA LIMON PET 280 ML"],"cantidad":1}')
) AS v(nombre, regla)
WHERE lower(regexp_replace(m.nombre, '[()]', '', 'g')) = v.nombre;

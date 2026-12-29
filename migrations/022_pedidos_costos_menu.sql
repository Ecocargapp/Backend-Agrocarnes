-- Ajustes del menú del restaurante (pedido del administrador, 29 dic 2026) y costo por plato
-- para la liquidación diaria.
--   costo:   costo de producción de una unidad del plato, en pesos (solo lo ve el administrador).
--   gramaje: peso o cantidad que ve el cliente en el menú (ej. "200 g").
-- Todo va por nombre y es idempotente: si un plato ya no existe con ese nombre, no se toca.
ALTER TABLE pedidos_menu ADD COLUMN IF NOT EXISTS costo integer;
ALTER TABLE pedidos_menu ADD COLUMN IF NOT EXISTS gramaje text NOT NULL DEFAULT '';

-- Renombres y precios
UPDATE pedidos_menu SET nombre = 'Té limón' WHERE nombre = 'Té';
UPDATE pedidos_menu SET nombre = 'Chorizo x 2', precio = 17000 WHERE nombre = 'Chorizo';

-- Platos nuevos (solo si no existen)
INSERT INTO pedidos_menu (nombre, cat, precio, descr, acomp, termino, orden, activo)
SELECT v.nombre, v.cat, v.precio, '', v.acomp, false, v.orden, true
FROM (VALUES
  ('Chorizo x 1', 'Parrilla', 13000, true, 11),
  ('Kola', 'Bebidas', 6000, false, 8),
  ('Agua saborizada (Limón)', 'Bebidas', 4000, false, 10)
) AS v(nombre, cat, precio, acomp, orden)
WHERE NOT EXISTS (SELECT 1 FROM pedidos_menu m WHERE m.nombre = v.nombre);
UPDATE pedidos_menu SET orden = 12 WHERE nombre = 'Chorizo x 2';
UPDATE pedidos_menu m SET orden = v.orden
FROM (VALUES ('Coca-Cola',1),('Coca-Cola Zero',2),('Kola',3),('Sprite',4),('Quatro',5),('Soda',6),('Té limón',7),
             ('Jugo Del Valle',8),('Agua natural',9),('Agua saborizada (Manzana)',10),('Agua saborizada (Limón)',11),('Cerveza',12)) AS v(nombre, orden)
WHERE m.nombre = v.nombre AND m.cat = 'Bebidas';

-- Gramaje que ve el cliente en el menú. El costo de cada plato no va en el repositorio:
-- lo carga el administrador en Caja → Menú y precios (o directo en el servidor).
UPDATE pedidos_menu m SET gramaje = v.gramaje
FROM (VALUES
  ('Punta de anca de res',   '200 g'),
  ('Solomito de res',        '250 g'),
  ('Costilla San Luis',      '270 g'),
  ('Cañón de cerdo',         '300 g'),
  ('Punta de anca de cerdo', '300 g'),
  ('Pechuga',                '300 g'),
  ('Hamburguesa',            '150 g de carne'),
  ('Chuzo de res',           '200 g'),
  ('Chuzo de cerdo',         '200 g'),
  ('Chuzo de pollo',         '200 g'),
  ('Chorizo x 1',            '100 g'),
  ('Chorizo x 2',            '200 g')
) AS v(nombre, gramaje)
WHERE m.nombre = v.nombre AND m.gramaje = '';

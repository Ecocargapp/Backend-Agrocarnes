-- Las bebidas de cada pedido pagado salen del inventario de Agrocarnes con un
-- ajuste de inventario (src/pedidos/inventario.js). Aquí queda cuál ajuste lo
-- descargó, para no descargarlo dos veces, y si faltó existencia.
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS inventario_ajuste_id uuid REFERENCES ajuste_inventario(id);
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS inventario_nota text;

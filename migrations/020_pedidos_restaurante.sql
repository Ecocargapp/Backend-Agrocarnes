-- 020 · Pedidos del restaurante desde el celular del cliente (menú por QR, pago, turno, caja y cocina)
-- Tablas propias con prefijo pedidos_ para no chocar con el resto del sistema.

create table if not exists pedidos_menu (
  id         serial PRIMARY KEY,
  nombre     text    NOT NULL,
  cat        text    NOT NULL CHECK (cat IN ('Parrilla','Picadas','Adiciones','Bebidas')),
  precio     integer NOT NULL CHECK (precio >= 0),
  descr      text    NOT NULL DEFAULT '',
  activo     boolean NOT NULL DEFAULT true,
  acomp      boolean NOT NULL DEFAULT false,   -- pregunta acompañante
  termino    boolean NOT NULL DEFAULT false,   -- pregunta término de la carne
  orden      integer NOT NULL DEFAULT 99,
  creado     timestamptz NOT NULL DEFAULT now(),
  actualizado timestamptz NOT NULL DEFAULT now()
);

create table if not exists pedidos (
  id            bigserial PRIMARY KEY,
  codigo        text    NOT NULL,              -- código corto que el cliente pone en la transferencia
  token         text    NOT NULL,              -- secreto del celular del cliente para ver su pedido
  fecha         date    NOT NULL,              -- día del negocio (zona America/Bogota)
  creado        timestamptz NOT NULL DEFAULT now(),
  nombre        text    NOT NULL DEFAULT '',
  llevar        boolean NOT NULL DEFAULT false,
  comentario    text    NOT NULL DEFAULT '',   -- comentario general del pedido para la cocina
  items         jsonb   NOT NULL,              -- [{menu_id,nombre,precio,cant,acomp,termino,nota}]
  total         integer NOT NULL CHECK (total >= 0),
  medio         text    NOT NULL CHECK (medio IN ('transferencia','efectivo')),
  whatsapp      boolean NOT NULL DEFAULT false, -- el comprobante llega por WhatsApp
  estado        text    NOT NULL DEFAULT 'pendiente'
                CHECK (estado IN ('pendiente','pagado','preparando','listo','entregado','rechazado')),
  turno         integer,
  confirmado_por text,
  pagado_en     timestamptz,
  preparando_en timestamptz,
  listo_en      timestamptz,
  entregado_en  timestamptz,
  rechazado_en  timestamptz,
  UNIQUE (fecha, turno)
);
create index if not exists pedidos_fecha_idx ON pedidos (fecha, estado);

create table if not exists pedidos_turnos (
  fecha  date PRIMARY KEY,
  ultimo integer NOT NULL
);

create table if not exists pedidos_comprobantes (
  pedido_id bigint PRIMARY KEY REFERENCES pedidos(id) ON DELETE CASCADE,
  mime      text  NOT NULL,
  datos     bytea NOT NULL,
  creado    timestamptz NOT NULL DEFAULT now()
);

create table if not exists pedidos_config (
  clave text PRIMARY KEY,
  valor jsonb NOT NULL
);

-- Menú inicial (precios de diciembre 2026 según REGISTRO CAJA AGROCARNES). Solo si está vacío.
INSERT INTO pedidos_menu (nombre, cat, precio, descr, acomp, termino, orden)
SELECT * FROM (VALUES
  ('Punta de anca de res','Parrilla',30000,'',true,true,1),
  ('Solomito de res','Parrilla',30000,'',true,true,2),
  ('Costilla San Luis','Parrilla',35000,'',true,false,3),
  ('Cañón de cerdo','Parrilla',26000,'',true,false,4),
  ('Punta de anca de cerdo','Parrilla',26000,'',true,false,5),
  ('Pechuga','Parrilla',24000,'',true,false,6),
  ('Hamburguesa','Parrilla',25000,'',true,false,7),
  ('Chuzo de res','Parrilla',25000,'',true,false,8),
  ('Chuzo de cerdo','Parrilla',20000,'',true,false,9),
  ('Chuzo de pollo','Parrilla',20000,'',true,false,10),
  ('Chorizo','Parrilla',17000,'',true,false,11),
  ('Picada pequeña','Picadas',20000,'1 chorizo, 100 g de cañón y 100 g de chicharrón',false,false,1),
  ('Picada grande','Picadas',35000,'2 chorizos, 100 g de cañón y 200 g de chicharrón',false,false,2),
  ('Salchipapa','Picadas',15000,'',false,false,3),
  ('Papa al vapor','Adiciones',4000,'',false,false,1),
  ('Papa francesa','Adiciones',5000,'',false,false,2),
  ('Ensalada','Adiciones',5000,'',false,false,3),
  ('Coca-Cola','Bebidas',6000,'',false,false,1),
  ('Coca-Cola Zero','Bebidas',6000,'',false,false,2),
  ('Sprite','Bebidas',6000,'',false,false,3),
  ('Quatro','Bebidas',6000,'',false,false,4),
  ('Soda','Bebidas',6000,'',false,false,5),
  ('Té','Bebidas',6000,'',false,false,6),
  ('Jugo Del Valle','Bebidas',6000,'',false,false,7),
  ('Agua natural','Bebidas',4000,'',false,false,8),
  ('Agua saborizada (Manzana)','Bebidas',4000,'',false,false,9),
  ('Cerveza','Bebidas',8000,'',false,false,10)
) AS v(nombre,cat,precio,descr,acomp,termino,orden)
WHERE NOT EXISTS (SELECT 1 FROM pedidos_menu);

INSERT INTO pedidos_config (clave, valor) VALUES
  ('pago', '{"titular":"Unión Avícola Agropollo S.A.S. ZOMAC","nit":"","banco":"","tipo":"","numero":"","llave":"","nequi":"","wa":"310 431 9697","qr":""}')
ON CONFLICT (clave) DO NOTHING;

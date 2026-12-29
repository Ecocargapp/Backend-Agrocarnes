-- Saldos iniciales traídos de arco365 (Agro Franpabel y D'Monsa).
-- Las facturas de venta y las cuentas por pagar pendientes al corte se cargan
-- como documentos "saldo inicial": cuentan en cartera y cuentas por pagar, se
-- pueden abonar con recibos y egresos, pero NO generan asiento (el asiento de
-- apertura ya trae los saldos de 1305/2205/2335), no van a la DIAN y no
-- aparecen en los informes de ventas.
alter table factura_venta add column if not exists saldo_inicial boolean not null default false;
alter table compra add column if not exists saldo_inicial boolean not null default false;

-- Registro de informes enviados por correo (uno por informe y día), para que
-- el correo diario de inventario no se duplique si la API se reinicia.
create table if not exists envio_reporte (
  reporte text not null,            -- ej. 'inventario_res_cerdo'
  fecha date not null,              -- día (hora de Colombia) al que corresponde
  destinatario text,
  enviado_en timestamptz,           -- null mientras se está enviando
  creado_en timestamptz not null default now(),
  primary key (reporte, fecha)
);

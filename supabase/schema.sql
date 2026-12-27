-- ============================================================================
-- TRAPO — Esquema de la base nueva (Supabase / Postgres)  ·  Migración B1
-- Crea las tablas VACÍAS que replican las hojas del Google Sheet actual.
-- Seguro de correr: solo CREA (no borra ni toca datos). "if not exists" => se
-- puede correr de nuevo sin romper nada.
-- Criterio: columnas como TEXTO (igual que el Sheet, que guarda todo como texto),
-- + un "id" propio de la base + "creado_en". La velocidad del cambio NO viene de
-- los tipos de dato sino de que Postgres no hace "fila de a uno" como la planilla.
-- ============================================================================

-- 1) Fichadas (hoy: una hoja por empleado -> una sola tabla con la columna empleado)
create table if not exists fichadas (
  id             bigint generated always as identity primary key,
  empleado       text,
  fecha          text,
  servicio       text,
  direccion      text,
  tipo           text,   -- Entrada / Salida
  hora           text,
  latitud        text,
  longitud       text,
  link_gps       text,
  precision_m    text,
  estado         text,   -- A tiempo / Tarde N min / Salida ...
  motivo_tardanza text,
  creado_en      timestamptz default now()
);
create index if not exists ix_fichadas_emp  on fichadas (empleado);
create index if not exists ix_fichadas_serv on fichadas (servicio);

-- 2) Materiales (grilla servicio x producto: estado actual de cada pedido)
create table if not exists materiales (
  id        bigint generated always as identity primary key,
  servicio  text,
  producto  text,
  estado    text,   -- PEDIDO / COMPRADO
  cantidad  text,
  fecha     text,
  creado_en timestamptz default now(),
  unique (servicio, producto)
);

-- 3) Historial de pedidos (log de cada Pedido/Comprado/Recibido)
create table if not exists historial_pedidos (
  id        bigint generated always as identity primary key,
  fecha     text,
  hora      text,
  empleado  text,
  servicio  text,
  producto  text,
  accion    text,
  cantidad  text,
  creado_en timestamptz default now()
);

-- 4) Usuarios (hoja Auth: credenciales encriptadas)
create table if not exists usuarios (
  usuario             text primary key,
  credencial          text,
  fecha_cambio        text,
  cambio_obligatorio  text,
  creado_en           timestamptz default now()
);

-- 5) Vacaciones
create table if not exists vacaciones (
  id          bigint generated always as identity primary key,
  app_id      text,
  empleado    text,
  desde       text,
  hasta       text,
  dias        text,
  estado      text,
  solicitado  text,
  resuelto    text,
  tipo        text,
  creado_en   timestamptz default now()
);

-- 6) Coberturas (quién cubre a quién)
create table if not exists coberturas (
  id           bigint generated always as identity primary key,
  app_id       text,
  vacacion_id  text,
  servicio     text,
  titular      text,
  suplente     text,
  desde        text,
  hasta        text,
  asignado     text,
  creado_en    timestamptz default now()
);

-- 7) Finales de obra (eventos agendados por el admin)
create table if not exists finales_obra (
  id         bigint generated always as identity primary key,
  app_id     text,
  fecha      text,
  inicio     text,
  fin        text,
  direccion  text,
  empleados  text,
  nota       text,
  creado     text,
  tipo       text,
  serie_id   text,
  servicio   text,
  materiales text,
  creado_en  timestamptz default now()
);
-- Columnas para "Limpieza especial" (evento atado a un servicio existente):
--   servicio   = nombre del servicio al que pertenece (prefill de dirección)
--   materiales = aclaración de lo que se necesita para la actividad
-- Se agregaron sobre finales_obra ya existente vía Management API.
alter table finales_obra add column if not exists servicio   text;
alter table finales_obra add column if not exists materiales text;

-- 8) Faltas / Ausencias
create table if not exists ausencias (
  id            bigint generated always as identity primary key,
  app_id        text,
  empleado      text,
  fecha         text,
  servicio      text,
  motivo        text,
  clasificacion text,
  detectada     text,
  clasificada   text,
  creado_en     timestamptz default now()
);

-- 9) Tiempo extra (excedentes de salida a aprobar)
create table if not exists tiempo_extra (
  id         bigint generated always as identity primary key,
  app_id     text,
  empleado   text,
  fecha      text,
  servicio   text,
  entrada    text,
  salida     text,
  minutos    text,
  estado     text,
  detectada  text,
  resuelto   text,
  creado_en  timestamptz default now()
);

-- 10) Permisos ("llegar más tarde", etc.)
create table if not exists permisos (
  id          bigint generated always as identity primary key,
  app_id      text,
  empleado    text,
  fecha       text,
  servicio    text,
  tipo        text,
  hora        text,
  estado      text,
  solicitado  text,
  motivo      text,
  creado_en   timestamptz default now()
);

-- 11) Limpiezas de deptos (Solicitudes Deptos)
create table if not exists solicitudes_deptos (
  id                 bigint generated always as identity primary key,
  app_id             text,
  edificio           text,
  depto              text,
  estado             text,   -- Pendiente / Hecho / Supervisado
  fecha              text,
  desde              text,
  hasta              text,
  tareas             text,
  nota               text,
  creado             text,
  hecho_por          text,
  fecha_hecho        text,
  supervisado_por    text,
  fecha_supervisado  text,
  creado_en          timestamptz default now()
);

-- 12) Inventario de deptos (dotación fija + consumibles por depto)
create table if not exists inventario_deptos (
  id         bigint generated always as identity primary key,
  edificio   text,
  depto      text,
  item       text,
  cantidad   text,
  sin_stock  text,
  creado_en  timestamptz default now(),
  unique (edificio, depto, item)
);

-- 13) Control de inventario (chequeo del admin al limpiar)
create table if not exists control_inventario (
  id         bigint generated always as identity primary key,
  app_id     text,
  edificio   text,
  depto      text,
  fecha      text,
  hora       text,
  quien      text,
  detalle    text,
  faltantes  text,
  creado_en  timestamptz default now()
);

-- 14) Supervisiones (visitas del supervisor + checklist)
--     El checklist (10 ítems) va en "items" como JSON, más prolijo que 10 columnas.
create table if not exists supervisiones (
  id            bigint generated always as identity primary key,
  fecha         text,
  hora          text,
  supervisor    text,
  servicio      text,
  items         jsonb,
  observaciones text,
  latitud       text,
  longitud      text,
  link_gps      text,
  precision_m   text,
  creado_en     timestamptz default now()
);

-- Cambios de turno entre compañeros (un día puntual). Agregada 2026-12-09 vía
-- Management API. Estados: "Pendiente aceptación" -> "Pendiente aprobación" ->
-- "Aprobado" / "Rechazado".
create table if not exists public.cambios_turno (
  id bigint generated always as identity primary key,
  app_id text,
  solicitante text,
  serv_solicitante text,
  companero text,
  serv_companero text,
  fecha text,
  estado text,
  solicitado text,
  aceptado text,
  resuelto text,
  creado_en timestamptz default now()
);
alter table public.cambios_turno enable row level security;
grant all on table public.cambios_turno to service_role;

-- Overrides de horarios de servicios, editados desde la app (Fase 3, 2026-12-23).
-- `clave` = "empleado||servicio" (único). `dias` = JSON {dow:[inicio,fin]} (dow 0=Dom..6=Sáb).
-- El backend hace base (HORARIOS_BASE) + estos overrides en refreshHorarios().
create table if not exists public.horarios_override (
  id bigint generated always as identity primary key,
  clave       text unique not null,
  empleado    text,
  servicio    text,
  dias        text,
  actualizado text,
  creado_en   timestamptz default now()
);
alter table public.horarios_override enable row level security;
grant all on table public.horarios_override to service_role;

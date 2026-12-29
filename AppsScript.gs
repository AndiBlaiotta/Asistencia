// =====================================================================
// SCRIPT DE ASISTENCIA v4 — Google Apps Script
// =====================================================================
// Cada empleado tiene su propia hoja en la planilla con sus fichadas.
// Además hay una hoja "Materiales y productos" (grilla servicio x
// producto, vacío = disponible / "PEDIDO fecha" = bloqueado) y una hoja
// "Historial Pedidos" (log de cada pedido y cada recepción).
//
// Las contraseñas NUNCA se guardan ni viajan en texto plano: el cliente
// calcula un hash SHA-256 de la contraseña y este script lo compara
// contra el hash guardado acá. Todo pedido (login, registrar, historial,
// materiales, pedir, recibido, historialPedidos) se valida contra este
// hash antes de hacer cualquier cosa.
//
// INSTRUCCIONES:
// 1. Abrí el Apps Script (Extensiones → Apps Script en tu Google Sheet)
// 2. Reemplazá TODO el código con este
// 3. Guardá (Ctrl+S)
// 4. Implementar → Nueva implementación → Aplicación web
//    - Ejecutar como: Yo
//    - Acceso: Cualquier persona
// 5. Copiá la nueva URL y pegala en index.html (APPS_SCRIPT_URL)
// =====================================================================

const HEADERS = [
  "Fecha",
  "Servicio",
  "Dirección",
  "Tipo",
  "Hora",
  "Latitud",
  "Longitud",
  "Link GPS",
  "Precisión (m)",
  "Estado",
  "Motivo tardanza"
];

// Hojas que NO son de empleados (no llevan fichadas): se saltean al recorrer
// todas las hojas como si fueran de empleados (adminResumen, adminTardanzas).
const HOJAS_NO_EMPLEADO = ["Materiales y productos", "Historial Pedidos", "Auth",
                           "Vacaciones", "Coberturas", "Ausencias", "Permisos",
                           "Tiempo Extra", "Supervisiones", "Finales de obra",
                           "Solicitudes Deptos", "Inventario Deptos", "Control Inventario"];

// ---- Vacaciones / Coberturas ----
// "Vacaciones": una solicitud por fila (Pendiente/Aceptada/Rechazada).
// "Coberturas": qué servicio cubre qué suplente durante el período de una
// licencia aceptada (le habilita fichar ese servicio solo en esas fechas).
const VACAS_SHEET   = "Vacaciones";
const VACAS_HEADERS = ["ID", "Empleado", "Desde", "Hasta", "Días", "Estado", "Solicitado", "Resuelto", "Tipo"];
const COBERTURAS_SHEET   = "Coberturas";
const COBERTURAS_HEADERS = ["ID", "VacacionID", "Servicio", "Titular", "Suplente", "Desde", "Hasta", "Asignado"];
// "Finales de obra": eventos de Final de obra que programa el admin (fecha, hora,
// dirección) y asigna a uno o varios empleados. El empleado los ve apenas se
// cargan (anticipado) y el día del evento le aparece una tarjeta para fichar con
// la dirección ya cargada. Empleados = lista separada por " | ".
const FINALES_SHEET   = "Finales de obra";
const FINALES_HEADERS = ["ID", "Fecha", "Inicio", "Fin", "Dirección", "Empleados", "Nota", "Creado", "Tipo", "SerieID"];
// Tipos de evento que se agendan desde la misma pantalla. El "Tipo" (col 9) es el
// NOMBRE del servicio con que se ficha (debe estar en SERVICIOS_LIBRES). Filas
// viejas sin tipo = "Final de obra". El Final de obra se ficha SOLO desde el evento;
// la Suplencia fuera de TRAPO además deja disponible el botón manual libre.
const EVENTO_TIPOS = ["Final de obra", "Suplencias de servicios fuera de TRAPO"];

// ---- Clientes / Limpieza de departamentos temporarios (2026-11-06) ----
// Una clienta administra deptos temporarios en un edificio. Por cada depto hace
// una SOLICITUD de limpieza (qué tareas quiere + día y horario); nosotros vamos,
// cumplimos y marcamos "Hecho" → el ciclo se cierra y el depto queda LIBRE para
// la próxima solicitud (mismo criterio de 3 estados que los materiales). Config
// hardcodeada, como SERVICIOS/PRODUCTOS. V1 (2026-11-06): la vista de la clienta
// se prueba desde la cuenta admin; el login real de la clienta viene después.
// Clientes (rol propio, login por nombre). Cada edificio pertenece a un cliente
// (campo `cliente`). El cliente entra y ve SOLO sus edificios/deptos.
const CLIENTES = ["Milagros Salim"];
const CLIENTE_EDIFICIOS = [
  { cliente: "Milagros Salim", nombre: "Ravignani 2314, Palermo", codigo: "1485",
    deptos: ["101", "102", "201", "202", "401", "402", "501", "502", "701"] }
];
// Ítems de la checklist = el pedido de la clienta (qué quiere que hagamos).
// clave = lo que se guarda/muestra corto; detalle = descripción. Iguales para
// todos los deptos. (El ítem "Llaves y acceso" quedó afuera a pedido de Andi.)
// diario = tarea de rutina: el front tiene un botón "marcar todo lo diario" que
// selecciona todas las diario de una (todo menos "Limpieza profunda mensual").
const CHECKLIST_DEPTO = [
  { clave: "Baño",                          detalle: "Limpieza completa y desinfección.", diario: true },
  { clave: "Ropa blanca",                   detalle: "Cambio de sábanas y toallas, y cama tendida igual que en las fotos del aviso.", diario: true },
  { clave: "Cocina",                        detalle: "Limpieza, lavado de vajilla y limpieza por dentro de microondas, cafetera y pava.", diario: true },
  { clave: "Limpieza de horno",             detalle: "Limpieza del horno por dentro y las hornallas.", diario: true },
  { clave: "Heladera y residuos",           detalle: "Vaciar lo que dejaron los huéspedes y sacar la basura.", diario: true },
  { clave: "Pisos",                         detalle: "Aspirado o barrido y trapeado.", diario: true },
  { clave: "Vidrios",                       detalle: "Solo cara interior y lo que se alcanza desde el balcón.", diario: true },
  { clave: "Muebles",                       detalle: "Quitar el polvo de todas las superficies.", diario: true },
  { clave: "Reponer insumos que falten",    detalle: "Jabón, shampoo, acondicionador, 1 papel higiénico por baño y 1 rollo de cocina.", diario: true },
  { clave: "Reponer bolsas",                detalle: "Dejar bolsas de residuos.", diario: true },
  { clave: "Reponer café",                  detalle: "Dejar café.", diario: true },
  { clave: "Inspección y reporte",          detalle: "Daños, faltantes, objetos olvidados y cosas que no funcionan, con fotos para el dueño.", diario: true },
  { clave: "Limpieza profunda mensual",     detalle: "Horno, heladera a fondo, colchones, cortinas y vidrios exteriores (cotizada aparte).", diario: false }
];
const SOLICITUDES_SHEET   = "Solicitudes Deptos";
const SOLICITUDES_HEADERS = ["ID", "Edificio", "Depto", "Estado", "Fecha", "Desde",
  "Hasta", "Tareas", "Nota", "Creado", "Hecho por", "Fecha hecho",
  "Supervisado por", "Fecha supervisado"];

// ---- Inventario por depto (2026-11-25) ----
// Lista FIJA de ítems (igual para todos los deptos). La clienta y el admin
// cargan la CANTIDAD que debe haber de cada ítem en cada depto ("Inventario
// Deptos"). Al limpiar, el admin hace un CONTROL: anota lo encontrado vs lo
// declarado y queda registrado quién/cuándo + los faltantes ("Control Inventario").
// El inventario tiene DOS grupos (2026-12-01):
//  - FIJOS: dotación del depto (ropa, vajilla, etc.). Se carga una vez y queda
//    fija; se puede editar pero el front pide confirmación. Es lo que se controla
//    al limpiar (encontrado vs declarado).
//  - CONSUMIBLES: lo que se repone (jabón, shampoo, etc.). Cantidad por depto +
//    un flag "sin stock" por ítem/depto (botón del admin) que arma la lista de lo
//    que hay que comprar/reponer. NO entran en el control al limpiar.
const INVENTARIO_FIJOS = [
  "Juego de toalla y toallón",
  "Pie de baño",
  "Ropa de cama (sábana ajustable, sábana plana y 2 fundas de almohada)",
  "Fundas extra de almohadas",
  "Cubre edredón",
  "Repasadores",
  "Vasos",
  "Tazas",
  "Tenedor",
  "Cuchillo",
  "Cuchara"
];
const INVENTARIO_CONSUMIBLES = [
  "Reponer jabón",
  "Reponer shampoo",
  "Reponer acondicionador",
  "Reponer papel higiénico",
  "Reponer rollo de servilletas",
  "Reponer bolsas",
  "Reponer café"
];
const INVENTARIO_ITEMS = INVENTARIO_FIJOS.concat(INVENTARIO_CONSUMIBLES); // orden/validación
function esConsumibleInv(item) { return INVENTARIO_CONSUMIBLES.indexOf(item) !== -1; }
const INVENTARIO_SHEET    = "Inventario Deptos";
const INVENTARIO_HEADERS  = ["Edificio", "Depto", "Item", "Cantidad", "SinStock"];
const CONTROL_INV_SHEET   = "Control Inventario";
const CONTROL_INV_HEADERS = ["ID", "Edificio", "Depto", "Fecha", "Hora", "Quién", "Detalle", "Faltantes"];
function esItemInventario(item) { return INVENTARIO_ITEMS.indexOf(item) !== -1; }

// Tipos de licencia (van todos a la hoja "Vacaciones", campo Tipo). Solo
// "Vacaciones" consume días de cupo y tiene la regla de 7; el resto es por
// plazo (no descuenta días). Cualquier licencia Aceptada/Pendiente exime al
// empleado de generar faltas esos días (ver detectarAusencias).
const LICENCIA_TIPOS = ["Vacaciones", "Licencia médica", "Días de estudio", "Ausente con aviso"];

// ---- Permisos (día parcial) ----
// "Permisos": pedidos de llegar más tarde o retirarse antes un día puntual, con
// hora acordada. Una "Llegada más tarde" APROBADA mueve el horario de referencia
// de ese día/servicio (el cliente no marca "Tarde" si llega dentro de esa hora).
const PERMISOS_SHEET   = "Permisos";
const PERMISOS_HEADERS = ["ID", "Empleado", "Fecha", "Servicio", "Tipo", "Hora", "Estado", "Solicitado", "Motivo"];
const PERMISO_TIPOS    = ["Llegada más tarde", "Retiro anticipado"];

// Config de vacaciones por empleado. `alta` = fecha de ingreso (dd/MM/yyyy).
// `tomadasPrevias` = días ya tomados fuera del sistema (histórico, arranque).
// El cupo que le corresponde se calcula solo (ver cupoVacaciones):
//   - Con >= 1 año de antigüedad cumplido: 14 días × años cumplidos (renueva
//     cada aniversario del ingreso).
//   - En el primer año (todavía sin cumplir el año): 1 día cada 20 días
//     corridos desde el alta, con tope de 14.
// Cuando cambien las antigüedades/números, editar acá y redeployar.
const VACAS_DIAS_POR_ANIO = 14;
const VACAS_CONFIG = {
  "Maria Decimas":    { alta: "20/01/2025", tomadasPrevias: 7 },
  "Celeste Freire":   { alta: "01/04/2025", tomadasPrevias: 10 },
  "Rocio Medina":     { alta: "02/05/2025", tomadasPrevias: 7 },
  "Brisa Medina":     { alta: "16/03/2026", tomadasPrevias: 0 },
  "Sabrina Scarampo": { alta: "16/03/2026", tomadasPrevias: 0 },
  "Rebeca Ayala":     { alta: "15/05/2026", tomadasPrevias: 0 },
  "Alejandro Jelvez": { alta: "01/06/2026", tomadasPrevias: 0 },
  "Milagros Acuña":   { alta: "01/07/2026", tomadasPrevias: 0 },
  "Milagros Jelvez":  { alta: "16/11/2026", tomadasPrevias: 0 }
};

// ---- Ausencias (faltas): días/servicios que le tocaban y no fichó ----
const AUSENCIAS_SHEET   = "Ausencias";
const AUSENCIAS_HEADERS = ["ID", "Empleado", "Fecha", "Servicio", "Motivo", "Clasificación", "Detectada", "Clasificada"];
// Desde cuándo se empiezan a detectar faltas (para no traer histórico viejo).
// Formato dd/MM/yyyy. Mover si se quiere arrancar antes/después.
const AUSENCIAS_DESDE = "05/08/2026";
// Ventana máxima hacia atrás (días) que se revisa en cada detección.
const AUSENCIAS_LOOKBACK_DIAS = 60;

// Alta de un servicio para un empleado (dd/MM/yyyy). Cuando se suma un servicio
// nuevo a HORARIOS, la detección de ausencias NO debe marcar los días anteriores
// a que ese servicio realmente arrancó. Key = "Empleado|Servicio". Los turnos
// (y las faltas) de ese servicio recién cuentan desde esta fecha; las ausencias
// registradas antes se borran solas en la próxima detección.
const SERVICIOS_DESDE = {
  "Alejandro Jelvez|Del Cimarron": "26/09/2026",
  // Reasignación de servicios de Alejandro (cutover 02/11/2026). Las altas nuevas
  // evitan faltas retroactivas; el front además oculta el servicio hasta esta fecha.
  "Milagros Acuña|Rivadavia": "02/11/2026",
  "Milagros Acuña|Del Himno": "02/11/2026",
  "Milagros Acuña|Garcia Silva": "02/11/2026",
  "Milagros Acuña|Suipacha": "02/11/2026",
  "Rebeca Ayala|Jonte": "02/11/2026",
  "Maria Decimas|Arredondo": "02/11/2026"
};
function servicioDesdeInt(empleado, servicio) {
  const f = SERVICIOS_DESDE[empleado + "|" + servicio];
  return f ? fechaAInt(f) : NaN;
}

// Servicios en pausa "hasta nuevo aviso": no se pueden fichar ni generan faltas,
// pero siguen visibles en el panel de administradores (el front sigue mostrando
// el servicio en SERVICIOS con `pausado: true`). Key = "Empleado|Servicio".
const SERVICIOS_PAUSADOS = {
};
function servicioPausado(empleado, servicio) {
  return SERVICIOS_PAUSADOS[empleado + "|" + servicio] === true;
}

// ---- Tiempo extra por fichada (salida más allá de la duración asignada) ----
// Al marcar la SALIDA de un servicio regular, si (salida − entrada) supera la
// duración programada del turno por al menos TIEMPO_EXTRA_MIN minutos, se
// registra un "Tiempo extra" en estado Pendiente. El admin lo Aprueba (entra en
// la planilla de novedades) o lo Anula. Distinto del reporte semanal
// horasExtraDe/novedadesDe (excedente sobre contrato), que sigue automático.
const TIEMPO_EXTRA_SHEET   = "Tiempo Extra";
const TIEMPO_EXTRA_HEADERS = ["ID", "Empleado", "Fecha", "Servicio", "Entrada", "Salida", "Minutos", "Estado", "Detectada", "Resuelto"];
const TIEMPO_EXTRA_MIN     = 30; // umbral mínimo (min) para contar tiempo extra
// Desde cuándo se empieza a contabilizar (dd/MM/yyyy): las salidas anteriores se
// ignoran (no se registra tiempo extra viejo).
const TIEMPO_EXTRA_DESDE   = "01/09/2026";
// Mientras se valida, el tiempo extra SOLO lo ven los administradores. Al ponerlo
// en true, el empleado también lo ve (badge en su historial + aviso al fichar).
const TIEMPO_EXTRA_VISIBLE_EMPLEADO = true;

// Lista maestra de productos/materiales (filas de "Materiales y productos").
// Orden ALFABÉTICO (pedido de Andi, 2026-11-02): la lista se muestra ordenada
// en la selección del empleado y en el editor por lugar del admin (ambos usan el
// endpoint "materiales", que mapea este array). El resumen del admin y la planilla
// de descarga ordenan por su cuenta (localeCompare). Mantener alfabético al agregar.
const PRODUCTOS = [
  'Balde plástico reforzado 13 lts',
  'Blem para muebles',
  'Bolsa de consorcio 90x120 50 unidades',
  'Desengrasante Cocina Cif ultra rapido x 5 lts',
  'Desengrasante multiuso "QM" 5 lts',
  'Desinfectante amonio cuaternario Antibactervid19 x 5 lt',
  'Desodorante de ambiente "Odorite"',
  'Desodorante para piso "Starbel" 5 lts',
  'Detergente limón "Starbel" 5 lts',
  'Escobillón grande "Fede"',
  'Guantes "Steff"',
  'Guantes institucionales negros super reforzados "Jorgito"',
  'Lavandina "Starbel" 5 lts',
  'Limpia vidrios "QM" 5 lts',
  'Pano microfibra "Sina"',
  'Prod. ascensor/metales "Venus" 425ml',
  'Rejilla "Fibran Sur" semipesada',
  'Secador reforzado blanco "SG" N 40',
  'Trapo piso consorcio gris "Fibran Sur"'
];

// Productos que aparecen SOLO en ciertos servicios (además de los globales de
// PRODUCTOS). Pedido de Andi (2026-11-02): Consultorios Médicos tiene 3 extra.
// Clave = nombre exacto del servicio (ver SERVICIOS en index.html).
const PRODUCTOS_POR_SERVICIO = {
  "Consultorios Médicos": [
    'Lavandina en gel "QM" x 600ml',
    'Desinfectante Antibacterial en gel Cif x 2 kg',
    'Pala plástica c/cabo fijo colores',
    'Desinfectante en aerosol Original "Lysoform" x 420 cc'
  ]
};

// Lista de productos disponible para un servicio: los globales + los extra del
// servicio, en orden alfabético. esProductoValido() valida pedidos/compras.
function productosDeServicio(servicio) {
  return PRODUCTOS.concat(PRODUCTOS_POR_SERVICIO[servicio] || [])
                  .sort(function (a, b) { return a.localeCompare(b); });
}
function esProductoValido(servicio, producto) {
  return productosDeServicio(servicio).indexOf(producto) !== -1;
}

const HIST_PEDIDOS_HEADERS = ["Fecha", "Hora", "Empleado", "Servicio", "Producto", "Acción", "Cantidad"];

// ============================================================
// AUTENTICACIÓN (self-service, con caducidad)
// ============================================================
// Los NOMBRES no son secretos (ya están en el frontend). Las CREDENCIALES sí:
// viven en la hoja "Auth" (privada) como HMAC-SHA256(pepper, hashDelCliente),
// con el pepper guardado en Script Properties (fuera del repo público). El
// cliente manda SHA-256(password); el server nunca ve la contraseña en claro.
// Cada usuario elige/cambia su propia contraseña; caduca a los 90 días.

const EMPLEADOS = [
  "Maria Decimas", "Celeste Freire", "Rocio Medina", "Brisa Medina",
  "Sabrina Scarampo", "Rebeca Ayala", "Alejandro Jelvez", "Milagros Acuña",
  "Milagros Jelvez"
];
const ADMINS = ["Andrés Blaiotta", "Martín Fiorentino"];

// Supervisores: visitan los servicios (menos Acorus), puntúan con una checklist
// y retiran los materiales comprados. Rol DOBLE previsto para Alejandro (sigue en
// EMPLEADOS y además supervisor). Ver front (SUPERVISORES duplicado) y hoja
// "Supervisiones". Cambiar = tocar ambos.
// ACTIVO desde 2026-10-31: Alejandro Jelvez tiene el rol (sigue como empleado +
// supervisor). Ve la pestaña "🔍 Supervisión" (visitas/checklist + retirar
// materiales). Espejo en el front (index.html). Cambiar = tocar ambos.
const SUPERVISORES = ["Alejandro Jelvez"];

// Empleados habilitados a OPERAR los deptos temporarios desde su propio login:
// fichan entrada/salida en el depto (día agendado), marcan la limpieza "Hecho" y
// ven la lista de deptos. Espejo de DEPTOS_PERSONAS en el front. Por ahora Alejandro
// (supervisor) + Milagros Jelvez (comodín). La certificación "Supervisado" la hace
// solo el supervisor/admin (ver supervisarLimpieza).
const DEPTOS_PERSONAS = ["Alejandro Jelvez", "Milagros Jelvez"];
function esDeptoPersona(u) { return DEPTOS_PERSONAS.indexOf(u) !== -1; }
// Una fichada de depto se reconoce por el prefijo del nombre del servicio
// ("Depto <n> · <edificio>"). Se trata como LIBRE: sin tope de horario, varias por
// día, no genera faltas y sus horas REALES suman al total semanal.
function esFichadaDepto(servicio) { return /^Depto .+ · /.test((servicio || "").toString()); }

// Servicios que el supervisor NO visita (los deja fuera de su lista y del control
// de visitas semanales).
const SERVICIOS_SIN_SUPERVISION = ["Acorus"];

// Ítems de la checklist de supervisión (mismos para todos los servicios) y los
// niveles válidos. "N/A" = el ítem no aplica a ese lugar (ej. ascensor en una casa).
const SUPERVISION_ITEMS = [
  "Limpieza", "Baño", "Vidrios", "Exterior", "Escaleras", "Ascensor",
  "Orden y presentación general", "Uso correcto de materiales",
  "Presentación del empleado", "Cumplimiento del horario"
];
const SUPERVISION_NIVELES = ["MAL", "PUEDE MEJORAR", "BIEN", "EXCELENTE", "N/A"];
const SUPERVISION_HEADERS = ["Fecha", "Hora", "Supervisor", "Servicio"]
  .concat(SUPERVISION_ITEMS)
  .concat(["Observaciones", "Latitud", "Longitud", "Link GPS", "Precisión (m)"]);

// Servicios "libres": sin horario fijo, con dirección variable escrita al
// fichar, EXENTOS de la regla de una fichada por día (Regla D) y disponibles
// para TODOS los empleados por encima de sus servicios. Duplicado a propósito
// en index.html (front, como SERVICIOS_EXTRA). Cambiar = tocar ambos.
// "Suplencias" (nombre viejo) se mantiene para que las fichadas históricas
// guardadas con ese nombre sigan contando como libres (hoy el botón se llama
// "Suplencias de servicios fuera de TRAPO").
const SERVICIOS_LIBRES = ["Horas Extras", "Suplencias",
                          "Suplencias de servicios fuera de TRAPO", "Final de obra",
                          "Servicios extra dentro del horario"];

// La contraseña caduca a los 90 días: en el próximo login el sistema obliga
// a elegir una nueva.
const PASSWORD_MAX_AGE_DAYS = 90;

const AUTH_SHEET   = "Auth";
const AUTH_HEADERS = ["Usuario", "Credencial", "FechaCambio", "CambioObligatorio"];

// Hashes viejos (SHA-256) SOLO para la migración: sirven para sembrar la hoja
// Auth (setupAuth) y como fallback hasta que cada usuario cambie su clave. Ya
// están en la historia pública de git; se vuelven inútiles apenas cada uno
// rota su contraseña. Se pueden borrar cuando todos hayan migrado.
const LEGACY_HASH = {
  "Maria Decimas":     "626e3c805e77eeb472c42c6be607be2af7ac5c08fd7050f278e0330fe81abf57",
  "Celeste Freire":    "22a9067d9bbd2104e0be07c6cc05be1de74d583ff4c2143248d2b67ca8c9f52f",
  "Rocio Medina":      "2131c65bf715f3f1af43a56f798b5c2722b69aa25b0471a86b8b71501e458d47",
  "Brisa Medina":      "63fb746a9789963a9f31559a34ba63475eb096e6c4c08399c107f7bba18eb847",
  "Sabrina Scarampo":  "8958b734a4f493cf3f7183d30975ac96fac11cab265cd6bbf49acc51888c726f",
  "Rebeca Ayala":      "49442a8bccaa5b9c6ce95da7c7c16362c2cba5a7154ade43569894f8eaad3f69",
  "Alejandro Jelvez":  "9224bad05c7df15aa6deba13ff6e66172d0834604362ca34872d8e0d29d1768f",
  "Andrés Blaiotta":   "6487cd4b9c7bef8e1b25608d4b833726299c8e4fb59713ee9d21ead1e1958865",
  "Martín Fiorentino": "81cd05e8571da7b0e1e3ff4ec60923852c3d387b2c28e84c0dd749de6f2fbd36",
  // Milagros Acuña: contraseña inicial "milagros123" (la cambia sí o sí en su
  // primer login, porque setupAuth la siembra con "cambio obligatorio").
  "Milagros Acuña":    "092af857f5f8db337c4b44375ea6672c1e80399fe86dda8708d5f58d16ce03f3",
  // Milagros Jelvez (comodín): contraseña provisoria "jelvez2026" (la cambia en su
  // primer login: el fallback de LEGACY_HASH la marca con "cambio obligatorio").
  "Milagros Jelvez":   "1fddb120bea106ae2fc4d3e45ad39f4ed4b3717e1650dec278d64527a97a6145",
  // Milagros Salim (CLIENTE): contraseña provisoria "salim2026". La cambia sí o sí
  // en su primer login (el fallback la marca con "cambio obligatorio"). Es de un
  // solo uso: al cambiarla queda en la hoja Auth y este hash deja de usarse.
  "Milagros Salim":    "788ed3912552b40d766cbfa52a32953b6ef481985c70d3c968b69a85a87aee23"
};

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---- Caché de respuestas pesadas (CacheService) ----
// Guarda por unos segundos el resultado ya armado de los reportes de admin que
// recorren todas las hojas (resumen, tardanzas, novedades, horas extra), para
// que la 2ª consulta no vuelva a leer toda la planilla. Datos globales (iguales
// para todos los admins), así que la key no lleva usuario. CacheService topa en
// 100 KB por key: si el JSON es más grande, no se cachea (se devuelve fresco).
const CACHE_TTL_REPORTES = 45; // segundos
function cacheGet(key) {
  try {
    const s = CacheService.getScriptCache().get(key);
    return s ? JSON.parse(s) : null;
  } catch (e) { return null; }
}
function cachePut(key, obj, ttl) {
  try {
    const s = JSON.stringify(obj);
    if (s.length < 95000) CacheService.getScriptCache().put(key, s, ttl || CACHE_TTL_REPORTES);
  } catch (e) { /* si no entra o falla, seguimos sin cache */ }
}
// Devuelve el resultado cacheado o lo calcula con compute(), lo cachea y lo
// devuelve. compute() debe devolver el objeto a serializar con jsonOut.
function cachedJson(key, ttl, compute) {
  const hit = cacheGet(key);
  if (hit) return jsonOut(hit);
  const res = compute();
  cachePut(key, res, ttl);
  return jsonOut(res);
}
// Invalida los reportes cacheados cuando cambian los datos de fichadas
// (fichar, anular, cargar fichada, aprobar/anular tiempo extra), así el admin
// ve el cambio al instante y no espera al TTL.
function invalidarReportes() {
  try {
    CacheService.getScriptCache().removeAll(
      ["rep:resumen", "rep:tardanzas", "rep:novedades", "rep:horasextra"]);
  } catch (e) { /* noop */ }
}

// Pepper secreto (Script Properties). setupAuth() lo crea si no existe.
function getPepper() {
  return PropertiesService.getScriptProperties().getProperty("AUTH_PEPPER");
}

// Credencial que se guarda/compara: HMAC-SHA256(pepper, hashDelCliente) en
// base64. Devuelve null si todavía no hay pepper configurado.
function credencial(clientHash) {
  const pepper = getPepper();
  if (!pepper) return null;
  return Utilities.base64Encode(
    Utilities.computeHmacSha256Signature(clientHash, pepper)
  );
}

// Comparación en tiempo constante (no filtra info por timing).
function tiempoConstanteIgual(a, b) {
  a = (a || "").toString();
  b = (b || "").toString();
  if (a.length !== b.length) return false;
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return dif === 0;
}

function getAuthSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(AUTH_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(AUTH_SHEET);
    sheet.appendRow(AUTH_HEADERS);
    sheet.getRange(1, 1, 1, AUTH_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(2, 320);
  }
  return sheet;
}

// Lee la hoja Auth a un mapa usuario -> {cred, fecha, obligatorio, row}.
function leerAuth() {
  const sheet = getAuthSheet();
  const map = {};
  const last = sheet.getLastRow();
  if (last <= 1) return { sheet, map };
  const data = sheet.getRange(2, 1, last - 1, AUTH_HEADERS.length).getValues();
  data.forEach((r, i) => {
    const usuario = (r[0] || "").toString();
    if (!usuario) return;
    map[usuario] = {
      cred:        (r[1] || "").toString(),
      fecha:       (r[2] || "").toString(),
      obligatorio: r[3] === true || (r[3] || "").toString().toLowerCase() === "true",
      row:         i + 2
    };
  });
  return { sheet, map };
}

// Mapa de Auth CACHEADO (solo lectura, para verificarUsuario/checkAuth). Evita
// abrir el Google Sheet en CADA request autenticado (el login y todo checkAuth lo
// llaman) — eso era el cuello de botella bajo contención de la planilla. TTL corto;
// se invalida al cambiar una contraseña (ver guardarCredencial). 2026-12-03.
const AUTH_CACHE_KEY = "authmap_v2"; // v2 = leído de Supabase (v1 era del Sheet)
const AUTH_CACHE_TTL = 60; // segundos
function leerAuthMapCached() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(AUTH_CACHE_KEY);
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* cae a releer */ } }
  const map = {};
  supaSelect_("usuarios", "select=usuario,credencial,fecha_cambio,cambio_obligatorio").forEach(function (r) {
    const u = (r.usuario || "").toString();
    if (!u) return;
    map[u] = {
      cred:        (r.credencial || "").toString(),
      fecha:       (r.fecha_cambio || "").toString(),
      obligatorio: r.cambio_obligatorio === true || (r.cambio_obligatorio || "").toString().toLowerCase() === "true"
    };
  });
  try { cache.put(AUTH_CACHE_KEY, JSON.stringify(map), AUTH_CACHE_TTL); } catch (e) { /* noop */ }
  return map;
}
function invalidarAuthCache() {
  try { CacheService.getScriptCache().remove(AUTH_CACHE_KEY); } catch (e) { /* noop */ }
}

// ============================================================================
// CONEXIÓN A LA BASE NUEVA (Supabase)  ·  Migración B1 (en construcción)
// La URL del proyecto y la CLAVE SECRETA viven en Script Properties
// (SUPABASE_URL / SUPABASE_KEY), NUNCA en el repo. Todavía NO se usa en el flujo
// real: por ahora solo sirve para probar que la app puede hablar con la base.
// ============================================================================
function supaConfig_() {
  const p = PropertiesService.getScriptProperties();
  return {
    url: (p.getProperty("SUPABASE_URL") || "").replace(/\/+$/, ""),
    key: p.getProperty("SUPABASE_KEY") || ""
  };
}
function supaFetch_(pathAndQuery, options) {
  const cfg = supaConfig_();
  if (!cfg.url || !cfg.key) throw new Error("Faltan SUPABASE_URL / SUPABASE_KEY en Script Properties");
  const opt = options || {};
  const resp = UrlFetchApp.fetch(cfg.url + "/rest/v1/" + pathAndQuery, {
    method: opt.method || "get",
    contentType: "application/json",
    headers: Object.assign({ "apikey": cfg.key, "Authorization": "Bearer " + cfg.key }, opt.headers || {}),
    payload: opt.payload != null ? JSON.stringify(opt.payload) : null,
    muteHttpExceptions: true
  });
  return { code: resp.getResponseCode(), body: resp.getContentText() };
}
// SELECT -> array de objetos. query ej: "usuario=eq.Juan&limit=1".
function supaSelect_(table, query) {
  const r = supaFetch_(table + (query ? "?" + query : ""), {});
  if (r.code < 200 || r.code >= 300) throw new Error("select " + table + " HTTP " + r.code + ": " + r.body);
  try { return JSON.parse(r.body || "[]"); } catch (e) { return []; }
}
// INSERT (uno o varios). Devuelve lo insertado si returning=true.
function supaInsertRet_(table, rowOrRows, returning) {
  const r = supaFetch_(table, {
    method: "post", payload: Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows],
    headers: { "Prefer": returning ? "return=representation" : "return=minimal" }
  });
  if (r.code < 200 || r.code >= 300) throw new Error("insert " + table + " HTTP " + r.code + ": " + r.body);
  if (!returning) return null;
  try { return JSON.parse(r.body || "[]"); } catch (e) { return []; }
}
// UPSERT (inserta o actualiza si choca la clave on_conflict).
function supaUpsert_(table, row, onConflict) {
  const r = supaFetch_(table + (onConflict ? "?on_conflict=" + onConflict : ""), {
    method: "post", payload: [row],
    headers: { "Prefer": "resolution=merge-duplicates,return=minimal" }
  });
  if (r.code < 200 || r.code >= 300) throw new Error("upsert " + table + " HTTP " + r.code + ": " + r.body);
}
// UPDATE con filtro. patch = objeto de columnas a cambiar.
function supaUpdate_(table, query, patch) {
  const r = supaFetch_(table + "?" + query, {
    method: "patch", payload: patch, headers: { "Prefer": "return=minimal" }
  });
  if (r.code < 200 || r.code >= 300) throw new Error("update " + table + " HTTP " + r.code + ": " + r.body);
}
// DELETE con filtro.
function supaDelete_(table, query) {
  const r = supaFetch_(table + "?" + query, { method: "delete", headers: { "Prefer": "return=minimal" } });
  if (r.code < 200 || r.code >= 300) throw new Error("delete " + table + " HTTP " + r.code + ": " + r.body);
}
// Escapa un valor para un filtro eq. de PostgREST (encode de URL).
function supaEq_(v) { return encodeURIComponent((v == null ? "" : v).toString()); }

// Lectores centrales de otras tablas, como array-de-arrays en el ORDEN de las
// columnas de la hoja vieja (reemplazan a getXSheet().getRange(...).getValues()
// sin cambiar la lógica posicional que los consume). La "ID" vieja = app_id.
function vacacionesVals_() {
  return supaSelect_("vacaciones",
    "order=id&select=app_id,empleado,desde,hasta,dias,estado,solicitado,resuelto,tipo")
    .map(function (r) {
      return [r.app_id, r.empleado, r.desde, r.hasta, r.dias, r.estado, r.solicitado, r.resuelto, r.tipo]
        .map(function (v) { return v == null ? "" : v; });
    });
}
function coberturasVals_() {
  return supaSelect_("coberturas",
    "order=id&select=app_id,vacacion_id,servicio,titular,suplente,desde,hasta,asignado")
    .map(function (r) {
      return [r.app_id, r.vacacion_id, r.servicio, r.titular, r.suplente, r.desde, r.hasta, r.asignado]
        .map(function (v) { return v == null ? "" : v; });
    });
}
function solicitudesVals_() {
  return supaSelect_("solicitudes_deptos",
    "order=id&select=app_id,edificio,depto,estado,fecha,desde,hasta,tareas,nota,creado,hecho_por,fecha_hecho,supervisado_por,fecha_supervisado")
    .map(function (r) {
      return [r.app_id, r.edificio, r.depto, r.estado, r.fecha, r.desde, r.hasta, r.tareas,
              r.nota, r.creado, r.hecho_por, r.fecha_hecho, r.supervisado_por, r.fecha_supervisado]
        .map(function (v) { return v == null ? "" : v; });
    });
}
// Prueba de conexión: lee (vacío) de la tabla fichadas. HTTP 200 = conectó bien.
// Se puede correr a mano desde el editor (autoriza el permiso de salida a internet)
// o por la web (?action=supaPing).
function supaPing() {
  try {
    const r = supaFetch_("fichadas?select=id&limit=1");
    Logger.log("Supabase HTTP " + r.code + " · body: " + r.body);
    return { ok: r.code === 200, http: r.code, body: r.body };
  } catch (e) {
    Logger.log("Error de conexión: " + e);
    return { ok: false, error: e.toString() };
  }
}

// ============================================================================
// MIGRACIÓN Sheet -> Supabase (one-time, correr A MANO desde el editor)
// Copia cada hoja a su tabla. Re-ejecutable: borra la tabla y recarga, nunca
// duplica. NO toca el Sheet ni la app viva. Correr: migrarTodo() y mirar el log.
// Falta: la grilla "Materiales y productos" (estado actual) — se hace aparte.
// ============================================================================
function _c_(v) {                      // celda -> texto o null
  const x = fmtCell(v);
  return (x === "" || x == null) ? null : x.toString();
}
function _sheetRows_(nombre, ncols) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nombre);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, ncols).getValues();
}
function supaInsert_(table, rows) {
  if (!rows || !rows.length) return 0;
  let total = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const r = supaFetch_(table, { method: "post", payload: chunk, headers: { "Prefer": "return=minimal" } });
    if (r.code < 200 || r.code >= 300) throw new Error("insert " + table + " HTTP " + r.code + ": " + r.body);
    total += chunk.length;
  }
  return total;
}
function supaDeleteAll_(table) {
  const q = (table === "usuarios") ? "usuario=not.is.null" : "id=gt.0";
  const r = supaFetch_(table + "?" + q, { method: "delete", headers: { "Prefer": "return=minimal" } });
  if (r.code < 200 || r.code >= 300) throw new Error("delete " + table + " HTTP " + r.code + ": " + r.body);
}

function migrarUsuarios() {
  supaDeleteAll_("usuarios");
  const rows = _sheetRows_(AUTH_SHEET, AUTH_HEADERS.length).map(r => ({
    usuario: _c_(r[0]), credencial: _c_(r[1]), fecha_cambio: _c_(r[2]), cambio_obligatorio: _c_(r[3])
  })).filter(x => x.usuario);
  return supaInsert_("usuarios", rows);
}
function migrarFichadas() {
  supaDeleteAll_("fichadas");
  let total = 0;
  EMPLEADOS.forEach(emp => {
    const rows = _sheetRows_(emp, HEADERS.length).map(r => ({
      empleado: emp, fecha: _c_(r[0]), servicio: _c_(r[1]), direccion: _c_(r[2]), tipo: _c_(r[3]),
      hora: _c_(r[4]), latitud: _c_(r[5]), longitud: _c_(r[6]), link_gps: _c_(r[7]),
      precision_m: _c_(r[8]), estado: _c_(r[9]), motivo_tardanza: _c_(r[10])
    })).filter(x => x.fecha || x.servicio);
    total += supaInsert_("fichadas", rows);
  });
  return total;
}
function migrarHistorialPedidos() {
  supaDeleteAll_("historial_pedidos");
  const rows = _sheetRows_("Historial Pedidos", HIST_PEDIDOS_HEADERS.length).map(r => ({
    fecha: _c_(r[0]), hora: _c_(r[1]), empleado: _c_(r[2]), servicio: _c_(r[3]),
    producto: _c_(r[4]), accion: _c_(r[5]), cantidad: _c_(r[6])
  }));
  return supaInsert_("historial_pedidos", rows);
}
// Grilla "Materiales y productos" (servicio col × producto fila) -> tabla materiales
// (una fila por celda NO disponible).
function migrarMateriales() {
  supaDeleteAll_("materiales");
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Materiales y productos");
  if (!sh || sh.getLastRow() < 2 || sh.getLastColumn() < 3) return 0;
  const grid = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  const header = grid[0];
  const rows = [];
  for (let c = 1; c < header.length; c++) {
    const servicio = (header[c] || "").toString();
    if (servicio === "" || servicio === "Total" || servicio === "Producto") continue;
    for (let r = 1; r < grid.length; r++) {
      const producto = (grid[r][0] || "").toString();
      if (!producto) continue;
      const est = parseEstadoCelda(grid[r][c]);
      if (est.estado === "disponible") continue;
      rows.push({ servicio: servicio, producto: producto, estado: est.estado,
                  cantidad: String(est.cantidad || ""), fecha: est.fecha || "" });
    }
  }
  return supaInsert_("materiales", rows);
}
function migrarVacaciones() {
  supaDeleteAll_("vacaciones");
  const rows = _sheetRows_(VACAS_SHEET, VACAS_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), empleado: _c_(r[1]), desde: _c_(r[2]), hasta: _c_(r[3]), dias: _c_(r[4]),
    estado: _c_(r[5]), solicitado: _c_(r[6]), resuelto: _c_(r[7]), tipo: _c_(r[8])
  })).filter(x => x.app_id || x.empleado);
  return supaInsert_("vacaciones", rows);
}
function migrarCoberturas() {
  supaDeleteAll_("coberturas");
  const rows = _sheetRows_(COBERTURAS_SHEET, COBERTURAS_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), vacacion_id: _c_(r[1]), servicio: _c_(r[2]), titular: _c_(r[3]),
    suplente: _c_(r[4]), desde: _c_(r[5]), hasta: _c_(r[6]), asignado: _c_(r[7])
  })).filter(x => x.app_id || x.servicio);
  return supaInsert_("coberturas", rows);
}
function migrarFinales() {
  supaDeleteAll_("finales_obra");
  const rows = _sheetRows_(FINALES_SHEET, FINALES_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), fecha: _c_(r[1]), inicio: _c_(r[2]), fin: _c_(r[3]), direccion: _c_(r[4]),
    empleados: _c_(r[5]), nota: _c_(r[6]), creado: _c_(r[7]), tipo: _c_(r[8]), serie_id: _c_(r[9])
  })).filter(x => x.app_id || x.fecha);
  return supaInsert_("finales_obra", rows);
}
function migrarAusencias() {
  supaDeleteAll_("ausencias");
  const rows = _sheetRows_(AUSENCIAS_SHEET, AUSENCIAS_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), empleado: _c_(r[1]), fecha: _c_(r[2]), servicio: _c_(r[3]),
    motivo: _c_(r[4]), clasificacion: _c_(r[5]), detectada: _c_(r[6]), clasificada: _c_(r[7])
  })).filter(x => x.app_id || x.empleado);
  return supaInsert_("ausencias", rows);
}
function migrarTiempoExtra() {
  supaDeleteAll_("tiempo_extra");
  const rows = _sheetRows_(TIEMPO_EXTRA_SHEET, TIEMPO_EXTRA_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), empleado: _c_(r[1]), fecha: _c_(r[2]), servicio: _c_(r[3]), entrada: _c_(r[4]),
    salida: _c_(r[5]), minutos: _c_(r[6]), estado: _c_(r[7]), detectada: _c_(r[8]), resuelto: _c_(r[9])
  })).filter(x => x.app_id || x.empleado);
  return supaInsert_("tiempo_extra", rows);
}
function migrarPermisos() {
  supaDeleteAll_("permisos");
  const rows = _sheetRows_(PERMISOS_SHEET, PERMISOS_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), empleado: _c_(r[1]), fecha: _c_(r[2]), servicio: _c_(r[3]), tipo: _c_(r[4]),
    hora: _c_(r[5]), estado: _c_(r[6]), solicitado: _c_(r[7]), motivo: _c_(r[8])
  })).filter(x => x.app_id || x.empleado);
  return supaInsert_("permisos", rows);
}
function migrarSolicitudesDeptos() {
  supaDeleteAll_("solicitudes_deptos");
  const rows = _sheetRows_(SOLICITUDES_SHEET, SOLICITUDES_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), edificio: _c_(r[1]), depto: _c_(r[2]), estado: _c_(r[3]), fecha: _c_(r[4]),
    desde: _c_(r[5]), hasta: _c_(r[6]), tareas: _c_(r[7]), nota: _c_(r[8]), creado: _c_(r[9]),
    hecho_por: _c_(r[10]), fecha_hecho: _c_(r[11]), supervisado_por: _c_(r[12]), fecha_supervisado: _c_(r[13])
  })).filter(x => x.app_id || x.edificio);
  return supaInsert_("solicitudes_deptos", rows);
}
function migrarInventarioDeptos() {
  supaDeleteAll_("inventario_deptos");
  const rows = _sheetRows_(INVENTARIO_SHEET, INVENTARIO_HEADERS.length).map(r => ({
    edificio: _c_(r[0]), depto: _c_(r[1]), item: _c_(r[2]), cantidad: _c_(r[3]), sin_stock: _c_(r[4])
  })).filter(x => x.edificio && x.item);
  return supaInsert_("inventario_deptos", rows);
}
function migrarControlInventario() {
  supaDeleteAll_("control_inventario");
  const rows = _sheetRows_(CONTROL_INV_SHEET, CONTROL_INV_HEADERS.length).map(r => ({
    app_id: _c_(r[0]), edificio: _c_(r[1]), depto: _c_(r[2]), fecha: _c_(r[3]), hora: _c_(r[4]),
    quien: _c_(r[5]), detalle: _c_(r[6]), faltantes: _c_(r[7])
  })).filter(x => x.app_id || x.edificio);
  return supaInsert_("control_inventario", rows);
}
function migrarSupervisiones() {
  supaDeleteAll_("supervisiones");
  const nItems = SUPERVISION_ITEMS.length;
  const rows = _sheetRows_("Supervisiones", SUPERVISION_HEADERS.length).map(r => {
    const items = {};
    SUPERVISION_ITEMS.forEach((it, i) => { items[it] = _c_(r[4 + i]); });
    const base = 4 + nItems; // Observaciones, Latitud, Longitud, Link GPS, Precisión
    return {
      fecha: _c_(r[0]), hora: _c_(r[1]), supervisor: _c_(r[2]), servicio: _c_(r[3]),
      items: items, observaciones: _c_(r[base]), latitud: _c_(r[base + 1]),
      longitud: _c_(r[base + 2]), link_gps: _c_(r[base + 3]), precision_m: _c_(r[base + 4])
    };
  }).filter(x => x.fecha || x.servicio);
  return supaInsert_("supervisiones", rows);
}

// Orquestador: corré ESTA y mirá el Registro de ejecución.
function migrarTodo() {
  const pasos = [
    ["usuarios", migrarUsuarios], ["fichadas", migrarFichadas],
    ["historial_pedidos", migrarHistorialPedidos], ["materiales", migrarMateriales],
    ["vacaciones", migrarVacaciones],
    ["coberturas", migrarCoberturas], ["finales_obra", migrarFinales],
    ["ausencias", migrarAusencias], ["tiempo_extra", migrarTiempoExtra],
    ["permisos", migrarPermisos], ["solicitudes_deptos", migrarSolicitudesDeptos],
    ["inventario_deptos", migrarInventarioDeptos], ["control_inventario", migrarControlInventario],
    ["supervisiones", migrarSupervisiones]
  ];
  const out = [];
  pasos.forEach(p => {
    try { out.push("OK  " + p[0] + ": " + p[1]() + " filas"); }
    catch (e) { out.push("ERR " + p[0] + ": " + e); }
  });
  const msg = out.join("\n");
  Logger.log(msg);
  return msg;
}

function passwordVencida(fechaStr) {
  const m = (fechaStr || "").toString().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return true; // sin fecha válida -> tratar como vencida
  const fecha = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const dias = (new Date() - fecha) / (1000 * 60 * 60 * 24);
  return dias > PASSWORD_MAX_AGE_DAYS;
}

// Verifica la credencial de un usuario. Devuelve { ok, mustChange }.
function verificarUsuario(usuario, clientHash) {
  if (!usuario || !clientHash) return { ok: false };
  const map = leerAuthMapCached();   // cacheado: no abre el Sheet en cada request
  const entry = map[usuario];

  if (entry && entry.cred) {
    const cred = credencial(clientHash);
    if (cred && tiempoConstanteIgual(cred, entry.cred)) {
      return { ok: true, mustChange: entry.obligatorio || passwordVencida(entry.fecha) };
    }
    return { ok: false };
  }

  // Fallback de migración: usuario todavía no sembrado en Auth.
  const legacy = LEGACY_HASH[usuario];
  if (legacy && tiempoConstanteIgual(legacy, clientHash)) {
    return { ok: true, mustChange: true };
  }
  return { ok: false };
}

function esEmpleado(u)     { return EMPLEADOS.indexOf(u) !== -1; }
function esAdminNombre(u)  { return ADMINS.indexOf(u) !== -1; }
function esSupervisor(u)   { return SUPERVISORES.indexOf(u) !== -1; }
function esCliente(u)      { return CLIENTES.indexOf(u) !== -1; }
// Edificios que ve un cliente (los suyos). Admin ve todos.
function edificiosDeCliente(nombre) {
  return CLIENTE_EDIFICIOS.filter(function (e) { return e.cliente === nombre; });
}
function checkCliente(usuario, hash) {
  return esCliente(usuario) && verificarUsuario(usuario, hash).ok;
}

// Normaliza un nombre para comparar: sin acentos, minúsculas, espacios colapsados.
// Permite que el usuario escriba su nombre sin preocuparse por tildes/mayúsculas.
function normalizarNombre(s) {
  return (s || "").toString().trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}
// Resuelve lo que el usuario escribió (nombre y apellido) al nombre CANÓNICO de
// la config (el que usa la hoja Auth y las listas). Null si no matchea ninguno.
// El login ya no usa una lista desplegable: el usuario tipea y el server deduce
// quién es (y con eso, su categoría/rol).
function resolverUsuario(typed) {
  const n = normalizarNombre(typed);
  if (!n) return null;
  const todos = EMPLEADOS.concat(ADMINS).concat(SUPERVISORES).concat(CLIENTES);
  for (let i = 0; i < todos.length; i++) {
    if (normalizarNombre(todos[i]) === n) return todos[i];
  }
  return null;
}

// Usadas por los endpoints (post-login). Solo validan que la credencial
// matchee; la caducidad se aplica en el login, no en cada request.
function checkAuth(empleado, hash) {
  return esEmpleado(empleado) && verificarUsuario(empleado, hash).ok;
}
function checkAdmin(admin, hash) {
  return esAdminNombre(admin) && verificarUsuario(admin, hash).ok;
}
function checkSupervisor(usuario, hash) {
  return esSupervisor(usuario) && verificarUsuario(usuario, hash).ok;
}

// Guarda/actualiza la credencial de un usuario y resetea la fecha de cambio.
// Escribe en la base nueva (tabla usuarios). Clave: usuario.
function guardarCredencial(usuario, cred) {
  const hoy = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  supaUpsert_("usuarios", {
    usuario: usuario, credencial: cred, fecha_cambio: hoy, cambio_obligatorio: "false"
  }, "usuario");
  invalidarAuthCache(); // el cambio de contraseña debe valer ya, no en 60s
}

// EJECUTAR A MANO UNA VEZ desde el editor (Run) para inicializar la auth:
//   1. Crea el pepper secreto en Script Properties si no existe.
//   2. Crea la hoja "Auth" y siembra cada usuario con la credencial de su
//      contraseña actual, marcada como "cambio obligatorio", para forzar que
//      en su próximo login elija una contraseña nueva (así se rota lo viejo).
// Idempotente: NO pisa a usuarios que ya tienen fila (los que ya cambiaron).
function setupAuth() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty("AUTH_PEPPER")) {
    props.setProperty("AUTH_PEPPER", Utilities.base64Encode(
      Utilities.computeHmacSha256Signature(Utilities.getUuid(), Utilities.getUuid())
    ));
  }
  const pepper = props.getProperty("AUTH_PEPPER");
  const { sheet, map } = leerAuth();
  Object.keys(LEGACY_HASH).forEach(usuario => {
    if (map[usuario]) return; // ya sembrado / ya cambió -> no tocar
    const cred = Utilities.base64Encode(
      Utilities.computeHmacSha256Signature(LEGACY_HASH[usuario], pepper)
    );
    const row = sheet.getLastRow() + 1;
    sheet.getRange(row, 1).setValue(usuario);
    sheet.getRange(row, 2).setNumberFormat("@").setValue(cred);
    sheet.getRange(row, 3).setNumberFormat("@").setValue("2000-01-01"); // vieja -> vencida
    sheet.getRange(row, 4).setValue(true);                              // cambio obligatorio
  });
}

// Sheets auto-convierte texto tipo fecha/hora a su propio tipo Date.
// Esto lo vuelve a texto legible al leer filas viejas que ya quedaron
// guardadas como Date (de antes de forzar formato de texto al escribir).
function fmtCell(val) {
  if (Object.prototype.toString.call(val) !== "[object Date]") return val;
  const tz = Session.getScriptTimeZone();
  return val.getFullYear() <= 1899
    ? Utilities.formatDate(val, tz, "HH:mm:ss")
    : Utilities.formatDate(val, tz, "dd/MM/yyyy");
}

// ---- "Materiales y productos": grilla servicio (columna) x producto (fila) ----
// Cada celda: vacía = disponible, "PEDIDO dd/MM/yyyy" = pedido y bloqueado.
function getMaterialesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName("Materiales y productos");
  if (!sheet) {
    sheet = ss.insertSheet("Materiales y productos");
    sheet.getRange(1, 1).setValue("Producto")
      .setFontWeight("bold").setBackground("#4f46e5").setFontColor("white");
    PRODUCTOS.forEach((p, i) => sheet.getRange(i + 2, 1).setValue(p));
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(1);
    sheet.setColumnWidth(1, 280);
  }
  limpiezasMaterialesUnaVez_(sheet);
  return sheet;
}

function getProductoRow(sheet, producto) {
  const lastRow = Math.max(sheet.getLastRow(), 1);
  const col = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat() : [];
  const idx = col.indexOf(producto);
  if (idx !== -1) return idx + 2;
  const newRow = lastRow + 1;
  sheet.getRange(newRow, 1).setValue(producto);
  return newRow;
}

function getServicioCol(sheet, servicio) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const row = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const idx = row.indexOf(servicio);
  if (idx !== -1) return idx + 1;
  const newCol = lastCol + 1;
  sheet.getRange(1, newCol).setValue(servicio)
    .setFontWeight("bold").setBackground("#4f46e5").setFontColor("white");
  sheet.setColumnWidth(newCol, 160);
  return newCol;
}

// Configura la VISTA de la hoja "Materiales y productos" (no toca datos de
// pedidos, salvo la migración puntual del punto 3).
// EJECUTAR A MANO UNA VEZ desde el editor de Apps Script (elegir esta
// función en el selector y darle Run). No hace falta redeploy web.
//   1. Congela la fila de servicios (fila 1) y las columnas Producto (A) y
//      Total (B), así la lista de productos y su total quedan siempre a la
//      vista mientras te movés a la derecha entre servicios.
//   2. Inserta/mantiene la columna "Total" (B) que SUMA las unidades
//      pendientes de ese producto (celdas "PEDIDO n ..." y "COMPRADO n ..."
//      de la col C en adelante). Es una fórmula viva: se actualiza sola.
//   3. Migra pedidos viejos sin cantidad ("PEDIDO dd/mm" -> "PEDIDO 1 dd/mm")
//      para que la suma de unidades sea correcta.
// Es idempotente: se puede volver a correr sin duplicar la columna ni la
// migración. Crea las filas faltantes de PRODUCTOS, así que cada vez que
// agregás un producto nuevo (editar PRODUCTOS + redeploy) alcanza con volver
// a correrla para que la fila nueva se cree y reciba su fórmula de Total.
function setupMaterialesVista() {
  const sheet = getMaterialesSheet();
  const TOTAL_HEADER = "Total";

  // ¿Ya existe la columna Total en B? Si no, la inserto empujando los
  // servicios una posición a la derecha (getServicioCol los ubica por
  // nombre, así que el corrimiento no rompe nada).
  const b1 = (sheet.getRange(1, 2).getValue() || "").toString();
  if (b1 !== TOTAL_HEADER) {
    sheet.insertColumnBefore(2);
    sheet.getRange(1, 2).setValue(TOTAL_HEADER)
      .setFontWeight("bold").setBackground("#4f46e5").setFontColor("white")
      .setHorizontalAlignment("center");
    sheet.setColumnWidth(2, 80);
  }

  // Me aseguro de que TODOS los productos de PRODUCTOS tengan su fila (las
  // filas se crean lazy al primer "pedir"; los productos nuevos que nadie
  // pidió todavía no tienen fila y por lo tanto no reciben fórmula de Total).
  PRODUCTOS.forEach(p => getProductoRow(sheet, p));

  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();

  // Migración: pedidos/comprados viejos sin cantidad -> les pongo cantidad 1.
  if (lastRow >= 2 && lastCol >= 3) {
    const rango  = sheet.getRange(2, 3, lastRow - 1, lastCol - 2); // grilla de servicios
    const vals   = rango.getValues();
    let cambio   = false;
    for (let i = 0; i < vals.length; i++) {
      for (let j = 0; j < vals[i].length; j++) {
        const t = (vals[i][j] || "").toString();
        const m = t.match(/^(PEDIDO|COMPRADO)\s+(\d{1,2}\/\d{1,2}\/\d{4})$/);
        if (m) { vals[i][j] = m[1] + " 1 " + m[2]; cambio = true; }
      }
    }
    if (cambio) { rango.setNumberFormat("@"); rango.setValues(vals); }
  }

  // (Re)escribo la fórmula de la col B por cada fila de producto: suma las
  // unidades de las celdas "PEDIDO n ..." / "COMPRADO n ..." de la col C en
  // adelante. REGEXEXTRACT saca el número que va entre espacios (la cantidad);
  // la fecha no matchea porque no tiene espacio después. No incluye B, así
  // que no hay referencia circular.
  if (lastRow >= 2) {
    const formulas = [];
    for (let r = 2; r <= lastRow; r++) {
      formulas.push(['=SUM(ARRAYFORMULA(IFERROR(REGEXEXTRACT(C' + r + ':AZ' + r + '&""," (\\d+) ")+0,0)))']);
    }
    sheet.getRange(2, 2, lastRow - 1, 1).setFormulas(formulas);
  }

  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(2);
}

// Run-once: elimina por completo la columna de un servicio en la hoja
// "Materiales y productos" (su encabezado + todos los pedidos/comprados
// pendientes de esa columna). Útil para dar de baja un servicio viejo cuya
// columna quedó huérfana con pedidos trabados. Devuelve qué hizo.
// EJECUTAR A MANO desde el editor (o con clasp run). No hace falta redeploy web.
function limpiarColumnaMateriales(servicio, sheet) {
  sheet = sheet || getMaterialesSheet();
  const lastCol = sheet.getLastColumn();
  const header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const idx = header.indexOf(servicio);
  if (idx === -1) {
    const msg = 'No existe la columna "' + servicio + '" en Materiales y productos.';
    Logger.log(msg);
    return msg;
  }
  const col = idx + 1; // 1-indexed
  // Cuento qué había pendiente (para el reporte) antes de borrar.
  let pendientes = 0;
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    sheet.getRange(2, col, lastRow - 1, 1).getValues().forEach(r => {
      if ((r[0] || "").toString().trim()) pendientes++;
    });
  }
  sheet.deleteColumn(col);
  const msg = 'Columna "' + servicio + '" eliminada (tenía ' + pendientes +
              ' celda(s) con pedidos). Corré setupMaterialesVista() si querés reajustar la vista.';
  Logger.log(msg);
  return msg;
}

// Atajo run-once para la baja puntual pedida: limpia "Avellaneda".
function limpiarAvellaneda() {
  return limpiarColumnaMateriales("Avellaneda");
}

// Limpiezas puntuales de UNA sola vez (bajas de columnas huérfanas). Como no
// se puede correr una función suelta desde afuera (clasp run no aplica en este
// proyecto), se disparan solas la primera vez que se toca la hoja de materiales
// y se marcan como hechas en Script Properties para no repetirse ni agregar
// costo luego. Borrar este mecanismo cuando ya no haga falta.
function limpiezasMaterialesUnaVez_(sheet) {
  const props = PropertiesService.getScriptProperties();
  const KEY = "LIMPIEZAS_MATERIALES";
  const hechas = (props.getProperty(KEY) || "").split(",").filter(String);
  if (hechas.indexOf("avellaneda") === -1) {
    try { limpiarColumnaMateriales("Avellaneda", sheet); } catch (e) { Logger.log(e); }
    hechas.push("avellaneda");
    props.setProperty(KEY, hechas.join(","));
  }
}

// ---- "Historial Pedidos": log de cada pedido y cada recepción ----
function getHistorialPedidosSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName("Historial Pedidos");
  if (!sheet) {
    sheet = ss.insertSheet("Historial Pedidos");
    const headerRange = sheet.getRange(1, 1, 1, HIST_PEDIDOS_HEADERS.length);
    sheet.appendRow(HIST_PEDIDOS_HEADERS);
    headerRange.setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(4, 150);
    sheet.setColumnWidth(5, 260);
  } else if ((sheet.getRange(1, 7).getValue() || "").toString() !== "Cantidad") {
    // La hoja ya existía sin la columna "Cantidad": la agrego una sola vez.
    sheet.getRange(1, 7).setValue("Cantidad")
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
  }
  return sheet;
}

function logPedido(empleado, servicio, producto, accion, cantidad) {
  const tz = Session.getScriptTimeZone();
  const now = new Date();
  supaInsertRet_("historial_pedidos", {
    fecha: Utilities.formatDate(now, tz, "dd/MM/yyyy"),
    hora: Utilities.formatDate(now, tz, "HH:mm:ss"),
    empleado: empleado, servicio: servicio, producto: producto,
    accion: accion, cantidad: (cantidad != null ? String(cantidad) : "")
  }, false);
}

// ---- Materiales en la base NUEVA (tabla `materiales`): una fila por celda NO
// disponible (servicio, producto, estado, cantidad, fecha). "disponible" = sin fila.
function materialDe_(servicio, producto) {
  const rows = supaSelect_("materiales",
    "servicio=eq." + supaEq_(servicio) + "&producto=eq." + supaEq_(producto) +
    "&select=estado,cantidad,fecha&limit=1");
  if (!rows.length) return { estado: "disponible", cantidad: "", fecha: "" };
  const r = rows[0];
  return { estado: (r.estado || "disponible").toString(), cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() };
}
function setMaterial_(servicio, producto, estado, cantidad, fecha) {
  if (estado === "disponible") {
    supaDelete_("materiales", "servicio=eq." + supaEq_(servicio) + "&producto=eq." + supaEq_(producto));
  } else {
    supaUpsert_("materiales",
      { servicio: servicio, producto: producto, estado: estado, cantidad: String(cantidad), fecha: fecha },
      "servicio,producto");
  }
}

// ---- Supervisiones (visitas semanales del supervisor + checklist) ----
function getSupervisionesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName("Supervisiones");
  if (!sheet) {
    sheet = ss.insertSheet("Supervisiones");
    sheet.appendRow(SUPERVISION_HEADERS);
    sheet.getRange(1, 1, 1, SUPERVISION_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Lee las supervisiones (más recientes primero). `desdeInt` = yyyymmdd mínimo
// (0 = todas). Devuelve fecha, hora, supervisor, servicio, items{}, observaciones,
// GPS. Un item vacío queda fuera del objeto.
function leerSupervisiones(desdeInt) {
  const recs = [];
  supaSelect_("supervisiones",
    "select=fecha,hora,supervisor,servicio,items,observaciones,latitud,longitud").forEach(function (row) {
    const fecha = (row.fecha || "").toString();
    const fi = fechaAInt(fecha);
    if (desdeInt && (isNaN(fi) || fi < desdeInt)) return;
    // items viene como JSON de la base; dejar solo los no vacíos.
    const items = {};
    const src = row.items || {};
    SUPERVISION_ITEMS.forEach(function (it) {
      const v = (src[it] == null ? "" : src[it]).toString().trim();
      if (v) items[it] = v;
    });
    const lat = row.latitud, lon = row.longitud;
    const tieneGPS = lat && lon && lat !== "No disponible" && lon !== "No disponible";
    recs.push({
      fecha: fecha,
      hora: (row.hora || "").toString(),
      supervisor: (row.supervisor || "").toString(),
      servicio: (row.servicio || "").toString(),
      items: items,
      observaciones: (row.observaciones || "").toString(),
      lat: lat, lon: lon,
      linkGPS: tieneGPS ? "https://www.google.com/maps?q=" + lat + "," + lon : "No disponible",
      fi: isNaN(fi) ? 0 : fi
    });
  });
  return recs.sort((a, b) => b.fi - a.fi);
}

// Historial de fichadas de un empleado (más recientes primero). Lo usan el admin
// (adminHistorial) y el supervisor (supHistorial). `fila` = nº de fila real en la
// hoja (para poder anular).
function historialDeEmpleado(empleado) {
  const rows = supaSelect_("fichadas",
    "empleado=eq." + supaEq_(empleado) + "&order=id" +
    "&select=id,fecha,servicio,direccion,tipo,hora,latitud,longitud,estado,motivo_tardanza");
  const extraMap = tiempoExtraMap(empleado);
  return rows.map(function (r) {
    const lat = r.latitud, lon = r.longitud;
    const tieneGPS = lat && lon && lat !== "No disponible" && lon !== "No disponible";
    const extra = (r.tipo === "Salida") ? extraMap[(r.fecha || "") + "|" + r.servicio] : null;
    return {
      fila:      r.id,   // ahora es el id de la fila en la base (lo usa anularFichada)
      fecha:     r.fecha,
      servicio:  r.servicio,
      direccion: r.direccion,
      tipo:      r.tipo,
      hora:      r.hora,
      lat:       lat,
      lon:       lon,
      linkGPS:   tieneGPS ? "https://www.google.com/maps?q=" + lat + "," + lon : "No disponible",
      estado:    r.estado || "",
      motivo:    (r.motivo_tardanza || "").toString(),
      extra:     extra || null
    };
  }).reverse();
}

// Parsea el texto de una celda de la grilla de materiales.
// Formatos: "" (disponible) · "PEDIDO <cant> <fecha>" · "COMPRADO <cant> <fecha>"
// · "RETIRADO <cant> <fecha>". Tolera el formato viejo sin cantidad -> cantidad 1.
function estadoDeKeyword(k) {
  return k === "PEDIDO" ? "pedido" : k === "COMPRADO" ? "comprado" : "retirado";
}
function parseEstadoCelda(texto) {
  texto = (texto || "").toString().trim();
  if (texto === "") return { estado: "disponible", cantidad: "", fecha: "" };
  let m = texto.match(/^(PEDIDO|COMPRADO|RETIRADO)\s+(\d+)\s+(\d{1,2}\/\d{1,2}\/\d{4})$/);
  if (m) {
    return { estado: estadoDeKeyword(m[1]), cantidad: m[2], fecha: m[3] };
  }
  m = texto.match(/^(PEDIDO|COMPRADO|RETIRADO)\s+(\d{1,2}\/\d{1,2}\/\d{4})$/); // viejo sin cantidad
  if (m) {
    return { estado: estadoDeKeyword(m[1]), cantidad: "1", fecha: m[2] };
  }
  // Cualquier otra cosa que empiece con PEDIDO/COMPRADO/RETIRADO: tratar como activo.
  if (texto.indexOf("PEDIDO") === 0)   return { estado: "pedido",   cantidad: "1", fecha: "" };
  if (texto.indexOf("COMPRADO") === 0) return { estado: "comprado", cantidad: "1", fecha: "" };
  if (texto.indexOf("RETIRADO") === 0) return { estado: "retirado", cantidad: "1", fecha: "" };
  return { estado: "disponible", cantidad: "", fecha: "" };
}

// Normaliza la cantidad recibida del cliente a un entero 1..99.
function normalizarCantidad(raw) {
  let n = parseInt(raw, 10);
  if (isNaN(n) || n < 1) n = 1;
  if (n > 99) n = 99;
  return n;
}

// ============================================================
// HORARIOS (validación server-side de fichadas)
// ============================================================
// ⚠️ DUPLICADO A PROPÓSITO: el frontend tiene los horarios en `SERVICIOS`
// (index.html) para mostrar y calcular tardanza. Acá va la copia
// AUTORITATIVA que valida server-side que la fichada caiga en un día y
// horario que le corresponden (no burlable desde el cliente). Si cambiás un
// horario, actualizá LOS DOS lugares. Formato: HORARIOS[empleado][servicio] =
// { diaSemana: ["HH:MM inicio", "HH:MM fin"] }, con día 0=Dom … 6=Sáb.
// Servicios sin entrada acá (ej. "Horas Extras") = libres, se fichan cuando sea.
const HORARIOS = {
  "Maria Decimas": {
    "Azopardo":   { 2: ["08:00", "10:00"], 5: ["08:00", "10:00"] },
    "Bayardi":    { 1: ["08:00", "11:00"], 3: ["08:00", "11:00"], 5: ["10:00", "13:00"] },
    "Elflein":    { 2: ["10:30", "13:30"], 4: ["10:30", "13:30"] },
    "Drago":      { 1: ["11:00", "14:00"], 3: ["11:00", "14:00"], 5: ["13:00", "16:00"] },
    "Monteverde": { 2: ["13:40", "16:40"], 4: ["13:40", "16:40"] },
    "Arredondo":  { 1: ["14:30", "17:30"], 3: ["14:30", "17:30"], 6: ["08:00", "11:00"] }
  },
  "Celeste Freire": {
    "Acorus": { 1: ["08:00", "16:00"], 2: ["08:00", "16:00"], 3: ["08:00", "16:00"],
                4: ["08:00", "16:00"], 5: ["08:00", "16:00"], 6: ["08:00", "12:00"] }
  },
  "Rocio Medina": {
    "Acorus": { 1: ["08:00", "16:00"], 2: ["08:00", "16:00"], 3: ["08:00", "16:00"],
                4: ["08:00", "16:00"], 5: ["08:00", "16:00"], 6: ["08:00", "12:00"] }
  },
  "Brisa Medina": {
    "Consultorios Médicos": { 1: ["07:00", "14:30"], 2: ["07:00", "14:30"], 3: ["07:00", "14:30"],
                              4: ["07:00", "14:30"], 5: ["07:00", "14:30"], 6: ["07:00", "11:30"] }
  },
  "Sabrina Scarampo": {
    "Consultorios Médicos": { 1: ["13:30", "21:00"], 2: ["13:30", "21:00"], 3: ["13:30", "21:00"],
                              4: ["13:30", "21:00"], 5: ["13:30", "21:00"], 6: ["10:30", "15:00"] }
  },
  "Rebeca Ayala": {
    "Mitre":      { 2: ["08:00", "12:00"], 4: ["08:00", "12:00"], 6: ["08:00", "12:00"] },
    "Santa Rosa": { 1: ["08:00", "12:00"], 3: ["08:00", "12:00"], 5: ["08:00", "12:00"] },
    "Mercedes":   { 1: ["12:30", "14:30"], 3: ["12:30", "14:30"], 5: ["12:30", "14:30"] },
    "Jonte":      { 2: ["12:45", "16:45"], 4: ["12:45", "16:45"] }
  },
  "Alejandro Jelvez": {
    "San Martín":   { 1: ["16:00", "18:00"], 3: ["16:00", "18:00"], 5: ["16:00", "18:00"] },
    "Del Cimarron": { 2: ["16:00", "18:00"], 6: ["08:00", "10:00"] }
  },
  "Milagros Acuña": {
    "Rivadavia":    { 1: ["08:00", "11:00"], 4: ["08:00", "11:00"] },
    "Del Himno":    { 2: ["08:00", "11:00"], 5: ["08:00", "11:00"] },
    "Garcia Silva": { 1: ["11:30", "14:30"], 4: ["11:30", "14:30"] },
    "Suipacha":     { 2: ["11:30", "14:30"], 5: ["11:30", "14:30"] },
    "Jonte":        { 6: ["08:00", "12:00"] }
  },
  // Comodín: cubre a otros vía Coberturas; no tiene servicios propios.
  "Milagros Jelvez": {}
};

const DIAS_NOMBRE = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];

// Hora -> minutos desde la medianoche. Soporta 24h ("13:30:00") y 12h con
// "a. m."/"p. m." (así la manda es-AR toLocaleTimeString en muchos equipos:
// "01:30:00 p. m." = 13:30). Mismo criterio que horaKey() en el frontend.
function horaAMin(hora) {
  hora = (hora || "").toString().toLowerCase();
  const m = /(\d{1,2}):(\d{2})/.exec(hora);
  if (!m) return NaN;
  let hh = Number(m[1]);
  if (/p\.?\s*m/.test(hora) && hh < 12)  hh += 12;
  if (/a\.?\s*m/.test(hora) && hh === 12) hh = 0;
  return hh * 60 + Number(m[2]);
}

// Normaliza una hora a 24h "HH:mm:ss" (o "HH:mm" si no venía con segundos).
// Tolera 12h con "a. m."/"p. m." que mandan los equipos sin datos de es-AR.
// Red de seguridad server-side: aunque el cliente mande a./p. m., en la hoja
// queda siempre 24h. Si no matchea, devuelve el original.
function normalizarHora24(h) {
  h = (h || "").toString().trim();
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(h);
  if (!m) return h;
  let hh = Number(m[1]);
  if (/p\.?\s*m/i.test(h) && hh < 12)  hh += 12;
  if (/a\.?\s*m/i.test(h) && hh === 12) hh = 0;
  const p2 = n => (n < 10 ? "0" + n : "" + n);
  return p2(hh) + ":" + m[2] + (m[3] != null ? ":" + m[3] : "");
}

// Día de la semana (0=Dom … 6=Sáb) a partir de "d/M/yyyy" (formato es-AR).
function diaDeSemana(fecha) {
  const m = (fecha || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return NaN;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getDay();
}

// Valida que la fichada caiga en un DÍA que le corresponde al empleado para ese
// servicio. NO hay tope de hora ni para la entrada ni para la salida:
//  - ENTRADA tarde: el cliente pide motivo obligatorio y queda marcada "Tarde".
//  - SALIDA estirada: se registra "Tiempo extra" Pendiente para que el admin lo
//    apruebe/anule (decisión 2026-10-14: el control es la aprobación del admin,
//    no un bloqueo al fichar; antes la salida se trababa a los 60 min del fin e
//    impedía registrar el tiempo extra que superara ese margen).
// Devuelve { ok, message }.
function validarHorarioFichada(empleado, servicio, fecha, hora, tipo) {
  const servHor = (HORARIOS[empleado] || {})[servicio];
  if (!servHor) return { ok: true }; // sin horario definido (ej. Horas Extras) = libre
  const dow = diaDeSemana(fecha);
  if (!servHor[dow]) {
    return { ok: false, message: `No tenés turno en "${servicio}" los ${DIAS_NOMBRE[dow] || "ese día"}.` };
  }
  return { ok: true };
}

// Fichadas de un empleado desde la base NUEVA, como array-de-arrays en el ORDEN
// de las columnas de la hoja vieja (Fecha, Servicio, Dir, Tipo, Hora, Lat, Lon,
// Link, Prec, Estado, Motivo). Reemplaza a
// `sheet.getRange(2,1,n,HEADERS.length).getValues()` sin cambiar la lógica que
// lo consume (sigue usando r[0]=fecha, r[1]=servicio, etc.). 2026-12-03 (B1).
function fichasVals_(empleado) {
  const rows = supaSelect_("fichadas",
    "empleado=eq." + supaEq_(empleado) + "&order=id" +
    "&select=fecha,servicio,direccion,tipo,hora,latitud,longitud,link_gps,precision_m,estado,motivo_tardanza");
  return rows.map(function (r) {
    return [r.fecha, r.servicio, r.direccion, r.tipo, r.hora, r.latitud, r.longitud,
            r.link_gps, r.precision_m, r.estado, r.motivo_tardanza]
      .map(function (v) { return v == null ? "" : v; });
  });
}

// Última fichada de un servicio del empleado: { fecha, tipo, hora } o null.
function ultimaFichadaServicio(empleado, servicio) {
  const vals = fichasVals_(empleado);
  for (let i = vals.length - 1; i >= 0; i--) {
    if ((vals[i][1] || "").toString() === servicio) {
      return { fecha: vals[i][0], tipo: (vals[i][3] || "").toString(), hora: (vals[i][4] || "").toString() };
    }
  }
  return null;
}

// ¿Ya hay una "Entrada" de ese servicio en esa fecha? (una fichada por día).
function yaHayEntradaHoy(empleado, servicio, fecha) {
  const vals = fichasVals_(empleado);
  for (let i = 0; i < vals.length; i++) {
    if ((vals[i][1] || "").toString() === servicio &&
        (vals[i][3] || "").toString() === "Entrada" &&
        fmtCell(vals[i][0]) === fecha) {
      return true;
    }
  }
  return false;
}

// ---- Helpers de fechas para vacaciones/coberturas (formato dd/MM/yyyy) ----
// yyyymmdd como entero comparable (o NaN). Sirve para "¿hoy está en el rango?".
function fechaAInt(fechaStr) {
  const m = (fechaStr || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return NaN;
  return Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]);
}
function fechaADate(fechaStr) {
  const m = (fechaStr || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
}
// Cantidad de días entre dos fechas, inclusive (desde y hasta cuentan).
function diasEntre(desde, hasta) {
  const a = fechaADate(desde), b = fechaADate(hasta);
  if (!a || !b) return "";
  return Math.round((b - a) / 86400000) + 1;
}

// ---- Cupo y saldo de vacaciones ----
// Años de antigüedad cumplidos entre `alta` y `hoy` (aniversarios pasados).
function aniosCumplidos(alta, hoy) {
  const a = fechaADate(alta), h = fechaADate(hoy);
  if (!a || !h) return 0;
  let years = h.getFullYear() - a.getFullYear();
  if (h.getMonth() < a.getMonth() ||
      (h.getMonth() === a.getMonth() && h.getDate() < a.getDate())) years--;
  return Math.max(0, years);
}
function diasCorridosDesde(alta, hoy) {
  const a = fechaADate(alta), h = fechaADate(hoy);
  if (!a || !h) return 0;
  return Math.max(0, Math.round((h - a) / 86400000));
}
// Días que le CORRESPONDEN hoy a un empleado (cupo total acumulado).
function cupoVacaciones(empleado, hoy) {
  const cfg = VACAS_CONFIG[empleado];
  if (!cfg) return 0;
  const ac = aniosCumplidos(cfg.alta, hoy);
  if (ac >= 1) return VACAS_DIAS_POR_ANIO * ac;
  // Primer año: proporcional 1 cada 20 días corridos, tope 14.
  return Math.min(VACAS_DIAS_POR_ANIO, Math.floor(diasCorridosDesde(cfg.alta, hoy) / 20));
}
// Saldo completo: { corresponden, tomados, reservados (pendientes de aprobar),
// disponibles, alta }. `tomados` = históricos + aprobadas en el sistema.
function saldoVacaciones(empleado) {
  const hoy = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy");
  const corresponden = cupoVacaciones(empleado, hoy);
  const cfg = VACAS_CONFIG[empleado] || {};
  const previas = cfg.tomadasPrevias || 0;
  let aprobadas = 0, reservados = 0;
  vacacionesVals_().forEach(function (r) {
    if ((r[1] || "").toString() !== empleado) return;
    // Las licencias médicas NO consumen días de vacaciones (legacy sin tipo = Vacaciones).
    if ((r[8] || "Vacaciones").toString() !== "Vacaciones") return;
    const d = parseInt(r[4], 10) || 0;
    const estado = (r[5] || "").toString();
    if (estado === "Aceptada") aprobadas += d;
    else if (estado === "Pendiente") reservados += d;
  });
  const tomados = previas + aprobadas;
  return {
    corresponden: corresponden,
    tomados: tomados,
    reservados: reservados,
    disponibles: corresponden - tomados - reservados,
    alta: cfg.alta || ""
  };
}

// ---- Ausencias ----
function getAusenciasSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(AUSENCIAS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(AUSENCIAS_SHEET);
    sheet.appendRow(AUSENCIAS_HEADERS);
    sheet.getRange(1, 1, 1, AUSENCIAS_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Detecta y registra las ausencias nuevas de un empleado: días/servicios que le
// tocaban (según HORARIOS), ya pasaron, no fichó Entrada, y no estaba de
// vacaciones (aceptadas o pendientes). No pisa las ya registradas. Los servicios
// libres no cuentan (no están en HORARIOS). Idempotente.
function detectarAusencias(empleado) {
  const servHor = HORARIOS[empleado];
  if (!servHor) return;
  // Las faltas son de días YA pasados: no cambian minuto a minuto. Recalcular en
  // cada apertura de la app leía/escribía 4 hojas y trababa la planilla (fichar
  // quedaba esperando). Se corre como mucho 1 vez cada 10 min por empleado
  // (CacheService); entre medio, la vista usa lo ya detectado. 2026-12-03.
  const _cache = CacheService.getScriptCache();
  const _ck = "ausdet:" + empleado;
  if (_cache.get(_ck)) return;
  _cache.put(_ck, "1", 600);
  const tz = Session.getScriptTimeZone();
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);

  const desdeCfg = fechaADate(AUSENCIAS_DESDE);
  const alta     = fechaADate((VACAS_CONFIG[empleado] || {}).alta);
  const hace     = new Date(hoy.getTime() - AUSENCIAS_LOOKBACK_DIAS * 86400000);
  let startMs = hace.getTime();
  if (desdeCfg) startMs = Math.max(startMs, desdeCfg.getTime());
  if (alta)     startMs = Math.max(startMs, alta.getTime());
  const start = new Date(startMs); start.setHours(0, 0, 0, 0);
  const end   = new Date(hoy.getTime() - 86400000); // ayer (no cuenta hoy)
  if (start > end) return;

  // Entradas fichadas por el empleado (desde la base NUEVA): set "servicio|fechaInt".
  const entradaSet = {};
  fichasVals_(empleado).forEach(function (r) {
    if ((r[3] || "").toString() === "Entrada") {
      const fi = fechaAInt(r[0]);
      if (!isNaN(fi)) entradaSet[(r[1] || "") + "|" + fi] = true;
    }
  });

  // Rangos de vacaciones (aceptadas o pendientes) del empleado.
  const vacs = [];
  vacacionesVals_().forEach(function (r) {
    const est = (r[5] || "").toString();
    if ((r[1] || "").toString() === empleado && (est === "Aceptada" || est === "Pendiente")) {
      vacs.push([fechaAInt(r[2]), fechaAInt(r[3])]);
    }
  });

  // Coberturas donde este empleado es TITULAR: ese servicio, en ese rango de
  // fechas, lo cubre un suplente (o se justificó sin cubrir, suplente vacío). En
  // cualquier caso el titular NO falta. Cubre tanto vacaciones como los Finales de
  // obra que reasignaron un servicio (coberturas fo:). Mapa servicio -> [[d,h]].
  const cubierto = {};
  coberturasVals_().forEach(function (r) {
    if ((r[3] || "").toString() !== empleado) return; // col Titular
    const serv = (r[2] || "").toString();
    const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
    if (isNaN(d) || isNaN(h)) return;
    (cubierto[serv] = cubierto[serv] || []).push([d, h]);
  });

  // Ausencias ya registradas del empleado: set "servicio|fechaInt".
  // De paso, limpiar las que quedaron mal cargadas ANTES del alta de un servicio
  // (ej. un servicio nuevo que retroactivamente marcó faltas viejas). Se borran
  // de abajo hacia arriba para no correr los índices.
  const existentes = {};
  supaSelect_("ausencias", "empleado=eq." + supaEq_(empleado) + "&select=app_id,fecha,servicio")
    .forEach(function (r) {
      const serv = (r.servicio || "").toString();
      const fiA  = fechaAInt(r.fecha);
      const desdeServ = servicioDesdeInt(empleado, serv);
      // Falta mal cargada ANTES del alta de un servicio: se borra.
      if (!isNaN(desdeServ) && !isNaN(fiA) && fiA < desdeServ) {
        supaDelete_("ausencias", "app_id=eq." + supaEq_(r.app_id));
        return;
      }
      existentes[serv + "|" + fiA] = true;
    });

  const nuevas = [];
  const now = Utilities.formatDate(new Date(), tz, "dd/MM/yyyy HH:mm");
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    const fi  = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    let enVacas = false;
    for (let k = 0; k < vacs.length; k++) {
      const vd = vacs[k][0], vh = vacs[k][1];
      if (!isNaN(vd) && !isNaN(vh) && fi >= vd && fi <= vh) { enVacas = true; break; }
    }
    if (enVacas) continue;
    const fechaStr = Utilities.formatDate(d, tz, "dd/MM/yyyy");
    Object.keys(servHor).forEach(servicio => {
      if (!servHor[servicio][dow]) return;        // ese día no trabaja ese servicio
      if (servicioPausado(empleado, servicio)) return; // servicio en pausa: no genera faltas
      const desdeServ = servicioDesdeInt(empleado, servicio);
      if (!isNaN(desdeServ) && fi < desdeServ) return; // antes del alta del servicio
      const rangos = cubierto[servicio];           // cubierto/reasignado ese día: no falta
      if (rangos && rangos.some(rg => fi >= rg[0] && fi <= rg[1])) return;
      const key = servicio + "|" + fi;
      if (entradaSet[key]) return;                 // fichó: presente
      if (existentes[key]) return;                 // ya registrada
      existentes[key] = true;
      nuevas.push([Utilities.getUuid().slice(0, 8), empleado, fechaStr, servicio, "", "Sin clasificar", now, ""]);
    });
  }
  if (nuevas.length) {
    supaInsertRet_("ausencias", nuevas.map(function (n) {
      return { app_id: n[0], empleado: n[1], fecha: n[2], servicio: n[3],
               motivo: n[4], clasificacion: n[5], detectada: n[6], clasificada: n[7] };
    }), false);
  }
}

function getVacacionesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(VACAS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(VACAS_SHEET);
    sheet.appendRow(VACAS_HEADERS);
    sheet.getRange(1, 1, 1, VACAS_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}
function getCoberturasSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(COBERTURAS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(COBERTURAS_SHEET);
    sheet.appendRow(COBERTURAS_HEADERS);
    sheet.getRange(1, 1, 1, COBERTURAS_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}
function getFinalesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(FINALES_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(FINALES_SHEET);
    sheet.appendRow(FINALES_HEADERS);
    sheet.getRange(1, 1, 1, FINALES_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  } else {
    // Hoja preexistente: rotula las columnas nuevas una sola vez (Tipo, SerieID).
    if (!sheet.getRange(1, 9).getValue()) {
      sheet.getRange(1, 9).setValue("Tipo")
        .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    }
    if (!sheet.getRange(1, 10).getValue()) {
      sheet.getRange(1, 10).setValue("SerieID")
        .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    }
  }
  return sheet;
}
function getSolicitudesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SOLICITUDES_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(SOLICITUDES_SHEET);
    sheet.appendRow(SOLICITUDES_HEADERS);
    sheet.getRange(1, 1, 1, SOLICITUDES_HEADERS.length)
      .setBackground("#0a7d5a").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  } else if ((sheet.getRange(1, SOLICITUDES_HEADERS.length).getValue() || "").toString().trim() === "") {
    // Hoja vieja (12 columnas): agrega los headers de supervisión sin tocar datos.
    sheet.getRange(1, SOLICITUDES_HEADERS.length - 1, 1, 2)
      .setValues([[SOLICITUDES_HEADERS[SOLICITUDES_HEADERS.length - 2], SOLICITUDES_HEADERS[SOLICITUDES_HEADERS.length - 1]]])
      .setBackground("#0a7d5a").setFontColor("white").setFontWeight("bold");
  }
  return sheet;
}
function getInventarioSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(INVENTARIO_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(INVENTARIO_SHEET);
    sheet.appendRow(INVENTARIO_HEADERS);
    sheet.getRange(1, 1, 1, INVENTARIO_HEADERS.length)
      .setBackground("#0a7d5a").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  } else if ((sheet.getRange(1, INVENTARIO_HEADERS.length).getValue() || "").toString().trim() === "") {
    // Hoja vieja (4 columnas): agrega el header "SinStock" sin tocar los datos.
    sheet.getRange(1, INVENTARIO_HEADERS.length)
      .setValue(INVENTARIO_HEADERS[INVENTARIO_HEADERS.length - 1])
      .setBackground("#0a7d5a").setFontColor("white").setFontWeight("bold");
  }
  return sheet;
}
function getControlInvSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(CONTROL_INV_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(CONTROL_INV_SHEET);
    sheet.appendRow(CONTROL_INV_HEADERS);
    sheet.getRange(1, 1, 1, CONTROL_INV_HEADERS.length)
      .setBackground("#0a7d5a").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}
// Valida que el edificio/depto existan en la config. Devuelve el edificio o null.
function edificioConDepto(edificio, depto) {
  for (let i = 0; i < CLIENTE_EDIFICIOS.length; i++) {
    const e = CLIENTE_EDIFICIOS[i];
    if (e.nombre === edificio && e.deptos.indexOf(depto) !== -1) return e;
  }
  return null;
}
function esTareaValida(clave) {
  return CHECKLIST_DEPTO.some(function (t) { return t.clave === clave; });
}
function getPermisosSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(PERMISOS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(PERMISOS_SHEET);
    sheet.appendRow(PERMISOS_HEADERS);
    sheet.getRange(1, 1, 1, PERMISOS_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ¿El empleado tiene una cobertura ACTIVA (hoy en el rango) para ese servicio?
// Devuelve el registro de cobertura o null. Sirve para habilitar la fichada de
// un suplente y para validar el horario contra el titular.
function coberturaActiva(suplente, servicio, fecha) {
  const hoy = fechaAInt(fecha);
  if (isNaN(hoy)) return null;
  const data = coberturasVals_();   // coberturas desde la base NUEVA
  for (let i = 0; i < data.length; i++) {
    const r = data[i];
    if ((r[4] || "").toString() === suplente && (r[2] || "").toString() === servicio) {
      const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
      if (!isNaN(d) && !isNaN(h) && hoy >= d && hoy <= h) {
        return { id: r[0], vacacionId: r[1], servicio: r[2], titular: r[3], suplente: r[4], desde: r[5], hasta: r[6] };
      }
    }
  }
  return null;
}

// Fechas EXACTAS (>= hoy) en que un suplente debe cubrir un servicio durante el
// período de una licencia: los días del rango [desde, hasta] cuyo weekday está en
// el HORARIOS del titular, con su hora inicio/fin. Las fechas que YA pasaron se
// omiten → la suplencia "se borra" sola de la vista del empleado una vez cumplida.
// Devuelve [{ fecha:"dd/MM/yyyy", dow, inicio, fin }] (vacío si no queda ninguna).
function fechasCoberturaPendientes(titular, servicio, desdeDMY, hastaDMY, hoyInt) {
  const horario = (HORARIOS[titular] || {})[servicio];
  if (!horario) return [];
  const a = fechaADate(desdeDMY), b = fechaADate(hastaDMY);
  if (!a || !b) return [];
  const tz = Session.getScriptTimeZone();
  const out = [];
  const d = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const end = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  let guard = 0;
  while (d <= end && guard < 400) {
    const slot = horario[d.getDay()];
    if (slot) {
      const fInt = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
      if (isNaN(hoyInt) || fInt >= hoyInt) {
        out.push({
          fecha: Utilities.formatDate(d, tz, "dd/MM/yyyy"),
          dow: d.getDay(), inicio: slot[0], fin: slot[1]
        });
      }
    }
    d.setDate(d.getDate() + 1);
    guard++;
  }
  return out;
}

// Empleado cuyo HORARIO usar para validar la fichada: el propio si el servicio
// es suyo; si lo está cubriendo (vacaciones de otro), el del titular.
function empleadoHorarioEfectivo(empleado, servicio, fecha) {
  if ((HORARIOS[empleado] || {})[servicio]) return empleado;
  const cob = coberturaActiva(empleado, servicio, fecha);
  return cob ? cob.titular : empleado;
}

// ---- Conflictos de agenda (Final de obra que pisa servicios regulares) ----
// Servicios REGULARES que un empleado tiene en una fecha puntual (según HORARIOS,
// por día de la semana), excluyendo los pausados y los anteriores al alta del
// servicio. Devuelve [{ servicio, inicio, fin }]. Base para avisar al admin que,
// si le programa algo ese día, esos servicios quedarían pendientes.
function serviciosRegularesEnFecha(empleado, fechaDMY) {
  const servHor = HORARIOS[empleado];
  if (!servHor) return [];
  const dow = diaDeSemana(fechaDMY);
  const fi  = fechaAInt(fechaDMY);
  if (isNaN(dow)) return [];
  const out = [];
  Object.keys(servHor).forEach(servicio => {
    const slot = servHor[servicio][dow];
    if (!slot) return;
    if (servicioPausado(empleado, servicio)) return;
    const desde = servicioDesdeInt(empleado, servicio);
    if (!isNaN(desde) && !isNaN(fi) && fi < desde) return;
    out.push({ servicio, inicio: slot[0], fin: slot[1] });
  });
  return out;
}

// Prefijo que marca una cobertura originada por un Final de obra (en la columna
// VacacionID de la hoja Coberturas). Así se distinguen de las de vacaciones y se
// pueden limpiar cuando el Final de obra se edita o borra.
const COBERTURA_FO_PREFIX = "fo:";

// Borra todas las coberturas (filas de la hoja Coberturas) originadas por un
// Final de obra dado. Se llama al editar (para recrearlas) y al eliminar.
function borrarCoberturasDeFinal(finalId) {
  const tag = COBERTURA_FO_PREFIX + finalId;
  supaDelete_("coberturas", "vacacion_id=eq." + supaEq_(tag));
}

// Aplica las resoluciones de conflictos de un Final de obra: por cada servicio
// regular que el empleado tenía ese día, el admin eligió reasignar (a un
// suplente), justificar (nadie lo hace, pero no es falta) o dejárselo al titular.
// Valida que TODOS los conflictos estén resueltos (Andi: no se puede dejar nada
// pendiente). `resoluciones` = [{ empleado, servicio, accion, suplente }].
// accion ∈ "reasignar" | "justificar" | "titular". Crea coberturas de 1 día
// (Desde=Hasta=fecha) marcadas con fo:<finalId>; "justificar" = suplente vacío;
// "titular" = no crea nada. Devuelve { ok } o { error }.
// Valida (SIN escribir) que todos los conflictos de esa fecha tengan resolución.
// Devuelve { error } o { ok, aCrear:[[emp,serv,suplente],...] } (coberturas a crear;
// suplente vacío = justificado; "titular" = no genera fila).
function validarResolucionesFinal(fechaDMY, empleados, resoluciones) {
  const resMap = {};
  (resoluciones || []).forEach(r => {
    resMap[(r.empleado || "") + "||" + (r.servicio || "")] = r;
  });
  const aCrear = [];
  for (let i = 0; i < empleados.length; i++) {
    const emp = empleados[i];
    const conflictos = serviciosRegularesEnFecha(emp, fechaDMY);
    for (let j = 0; j < conflictos.length; j++) {
      const serv = conflictos[j].servicio;
      const r = resMap[emp + "||" + serv];
      if (!r || !r.accion) {
        return { error: "Falta resolver el servicio \"" + serv + "\" de " + emp + " (" + fechaDMY + ")." };
      }
      if (r.accion === "titular") continue;              // lo hace el titular: nada
      if (r.accion === "justificar") {
        aCrear.push([emp, serv, ""]);                    // suplente vacío
      } else if (r.accion === "reasignar") {
        const sup = (r.suplente || "").toString();
        if (!esEmpleado(sup)) return { error: "Suplente inválido para \"" + serv + "\"." };
        if (sup === emp)      return { error: "El suplente no puede ser el mismo empleado (" + serv + ")." };
        aCrear.push([emp, serv, sup]);
      } else {
        return { error: "Acción inválida para \"" + serv + "\"." };
      }
    }
  }
  return { ok: true, aCrear };
}

// Escribe las coberturas de un evento para UNA fecha (Desde=Hasta=fecha), tras
// limpiar las previas de ese evento. `aCrear` viene de validarResolucionesFinal.
function escribirCoberturasFinal(finalId, fechaDMY, aCrear) {
  borrarCoberturasDeFinal(finalId);
  if (aCrear && aCrear.length) {
    const tag = COBERTURA_FO_PREFIX + finalId;
    const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
    const filas = aCrear.map(function (c) {
      return { app_id: Utilities.getUuid().slice(0, 8), vacacion_id: tag, servicio: c[1],
               titular: c[0], suplente: c[2], desde: fechaDMY, hasta: fechaDMY, asignado: now };
    });
    supaInsertRet_("coberturas", filas, false);
  }
}

// Valida + aplica (escribe) las resoluciones de un evento de UNA fecha.
function aplicarResolucionesFinal(finalId, fechaDMY, empleados, resoluciones) {
  const v = validarResolucionesFinal(fechaDMY, empleados, resoluciones);
  if (v.error) return { error: v.error };
  escribirCoberturasFinal(finalId, fechaDMY, v.aCrear);
  return { ok: true };
}

// Fechas "dd/MM/yyyy" del rango [desde, hasta] cuyo día de la semana está en
// diasSet (set de getDay 0..6). Hasta `cap` fechas (seguridad). Vacío si el rango
// es inválido o no cae ningún día.
function fechasDeRango(desdeDMY, hastaDMY, diasSet, cap) {
  const a = fechaADate(desdeDMY), b = fechaADate(hastaDMY);
  if (!a || !b || a > b) return [];
  const tz = Session.getScriptTimeZone();
  const out = [];
  const d = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const end = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  let guard = 0;
  while (d <= end && guard < 1000) {
    if (diasSet[d.getDay()]) {
      out.push(Utilities.formatDate(d, tz, "dd/MM/yyyy"));
      if (cap && out.length >= cap) break;
    }
    d.setDate(d.getDate() + 1);
    guard++;
  }
  return out;
}

// ---- Feriados nacionales (dd/MM/yyyy) ----
// ⚠️ Feriados nacionales (los "días no laborables" NO van acá: para la empresa
// son día normal). Excepción agregada a mano por Andi: el 11/11/2026 es feriado
// SOLO de provincia de Buenos Aires (visita del Papa León XIV) pero nos afecta,
// así que se cuenta como feriado trabajado. Lista para confirmar/actualizar cada
// año. (El 09/11/2026 sí es nacional por la misma visita.)
const FERIADOS = [
  "01/01/2026", "16/02/2026", "17/02/2026", "24/03/2026", "02/04/2026",
  "03/04/2026", "01/05/2026", "25/05/2026", "15/06/2026", "20/06/2026",
  "09/07/2026", "17/08/2026", "12/10/2026", "09/11/2026", "11/11/2026",
  "23/11/2026",
  "05/12/2026", // Día del empleado de maestranza (gremial, NO nacional): la empresa lo toma como feriado para todo el equipo.
  "08/12/2026", "25/12/2026"
];
const FERIADOS_SET = (function () {
  const s = {};
  FERIADOS.forEach(f => {
    const m = f.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) s[Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1])] = true;
  });
  return s;
})();
function esFeriado(fechaInt) { return !!FERIADOS_SET[fechaInt]; }

// ---- Horas extra ----
// Horas semanales de contrato de un empleado (jornada completa 44 / reducida 24).
function horasContratoSemanal(empleado) {
  return (empleado === "Milagros Acuña" || empleado === "Milagros Jelvez") ? 24 : 44;
}

// Horas ASIGNADAS por semana a un empleado (suma de la duración de todos sus
// turnos en HORARIOS), con el desglose por servicio. No incluye coberturas
// temporales ni Horas Extras/Suplencias (esos no tienen horario fijo).
function horasAsignadasDe(empleado) {
  const servHor = HORARIOS[empleado] || {};
  const servicios = [];
  let total = 0;
  Object.keys(servHor).forEach(serv => {
    let min = 0, dias = 0;
    Object.keys(servHor[serv]).forEach(dow => {
      const r = servHor[serv][dow];
      const dur = horaAMin(r[1]) - horaAMin(r[0]);
      if (!isNaN(dur) && dur > 0) { min += dur; dias++; }
    });
    total += min;
    servicios.push({ nombre: serv, horas: Math.round(min / 60 * 10) / 10, dias: dias });
  });
  servicios.sort((a, b) => a.nombre.localeCompare(b.nombre));
  return { total: Math.round(total / 60 * 10) / 10, servicios: servicios };
}
// Lunes (00:00) de la semana de una fecha (semana de lunes a domingo).
function lunesDeSemana(date) {
  const d = new Date(date.getTime());
  const off = (d.getDay() + 6) % 7;      // 0=lunes … 6=domingo
  d.setDate(d.getDate() - off);
  d.setHours(0, 0, 0, 0);
  return d;
}
// Horas extra por mes de un empleado. El ÚNICO concepto de "extra" es el
// excedente semanal: se suman todas las horas trabajadas de la semana (turnos
// regulares por su duración PROGRAMADA —la tardanza no descuenta— + libres por
// su duración REAL entrada→salida, incluido lo fichado en domingo/feriado) y el
// extra = max(0, trabajadas − contrato), por mes (mes del lunes de esa semana).
// Ninguna fichada es "extra" por sí sola por el botón que se usó. Domingo y
// feriado trabajados NO suman extra aparte: solo se cuentan (horas y cantidad de
// DÍAS) para poder destacarlos. Las tardanzas se cuentan aparte (señaladas, no
// descontadas). Mira ~120 días atrás.
function horasExtraDe(empleado) {
  const servHor = HORARIOS[empleado] || {};
  const contrato = horasContratoSemanal(empleado);
  const data = fichasVals_(empleado);   // fichadas desde la base NUEVA
  if (!data.length) return [];
  const tz = Session.getScriptTimeZone();
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const desde = new Date(hoy.getTime() - 120 * 86400000);
  const minInt = desde.getFullYear() * 10000 + (desde.getMonth() + 1) * 100 + desde.getDate();

  const weekWorked = {};   // wkInt -> minutos trabajados (TODOS los días: regular programado + libre real)
  const weekMonth  = {};   // wkInt -> "yyyy-MM" (mes del lunes)
  const tardMes    = {};   // "yyyy-MM" -> cantidad de tardanzas
  const libres     = {};   // "servicio|fi" -> {ent, sal, wk}  (libres, todos los días)
  const marca      = {};   // "servicio|fi" -> {ent, sal, mes, tipo}  domingo/feriado (solo para destacar/contar)

  data.forEach(row => {
    const fechaStr = fmtCell(row[0]);
    const fi = fechaAInt(fechaStr);
    if (isNaN(fi) || fi < minInt) return;
    const servicio = (row[1] || "").toString();
    const tipo     = (row[3] || "").toString();
    const estado   = (row[9] || "").toString();
    const dObj = fechaADate(fechaStr);
    if (!dObj) return;
    const dow   = dObj.getDay();
    const lunes = lunesDeSemana(dObj);
    const wk    = lunes.getFullYear() * 10000 + (lunes.getMonth() + 1) * 100 + lunes.getDate();
    const mesF  = Utilities.formatDate(dObj, tz, "yyyy-MM");
    weekMonth[wk] = Utilities.formatDate(lunes, tz, "yyyy-MM");

    if (tipo === "Entrada" && estado.indexOf("Tarde") === 0) {
      tardMes[mesF] = (tardMes[mesF] || 0) + 1;
    }

    const hm = horaAMin(fmtCell(row[4]));

    // Horas trabajadas de la semana (base del excedente). Cuentan SIEMPRE, sea
    // día normal, domingo o feriado: el regular por su duración programada, los
    // libres por su duración real.
    if (servHor[servicio]) {
      if (tipo === "Entrada" && servHor[servicio][dow]) {
        const dur = horaAMin(servHor[servicio][dow][1]) - horaAMin(servHor[servicio][dow][0]);
        if (!isNaN(dur) && dur > 0) weekWorked[wk] = (weekWorked[wk] || 0) + dur;
      }
    } else if (SERVICIOS_LIBRES.indexOf(servicio) !== -1 || esFichadaDepto(servicio)) {
      // Libres y fichadas de depto: cuentan por su duración REAL (entrada→salida).
      const key = servicio + "|" + fi;
      const e = libres[key] || (libres[key] = { ent: [], sal: [], wk: wk });
      if (!isNaN(hm)) (tipo === "Entrada" ? e.ent : e.sal).push(hm);
    }

    // Domingo/feriado trabajado: NO suma extra aparte (ya está en el total
    // semanal); solo se registra para contar horas y cantidad de días.
    const feriado = esFeriado(fi);
    if (feriado || dow === 0) {
      const key = servicio + "|" + fi;
      const s = marca[key] || (marca[key] = { ent: [], sal: [], mes: mesF, tipo: feriado ? "feriado" : "domingo" });
      if (!isNaN(hm)) (tipo === "Entrada" ? s.ent : s.sal).push(hm);
    }
  });

  // Emparejar entrada→salida de los libres (todos los días) -> suma al total semanal.
  Object.keys(libres).forEach(k => {
    const e = libres[k];
    e.ent.sort((a, b) => a - b); e.sal.sort((a, b) => a - b);
    const n = Math.min(e.ent.length, e.sal.length);
    for (let i = 0; i < n; i++) {
      const dur = e.sal[i] - e.ent[i];
      if (dur > 0) weekWorked[e.wk] = (weekWorked[e.wk] || 0) + dur;
    }
  });

  // Domingo/feriado: horas y cantidad de DÍAS trabajados por mes (solo informativo).
  const specialMes = {}; // "yyyy-MM" -> { domingoH, feriadoH, domingoDias:{}, feriadoDias:{} }
  Object.keys(marca).forEach(k => {
    const s = marca[k];
    s.ent.sort((a, b) => a - b); s.sal.sort((a, b) => a - b);
    const n = Math.min(s.ent.length, s.sal.length);
    let tot = 0;
    for (let i = 0; i < n; i++) { const dur = s.sal[i] - s.ent[i]; if (dur > 0) tot += dur; }
    const fi = k.split("|")[1];
    const o = specialMes[s.mes] || (specialMes[s.mes] = { domingoH: 0, feriadoH: 0, domingoDias: {}, feriadoDias: {} });
    if (s.tipo === "feriado") { o.feriadoH += tot / 60; o.feriadoDias[fi] = true; }
    else                      { o.domingoH += tot / 60; o.domingoDias[fi] = true; }
  });

  const mes = {}; // "yyyy-MM" -> {overtime, trabajadas, domingo, feriado, domingoDias, feriadoDias, tardanzas}
  function bucket(m) { return mes[m] || (mes[m] = { overtime: 0, trabajadas: 0, domingo: 0, feriado: 0, domingoDias: 0, feriadoDias: 0, tardanzas: 0 }); }

  Object.keys(weekWorked).forEach(wk => {
    const workedH = weekWorked[wk] / 60;
    const o = bucket(weekMonth[wk]);
    o.overtime   += Math.max(0, workedH - contrato);
    o.trabajadas += workedH;
  });
  Object.keys(specialMes).forEach(m => {
    const o = bucket(m);
    o.domingo     += specialMes[m].domingoH;
    o.feriado     += specialMes[m].feriadoH;
    o.domingoDias += Object.keys(specialMes[m].domingoDias).length;
    o.feriadoDias += Object.keys(specialMes[m].feriadoDias).length;
  });
  Object.keys(tardMes).forEach(m => { bucket(m).tardanzas += tardMes[m]; });

  const r1 = x => Math.round(x * 10) / 10;
  return Object.keys(mes).sort().reverse().map(m => ({
    mes: m,
    overtime:    r1(mes[m].overtime),
    trabajadas:  r1(mes[m].trabajadas),
    domingo:     r1(mes[m].domingo),
    feriado:     r1(mes[m].feriado),
    domingoDias: mes[m].domingoDias,
    feriadoDias: mes[m].feriadoDias,
    tardanzas:   mes[m].tardanzas
  }));
}

// Etiqueta corta para la planilla según el servicio libre fichado (lo que se
// muestra en el badge de la novedad cuando no es feriado/domingo).
function etiquetaLibre(servicio) {
  if (servicio === "Horas Extras") return "Horas extra";
  if (servicio === "Final de obra") return "Final de obra";
  if (servicio === "Servicios extra dentro del horario") return "Servicio extra";
  if (servicio.indexOf("Suplencia") === 0) return "Suplencia";
  return servicio;
}

// Empareja entradas con salidas (listas de minutos desde medianoche). Greedy:
// cada entrada toma la primera salida posterior. Si queda una entrada sin
// salida (o una salida sin entrada), igual devuelve el evento con `falta` =
// "salida"/"entrada" y minutos 0, para NO perder un feriado/extra que quedó
// sin cerrar (antes esas fichadas sueltas desaparecían de la planilla).
function emparejarFichadas(ent, sal) {
  const e = (ent || []).slice().sort((a, b) => a - b);
  const s = (sal || []).slice().sort((a, b) => a - b);
  const out = [];
  let i = 0, j = 0;
  while (i < e.length) {
    while (j < s.length && s[j] < e[i]) {           // salida sin entrada previa
      out.push({ desde: null, hasta: s[j], minutos: 0, falta: "entrada" });
      j++;
    }
    if (j < s.length) {                             // par completo
      out.push({ desde: e[i], hasta: s[j], minutos: s[j] - e[i], falta: "" });
      i++; j++;
    } else {                                        // entrada sin salida
      out.push({ desde: e[i], hasta: null, minutos: 0, falta: "salida" });
      i++;
    }
  }
  while (j < s.length) {                            // salidas sobrantes
    out.push({ desde: null, hasta: s[j], minutos: 0, falta: "entrada" });
    j++;
  }
  return out;
}

// ---- Novedades por empleado (para la planilla mensual) ----
// Detalle DÍA POR DÍA de TODO lo que no es rutinario para el empleado, con
// entrada→salida real. Genera una fila por evento (servicio+fecha) cuando:
//  - "Feriado": trabajó un feriado nacional (cualquier servicio).
//  - "Domingo": trabajó un domingo (cualquier servicio).
//  - servicio LIBRE (Horas extra, Final de obra, Suplencia, Servicio extra),
//    en cualquier día: la fila sale con ese badge (si además es feriado/
//    domingo, manda el feriado/domingo en el badge y el servicio ya dice cuál).
//  - "Feriado (faltó)": tenía turno AGENDADO en un feriado y NO fichó (ni estaba
//    de licencia ni cubierto). Contracara del "Feriado" trabajado: sirve para ver
//    quién NO hizo el feriado (sin plus), ej. lugar con 2 personas donde va 1.
// La fila sale AUNQUE falte una de las dos fichadas (entrada sin salida, o al
// revés): trae `falta`="salida"/"entrada" y minutos 0, así nunca se pierde un
// feriado/extra que quedó sin cerrar (bug viejo: se exigía el par completo).
// Estas filas son INFORMATIVAS: no cambian el cálculo del excedente (los libres
// ya suman al total semanal; feriado/domingo no son extra aparte). Aparte,
// `excedente` = por mes, las horas trabajadas por ENCIMA del contrato semanal
// (lo único que es horas extra); no tiene hora desde/hasta (es un neto semanal).
// Lee toda la hoja (todos los meses). Los empleados sin nada devuelven listas
// vacías (= "sin novedades").
function novedadesDe(empleado) {
  const servHor = HORARIOS[empleado] || {};
  const contrato = horasContratoSemanal(empleado);
  const data = fichasVals_(empleado);   // fichadas desde la base NUEVA
  if (!data.length) return { dias: [], excedente: [] };
  const tz = Session.getScriptTimeZone();

  const weekWorked = {};   // wkInt -> minutos (todos los días: regular programado + libre real)
  const weekMonth  = {};   // wkInt -> "yyyy-MM" (mes del lunes)
  const eventos    = {};   // "servicio|fi" -> { fecha, fi, servicio, tipo, mes, ent:[], sal:[] }
  const libres     = {};   // "servicio|fi" -> { wk, ent:[], sal:[] }  (para el total semanal)
  const entradaSet = {};   // "servicio|fi" con una Entrada fichada (para detectar feriados NO trabajados)

  data.forEach(row => {
    const fechaStr = fmtCell(row[0]);
    const fi = fechaAInt(fechaStr);
    if (isNaN(fi)) return;
    const servicio = (row[1] || "").toString();
    const tipo     = (row[3] || "").toString();
    const dObj = fechaADate(fechaStr);
    if (!dObj) return;
    const dow   = dObj.getDay();
    const lunes = lunesDeSemana(dObj);
    const wk    = lunes.getFullYear() * 10000 + (lunes.getMonth() + 1) * 100 + lunes.getDate();
    const mesF  = Utilities.formatDate(dObj, tz, "yyyy-MM");
    weekMonth[wk] = Utilities.formatDate(lunes, tz, "yyyy-MM");
    const hm = horaAMin(fmtCell(row[4]));
    const esLibre = SERVICIOS_LIBRES.indexOf(servicio) !== -1;
    if (tipo === "Entrada") entradaSet[servicio + "|" + fi] = true;

    // Total semanal (base del excedente): regular por duración programada, libres
    // por duración real. Cuenta todos los días (incluido domingo/feriado).
    if (servHor[servicio]) {
      if (tipo === "Entrada" && servHor[servicio][dow]) {
        const dur = horaAMin(servHor[servicio][dow][1]) - horaAMin(servHor[servicio][dow][0]);
        if (!isNaN(dur) && dur > 0) weekWorked[wk] = (weekWorked[wk] || 0) + dur;
      }
    } else if (esLibre) {
      const key = servicio + "|" + fi;
      const e = libres[key] || (libres[key] = { wk, ent: [], sal: [] });
      if (!isNaN(hm)) (tipo === "Entrada" ? e.ent : e.sal).push(hm);
    }

    // NOVEDAD (todo lo no rutinario): feriado, domingo o servicio libre, en
    // cualquier día. Una fila por evento (servicio+fecha).
    const feriado = esFeriado(fi);
    if (feriado || dow === 0 || esLibre) {
      const etiqueta = feriado ? "Feriado" : (dow === 0 ? "Domingo" : etiquetaLibre(servicio));
      const key = servicio + "|" + fi;
      const s = eventos[key] || (eventos[key] =
        { fecha: fechaStr, fi, servicio, tipo: etiqueta, mes: mesF, ent: [], sal: [] });
      if (!isNaN(hm)) (tipo === "Entrada" ? s.ent : s.sal).push(hm);
    }
  });

  // Libres -> suma al total semanal (base del excedente; no afecta las filas).
  Object.keys(libres).forEach(k => {
    const e = libres[k];
    emparejarFichadas(e.ent, e.sal).forEach(ev => {
      if (ev.minutos > 0) weekWorked[e.wk] = (weekWorked[e.wk] || 0) + ev.minutos;
    });
  });

  // Filas de novedad: una por par entrada→salida; si falta una fichada, igual
  // sale (con lo que haya) para no perder un feriado/extra sin cerrar.
  const dias = [];
  Object.keys(eventos).forEach(k => {
    const s = eventos[k];
    emparejarFichadas(s.ent, s.sal).forEach(ev => {
      dias.push({ mes: s.mes, fecha: s.fecha, fi: s.fi, servicio: s.servicio,
                  tipo: s.tipo, desde: ev.desde, hasta: ev.hasta,
                  minutos: ev.minutos, falta: ev.falta });
    });
  });
  const ord = x => (x == null ? 1e9 : x);
  dias.sort((a, b) => a.fi - b.fi || ord(a.desde) - ord(b.desde));

  // Pase extra: FERIADOS en que el empleado tenía turno AGENDADO (HORARIOS) y NO
  // fichó. Tres casos distinguidos (contracara del "Feriado" trabajado):
  //  - con LICENCIA otorgada (aceptada) que cubre el día -> "Feriado (licencia)":
  //    pidió faltar con anticipación y se le concedió; es licencia POR feriado.
  //  - con licencia solo PENDIENTE -> no se marca todavía (no está otorgada).
  //  - sin licencia ni cobertura -> "Feriado (faltó)": no trabajó, sin plus.
  // Sirve para ver en cada feriado quién lo trabajó (plus), quién faltó y quién
  // tenía licencia (ej. lugares con 2 personas donde va 1 sola).
  const hoyIntN = (function () { const d = new Date(); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); })();
  const altaIntN  = fechaAInt((VACAS_CONFIG[empleado] || {}).alta);
  const ausDesdeN = fechaAInt(AUSENCIAS_DESDE);
  let pisoN = isNaN(ausDesdeN) ? -Infinity : ausDesdeN;
  if (!isNaN(altaIntN)) pisoN = Math.max(pisoN, altaIntN);
  // Licencias del empleado, separadas por estado.
  const vacsAcep = [], vacsPend = [];
  vacacionesVals_().forEach(function (r) {
    if ((r[1] || "").toString() !== empleado) return;
    const est = (r[5] || "").toString();
    if (est === "Aceptada")       vacsAcep.push([fechaAInt(r[2]), fechaAInt(r[3]), (r[8] || "").toString()]);
    else if (est === "Pendiente") vacsPend.push([fechaAInt(r[2]), fechaAInt(r[3])]);
  });
  const enRango = (arr, fi) => arr.some(v => !isNaN(v[0]) && !isNaN(v[1]) && fi >= v[0] && fi <= v[1]);
  // Coberturas donde este empleado es titular (servicio cubierto/justificado).
  const cubiertoN = {};
  coberturasVals_().forEach(function (r) {
    if ((r[3] || "").toString() !== empleado) return;
    const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
    if (isNaN(d) || isNaN(h)) return;
    (cubiertoN[(r[2] || "").toString()] = cubiertoN[(r[2] || "").toString()] || []).push([d, h]);
  });
  FERIADOS.forEach(fstr => {
    const fi = fechaAInt(fstr);
    if (isNaN(fi) || fi < pisoN || fi >= hoyIntN) return;          // fuera de rango / feriado de hoy o futuro
    const licAcep = vacsAcep.find(v => !isNaN(v[0]) && !isNaN(v[1]) && fi >= v[0] && fi <= v[1]);
    const conLicencia = !!licAcep;
    const licenciaTipo = licAcep ? (licAcep[2] || "") : "";
    const licenciaPend = !conLicencia && enRango(vacsPend, fi);
    const dObjF = fechaADate(fstr);
    const mesF2 = Utilities.formatDate(dObjF, tz, "yyyy-MM");
    serviciosRegularesEnFecha(empleado, fstr).forEach(sv => {
      const serv = sv.servicio;
      if (entradaSet[serv + "|" + fi]) return;                     // fichó: ya hay fila "Feriado"
      if (conLicencia) {                                           // licencia otorgada por feriado
        dias.push({ mes: mesF2, fecha: fstr, fi, servicio: serv, tipo: "Feriado (licencia)",
                    desde: null, hasta: null, minutos: 0, licencia: true, licenciaTipo });
        return;
      }
      if (licenciaPend) return;                                    // pedido pendiente: no se marca aún
      const rg = cubiertoN[serv];
      if (rg && rg.some(x => fi >= x[0] && fi <= x[1])) return;     // cubierto/justificado
      dias.push({ mes: mesF2, fecha: fstr, fi, servicio: serv, tipo: "Feriado (faltó)",
                  desde: null, hasta: null, minutos: 0, noTrabajado: true });
    });
  });
  dias.sort((a, b) => a.fi - b.fi || ord(a.desde) - ord(b.desde));

  // Excedente semanal por mes (lo único que es horas extra).
  const exMes = {};
  Object.keys(weekWorked).forEach(wk => {
    const over = Math.max(0, weekWorked[wk] / 60 - contrato);
    if (over > 0) exMes[weekMonth[wk]] = (exMes[weekMonth[wk]] || 0) + over;
  });
  const r1 = x => Math.round(x * 10) / 10;
  const excedente = Object.keys(exMes).sort().map(m => ({ mes: m, horas: r1(exMes[m]) }));

  return { dias, excedente };
}

// ---- Tiempo extra por fichada ----
// Hoja donde vive el tiempo extra detectado en las salidas (una fila por
// evento, con su estado de aprobación). Se crea sola la primera vez.
function getTiempoExtraSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(TIEMPO_EXTRA_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(TIEMPO_EXTRA_SHEET);
    sheet.appendRow(TIEMPO_EXTRA_HEADERS);
    sheet.getRange(1, 1, 1, TIEMPO_EXTRA_HEADERS.length)
      .setBackground("#4f46e5").setFontColor("white").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Registra el tiempo extra de una salida si supera el umbral. `minutos` ya viene
// calculado = (salida − entrada) − duración asignada. Idempotente por
// empleado+fecha+servicio (un servicio regular ficha una vez por día): si ya hay
// una fila para esa combinación no-Anulada, no duplica. Devuelve los minutos
// registrados (0 si no aplica).
function registrarTiempoExtra(empleado, fecha, servicio, horaEntrada, horaSalida, minutos) {
  if (isNaN(minutos) || minutos < TIEMPO_EXTRA_MIN) return 0;
  // No contabilizar salidas anteriores a la fecha de arranque.
  const fi = fechaAInt(fecha), desde = fechaAInt(TIEMPO_EXTRA_DESDE);
  if (!isNaN(fi) && !isNaN(desde) && fi < desde) return 0;
  // Domingos y feriados NO cuentan acá: ya van completos como novedad aparte
  // (Domingo/Feriado en novedadesDe). Este tiempo extra es solo para días
  // normales que se estiraron más allá del turno asignado.
  if (diaDeSemana(fecha) === 0 || esFeriado(fi)) return 0;
  // Dup: ya hay uno NO anulado de ese empleado+fecha+servicio.
  const dup = supaSelect_("tiempo_extra",
    "empleado=eq." + supaEq_(empleado) + "&fecha=eq." + supaEq_(fecha) +
    "&servicio=eq." + supaEq_(servicio) + "&estado=neq.Anulada&select=id&limit=1");
  if (dup.length) return 0;
  const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
  supaInsertRet_("tiempo_extra", {
    app_id: Utilities.getUuid().slice(0, 8), empleado: empleado, fecha: fecha, servicio: servicio,
    entrada: horaEntrada, salida: horaSalida, minutos: String(minutos),
    estado: "Pendiente", detectada: now, resuelto: ""
  }, false);
  return minutos;
}

// Backfill: recorre las fichadas YA cargadas de un empleado y registra el
// tiempo extra que falte (idempotente vía registrarTiempoExtra). Empareja la
// primera Entrada con la última Salida de cada servicio regular por día, desde
// TIEMPO_EXTRA_DESDE. Cubre las fichadas anteriores al deploy de la feature.
// Nota: solo mira los servicios propios del empleado (HORARIOS[empleado]); las
// coberturas de otro las registra el camino en vivo al fichar la salida.
function detectarTiempoExtra(empleado) {
  const servHor = HORARIOS[empleado];
  if (!servHor) return;
  const data = fichasVals_(empleado);   // fichadas desde la base NUEVA
  if (!data.length) return;
  const desde = fechaAInt(TIEMPO_EXTRA_DESDE);
  const grp = {}; // "servicio|fi" -> { fecha, servicio, dow, ent:[], sal:[] }
  data.forEach(row => {
    const fechaStr = fmtCell(row[0]);
    const fi = fechaAInt(fechaStr);
    if (isNaN(fi) || (!isNaN(desde) && fi < desde)) return;
    const servicio = (row[1] || "").toString();
    if (!servHor[servicio]) return;              // solo servicios regulares propios
    const dow = diaDeSemana(fechaStr);
    if (!servHor[servicio][dow]) return;         // ese día no tiene turno
    const hm = horaAMin(fmtCell(row[4]));
    if (isNaN(hm)) return;
    const key = servicio + "|" + fi;
    const g = grp[key] || (grp[key] = { fecha: fechaStr, servicio, dow, ent: [], sal: [] });
    ((row[3] || "").toString() === "Entrada" ? g.ent : g.sal).push({ hm, hora: fmtCell(row[4]) });
  });
  Object.keys(grp).forEach(k => {
    const g = grp[k];
    if (!g.ent.length || !g.sal.length) return;  // día sin par completo: se ignora
    g.ent.sort((a, b) => a.hm - b.hm);
    g.sal.sort((a, b) => a.hm - b.hm);
    const ent = g.ent[0], sal = g.sal[g.sal.length - 1];
    const rango = servHor[g.servicio][g.dow];
    const durProg = horaAMin(rango[1]) - horaAMin(rango[0]);
    if (isNaN(durProg) || durProg <= 0) return;
    registrarTiempoExtra(empleado, g.fecha, g.servicio, ent.hora, sal.hora, (sal.hm - ent.hm) - durProg);
  });
}

// Mapa "fecha|servicio" -> { minutos, estado } del tiempo extra NO anulado de un
// empleado. Sirve para pintar el badge amarillo en el historial de fichadas.
function tiempoExtraMap(empleado) {
  const map = {};
  supaSelect_("tiempo_extra",
    "empleado=eq." + supaEq_(empleado) + "&estado=neq.Anulada&select=fecha,servicio,minutos,estado")
    .forEach(function (r) {
      map[(r.fecha || "") + "|" + (r.servicio || "")] = { minutos: Number(r.minutos) || 0, estado: r.estado };
    });
  return map;
}

// Tiempo extra APROBADO de un empleado, agrupado por mes, para las novedades.
// Devuelve [{ mes, fecha, servicio, minutos }] ordenado por fecha.
function tiempoExtraAprobadoDe(empleado) {
  const out = [];
  supaSelect_("tiempo_extra",
    "empleado=eq." + supaEq_(empleado) + "&estado=eq.Aprobada&select=fecha,servicio,minutos")
    .forEach(function (r) {
      const fechaStr = (r.fecha || "").toString();
      const dObj = fechaADate(fechaStr);
      if (!dObj) return;
      out.push({
        mes: Utilities.formatDate(dObj, Session.getScriptTimeZone(), "yyyy-MM"),
        fecha: fechaStr, fi: fechaAInt(fechaStr),
        servicio: (r.servicio || "").toString(), minutos: Number(r.minutos) || 0
      });
    });
  out.sort((a, b) => (a.fi || 0) - (b.fi || 0));
  return out;
}

// Conjunto de nombres de servicio válidos: los reales (todos figuran en
// HORARIOS) + los libres (Horas Extras / Suplencias). Sirve para validar el
// parámetro `servicio` de adminServicioGlobal contra una lista conocida.
function serviciosConocidos() {
  const set = {};
  Object.keys(HORARIOS).forEach(emp =>
    Object.keys(HORARIOS[emp]).forEach(s => { set[s] = true; }));
  SERVICIOS_LIBRES.forEach(s => { set[s] = true; });
  return set;
}

// One-shot (2026-11-10): Jonte (Rebeca Ayala) pasó de 12:30 a 12:45 los Mar/Jue.
// Recalcula la/s Entrada/s de HOY que se guardaron con la referencia vieja (12:30)
// usando el nuevo inicio (12:45): si ya no es tarde, pasa a "A tiempo" y limpia el
// motivo. Corre una sola vez (flag en Script Properties). Se puede borrar después.
function recalcTardanzaJonteUnaVez_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty("RECALC_JONTE_1245") === "done") return;
  try {
    const EMP = "Rebeca Ayala", SERV = "Jonte", FECHA = "10/11/2026",
          INICIO = "12:45", TOL = 10;
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(EMP);
    if (sheet && sheet.getLastRow() > 1) {
      const n = sheet.getLastRow() - 1;
      const data = sheet.getRange(2, 1, n, HEADERS.length).getValues();
      const refMin = Number(INICIO.split(":")[0]) * 60 + Number(INICIO.split(":")[1]);
      data.forEach(function (row, i) {
        if (fmtCell(row[0]) !== FECHA) return;
        if ((row[1] || "").toString() !== SERV) return;
        if ((row[3] || "").toString() !== "Entrada") return;
        const hm = /^(\d{1,2}):(\d{2})/.exec(normalizarHora24(fmtCell(row[4])));
        if (!hm) return;
        const diff = (Number(hm[1]) * 60 + Number(hm[2])) - refMin;
        const estado = diff > TOL ? ("Tarde " + diff + " min") : "A tiempo";
        const fila = i + 2;
        sheet.getRange(fila, 10).setNumberFormat("@").setValue(estado);
        if (diff <= TOL) sheet.getRange(fila, 11).setNumberFormat("@").setValue(""); // ya no es tarde: sin motivo
      });
    }
    invalidarReportes();
  } catch (err) { /* no romper doGet por el recálculo */ }
  props.setProperty("RECALC_JONTE_1245", "done");
}

function doGet(e) {
  const p = e.parameter || {};
  recalcTardanzaJonteUnaVez_();

  // ---- LOGIN: solo valida credenciales, no escribe nada ----
  // Devuelve el rol para que el cliente sepa qué pantalla mostrar.
  if (p.action === "login") {
    // El usuario escribe su nombre (ya no elige de una lista): lo resolvemos al
    // nombre canónico y de ahí sale su categoría/rol. Devolvemos `usuario` para
    // que el front use el nombre canónico en todas las llamadas siguientes.
    const usuario = resolverUsuario(p.empleado);
    // Rol base para el ruteo del front: admin > empleado > supervisor "puro".
    // Alejandro es empleado Y supervisor: entra como "empleado" con supervisor:true.
    const role = !usuario ? null
               : esAdminNombre(usuario) ? "admin"
               : esEmpleado(usuario)    ? "empleado"
               : esSupervisor(usuario)  ? "supervisor"
               : esCliente(usuario)     ? "cliente" : null;
    if (role) {
      const res = verificarUsuario(usuario, p.hash);
      if (res.ok) {
        return jsonOut({ status: "ok", role, usuario, supervisor: esSupervisor(usuario),
                         mustChangePassword: !!res.mustChange });
      }
    }
    return jsonOut({ status: "error", message: "Usuario o contraseña incorrectos" });
  }

  // ---- TEMP (migración B1): prueba de conexión a la base nueva ----
  if (p.action === "supaPing") {
    return jsonOut(supaPing());
  }

  // ---- CAMBIAR CONTRASEÑA (self-service) ----
  // El usuario manda su hash actual y el nuevo (SHA-256 hex). Se verifica el
  // actual, se guarda el nuevo (HMAC) y se resetea la fecha de caducidad.
  if (p.action === "cambiarPassword" && p.empleado && p.hash && p.nuevoHash) {
    const usuario = p.empleado;
    if (!esEmpleado(usuario) && !esAdminNombre(usuario) && !esSupervisor(usuario) && !esCliente(usuario)) {
      return jsonOut({ status: "error", message: "Usuario inválido" });
    }
    if (!verificarUsuario(usuario, p.hash).ok) {
      return jsonOut({ status: "error", message: "Contraseña actual incorrecta" });
    }
    if (!/^[0-9a-f]{64}$/.test(p.nuevoHash)) {
      return jsonOut({ status: "error", message: "Contraseña nueva inválida" });
    }
    if (tiempoConstanteIgual(p.nuevoHash, p.hash)) {
      return jsonOut({ status: "error", message: "La nueva contraseña no puede ser igual a la actual" });
    }
    const nuevaCred = credencial(p.nuevoHash);
    if (!nuevaCred) {
      return jsonOut({ status: "error", message: "Falta inicializar la auth (correr setupAuth)" });
    }
    try {
      guardarCredencial(usuario, nuevaCred);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: historial de fichadas de cualquier empleado (solo dueños) ----
  if (p.action === "adminHistorial" && p.empleado) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return jsonOut({ status: "ok", records: historialDeEmpleado(p.empleado) });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- HORAS ASIGNADAS: horas semanales cargadas por empleado (por servicio) ----
  if (p.action === "adminHorasAsignadas") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      // Sale de HORARIOS (config, no lee la planilla): TTL más largo.
      return cachedJson("rep:horasasignadas", 600, function () {
        const records = EMPLEADOS.map(e => {
          const a = horasAsignadasDe(e);
          return { empleado: e, contrato: horasContratoSemanal(e), total: a.total, servicios: a.servicios };
        });
        return { status: "ok", records };
      });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- HORAS EXTRA: por empleado y por mes (excedente sobre el contrato) ----
  if (p.action === "adminHorasExtra") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return cachedJson("rep:horasextra", CACHE_TTL_REPORTES, function () {
        const records = EMPLEADOS.map(e => ({
          empleado: e,
          contrato: horasContratoSemanal(e),
          meses:    horasExtraDe(e)
        }));
        return { status: "ok", records };
      });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- MIS HORAS: el empleado ve SUS propias horas por mes (trabajadas,
  // excedente sobre el contrato, domingos/feriados trabajados). Misma lógica que
  // adminHorasExtra pero acotada al empleado autenticado. ----
  if (p.action === "misHorasExtra" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return jsonOut({
        status: "ok",
        contrato: horasContratoSemanal(p.empleado),
        meses: horasExtraDe(p.empleado)
      });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- NOVEDADES: planilla mensual con el detalle día por día de feriados,
  // domingos y horas extra trabajadas (entrada→salida, servicio) + excedente
  // semanal por mes. Un empleado sin nada igual aparece (dias/excedente vacíos
  // = "sin novedades" en el front). Solo admins. ----
  if (p.action === "adminNovedades") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return cachedJson("rep:novedades", CACHE_TTL_REPORTES, function () {
        const records = EMPLEADOS.map(e => {
          const n = novedadesDe(e);
          return { empleado: e, contrato: horasContratoSemanal(e), dias: n.dias,
                   excedente: n.excedente, tiempoExtra: tiempoExtraAprobadoDe(e) };
        });
        return { status: "ok", records };
      });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- SERVICIO GLOBAL: todas las fichadas de un servicio "libre" (Horas
  // Extras / Suplencias) juntas, de TODOS los empleados, con dirección y
  // empleado. A diferencia de adminHistorial (una hoja), recorre todas las
  // hojas de empleados y filtra por servicio. Solo admins.
  if (p.action === "adminServicioGlobal" && p.servicio) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (!serviciosConocidos()[p.servicio]) {
      return jsonOut({ status: "error", message: "Servicio inválido" });
    }
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const records = [];
      ss.getSheets().forEach(sheet => {
        const empleado = sheet.getName();
        if (HOJAS_NO_EMPLEADO.indexOf(empleado) !== -1) return;
        const lastRow = sheet.getLastRow();
        if (lastRow <= 1) return;
        const data = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
        data.forEach((row, i) => {
          if ((row[1] || "").toString() !== p.servicio) return;
          const lat = row[5], lon = row[6];
          const tieneGPS = lat && lon && lat !== "No disponible" && lon !== "No disponible";
          records.push({
            fila:      i + 2,
            empleado:  empleado,
            fecha:     fmtCell(row[0]),
            direccion: row[2],
            tipo:      row[3],
            hora:      fmtCell(row[4]),
            linkGPS:   tieneGPS ? `https://www.google.com/maps?q=${lat},${lon}` : "No disponible",
            estado:    row[9] || "",
            motivo:    (row[10] || "").toString()
          });
        });
      });
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: cargar una fichada manualmente para un empleado ----
  // Corrección administrativa (empleado sin señal, olvido, etc.). No aplica las
  // validaciones de secuencia/horario: el admin carga lo que necesita. Se marca
  // como carga manual (sin GPS). Solo admins.
  if (p.action === "adminFichar" && p.empleado) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (!esEmpleado(p.empleado)) {
      return jsonOut({ status: "error", message: "Empleado inválido" });
    }
    if (p.tipo !== "Entrada" && p.tipo !== "Salida") {
      return jsonOut({ status: "error", message: "Tipo inválido" });
    }
    const servicio = (p.servicio || "").toString();
    const fecha    = (p.fecha || "").toString();
    const hora     = normalizarHora24((p.hora || "").toString());
    if (!servicio || !fecha || !hora) {
      return jsonOut({ status: "error", message: "Faltan datos (servicio, fecha u hora)" });
    }
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      let sheet = ss.getSheetByName(p.empleado);
      if (!sheet) {
        sheet = ss.insertSheet(p.empleado);
        const hr = sheet.getRange(1, 1, 1, HEADERS.length);
        sheet.appendRow(HEADERS);
        hr.setBackground("#4f46e5").setFontColor("white").setFontWeight("bold").setFontSize(11);
        sheet.setFrozenRows(1);
      }
      const row = sheet.getLastRow() + 1;
      sheet.getRange(row, 1).setNumberFormat("@").setValue(fecha);
      sheet.getRange(row, 2).setValue(servicio);
      sheet.getRange(row, 3).setValue((p.direccion || "").toString());
      sheet.getRange(row, 4).setValue(p.tipo);
      sheet.getRange(row, 5).setNumberFormat("@").setValue(hora);
      sheet.getRange(row, 6).setValue("No disponible");
      sheet.getRange(row, 7).setValue("No disponible");
      sheet.getRange(row, 8).setValue("No disponible");
      sheet.getRange(row, 9).setValue("Carga manual (admin)");
      sheet.getRange(row, 10).setValue((p.estado || "").toString());
      sheet.getRange(row, 11).setNumberFormat("@").setValue("");
      sheet.getRange(row, 1, 1, HEADERS.length)
        .setBackground(p.tipo === "Entrada" ? "#f0fdf4" : "#fef2f2");
      invalidarReportes(); // carga manual cambia resumen/tardanzas/novedades
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ANULAR una fichada: el admin borra una entrada/salida de un empleado.
  // Verifica fecha/hora/tipo de la fila antes de borrar, para no eliminar otra
  // si la vista del admin quedó desactualizada. Solo admins.
  if (p.action === "anularFichada" && p.empleado && p.fila) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (HOJAS_NO_EMPLEADO.indexOf(p.empleado) !== -1) {
      return jsonOut({ status: "error", message: "Hoja inválida" });
    }
    try {
      const id = parseInt(p.fila, 10); // `fila` ahora es el id de la fila en la base
      if (isNaN(id)) {
        return jsonOut({ status: "error", message: "Fila inválida. Recargá y probá de nuevo." });
      }
      const rows = supaSelect_("fichadas",
        "id=eq." + id + "&empleado=eq." + supaEq_(p.empleado) + "&select=id,fecha,hora,tipo&limit=1");
      if (!rows.length) {
        return jsonOut({ status: "error", message: "La fichada ya no existe. Recargá y probá de nuevo." });
      }
      const row = rows[0];
      if ((row.fecha || "") !== (p.fecha || "") ||
          (row.hora  || "") !== (p.hora  || "") ||
          (row.tipo  || "") !== (p.tipo  || "")) {
        return jsonOut({ status: "error", message: "La fichada cambió. Recargá y probá de nuevo." });
      }
      supaDelete_("fichadas", "id=eq." + id);
      invalidarReportes(); // anular una fichada cambia resumen/tardanzas/novedades
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- RESUMEN: fichadas RECIENTES de TODOS los empleados juntas ----
  // Para que el admin vea de un vistazo (agrupado por día del lado del
  // cliente) los ingresos recientes sin entrar empleado por empleado.
  // Recorre todas las hojas del Sheet salvo las que no son de empleados,
  // así también aparece el historial de empleados ya dados de baja.
  // Solo lee la COLA (últimas RESUMEN_TAIL filas) de cada hoja: el costo no
  // crece con el histórico acumulado. El historial completo por empleado
  // sigue disponible en el flujo "adminHistorial".
  if (p.action === "adminResumen") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return cachedJson("rep:resumen", CACHE_TTL_REPORTES, function () {
        // Las fichadas más recientes de TODOS, desde la base NUEVA (el front agrupa
        // por día). `fila` = id de la fila (lo usa anular).
        const data = supaSelect_("fichadas",
          "order=id.desc&limit=3000" +
          "&select=id,empleado,fecha,servicio,direccion,tipo,hora,latitud,longitud,estado,motivo_tardanza");
        const records = data.map(function (r) {
          const lat = r.latitud, lon = r.longitud;
          const tieneGPS = lat && lon && lat !== "No disponible" && lon !== "No disponible";
          return {
            fila:      r.id,
            empleado:  r.empleado,
            fecha:     r.fecha,
            servicio:  r.servicio,
            direccion: r.direccion,
            tipo:      r.tipo,
            hora:      r.hora,
            linkGPS:   tieneGPS ? `https://www.google.com/maps?q=${lat},${lon}` : "No disponible",
            estado:    r.estado || "",
            motivo:    (r.motivo_tardanza || "").toString()
          };
        });
        return { status: "ok", records };
      });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- TARDANZAS: todas las llegadas tarde de todos los empleados ----
  // Recorre las hojas de empleados (cola de TARDANZAS_TAIL filas) y junta las
  // Entradas marcadas "Tarde N min". El cliente agrupa por día y arma el
  // resumen mensual. Solo admins.
  if (p.action === "adminTardanzas") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return cachedJson("rep:tardanzas", CACHE_TTL_REPORTES, function () {
        // Entradas marcadas "Tarde N min", de TODOS, desde la base NUEVA.
        const data = supaSelect_("fichadas",
          "estado=like.Tarde*&order=id.desc&limit=2000" +
          "&select=id,empleado,servicio,tipo,fecha,hora,estado,motivo_tardanza");
        const records = [];
        data.forEach(function (r) {
          const m = (r.estado || "").toString().match(/Tarde\s+(\d+)/);
          if (!m) return;
          records.push({
            fila:     r.id,
            empleado: r.empleado,
            servicio: r.servicio,
            tipo:     r.tipo,
            fecha:    r.fecha,
            hora:     r.hora,
            minutos:  Number(m[1]),
            motivo:   (r.motivo_tardanza || "").toString()
          });
        });
        return { status: "ok", records };
      });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- HISTORIAL ----
  if (p.action === "historial" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const empleado = p.empleado;
      const data = fichasVals_(empleado);  // fichadas desde la base NUEVA
      if (!data.length) return jsonOut({ status: "ok", records: [] });
      // Mientras se valida, el tiempo extra solo lo ven los admins (no el empleado).
      const extraMap = TIEMPO_EXTRA_VISIBLE_EMPLEADO ? tiempoExtraMap(empleado) : {};
      const records = data.reverse().map(row => ({
        fecha:    row[0],
        servicio: row[1],
        tipo:     row[3],
        hora:     row[4],
        lat:      row[5],
        lon:      row[6],
        linkGPS:  typeof row[7] === "string" && row[7] ? row[7] : (row[5] && row[6] ? `https://www.google.com/maps?q=${row[5]},${row[6]}` : "No disponible"),
        estado:   row[9] || "",
        motivo:   (row[10] || "").toString(),
        extra:    (row[3] === "Salida") ? (extraMap[(row[0] || "") + "|" + row[1]] || null) : null
      }));

      return jsonOut({ status: "ok", records });

    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- MATERIALES: lista de productos con su estado para un servicio ----
  // Acepta auth de empleado (el que pide) o de admin (dueño que consulta).
  if (p.action === "materiales" && p.servicio) {
    if (!checkAuth(p.empleado, p.hash) && !checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const map = {};
      supaSelect_("materiales",
        "servicio=eq." + supaEq_(p.servicio) + "&select=producto,estado,cantidad,fecha").forEach(function (r) {
        map[(r.producto || "").toString()] = {
          estado: (r.estado || "disponible").toString(),
          cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString()
        };
      });
      const productos = productosDeServicio(p.servicio).map(function (nombre) {
        const e = map[nombre] || { estado: "disponible", cantidad: "", fecha: "" };
        return { nombre, estado: e.estado, cantidad: e.cantidad, fecha: e.fecha };
      });
      return jsonOut({ status: "ok", productos });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- PEDIR un producto para un servicio (bloquea hasta que se reciba) ----
  if (p.action === "pedir" && p.servicio && p.producto) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (!esProductoValido(p.servicio, p.producto)) {
      return jsonOut({ status: "error", message: "Producto inválido" });
    }
    try {
      const est = materialDe_(p.servicio, p.producto);
      if (est.estado !== "disponible") {
        return jsonOut({ status: "error", message: "Ese producto ya está pedido para este servicio" });
      }
      const cantidad = normalizarCantidad(p.cantidad);
      const fecha = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy");
      setMaterial_(p.servicio, p.producto, "pedido", cantidad, fecha);
      logPedido(p.empleado, p.servicio, p.producto, "Pedido", cantidad);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- COMPRAR: el admin pasa un pedido de PEDIDO a COMPRADO ----
  if (p.action === "comprar" && p.servicio && p.producto) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (!esProductoValido(p.servicio, p.producto)) {
      return jsonOut({ status: "error", message: "Producto inválido" });
    }
    try {
      const est = materialDe_(p.servicio, p.producto);
      if (est.estado !== "pedido") {
        return jsonOut({ status: "error", message: "Ese producto no está pendiente de compra" });
      }
      // Mantiene la cantidad y la fecha original del pedido; solo cambia el estado.
      setMaterial_(p.servicio, p.producto, "comprado", est.cantidad, est.fecha);
      logPedido(p.admin, p.servicio, p.producto, "Comprado", est.cantidad);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- RETIRAR: el supervisor (o un admin de respaldo) pasa un producto de
  // COMPRADO a RETIRADO (lo levantó para llevarlo al servicio) ----
  if (p.action === "retirar" && p.servicio && p.producto) {
    if (!checkSupervisor(p.usuario, p.hash) && !checkAdmin(p.usuario, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (!esProductoValido(p.servicio, p.producto)) {
      return jsonOut({ status: "error", message: "Producto inválido" });
    }
    try {
      const est = materialDe_(p.servicio, p.producto);
      if (est.estado !== "comprado") {
        return jsonOut({ status: "error", message: "Ese producto no está comprado (listo para retirar)" });
      }
      // Mantiene cantidad y fecha original; solo cambia el estado.
      setMaterial_(p.servicio, p.producto, "retirado", est.cantidad, est.fecha);
      logPedido(p.usuario, p.servicio, p.producto, "Retirado", est.cantidad);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- RECIBIDO: el empleado confirma la recepción y libera el producto ----
  // Sale desde cualquier estado activo (RETIRADO es el normal; también tolera
  // PEDIDO/COMPRADO por si quedó algo a mitad de camino).
  if (p.action === "recibido" && p.servicio && p.producto) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (!esProductoValido(p.servicio, p.producto)) {
      return jsonOut({ status: "error", message: "Producto inválido" });
    }
    try {
      const est = materialDe_(p.servicio, p.producto);
      if (est.estado === "disponible") {
        return jsonOut({ status: "error", message: "No hay un pedido pendiente para este producto" });
      }
      setMaterial_(p.servicio, p.producto, "disponible");
      logPedido(p.empleado, p.servicio, p.producto, "Recibido", est.cantidad);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: fijar el estado de VARIOS productos de un servicio de una (libertad total) ----
  // `items` = JSON [{producto, estado, cantidad}]. Cada estado puede ser
  // "disponible" (libera la celda), "pedido", "comprado" o "retirado". Sirve para
  // corregir estados, cargar pedidos a mano o cancelar equivocados, todo junto.
  // Mantiene la fecha original del pedido si ya existía. Solo admins.
  if (p.action === "adminSetMaterialesBatch" && p.servicio && p.items) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    let items;
    try { items = JSON.parse(p.items); } catch (e) { items = null; }
    if (!Array.isArray(items) || !items.length) {
      return jsonOut({ status: "error", message: "Nada para guardar" });
    }
    try {
      // La UI solo manda servicios de la lista conocida.
      if (!serviciosConocidos()[p.servicio]) {
        return jsonOut({ status: "error", message: "Servicio inválido" });
      }
      const tz = Session.getScriptTimeZone();
      let aplicados = 0;
      items.forEach(function (it) {
        const producto = (it.producto || "").toString();
        const estado   = (it.estado || "").toString().toLowerCase();
        if (!esProductoValido(p.servicio, producto)) return;
        if (["disponible", "pedido", "comprado", "retirado"].indexOf(estado) === -1) return;

        const prev = materialDe_(p.servicio, producto);

        if (estado === "disponible") {
          if (prev.estado !== "disponible") {
            setMaterial_(p.servicio, producto, "disponible");
            logPedido(p.admin, p.servicio, producto, "Liberado", prev.cantidad || "");
            aplicados++;
          }
          return;
        }
        const cant   = normalizarCantidad(it.cantidad || prev.cantidad || 1);
        const fecha  = prev.fecha || Utilities.formatDate(new Date(), tz, "dd/MM/yyyy");
        const accion = estado === "pedido" ? "Pedido" : estado === "comprado" ? "Comprado" : "Retirado";
        setMaterial_(p.servicio, producto, estado, cant, fecha);
        logPedido(p.admin, p.servicio, producto, accion, cant);
        aplicados++;
      });
      return jsonOut({ status: "ok", aplicados: aplicados });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ======================= SUPERVISOR =======================

  // ---- Registrar una visita de supervisión (checklist + GPS obligatorio) ----
  if (p.action === "registrarSupervision" && p.servicio) {
    if (!checkSupervisor(p.usuario, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (SERVICIOS_SIN_SUPERVISION.indexOf(p.servicio) !== -1) {
      return jsonOut({ status: "error", message: "Ese servicio no se supervisa" });
    }
    const lat = (p.lat || "").toString(), lon = (p.lon || "").toString();
    if (!lat || !lon || lat === "No disponible" || lon === "No disponible") {
      return jsonOut({ status: "error", message: "Falta la ubicación (GPS) de la visita" });
    }
    let itemsObj = {};
    try { itemsObj = JSON.parse(p.items || "{}"); } catch (e) { itemsObj = {}; }
    const itemsOut = {};
    SUPERVISION_ITEMS.forEach(function (it) {
      const nivel = (itemsObj[it] || "").toString().trim();
      if (SUPERVISION_NIVELES.indexOf(nivel) !== -1) itemsOut[it] = nivel;
    });
    if (!Object.keys(itemsOut).length) {
      return jsonOut({ status: "error", message: "Puntuá al menos un ítem de la checklist" });
    }
    try {
      const tz = Session.getScriptTimeZone();
      const now = new Date();
      supaInsertRet_("supervisiones", {
        fecha: Utilities.formatDate(now, tz, "dd/MM/yyyy"),
        hora: Utilities.formatDate(now, tz, "HH:mm:ss"),
        supervisor: p.usuario, servicio: p.servicio,
        items: itemsOut, observaciones: (p.observaciones || "").toString(),
        latitud: lat, longitud: lon,
        link_gps: "https://www.google.com/maps?q=" + lat + "," + lon,
        precision_m: (p.precision || "").toString()
      }, false);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Supervisor: sus propias visitas (últimos ~90 días) para el semáforo ----
  // Acepta admin (p.admin) para que el panel pueda ver, en la vista previa de un
  // empleado, las visitas reales del supervisor previsualizado (p.usuario).
  if (p.action === "misSupervisiones") {
    if (!checkSupervisor(p.usuario, p.hash) && !checkAdmin(p.admin || p.usuario, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
      const desde = new Date(hoy.getTime() - 90 * 86400000);
      const desdeInt = desde.getFullYear() * 10000 + (desde.getMonth() + 1) * 100 + desde.getDate();
      const records = leerSupervisiones(desdeInt).filter(function (r) { return r.supervisor === p.usuario; });
      return jsonOut({ status: "ok", records: records, items: SUPERVISION_ITEMS });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Admin: todas las supervisiones (reporte + visitas faltantes) ----
  if (p.action === "adminSupervisiones") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return jsonOut({ status: "ok", records: leerSupervisiones(0), items: SUPERVISION_ITEMS });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Supervisor/Admin: materiales en estado COMPRADO, listos para retirar ----
  if (p.action === "supMaterialesComprados") {
    if (!checkSupervisor(p.usuario, p.hash) && !checkAdmin(p.admin || p.usuario, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("materiales", "estado=eq.comprado&select=servicio,producto,cantidad,fecha")
        .map(function (r) {
          return { servicio: r.servicio, producto: r.producto,
                   cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() };
        });
      return jsonOut({ status: "ok", records: records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Supervisor: ver las fichadas (entrada/salida) de un empleado ----
  // Acepta admin (p.admin) para la vista previa del supervisor en el panel.
  if (p.action === "supHistorial" && p.empleado) {
    if (!checkSupervisor(p.usuario, p.hash) && !checkAdmin(p.admin || p.usuario, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      return jsonOut({ status: "ok", records: historialDeEmpleado(p.empleado) });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- PEDIDOS ACTIVOS: los que están en PEDIDO o COMPRADO ahora mismo ----
  // Lee la grilla (estado actual, no el log) y devuelve cada celda activa
  // con su servicio, producto, cantidad, fecha y estado. El admin arma la
  // lista "para comprar" y marca cada uno como comprado. Solo admins.
  if (p.action === "adminPedidosActivos") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("materiales",
        "estado=in.(pedido,comprado)&select=servicio,producto,estado,cantidad,fecha")
        .map(function (r) {
          return { servicio: r.servicio, producto: r.producto, estado: (r.estado || "").toString(),
                   cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() };
        });
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- RESUMEN: TODOS los pedidos de materiales de TODOS los servicios ----
  // Para que el admin vea todo el log junto (agrupado por día del lado del
  // cliente) sin entrar servicio por servicio. Solo admins.
  if (p.action === "adminResumenPedidos") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("historial_pedidos",
        "order=id&select=fecha,hora,empleado,servicio,producto,accion,cantidad")
        .map(function (r) {
          return { fecha: r.fecha, hora: r.hora, empleado: r.empleado, servicio: r.servicio,
                   producto: r.producto, accion: r.accion, cantidad: (r.cantidad != null ? r.cantidad.toString() : "") };
        });
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- HISTORIAL DE PEDIDOS de un servicio ----
  // Acepta auth de empleado o de admin (dueño que consulta).
  if (p.action === "historialPedidos" && p.servicio) {
    if (!checkAuth(p.empleado, p.hash) && !checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("historial_pedidos",
        "servicio=eq." + supaEq_(p.servicio) + "&order=id&select=fecha,hora,empleado,producto,accion,cantidad")
        .reverse()
        .map(function (r) {
          return { fecha: r.fecha, hora: r.hora, empleado: r.empleado, producto: r.producto,
                   accion: r.accion, cantidad: (r.cantidad != null ? r.cantidad.toString() : "") };
        });
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ==========================================================
  // VACACIONES / COBERTURAS
  // ==========================================================

  // ---- El empleado solicita vacaciones (queda Pendiente) ----
  if (p.action === "solicitarVacaciones" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    const desde = (p.desde || "").toString(), hasta = (p.hasta || "").toString();
    const di = fechaAInt(desde), hi = fechaAInt(hasta);
    if (isNaN(di) || isNaN(hi)) return jsonOut({ status: "error", message: "Fechas inválidas" });
    if (hi < di) return jsonOut({ status: "error", message: "La fecha 'hasta' es anterior a 'desde'" });
    const dias = diasEntre(desde, hasta);
    if (typeof dias !== "number" || dias < 1) return jsonOut({ status: "error", message: "Fechas inválidas" });
    const tipo = (LICENCIA_TIPOS.indexOf(p.tipo) !== -1) ? p.tipo : "Vacaciones";
    // La regla de saldo/7 solo aplica a VACACIONES. Los demás tipos (licencia
    // médica, días de estudio, ausente con aviso) no consumen días ni tienen
    // tope (son por plazo/certificado, no por cupo).
    if (tipo === "Vacaciones") {
      const saldo = saldoVacaciones(p.empleado);
      if (saldo.disponibles <= 0) {
        return jsonOut({ status: "error", message: "No tenés días de vacaciones disponibles." });
      }
      if (dias > saldo.disponibles) {
        return jsonOut({ status: "error", message: `No te alcanzan los días: pediste ${dias} y te quedan ${saldo.disponibles}.` });
      }
      if (saldo.disponibles >= 7 && dias % 7 !== 0) {
        return jsonOut({ status: "error", message: "Tenés que pedir 7 días o múltiplos de 7 (7, 14, 21...)." });
      }
    }
    try {
      const id  = Utilities.getUuid().slice(0, 8);
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaInsertRet_("vacaciones", {
        app_id: id, empleado: p.empleado, desde: desde, hasta: hasta, dias: String(dias),
        estado: "Pendiente", solicitado: now, resuelto: "", tipo: tipo
      }, false);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado ve sus propias solicitudes y su estado ----
  if (p.action === "misVacaciones" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const saldo = saldoVacaciones(p.empleado);
      const records = vacacionesVals_()
        .filter(r => (r[1] || "").toString() === p.empleado)
        .map(r => ({ id: r[0], desde: r[2], hasta: r[3], dias: r[4], estado: r[5], solicitado: r[6], tipo: (r[8] || "Vacaciones").toString() }))
        .reverse();
      return jsonOut({ status: "ok", records, saldo });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: ver todas las solicitudes de vacaciones ----
  if (p.action === "adminVacaciones") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = vacacionesVals_().map(r => ({
        id: r[0], empleado: r[1], desde: r[2], hasta: r[3], dias: r[4], estado: r[5], solicitado: r[6],
        tipo: (r[8] || "Vacaciones").toString()
      })).reverse();
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: aceptar o rechazar una solicitud ----
  if (p.action === "resolverVacaciones" && p.id && p.estado) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (["Aceptada", "Rechazada", "Pendiente"].indexOf(p.estado) === -1) {
      return jsonOut({ status: "error", message: "Estado inválido" });
    }
    try {
      const existe = supaSelect_("vacaciones", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Solicitud no encontrada" });
      supaUpdate_("vacaciones", "app_id=eq." + supaEq_(p.id), {
        estado: p.estado,
        resuelto: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm")
      });
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: asignar un suplente a un servicio de una licencia aceptada ----
  // Asigna un suplente a un servicio de una licencia aceptada, O lo deja LIBRE
  // (sin cubrir) si viene p.libre: en ese caso se guarda una cobertura con
  // suplente vacío. "Dejar libre" documenta que ese servicio no se cubre durante
  // la licencia (el titular ya está exento de falta por estar de vacaciones).
  if (p.action === "asignarCobertura" && p.vacacionId && p.servicio && (p.suplente || p.libre)) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    const libre = !p.suplente && !!p.libre;
    const suplente = libre ? "" : p.suplente.toString();
    if (!libre && !esEmpleado(suplente)) return jsonOut({ status: "error", message: "Suplente inválido" });
    if (!serviciosConocidos()[p.servicio]) return jsonOut({ status: "error", message: "Servicio inválido" });
    try {
      const v = vacacionesVals_().find(r => (r[0] || "").toString() === p.vacacionId);
      if (!v) return jsonOut({ status: "error", message: "Vacación no encontrada" });
      if ((v[5] || "").toString() !== "Aceptada") {
        return jsonOut({ status: "error", message: "La vacación no está aceptada" });
      }
      const titular = v[1], desde = v[2], hasta = v[3];
      if (!libre && suplente === titular) {
        return jsonOut({ status: "error", message: "El suplente no puede ser el mismo empleado" });
      }
      const dup = supaSelect_("coberturas",
        "vacacion_id=eq." + supaEq_(p.vacacionId) + "&servicio=eq." + supaEq_(p.servicio) + "&select=id&limit=1");
      if (dup.length) {
        return jsonOut({ status: "error", message: "Ese servicio ya tiene una opción asignada" });
      }
      const id  = Utilities.getUuid().slice(0, 8);
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaInsertRet_("coberturas", {
        app_id: id, vacacion_id: p.vacacionId, servicio: p.servicio, titular: titular,
        suplente: suplente, desde: desde, hasta: hasta, asignado: now
      }, false);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: quitar una cobertura ----
  if (p.action === "quitarCobertura" && p.id) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const existe = supaSelect_("coberturas", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Cobertura no encontrada" });
      supaDelete_("coberturas", "app_id=eq." + supaEq_(p.id));
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: ver todas las coberturas asignadas ----
  if (p.action === "adminCoberturas") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = coberturasVals_().map(r => ({
        id: r[0], vacacionId: r[1], servicio: r[2], titular: r[3], suplente: r[4], desde: r[5], hasta: r[6]
      }));
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado pide un permiso (llegar más tarde / retirarse antes) ----
  if (p.action === "solicitarPermiso" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    const servicio = (p.servicio || "").toString();
    const tipo     = (p.tipo || "").toString();
    const fecha    = (p.fecha || "").toString();
    const hora     = (p.hora || "").toString();
    if (PERMISO_TIPOS.indexOf(tipo) === -1) {
      return jsonOut({ status: "error", message: "Tipo de permiso inválido" });
    }
    // El servicio tiene que ser uno propio del empleado (con horario definido).
    if (!(HORARIOS[p.empleado] || {})[servicio]) {
      return jsonOut({ status: "error", message: "Servicio inválido" });
    }
    if (isNaN(fechaAInt(fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
    if (!/^\d{1,2}:\d{2}$/.test(hora)) return jsonOut({ status: "error", message: "Hora inválida" });
    try {
      const id  = Utilities.getUuid().slice(0, 8);
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaInsertRet_("permisos", {
        app_id: id, empleado: p.empleado, fecha: fecha, servicio: servicio, tipo: tipo,
        hora: hora, estado: "Pendiente", solicitado: now, motivo: (p.motivo || "").toString()
      }, false);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado ve sus permisos y su estado ----
  if (p.action === "misPermisos" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("permisos",
        "empleado=eq." + supaEq_(p.empleado) + "&order=id&select=app_id,fecha,servicio,tipo,hora,estado,motivo")
        .map(r => ({ id: r.app_id, fecha: r.fecha, servicio: r.servicio, tipo: r.tipo, hora: r.hora, estado: r.estado, motivo: (r.motivo || "").toString() }))
        .reverse();
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: ver todos los permisos ----
  if (p.action === "adminPermisos") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("permisos",
        "order=id&select=app_id,empleado,fecha,servicio,tipo,hora,estado,motivo")
        .map(r => ({ id: r.app_id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, tipo: r.tipo, hora: r.hora, estado: r.estado, motivo: (r.motivo || "").toString() }))
        .reverse();
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: aceptar o rechazar un permiso ----
  if (p.action === "resolverPermiso" && p.id && p.estado) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (["Aceptada", "Rechazada", "Pendiente"].indexOf(p.estado) === -1) {
      return jsonOut({ status: "error", message: "Estado inválido" });
    }
    try {
      const existe = supaSelect_("permisos", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Permiso no encontrado" });
      supaUpdate_("permisos", "app_id=eq." + supaEq_(p.id), { estado: p.estado });
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado ve las coberturas ACTIVAS que tiene que cubrir hoy ----
  // (para mostrar ese servicio en su lista de fichar solo durante el período).
  if (p.action === "misCoberturas" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const hoy = fechaAInt(p.fecha ||
        Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy"));
      const records = coberturasVals_().filter(r => {
        if ((r[4] || "").toString() !== p.empleado) return false;
        const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
        return !isNaN(d) && !isNaN(h) && !isNaN(hoy) && hoy >= d && hoy <= h;
      }).map(r => ({ servicio: r[2], titular: r[3], desde: r[5], hasta: r[6] }));
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado ve las suplencias que tiene asignadas (aviso con fecha
  // exacta). A diferencia de misCoberturas (solo la vigente hoy, para fichar),
  // ésta muestra TODAS las que todavía tienen algún día por cubrir (apenas se
  // asignan, aunque sean futuras). Cada día ya pasado se cae solo; cuando no
  // queda ninguno, la suplencia desaparece de la lista. ----
  if (p.action === "misSuplencias" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const hoyInt = fechaAInt(p.fecha ||
        Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy"));
      const records = [];
      coberturasVals_().forEach(r => {
        if ((r[4] || "").toString() !== p.empleado) return;
        const servicio = (r[2] || "").toString();
        const titular  = (r[3] || "").toString();
        const fechas = fechasCoberturaPendientes(titular, servicio, r[5], r[6], hoyInt);
        if (fechas.length) records.push({ servicio, titular, desde: r[5], hasta: r[6], fechas });
      });
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ==========================================================
  // FINALES DE OBRA (eventos programados por el admin)
  // ==========================================================

  // ---- ADMIN: crear un Final de obra programado ----
  if (p.action === "adminCrearFinalObra" && p.fecha && p.direccion && p.empleados) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const inicio = (p.inicio || "").toString().trim();
      const fin    = (p.fin || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(inicio) || !reHora.test(fin)) {
        return jsonOut({ status: "error", message: "Horario inválido (usá HH:MM)" });
      }
      const direccion = (p.direccion || "").toString().trim();
      if (!direccion) return jsonOut({ status: "error", message: "Falta la dirección" });
      const empleados = (p.empleados || "").toString().split("|").map(s => s.trim()).filter(Boolean);
      if (!empleados.length) return jsonOut({ status: "error", message: "Elegí al menos un empleado" });
      for (let i = 0; i < empleados.length; i++) {
        if (!esEmpleado(empleados[i])) return jsonOut({ status: "error", message: "Empleado inválido: " + empleados[i] });
      }
      const tipo = (p.tipo || "Final de obra").toString();
      if (EVENTO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de evento inválido" });
      let resoluciones = [];
      if (p.resoluciones) {
        try { resoluciones = JSON.parse(p.resoluciones) || []; }
        catch (e) { return jsonOut({ status: "error", message: "Resoluciones inválidas" }); }
      }
      const id  = Utilities.getUuid().slice(0, 8);
      // Resuelve/valida los conflictos ANTES de escribir el evento (las coberturas
      // solo se crean si todo está resuelto). Si falta algo, no se guarda nada.
      const rc = aplicarResolucionesFinal(id, p.fecha, empleados, resoluciones);
      if (rc.error) return jsonOut({ status: "error", message: rc.error });
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaInsertRet_("finales_obra", {
        app_id: id, fecha: p.fecha, inicio: inicio, fin: fin, direccion: direccion,
        empleados: empleados.join(" | "), nota: (p.nota || "").toString().trim(),
        creado: now, tipo: tipo, serie_id: ""
      }, false);
      return jsonOut({ status: "ok", id });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: crear un evento REPETIDO en un rango de fechas ----
  // Expande [desde, hasta] por los días de la semana elegidos (p.dias = CSV de
  // getDay 0..6) y crea un evento por cada fecha, todos con el mismo SerieID.
  // Las resoluciones de conflictos (por empleado+servicio) se aplican a cada
  // fecha donde ese servicio aparezca. Valida TODAS las fechas antes de escribir.
  if (p.action === "adminCrearFinalObraRango" && p.desde && p.hasta && p.direccion && p.empleados && p.dias) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      if (isNaN(fechaAInt(p.desde)) || isNaN(fechaAInt(p.hasta))) {
        return jsonOut({ status: "error", message: "Rango de fechas inválido" });
      }
      const inicio = (p.inicio || "").toString().trim();
      const fin    = (p.fin || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(inicio) || !reHora.test(fin)) {
        return jsonOut({ status: "error", message: "Horario inválido (usá HH:MM)" });
      }
      const direccion = (p.direccion || "").toString().trim();
      if (!direccion) return jsonOut({ status: "error", message: "Falta la dirección" });
      const empleados = (p.empleados || "").toString().split("|").map(s => s.trim()).filter(Boolean);
      if (!empleados.length) return jsonOut({ status: "error", message: "Elegí al menos un empleado" });
      for (let i = 0; i < empleados.length; i++) {
        if (!esEmpleado(empleados[i])) return jsonOut({ status: "error", message: "Empleado inválido: " + empleados[i] });
      }
      const tipo = (p.tipo || "Final de obra").toString();
      if (EVENTO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de evento inválido" });
      const diasSet = {};
      (p.dias || "").toString().split(",").forEach(d => { const n = parseInt(d, 10); if (n >= 0 && n <= 6) diasSet[n] = true; });
      if (!Object.keys(diasSet).length) return jsonOut({ status: "error", message: "Elegí al menos un día de la semana" });
      let resoluciones = [];
      if (p.resoluciones) {
        try { resoluciones = JSON.parse(p.resoluciones) || []; }
        catch (e) { return jsonOut({ status: "error", message: "Resoluciones inválidas" }); }
      }
      const fechas = fechasDeRango(p.desde, p.hasta, diasSet, 150);
      if (!fechas.length) return jsonOut({ status: "error", message: "No hay fechas en ese rango con esos días" });
      // Pre-valida TODAS las fechas (sin escribir): si falta resolver algo, aborta.
      for (let i = 0; i < fechas.length; i++) {
        const v = validarResolucionesFinal(fechas[i], empleados, resoluciones);
        if (v.error) return jsonOut({ status: "error", message: v.error });
      }
      // Todo válido: crea la serie (eventos + coberturas por fecha).
      const serieId = Utilities.getUuid().slice(0, 8);
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      const nota = (p.nota || "").toString().trim();
      const empStr = empleados.join(" | ");
      const filas = [];
      for (let i = 0; i < fechas.length; i++) {
        const eventId = Utilities.getUuid().slice(0, 8);
        const v = validarResolucionesFinal(fechas[i], empleados, resoluciones);
        escribirCoberturasFinal(eventId, fechas[i], v.aCrear);
        filas.push({ app_id: eventId, fecha: fechas[i], inicio: inicio, fin: fin, direccion: direccion,
                     empleados: empStr, nota: nota, creado: now, tipo: tipo, serie_id: serieId });
      }
      supaInsertRet_("finales_obra", filas, false);
      return jsonOut({ status: "ok", serieId, creados: fechas.length });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: eliminar TODA una serie (todas sus fechas + coberturas) ----
  if (p.action === "adminEliminarSerie" && p.serieId) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const finales = supaSelect_("finales_obra", "serie_id=eq." + supaEq_(p.serieId) + "&select=app_id");
      if (!finales.length) return jsonOut({ status: "error", message: "Serie no encontrada" });
      finales.forEach(function (f) { borrarCoberturasDeFinal(f.app_id); });
      supaDelete_("finales_obra", "serie_id=eq." + supaEq_(p.serieId));
      return jsonOut({ status: "ok", borrados: finales.length });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: listar los Finales de obra (más nuevo arriba) ----
  if (p.action === "adminFinalesObra") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const records = supaSelect_("finales_obra",
        "select=app_id,fecha,inicio,fin,direccion,empleados,nota,tipo,serie_id")
        .map(r => ({
          id: r.app_id, fecha: r.fecha, inicio: r.inicio, fin: r.fin, direccion: r.direccion,
          empleados: (r.empleados || "").toString().split("|").map(s => s.trim()).filter(Boolean),
          nota: r.nota, tipo: (r.tipo || "Final de obra").toString(), serieId: (r.serie_id || "").toString()
        }));
      records.sort((a, b) => fechaAInt(b.fecha) - fechaAInt(a.fecha));
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: editar un Final de obra ya cargado (misma fila, mismo id) ----
  if (p.action === "adminEditarFinalObra" && p.id && p.fecha && p.direccion && p.empleados) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const inicio = (p.inicio || "").toString().trim();
      const fin    = (p.fin || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(inicio) || !reHora.test(fin)) {
        return jsonOut({ status: "error", message: "Horario inválido (usá HH:MM)" });
      }
      const direccion = (p.direccion || "").toString().trim();
      if (!direccion) return jsonOut({ status: "error", message: "Falta la dirección" });
      const empleados = (p.empleados || "").toString().split("|").map(s => s.trim()).filter(Boolean);
      if (!empleados.length) return jsonOut({ status: "error", message: "Elegí al menos un empleado" });
      for (let i = 0; i < empleados.length; i++) {
        if (!esEmpleado(empleados[i])) return jsonOut({ status: "error", message: "Empleado inválido: " + empleados[i] });
      }
      const tipo = (p.tipo || "Final de obra").toString();
      if (EVENTO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de evento inválido" });
      let resoluciones = [];
      if (p.resoluciones) {
        try { resoluciones = JSON.parse(p.resoluciones) || []; }
        catch (e) { return jsonOut({ status: "error", message: "Resoluciones inválidas" }); }
      }
      const existe = supaSelect_("finales_obra", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "No encontrado" });
      // Revalida/reasigna conflictos (recrea las coberturas fo: de este evento)
      // ANTES de sobrescribir. Si falta resolver algo, no se guarda.
      const rc = aplicarResolucionesFinal(p.id, p.fecha, empleados, resoluciones);
      if (rc.error) return jsonOut({ status: "error", message: rc.error });
      supaUpdate_("finales_obra", "app_id=eq." + supaEq_(p.id), {
        fecha: p.fecha, inicio: inicio, fin: fin, direccion: direccion,
        empleados: empleados.join(" | "), nota: (p.nota || "").toString().trim(), tipo: tipo
      });
      return jsonOut({ status: "ok", id: p.id });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: eliminar un Final de obra ----
  if (p.action === "adminEliminarFinalObra" && p.id) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const existe = supaSelect_("finales_obra", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "No encontrado" });
      supaDelete_("finales_obra", "app_id=eq." + supaEq_(p.id));
      borrarCoberturasDeFinal(p.id); // limpia las reasignaciones de este Final
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado ve los Finales de obra que tiene asignados (de hoy en
  // adelante; los pasados se caen solos). El día del evento el front le muestra
  // una tarjeta para fichar con la dirección ya cargada. ----
  if (p.action === "misFinalesObra" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const hoyInt = fechaAInt(p.fecha ||
        Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy"));
      const records = [];
      supaSelect_("finales_obra", "select=app_id,fecha,inicio,fin,direccion,empleados,nota,tipo").forEach(r => {
        const empleados = (r.empleados || "").toString().split("|").map(s => s.trim()).filter(Boolean);
        if (empleados.indexOf(p.empleado) === -1) return;
        const fInt = fechaAInt(r.fecha);
        if (!isNaN(fInt) && !isNaN(hoyInt) && fInt < hoyInt) return; // ya pasó
        records.push({
          id: r.app_id, fecha: r.fecha, inicio: r.inicio, fin: r.fin, direccion: r.direccion, nota: r.nota,
          tipo: (r.tipo || "Final de obra").toString(),
          companeros: empleados.filter(e => e !== p.empleado)
        });
      });
      records.sort((a, b) => fechaAInt(a.fecha) - fechaAInt(b.fecha));
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ==========================================================
  // CLIENTES / LIMPIEZA DE DEPTOS TEMPORARIOS
  // Ciclo por depto: LIBRE → (clienta) SOLICITADO con tareas+día+horario →
  // (nosotros) HECHO → se cierra y vuelve a LIBRE. V1: todo detrás de checkAdmin
  // (se prueba desde la cuenta admin). Al pasar a real se agrega el rol clienta.
  // ==========================================================

  // ---- Estado de todos los deptos del cliente: config (edificios + checklist)
  // + la solicitud PENDIENTE de cada depto (si la hay) + historial de HECHAS. ----
  if (p.action === "deptosClienteEstado") {
    // Admin, supervisor y los empleados de deptos (DEPTOS_PERSONAS) ven todos los
    // edificios; un cliente ve SOLO los suyos.
    const esAdm = checkAdmin(p.admin, p.hash);
    const esSup = !esAdm && checkSupervisor(p.usuario, p.hash);
    const esEmpDepto = !esAdm && !esSup && checkAuth(p.empleado, p.hash) && esDeptoPersona(p.empleado);
    const esCli = !esAdm && !esSup && !esEmpDepto && checkCliente(p.admin, p.hash);
    if (!esAdm && !esSup && !esEmpDepto && !esCli) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const visibles = (esAdm || esSup || esEmpDepto) ? CLIENTE_EDIFICIOS : edificiosDeCliente(p.admin);
      const nombresVisibles = {};
      visibles.forEach(function (e) { nombresVisibles[e.nombre] = true; });
      const pend = {};        // "edificio||depto" -> [solicitudes pendientes] (varias, en días distintos)
      const hechas = [];      // historial (más nuevo arriba)
      solicitudesVals_().forEach(function (r, i) {
        const sol = {
          id: r[0], edificio: r[1], depto: r[2], estado: r[3], fecha: r[4],
          desde: r[5], hasta: r[6],
          tareas: (r[7] || "").toString().split("|").map(function (s) { return s.trim(); }).filter(Boolean),
          nota: r[8], creado: r[9], hechoPor: r[10], fechaHecho: r[11],
          supervisadoPor: r[12], fechaSupervisado: r[13], fila: i
        };
        if (!nombresVisibles[sol.edificio]) return; // fuera del alcance del que consulta
        if (sol.estado === "Pendiente") {
          const k = sol.edificio + "||" + sol.depto;
          (pend[k] = pend[k] || []).push(sol);
        } else if (sol.estado === "Hecho" || sol.estado === "Supervisado") hechas.push(sol);
      });
      hechas.sort(function (a, b) { return (b.fila) - (a.fila); });
      const edificios = visibles.map(function (e) {
        return {
          nombre: e.nombre,
          cliente: e.cliente,
          codigo: e.codigo || "",
          deptos: e.deptos.map(function (d) {
            const lista = (pend[e.nombre + "||" + d] || []).slice().sort(function (a, b) {
              // más próxima primero; a igual fecha, por horario de inicio
              return (fechaAInt(a.fecha) - fechaAInt(b.fecha)) ||
                     ((a.desde || "").toString().localeCompare((b.desde || "").toString()));
            });
            return { depto: d, pendientes: lista };
          })
        };
      });
      return jsonOut({ status: "ok", edificios: edificios, items: CHECKLIST_DEPTO,
                       hechas: hechas, esCliente: esCli });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- La clienta (hoy simulada por el admin) solicita una limpieza de un depto. ----
  if (p.action === "solicitarLimpieza" && p.edificio && p.depto && p.fecha && p.tareas) {
    const esAdm = checkAdmin(p.admin, p.hash);
    const esCli = !esAdm && checkCliente(p.admin, p.hash);
    if (!esAdm && !esCli) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      if (!edificioConDepto(p.edificio, p.depto)) {
        return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      }
      // Un cliente solo puede pedir en SUS edificios.
      if (esCli && !edificiosDeCliente(p.admin).some(function (e) { return e.nombre === p.edificio; })) {
        return jsonOut({ status: "error", message: "No autorizado" });
      }
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const desde = (p.desde || "").toString().trim();
      const hasta = (p.hasta || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(desde)) return jsonOut({ status: "error", message: "Poné el horario (desde) en HH:MM" });
      if (hasta && !reHora.test(hasta)) return jsonOut({ status: "error", message: "Horario (hasta) inválido" });
      const tareas = (p.tareas || "").toString().split("|").map(function (s) { return s.trim(); })
        .filter(function (s) { return s && esTareaValida(s); });
      if (!tareas.length) return jsonOut({ status: "error", message: "Elegí al menos una tarea" });
      // Candado: se permiten varias limpiezas pendientes para el mismo depto
      // siempre que sean en días distintos. Solo se bloquea si ya hay una
      // pendiente para ESE MISMO día.
      const yaHay = supaSelect_("solicitudes_deptos",
        "edificio=eq." + supaEq_(p.edificio) + "&depto=eq." + supaEq_(p.depto) +
        "&estado=eq.Pendiente&fecha=eq." + supaEq_(p.fecha) + "&select=id&limit=1");
      if (yaHay.length) return jsonOut({ status: "error", message: "Ese depto ya tiene una limpieza agendada para ese día" });
      const id  = Utilities.getUuid().slice(0, 8);
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaInsertRet_("solicitudes_deptos", {
        app_id: id, edificio: p.edificio, depto: p.depto, estado: "Pendiente", fecha: p.fecha,
        desde: desde, hasta: hasta, tareas: tareas.join(" | "), nota: (p.nota || "").toString().trim(),
        creado: now, hecho_por: "", fecha_hecho: "", supervisado_por: "", fecha_supervisado: ""
      }, false);
      return jsonOut({ status: "ok", id: id });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Cancelar una solicitud PENDIENTE (borra la fila). ----
  if (p.action === "cancelarLimpieza" && p.id) {
    const esAdm = checkAdmin(p.admin, p.hash);
    const esCli = !esAdm && checkCliente(p.admin, p.hash);
    if (!esAdm && !esCli) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const rows = supaSelect_("solicitudes_deptos",
        "app_id=eq." + supaEq_(p.id) + "&estado=eq.Pendiente&select=edificio&limit=1");
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada o ya resuelta" });
      // Un cliente solo puede cancelar solicitudes de SUS edificios.
      if (esCli) {
        const edif = (rows[0].edificio || "").toString();
        if (!edificiosDeCliente(p.admin).some(function (e) { return e.nombre === edif; })) {
          return jsonOut({ status: "error", message: "No autorizado" });
        }
      }
      supaDelete_("solicitudes_deptos", "app_id=eq." + supaEq_(p.id));
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El supervisor o un admin marcan una solicitud como HECHA (cierra el
  // ciclo). Solo ellos: "Hecho" lo pone quien supervisa/administra, no la clienta. ----
  if (p.action === "marcarLimpiezaHecha" && p.id) {
    const quien = (p.admin || p.usuario || p.empleado || "").toString();
    const empDeptoOk = checkAuth(p.empleado, p.hash) && esDeptoPersona(p.empleado);
    if (!checkAdmin(p.admin, p.hash) && !checkSupervisor(p.usuario, p.hash) && !empDeptoOk) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const rows = supaSelect_("solicitudes_deptos",
        "app_id=eq." + supaEq_(p.id) + "&estado=eq.Pendiente&select=id&limit=1");
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada o ya resuelta" });
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaUpdate_("solicitudes_deptos", "app_id=eq." + supaEq_(p.id) + "&estado=eq.Pendiente",
        { estado: "Hecho", hecho_por: quien, fecha_hecho: now });
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El supervisor (o un admin) CERTIFICA una limpieza ya Hecha: pasa a
  // "Supervisado". Es el sello de calidad y lo que habilita la facturación. ----
  if (p.action === "supervisarLimpieza" && p.id) {
    const quien = (p.admin || p.usuario || "").toString();
    if (!checkAdmin(p.admin, p.hash) && !checkSupervisor(p.usuario, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const rows = supaSelect_("solicitudes_deptos",
        "app_id=eq." + supaEq_(p.id) + "&estado=eq.Hecho&select=id&limit=1");
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada o no está en estado Hecho" });
      const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
      supaUpdate_("solicitudes_deptos", "app_id=eq." + supaEq_(p.id) + "&estado=eq.Hecho",
        { estado: "Supervisado", supervisado_por: quien, fecha_supervisado: now });
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Deptos fichables HOY por un empleado de deptos (DEPTOS_PERSONAS): los que
  // tienen una limpieza agendada para hoy todavía sin certificar. Se devuelven como
  // "servicios" (nombre + dirección) para inyectar en la lista de fichar. ----
  if (p.action === "misDeptosFichables" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash) || !esDeptoPersona(p.empleado)) {
      return jsonOut({ status: "ok", records: [] }); // sin permiso = sin deptos (no rompe el login)
    }
    try {
      const hoy = fechaAInt((p.fecha || "").toString());
      const codigoPorEdificio = {};
      CLIENTE_EDIFICIOS.forEach(function (e) { codigoPorEdificio[e.nombre] = e.codigo || ""; });
      const out = [];
      const vistos = {};
      supaSelect_("solicitudes_deptos",
        "estado=in.(Pendiente,Hecho)&select=edificio,depto,estado,fecha,desde,hasta").forEach(function (r) {
        const edificio = (r.edificio || "").toString();
        const depto    = (r.depto || "").toString();
        if (!(edificio in codigoPorEdificio)) return;
        if (!isNaN(hoy) && fechaAInt((r.fecha || "").toString()) !== hoy) return; // solo el día agendado
        const key = edificio + "||" + depto;
        if (vistos[key]) return;
        vistos[key] = true;
        // Horario PACTADO de la visita (se exige al fichar entrada y salida).
        out.push({ nombre: "Depto " + depto + " · " + edificio, dir: edificio,
                   codigo: codigoPorEdificio[edificio],
                   desde: (r.desde || "").toString(), hasta: (r.hasta || "").toString() });
      });
      out.sort(function (a, b) { return a.nombre.localeCompare(b.nombre); });
      return jsonOut({ status: "ok", records: out });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ==========================================================
  // INVENTARIO POR DEPTO (cantidades declaradas + control al limpiar)
  // ==========================================================

  // ---- Estado del inventario de los deptos visibles (admin: todos; cliente: los
  // suyos): cantidades declaradas por ítem + el último control de cada depto. ----
  if (p.action === "inventarioDeptos") {
    const esAdm = checkAdmin(p.admin, p.hash);
    const esCli = !esAdm && checkCliente(p.admin, p.hash);
    if (!esAdm && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
    try {
      const visibles = esAdm ? CLIENTE_EDIFICIOS : edificiosDeCliente(p.admin);
      const scope = {};
      visibles.forEach(function (e) { scope[e.nombre] = true; });
      const data = {}; // "edificio||depto" -> { cant:{item:n}, sinStock:{item:true}, control:{...}|null }
      const sinStockList = []; // consumibles marcados sin stock (para la lista de compra del admin)
      supaSelect_("inventario_deptos", "select=edificio,depto,item,cantidad,sin_stock").forEach(function (r) {
        const ed = (r.edificio || "").toString();
        if (!scope[ed]) return;
        const depto = (r.depto || "").toString();
        const item  = (r.item || "").toString();
        const key = ed + "||" + depto;
        (data[key] = data[key] || { cant: {}, sinStock: {}, control: null });
        data[key].cant[item] = Number(r.cantidad) || 0;
        const sin = (r.sin_stock || "").toString().trim();
        if (sin) {
          data[key].sinStock[item] = sin;
          sinStockList.push({ edificio: ed, depto: depto, item: item, desde: sin });
        }
      });
      // Último control por depto (append-only: la última fila, mayor id, gana).
      supaSelect_("control_inventario",
        "order=id&select=edificio,depto,fecha,hora,quien,detalle,faltantes").forEach(function (r) {
        const ed = (r.edificio || "").toString();
        if (!scope[ed]) return;
        const key = ed + "||" + (r.depto || "").toString();
        (data[key] = data[key] || { cant: {}, sinStock: {}, control: null });
        let detalle = [];
        try { detalle = JSON.parse(r.detalle || "[]") || []; } catch (e) {}
        data[key].control = { fecha: r.fecha, hora: r.hora, quien: r.quien, detalle: detalle, faltantes: r.faltantes };
      });
      // Lista de compra: agrupada por ítem (cuántos deptos lo pidieron).
      sinStockList.sort(function (a, b) {
        return (a.item.localeCompare(b.item)) || (a.depto.localeCompare(b.depto));
      });
      return jsonOut({ status: "ok", items: INVENTARIO_ITEMS,
                       itemsFijos: INVENTARIO_FIJOS, itemsConsumibles: INVENTARIO_CONSUMIBLES,
                       data: data, sinStock: sinStockList });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Marcar/desmarcar un consumible como "sin stock" en un depto (solo admin). ----
  if (p.action === "marcarSinStock" && p.edificio && p.depto && p.item) {
    if (!checkAdmin(p.admin, p.hash)) return jsonOut({ status: "error", message: "No autorizado" });
    try {
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      if (!esConsumibleInv(p.item)) return jsonOut({ status: "error", message: "Ese ítem no es un consumible" });
      const sin = (p.sin === true || p.sin === "true" || p.sin === "1");
      const marca = sin ? Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy") : "";
      const filtro = "edificio=eq." + supaEq_(p.edificio) + "&depto=eq." + supaEq_(p.depto) + "&item=eq." + supaEq_(p.item);
      const existe = supaSelect_("inventario_deptos", filtro + "&select=id&limit=1");
      if (existe.length) {
        supaUpdate_("inventario_deptos", filtro, { sin_stock: marca });
      } else {
        // Todavía no hay fila para este ítem (sin cantidad declarada): la crea en 0.
        supaInsertRet_("inventario_deptos",
          { edificio: p.edificio, depto: p.depto, item: p.item, cantidad: "0", sin_stock: marca }, false);
      }
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Guardar las cantidades declaradas de un depto (clienta o admin). ----
  if (p.action === "guardarInventario" && p.edificio && p.depto && p.cantidades) {
    const esAdm = checkAdmin(p.admin, p.hash);
    const esCli = !esAdm && checkCliente(p.admin, p.hash);
    if (!esAdm && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
    try {
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      if (esCli && !edificiosDeCliente(p.admin).some(function (e) { return e.nombre === p.edificio; })) {
        return jsonOut({ status: "error", message: "No autorizado" });
      }
      let cant;
      try { cant = JSON.parse(p.cantidades) || {}; } catch (e) { return jsonOut({ status: "error", message: "Cantidades inválidas" }); }
      const tiene = {}; // ítems que ya tienen fila en este depto
      supaSelect_("inventario_deptos",
        "edificio=eq." + supaEq_(p.edificio) + "&depto=eq." + supaEq_(p.depto) + "&select=item")
        .forEach(function (r) { tiene[(r.item || "").toString()] = true; });
      const nuevas = [];
      INVENTARIO_ITEMS.forEach(function (item) {
        if (!(item in cant)) return;
        let n = parseInt(cant[item], 10);
        if (isNaN(n) || n < 0) n = 0;
        if (n > 9999) n = 9999;
        if (tiene[item]) {
          supaUpdate_("inventario_deptos",
            "edificio=eq." + supaEq_(p.edificio) + "&depto=eq." + supaEq_(p.depto) + "&item=eq." + supaEq_(item),
            { cantidad: String(n) });
        } else {
          nuevas.push({ edificio: p.edificio, depto: p.depto, item: item, cantidad: String(n), sin_stock: "" });
        }
      });
      if (nuevas.length) supaInsertRet_("inventario_deptos", nuevas, false);
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- Registrar un CONTROL de inventario de un depto (solo admin). Compara lo
  // encontrado con lo declarado y deja el log con quién/cuándo + faltantes. ----
  if (p.action === "controlarInventario" && p.edificio && p.depto && p.encontradas) {
    if (!checkAdmin(p.admin, p.hash)) return jsonOut({ status: "error", message: "No autorizado" });
    try {
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      let enc;
      try { enc = JSON.parse(p.encontradas) || {}; } catch (e) { return jsonOut({ status: "error", message: "Datos inválidos" }); }
      const decl = {};
      supaSelect_("inventario_deptos",
        "edificio=eq." + supaEq_(p.edificio) + "&depto=eq." + supaEq_(p.depto) + "&select=item,cantidad")
        .forEach(function (r) { decl[(r.item || "").toString()] = Number(r.cantidad) || 0; });
      // El control al limpiar es solo de la DOTACIÓN FIJA (los consumibles se
      // gastan; su faltante se avisa con el botón "sin stock", no acá).
      const detalle = [], faltantes = [];
      INVENTARIO_FIJOS.forEach(function (item) {
        const d = decl[item] || 0;
        let e = parseInt(enc[item], 10);
        if (isNaN(e) || e < 0) e = 0;
        detalle.push({ i: item, d: d, e: e });
        if (e < d) faltantes.push(item + " (" + e + "/" + d + ")");
      });
      const id = Utilities.getUuid().slice(0, 8);
      const now = new Date();
      const fecha = Utilities.formatDate(now, Session.getScriptTimeZone(), "dd/MM/yyyy");
      const hora  = Utilities.formatDate(now, Session.getScriptTimeZone(), "HH:mm");
      supaInsertRet_("control_inventario", {
        app_id: id, edificio: p.edificio, depto: p.depto, fecha: fecha, hora: hora,
        quien: (p.admin || "").toString(), detalle: JSON.stringify(detalle), faltantes: faltantes.join("; ")
      }, false);
      return jsonOut({ status: "ok", faltantes: faltantes });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ==========================================================
  // AUSENCIAS (faltas)
  // ==========================================================

  // ---- El empleado ve sus ausencias (detecta las nuevas al pasar) ----
  if (p.action === "misAusencias" && p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      detectarAusencias(p.empleado);
      const records = supaSelect_("ausencias",
        "empleado=eq." + supaEq_(p.empleado) + "&order=id&select=app_id,fecha,servicio,motivo,clasificacion")
        .map(r => ({ id: r.app_id, fecha: r.fecha, servicio: r.servicio, motivo: r.motivo, clasificacion: r.clasificacion }))
        .reverse();
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- El empleado carga/edita el motivo de una falta suya ----
  if (p.action === "motivoAusencia" && p.empleado && p.id) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const existe = supaSelect_("ausencias",
        "app_id=eq." + supaEq_(p.id) + "&empleado=eq." + supaEq_(p.empleado) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Falta no encontrada" });
      supaUpdate_("ausencias", "app_id=eq." + supaEq_(p.id) + "&empleado=eq." + supaEq_(p.empleado),
        { motivo: (p.motivo || "").toString() });
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: ver todas las faltas (detecta las de todos al pasar) ----
  if (p.action === "adminAusencias") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      EMPLEADOS.forEach(e => detectarAusencias(e));
      const records = supaSelect_("ausencias",
        "order=id&select=app_id,empleado,fecha,servicio,motivo,clasificacion")
        .map(r => ({ id: r.app_id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, motivo: r.motivo, clasificacion: r.clasificacion }))
        .reverse();
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: clasificar una falta (Justificada / Injustificada) ----
  if (p.action === "clasificarAusencia" && p.id && p.clasificacion) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (["Justificada", "Injustificada", "Sin clasificar"].indexOf(p.clasificacion) === -1) {
      return jsonOut({ status: "error", message: "Clasificación inválida" });
    }
    try {
      const existe = supaSelect_("ausencias", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Falta no encontrada" });
      supaUpdate_("ausencias", "app_id=eq." + supaEq_(p.id), {
        clasificacion: p.clasificacion,
        clasificada: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm")
      });
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: anular (borrar) una falta mal detectada ----
  if (p.action === "anularAusencia" && p.id) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      const existe = supaSelect_("ausencias", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Falta no encontrada" });
      supaDelete_("ausencias", "app_id=eq." + supaEq_(p.id));
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: listar el tiempo extra detectado (todos los estados) ----
  if (p.action === "adminTiempoExtra") {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    try {
      // El backfill recorre TODAS las hojas: es caro. Se corre como mucho una
      // vez cada 5 min (marca en cache); entre medio, la vista usa lo ya detectado.
      if (!CacheService.getScriptCache().get("te:backfill")) {
        EMPLEADOS.forEach(e => detectarTiempoExtra(e));
        CacheService.getScriptCache().put("te:backfill", "1", 300);
      }
      const data = supaSelect_("tiempo_extra",
        "order=id&select=app_id,empleado,fecha,servicio,entrada,salida,minutos,estado");
      const records = data.map(r => ({
        id: r.app_id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio,
        entrada: r.entrada, salida: r.salida, minutos: Number(r.minutos) || 0, estado: r.estado
      })).reverse();
      return jsonOut({ status: "ok", records });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- ADMIN: aprobar / anular / re-pendientizar un tiempo extra ----
  if (p.action === "resolverTiempoExtra" && p.id && p.estado) {
    if (!checkAdmin(p.admin, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (["Aprobada", "Anulada", "Pendiente"].indexOf(p.estado) === -1) {
      return jsonOut({ status: "error", message: "Estado inválido" });
    }
    try {
      const existe = supaSelect_("tiempo_extra", "app_id=eq." + supaEq_(p.id) + "&select=id&limit=1");
      if (!existe.length) return jsonOut({ status: "error", message: "Registro no encontrado" });
      supaUpdate_("tiempo_extra", "app_id=eq." + supaEq_(p.id), {
        estado: p.estado,
        resuelto: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm")
      });
      invalidarReportes(); // el tiempo extra aprobado entra/sale de novedades
      return jsonOut({ status: "ok" });
    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  // ---- REGISTRAR ENTRADA/SALIDA ----
  if (p.empleado) {
    if (!checkAuth(p.empleado, p.hash)) {
      return jsonOut({ status: "error", message: "No autorizado" });
    }
    if (p.tipo !== "Entrada" && p.tipo !== "Salida") {
      return jsonOut({ status: "error", message: "Tipo de registro inválido" });
    }

    try {
      const empleado  = p.empleado;
      const servicio  = p.servicio  || "";
      const direccion = p.direccion || "";
      const tipo      = p.tipo;
      const fecha     = p.fecha     || "";
      const hora      = normalizarHora24(p.hora || "");
      const lat       = p.lat       || "";
      const lon       = p.lon       || "";
      const precision = p.precision || "";
      const estado    = p.estado    || "";
      const motivo    = p.motivo    || "";

      const linkGPS = (lat && lon)
        ? `https://www.google.com/maps?q=${lat},${lon}`
        : "No disponible";

      // ---- Validaciones de la fichada (antes de escribir nada) ----
      // Lee de la base NUEVA (el empleado ya está validado por checkAuth).
      const ultima     = ultimaFichadaServicio(empleado, servicio);
      const ultimoTipo = ultima ? ultima.tipo : null;

      // Alta del servicio: no se puede fichar antes de la fecha en que arranca
      // (servicio nuevo con inicio futuro). Refuerza el ocultamiento del front.
      const desdeServ = servicioDesdeInt(empleado, servicio);
      if (!isNaN(desdeServ) && fechaAInt(fecha) < desdeServ) {
        return jsonOut({ status: "error",
          message: `El servicio "${servicio}" arranca el ${SERVICIOS_DESDE[empleado + "|" + servicio]}.` });
      }

      // Servicio en pausa: no se puede fichar (refuerza el ocultamiento del front).
      if (servicioPausado(empleado, servicio)) {
        return jsonOut({ status: "error",
          message: `El servicio "${servicio}" está en pausa.` });
      }

      // Reglas A/B: no dos entradas seguidas ni una salida sin entrada previa.
      if (tipo === "Entrada" && ultimoTipo === "Entrada") {
        return jsonOut({ status: "error",
          message: `Ya marcaste una entrada en "${servicio}" sin salida. Marcá la salida primero.` });
      }
      if (tipo === "Salida" && ultimoTipo !== "Entrada") {
        return jsonOut({ status: "error",
          message: `No hay una entrada abierta en "${servicio}". Marcá la entrada primero.` });
      }

      // Regla D: una sola fichada (entrada) por servicio por día. Los servicios
      // "libres" ("Horas Extras" y "Suplencias") quedan EXENTOS: un empleado
      // puede fichar varios de esos el mismo día, cada uno con su entrada/salida.
      if (tipo === "Entrada" && SERVICIOS_LIBRES.indexOf(servicio) === -1 &&
          yaHayEntradaHoy(empleado, servicio, fecha)) {
        return jsonOut({ status: "error",
          message: `Ya fichaste "${servicio}" hoy. Solo se puede una vez por día.` });
      }

      // Regla C: solo se valida el DÍA (ni entrada ni salida tienen tope de
      // hora). `entradaMin` (hora de la entrada abierta) se usa más abajo para
      // calcular el tiempo extra de la salida, no para bloquear.
      const entradaMin = (tipo === "Salida" && ultima && ultima.tipo === "Entrada")
        ? horaAMin(ultima.hora) : null;
      // Si el empleado está cubriendo el servicio (vacaciones de otro), el
      // horario a validar es el del TITULAR de ese servicio, no el suyo.
      const empHor = empleadoHorarioEfectivo(empleado, servicio, fecha);
      const vHor = validarHorarioFichada(empHor, servicio, fecha, hora, tipo);
      if (!vHor.ok) {
        return jsonOut({ status: "error", message: vHor.message });
      }

      // Motivo OBLIGATORIO si la fichada quedó fuera del horario pactado: la
      // entrada "Tarde" (servicios normales y deptos) o una salida de depto fuera
      // de la hora pactada ("Salida anticipada/tardía"). El cliente lo pide con un
      // cartel; acá se revalida por si no vino del front.
      if (/^(Tarde|Salida anticipada|Salida tardía)/.test(estado) && !motivo.trim()) {
        return jsonOut({ status: "error", message: "Falta el motivo (fichada fuera del horario pactado)." });
      }

      // Guarda la fichada en la base NUEVA (tabla fichadas). El "estado" de
      // puntualidad lo calcula el cliente ("A tiempo"/"Tarde N min"/...); el motivo
      // (obligatorio si fue tarde/fuera de hora) va en motivo_tardanza.
      supaInsertRet_("fichadas", {
        empleado: empleado, fecha: fecha, servicio: servicio, direccion: direccion,
        tipo: tipo, hora: hora,
        latitud: (lat || "No disponible"), longitud: (lon || "No disponible"),
        link_gps: (lat && lon) ? linkGPS : "No disponible",
        precision_m: (precision || "No disponible"),
        estado: estado, motivo_tardanza: motivo
      }, false);

      // ---- Tiempo extra: al cerrar la salida de un servicio regular, si la
      // permanencia real (salida − entrada) superó la duración asignada del
      // turno por al menos TIEMPO_EXTRA_MIN, se registra Pendiente de aprobación.
      let extraMin = 0;
      if (tipo === "Salida") {
        const rango = ((HORARIOS[empHor] || {})[servicio] || {})[diaDeSemana(fecha)];
        if (rango && entradaMin != null && !isNaN(entradaMin)) {
          const salidaMin = horaAMin(hora);
          const durProg   = horaAMin(rango[1]) - horaAMin(rango[0]);
          if (!isNaN(salidaMin) && !isNaN(durProg) && durProg > 0) {
            const dif = (salidaMin - entradaMin) - durProg;
            extraMin = registrarTiempoExtra(empleado, fecha, servicio, ultima.hora, hora, dif);
          }
        }
      }

      invalidarReportes(); // la nueva fichada cambia resumen/tardanzas/novedades
      return jsonOut({ status: "ok", extra: TIEMPO_EXTRA_VISIBLE_EMPLEADO ? extraMin : 0 });

    } catch (err) {
      return jsonOut({ status: "error", message: err.toString() });
    }
  }

  return jsonOut({ status: "ok", message: "Script de asistencia v4 activo ✅" });
}

// ============================================================================
// TRAPO — "Mozo nuevo" (backend) en Supabase Edge Functions (Deno).
// Reemplaza a Google Apps Script: MISMO comportamiento y MISMA seguridad
// (valida contraseñas con HMAC + pepper, server-side), pero sin el límite/
// cuelgues de Google. Habla con la base (Supabase) por REST.
//
// Secretos (Supabase inyecta los dos primeros solos):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  -> automáticos en Edge Functions
//   AUTH_PEPPER                              -> lo carga Andi (mismo valor que
//                                               estaba en Script Properties)
//
// Porteo B2 (2026-12-04): toda la lógica de AppsScript.gs vive acá, async.
// ============================================================================

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SERVICE_KEY") ?? "";
const PEPPER       = Deno.env.get("AUTH_PEPPER") ?? "";
const TZ = "America/Argentina/Buenos_Aires";
const PASSWORD_MAX_AGE_DAYS = 90;

// ---- Config (espejo del backend viejo; los nombres no son secretos) ----
const EMPLEADOS = [
  "Maria Decimas", "Celeste Freire", "Rocio Medina", "Brisa Medina",
  "Sabrina Scarampo", "Rebeca Ayala", "Alejandro Jelvez", "Milagros Acuña",
  "Milagros Jelvez",
];
const ADMINS = ["Andrés Blaiotta", "Martín Fiorentino"];
// Alejandro: supervisor + empleado (rol doble). Carlos Fiorentino (2026-12-10):
// supervisor PURO — no está en EMPLEADOS (sin servicios de limpieza); solo supervisa.
const SUPERVISORES = ["Alejandro Jelvez", "Carlos Fiorentino"];
const CLIENTES = ["Milagros Salim"];
const DEPTOS_PERSONAS = ["Alejandro Jelvez", "Milagros Jelvez"];

const EVENTO_TIPOS = ["Final de obra", "Suplencias de servicios fuera de TRAPO", "Limpieza especial"];
// Eventos atados a un servicio existente (la detección de conflicto es por
// SOLAPE de hora, no por "todo el día"). Hoy solo "Limpieza especial".
const EVENTO_POR_SERVICIO = ["Limpieza especial"];
const LICENCIA_TIPOS = ["Vacaciones", "Licencia médica", "Días de estudio", "Ausente con aviso"];
const PERMISO_TIPOS  = ["Llegada más tarde", "Retiro anticipado"];

const CLIENTE_EDIFICIOS = [
  { cliente: "Milagros Salim", nombre: "Ravignani 2314, Palermo", codigo: "1485",
    deptos: ["101", "102", "201", "202", "301", "401", "402", "501", "502", "701", "802"] },
  { cliente: "Milagros Salim", nombre: "Av. Cordoba 4340", codigo: "",
    deptos: ["Torre 1, 406"] },
  { cliente: "Milagros Salim", nombre: "Juana Manso 1551", codigo: "",
    deptos: ["Torre B, 208 B", "Torre B, 210 B"] },
];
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
  { clave: "Limpieza profunda mensual",     detalle: "Horno, heladera a fondo, colchones, cortinas y vidrios exteriores (cotizada aparte).", diario: false },
];
const INVENTARIO_FIJOS = [
  "Juego de toalla y toallón", "Pie de baño",
  "Ropa de cama (sábana ajustable, sábana plana y 2 fundas de almohada)",
  "Fundas extra de almohadas", "Cubre edredón", "Repasadores",
  "Vasos", "Tazas", "Tenedor", "Cuchillo", "Cuchara",
];
const INVENTARIO_CONSUMIBLES = [
  "Reponer jabón", "Reponer shampoo", "Reponer acondicionador",
  "Reponer papel higiénico", "Reponer rollo de servilletas",
  "Reponer bolsas", "Reponer café",
];
const INVENTARIO_ITEMS = INVENTARIO_FIJOS.concat(INVENTARIO_CONSUMIBLES);
const esConsumibleInv = (item: string) => INVENTARIO_CONSUMIBLES.indexOf(item) !== -1;

// CUBRE EDREDÓN: recordatorio periódico de limpieza (pedido de Andi, 2026-12-16). NO es
// una tarea de la checklist: es un conteo propio POR DEPTO. Día 1 = CUBRE_EDREDON_DESDE
// (hoy, para todos los deptos). En la 1ª agenda cuya fecha diste >= CUBRE_EDREDON_DIAS
// del último "reset" del depto, salta la alerta y el conteo reinicia a esa fecha agendada
// (nunca antes de los 15 días; puede ser más). Los resets se loguean en la tabla
// `cubre_edredon_reset` (atados al id de la solicitud para revertir si se cancela).
const CUBRE_EDREDON_DESDE = "16/12/2026";
const CUBRE_EDREDON_DIAS = 15;
async function ultimoCubreEdredon(edificio: string, depto: string): Promise<string> {
  const rows = await supaSelect("cubre_edredon_reset",
    `edificio=eq.${eq(edificio)}&depto=eq.${eq(depto)}&select=fecha`);
  let best = CUBRE_EDREDON_DESDE, bestN = fechaAInt(CUBRE_EDREDON_DESDE);
  rows.forEach((r: any) => {
    const f = (r.fecha || "").toString(); const n = fechaAInt(f);
    if (!isNaN(n) && n > bestN) { bestN = n; best = f; }
  });
  return best;
}
const esItemInventario = (item: string) => INVENTARIO_ITEMS.indexOf(item) !== -1;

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
  'Trapo piso consorcio gris "Fibran Sur"',
];
const PRODUCTOS_POR_SERVICIO: Record<string, string[]> = {
  "Consultorios Médicos": [
    'Lavandina en gel "QM" x 600ml',
    'Desinfectante Antibacterial en gel Cif x 2 kg',
    'Pala plástica c/cabo fijo colores',
    'Desinfectante en aerosol Original "Lysoform" x 420 cc',
  ],
};
function productosDeServicio(servicio: string): string[] {
  return PRODUCTOS.concat(PRODUCTOS_POR_SERVICIO[servicio] || [])
    .sort((a, b) => a.localeCompare(b));
}
const esProductoValido = (servicio: string, producto: string) =>
  productosDeServicio(servicio).indexOf(producto) !== -1;

const VACAS_DIAS_POR_ANIO = 14;
const VACAS_CONFIG: Record<string, { alta: string; tomadasPrevias: number }> = {
  "Maria Decimas":    { alta: "20/01/2025", tomadasPrevias: 7 },
  "Celeste Freire":   { alta: "01/04/2025", tomadasPrevias: 10 },
  "Rocio Medina":     { alta: "02/05/2025", tomadasPrevias: 7 },
  "Brisa Medina":     { alta: "16/03/2026", tomadasPrevias: 0 },
  "Sabrina Scarampo": { alta: "16/03/2026", tomadasPrevias: 0 },
  "Rebeca Ayala":     { alta: "15/05/2026", tomadasPrevias: 0 },
  "Alejandro Jelvez": { alta: "01/06/2026", tomadasPrevias: 0 },
  "Milagros Acuña":   { alta: "01/07/2026", tomadasPrevias: 0 },
  "Milagros Jelvez":  { alta: "16/11/2026", tomadasPrevias: 0 },
};

const AUSENCIAS_DESDE = "05/08/2026";
const AUSENCIAS_LOOKBACK_DIAS = 60;
const SERVICIOS_DESDE: Record<string, string> = {
  "Alejandro Jelvez|Del Cimarron": "26/09/2026",
  "Milagros Acuña|Rivadavia": "02/11/2026",
  "Milagros Acuña|Del Himno": "02/11/2026",
  "Milagros Acuña|Garcia Silva": "02/11/2026",
  "Milagros Acuña|Suipacha": "02/11/2026",
  "Rebeca Ayala|Jonte": "02/11/2026",
  "Maria Decimas|Arredondo": "02/11/2026",
  "Milagros Acuña|San Martín": "09/12/2026", // reasignado de Alejandro a Milagros Acuña
};
function servicioDesdeInt(empleado: string, servicio: string): number {
  const f = SERVICIOS_DESDE[empleado + "|" + servicio];
  return f ? fechaAInt(f) : NaN;
}
const SERVICIOS_PAUSADOS: Record<string, boolean> = {};
const servicioPausado = (empleado: string, servicio: string) =>
  SERVICIOS_PAUSADOS[empleado + "|" + servicio] === true;

const TIEMPO_EXTRA_MIN = 30;
const TIEMPO_EXTRA_DESDE = "01/11/2026";
const TIEMPO_EXTRA_VISIBLE_EMPLEADO = true;

const SUPERVISION_ITEMS = [
  "Limpieza", "Baño", "Vidrios", "Exterior", "Escaleras", "Ascensor",
  "Orden y presentación general", "Uso correcto de materiales",
  "Presentación del empleado", "Cumplimiento del horario",
];
const SUPERVISION_NIVELES = ["MAL", "PUEDE MEJORAR", "BIEN", "EXCELENTE", "N/A"];
const SERVICIOS_SIN_SUPERVISION = ["Acorus"];

const SERVICIOS_LIBRES = ["Horas Extras", "Suplencias",
  "Suplencias de servicios fuera de TRAPO", "Final de obra",
  "Servicios extra dentro del horario", "Limpieza especial"];
const COBERTURA_FO_PREFIX = "fo:";

// ⚠️ Horarios AUTORITATIVOS BASE (duplicado a propósito con SERVICIOS en index.html).
// `HORARIOS` (abajo) = base + overrides editados desde la app (tabla horarios_override),
// refrescado por request con refreshHorarios(). Toda la lógica usa `HORARIOS`.
const HORARIOS_BASE: Record<string, Record<string, Record<number, string[]>>> = {
  "Maria Decimas": {
    "Azopardo":   { 2: ["08:00", "10:00"], 5: ["08:00", "10:00"] },
    "Bayardi":    { 1: ["08:00", "11:00"], 3: ["08:00", "11:00"], 5: ["10:00", "13:00"] },
    "Elflein":    { 2: ["10:30", "13:30"], 4: ["10:30", "13:30"] },
    "Drago":      { 1: ["11:00", "14:00"], 3: ["11:00", "14:00"], 5: ["13:00", "16:00"] },
    "Monteverde": { 2: ["13:40", "16:40"], 4: ["13:40", "16:40"] },
    "Arredondo":  { 1: ["14:30", "17:30"], 3: ["14:30", "17:30"], 6: ["08:00", "11:00"] },
  },
  "Celeste Freire": {
    "Acorus": { 1: ["08:00", "16:00"], 2: ["08:00", "16:00"], 3: ["08:00", "16:00"],
                4: ["08:00", "16:00"], 5: ["08:00", "16:00"], 6: ["08:00", "12:00"] },
  },
  "Rocio Medina": {
    "Acorus": { 1: ["08:00", "16:00"], 2: ["08:00", "16:00"], 3: ["08:00", "16:00"],
                4: ["08:00", "16:00"], 5: ["08:00", "16:00"], 6: ["08:00", "12:00"] },
  },
  "Brisa Medina": {
    "Consultorios Médicos": { 1: ["07:00", "14:30"], 2: ["07:00", "14:30"], 3: ["07:00", "14:30"],
                              4: ["07:00", "14:30"], 5: ["07:00", "14:30"], 6: ["07:00", "11:30"] },
  },
  "Sabrina Scarampo": {
    "Consultorios Médicos": { 1: ["13:30", "21:00"], 2: ["13:30", "21:00"], 3: ["13:30", "21:00"],
                              4: ["13:30", "21:00"], 5: ["13:30", "21:00"], 6: ["10:30", "15:00"] },
  },
  "Rebeca Ayala": {
    "Mitre":      { 2: ["08:00", "12:00"], 4: ["08:00", "12:00"], 6: ["08:00", "12:00"] },
    "Santa Rosa": { 1: ["08:00", "12:00"], 3: ["08:00", "12:00"], 5: ["08:00", "12:00"] },
    "Mercedes":   { 1: ["12:30", "14:30"], 3: ["12:30", "14:30"], 5: ["12:30", "14:30"] },
    "Jonte":      { 2: ["12:45", "16:45"], 4: ["12:45", "16:45"] },
  },
  "Alejandro Jelvez": {
    "Del Cimarron": { 2: ["16:00", "18:00"], 6: ["08:00", "10:00"] },
  },
  "Milagros Acuña": {
    "Rivadavia":    { 1: ["08:00", "11:00"], 4: ["08:00", "11:00"] },
    "Del Himno":    { 2: ["08:00", "11:00"], 5: ["08:00", "11:00"] },
    "Garcia Silva": { 1: ["11:30", "14:30"], 4: ["11:30", "14:30"] },
    "Suipacha":     { 2: ["11:30", "14:30"], 5: ["11:30", "14:30"] },
    "Jonte":        { 6: ["08:00", "12:00"] },
    "San Martín":   { 1: ["16:00", "18:00"], 3: ["16:00", "18:00"], 5: ["16:00", "18:00"] },
  },
  "Milagros Jelvez": {},
};
const DIAS_NOMBRE = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];

const FERIADOS = [
  "01/01/2026", "16/02/2026", "17/02/2026", "24/03/2026", "02/04/2026",
  "03/04/2026", "01/05/2026", "25/05/2026", "15/06/2026", "20/06/2026",
  "09/07/2026", "17/08/2026", "12/10/2026", "09/11/2026", "11/11/2026",
  "23/11/2026",
  "05/12/2026", // Día del empleado de maestranza (gremial, NO nacional): la empresa lo toma como feriado para todo el equipo.
  "08/12/2026", "25/12/2026",
  // 2027 — feriados NACIONALES (Ley 27399; trasladables ya con su fecha efectiva).
  // Puentes turísticos 2027 NO incluidos: no decretados aún (agregarlos cuando salgan).
  "01/01/2027", "08/02/2027", "09/02/2027", "24/03/2027", "26/03/2027",
  "02/04/2027", "01/05/2027", "25/05/2027", "20/06/2027", "21/06/2027",
  "09/07/2027", "16/08/2027", "11/10/2027", "20/11/2027", "08/12/2027",
  "25/12/2027",
];
const FERIADOS_SET: Record<number, boolean> = (() => {
  const s: Record<number, boolean> = {};
  FERIADOS.forEach((f) => {
    const m = f.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) s[Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1])] = true;
  });
  return s;
})();
const esFeriado = (fechaInt: number) => !!FERIADOS_SET[fechaInt];
// Servicios de deptos (edificios temporarios): se limpian igual en feriados, así
// que una falta ahí NO se justifica sola. (Hoy ninguno está en HORARIOS —se fichan
// por edificio aparte— pero lo dejamos a prueba de futuro.)
const EDIFICIOS_DEPTO_SET: Record<string, boolean> = (() => {
  const s: Record<string, boolean> = {};
  CLIENTE_EDIFICIOS.forEach((e) => { s[e.nombre] = true; });
  return s;
})();
function esServicioDepto(servicio: string): boolean {
  const s = (servicio || "").toString();
  return !!EDIFICIOS_DEPTO_SET[s] || s.indexOf("Depto ") === 0 || s.indexOf("Deptos") === 0;
}

// Copia mutable = base + overrides (editados desde la app). refreshHorarios() la
// rearma por request desde la tabla horarios_override (cacheada 60s). Si la tabla no
// existe o falla, queda la última versión (al inicio, la base) → la app no se rompe.
let HORARIOS: Record<string, Record<string, Record<number, string[]>>> = JSON.parse(JSON.stringify(HORARIOS_BASE));
let horariosLoadedAt = 0;
async function refreshHorarios() {
  if (horariosLoadedAt && Date.now() - horariosLoadedAt < 60000) return;
  try {
    const rows = await supaSelect("horarios_override", "select=empleado,servicio,dias");
    const merged: any = JSON.parse(JSON.stringify(HORARIOS_BASE));
    rows.forEach((r: any) => {
      const emp = (r.empleado || "").toString(), serv = (r.servicio || "").toString();
      if (!emp || !serv) return;
      let dias: any = {};
      try { dias = JSON.parse(r.dias || "{}"); } catch { dias = {}; }
      merged[emp] = merged[emp] || {};
      if (dias && Object.keys(dias).length) merged[emp][serv] = dias;
      else delete merged[emp][serv]; // sin días = servicio desactivado
    });
    HORARIOS = merged;
    horariosLoadedAt = Date.now();
  } catch (_) { /* mantener la versión previa */ }
}

// Servicios con 2+ empleados asignados (según HORARIOS). En un feriado, si en uno de
// estos servicios fue uno y el otro no, al que no fue NO se le marca falta automática:
// queda "Feriado (a decidir)" para que el admin lo apruebe o lo pase a injustificada.
const SERVICIOS_COMPARTIDOS: Record<string, boolean> = (() => {
  const count: Record<string, number> = {};
  Object.keys(HORARIOS).forEach((emp) => Object.keys(HORARIOS[emp]).forEach((s) => { count[s] = (count[s] || 0) + 1; }));
  const set: Record<string, boolean> = {};
  Object.keys(count).forEach((s) => { if (count[s] >= 2) set[s] = true; });
  return set;
})();
const CLASIF_FERIADO_DECIDIR = "Feriado (a decidir)";
// Falta ANULADA por el admin (ej. un feriado que el sistema no conoce). NO se
// borra la fila: queda como tombstone para que detectarAusencias NO la vuelva a
// crear (la persona sigue sin fichar ese día). Se oculta en todas las vistas.
const CLASIF_ANULADA = "Anulada";

// Hashes viejos (SHA-256): fallback de migración (ya públicos en git).
const LEGACY_HASH: Record<string, string> = {
  "Maria Decimas":     "626e3c805e77eeb472c42c6be607be2af7ac5c08fd7050f278e0330fe81abf57",
  "Celeste Freire":    "22a9067d9bbd2104e0be07c6cc05be1de74d583ff4c2143248d2b67ca8c9f52f",
  "Rocio Medina":      "2131c65bf715f3f1af43a56f798b5c2722b69aa25b0471a86b8b71501e458d47",
  "Brisa Medina":      "63fb746a9789963a9f31559a34ba63475eb096e6c4c08399c107f7bba18eb847",
  "Sabrina Scarampo":  "8958b734a4f493cf3f7183d30975ac96fac11cab265cd6bbf49acc51888c726f",
  "Rebeca Ayala":      "49442a8bccaa5b9c6ce95da7c7c16362c2cba5a7154ade43569894f8eaad3f69",
  "Alejandro Jelvez":  "9224bad05c7df15aa6deba13ff6e66172d0834604362ca34872d8e0d29d1768f",
  "Andrés Blaiotta":   "6487cd4b9c7bef8e1b25608d4b833726299c8e4fb59713ee9d21ead1e1958865",
  "Martín Fiorentino": "81cd05e8571da7b0e1e3ff4ec60923852c3d387b2c28e84c0dd749de6f2fbd36",
  "Milagros Acuña":    "092af857f5f8db337c4b44375ea6672c1e80399fe86dda8708d5f58d16ce03f3",
  "Milagros Jelvez":   "1fddb120bea106ae2fc4d3e45ad39f4ed4b3717e1650dec278d64527a97a6145",
  "Milagros Salim":    "788ed3912552b40d766cbfa52a32953b6ef481985c70d3c968b69a85a87aee23",
  // Carlos Fiorentino (supervisor): contraseña provisoria "carlos2026". La cambia sí o sí
  // en su primer login (el fallback la marca con "cambio obligatorio").
  "Carlos Fiorentino": "8ba4d3c492c5ed42a55a68ef0bf8da6ab3765202e9a06f25f6545ecc747e961a",
};

const esEmpleado    = (u: string) => EMPLEADOS.indexOf(u) !== -1;
const esAdminNombre = (u: string) => ADMINS.indexOf(u) !== -1;
const esSupervisor  = (u: string) => SUPERVISORES.indexOf(u) !== -1;
const esCliente     = (u: string) => CLIENTES.indexOf(u) !== -1;
const esDeptoPersona = (u: string) => DEPTOS_PERSONAS.indexOf(u) !== -1;
// Fichada de deptos: desde 2026-12-10 se ficha por EDIFICIO (el nombre del servicio
// es el edificio). Se siguen reconociendo las históricas por depto ("Depto X · edif").
// Ambas se tratan como libres (sin tope de horario, varias por día, suman horas reales).
const EDIFICIOS_SET = new Set(CLIENTE_EDIFICIOS.map((e) => e.nombre));
const esFichadaDepto = (servicio: string) => {
  const s = (servicio || "").toString();
  return /^Depto .+ · /.test(s) || EDIFICIOS_SET.has(s);
};
const edificiosDeCliente = (nombre: string) => CLIENTE_EDIFICIOS.filter((e) => e.cliente === nombre);
const edificioConDepto = (edificio: string, depto: string) =>
  CLIENTE_EDIFICIOS.find((e) => e.nombre === edificio && e.deptos.indexOf(depto) !== -1) || null;
const esTareaValida = (clave: string) => CHECKLIST_DEPTO.some((t) => t.clave === clave);

// ============================================================================
// Infra: CORS, JSON, fecha/hora AR, caché en memoria, crypto, DAL
// ============================================================================
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};
function jsonOut(obj: unknown): Response {
  return new Response(JSON.stringify(obj), {
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

const pad2 = (n: number) => String(n).padStart(2, "0");
function nowParts() {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  const h = g("hour");
  return { y: g("year"), mo: g("month"), d: g("day"), h: h === "24" ? "00" : h, mi: g("minute"), s: g("second") };
}
const fechaHoy      = () => { const n = nowParts(); return `${n.d}/${n.mo}/${n.y}`; };
const horaHoy       = () => { const n = nowParts(); return `${n.h}:${n.mi}:${n.s}`; };
const horaHoyMin    = () => { const n = nowParts(); return `${n.h}:${n.mi}`; };
const ymdHoy        = () => { const n = nowParts(); return `${n.y}-${n.mo}-${n.d}`; };
const fechaHoraHoy  = () => { const n = nowParts(); return `${n.d}/${n.mo}/${n.y} ${n.h}:${n.mi}`; };
const fmtDMY   = (date: Date) => `${pad2(date.getDate())}/${pad2(date.getMonth() + 1)}/${date.getFullYear()}`;
const mesDeDate = (date: Date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
function mesDeFechaStr(s: string): string {
  const m = (s || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${pad2(Number(m[2]))}` : "";
}
const uuid8 = () => crypto.randomUUID().replace(/-/g, "").slice(0, 8);
const fmtCell = (v: unknown) => (v == null ? "" : v.toString());
const linkDe = (lat: unknown, lon: unknown) => {
  const ok = lat && lon && lat !== "No disponible" && lon !== "No disponible";
  return ok ? `https://www.google.com/maps?q=${lat},${lon}` : "No disponible";
};

// ---- Caché en memoria (reemplaza CacheService; vive en el isolate caliente) ----
const _mem = new Map<string, { v: unknown; exp: number }>();
function memGet(k: string): any { const e = _mem.get(k); if (!e) return null; if (Date.now() > e.exp) { _mem.delete(k); return null; } return e.v; }
function memPut(k: string, v: unknown, ttlSec: number) { _mem.set(k, { v, exp: Date.now() + ttlSec * 1000 }); }
function memDel(k: string) { _mem.delete(k); }
const CACHE_TTL_REPORTES = 45;
async function cachedJson(key: string, ttl: number, compute: () => Promise<unknown>): Promise<Response> {
  const hit = memGet(key);
  if (hit) return jsonOut(hit);
  const res = await compute();
  memPut(key, res, ttl);
  return jsonOut(res);
}
function invalidarReportes() {
  ["rep:resumen", "rep:tardanzas", "rep:novedades", "rep:horasextra"].forEach(memDel);
}

// ---- Seguridad: credencial = base64(HMAC-SHA256(pepper, clientHash)) ----
async function credencial(clientHash: string): Promise<string | null> {
  if (!PEPPER) return null;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(PEPPER),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(clientHash));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
function tiempoConstanteIgual(a: string, b: string): boolean {
  a = a ?? ""; b = b ?? "";
  if (a.length !== b.length) return false;
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return dif === 0;
}
function passwordVencida(fechaStr: string): boolean {
  const m = (fechaStr ?? "").toString().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return true;
  const fecha = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return (Date.now() - fecha.getTime()) / 86400000 > PASSWORD_MAX_AGE_DAYS;
}

// ---- DAL: REST a Supabase (como supaFetch_ viejo pero async) ----
async function supaFetch(pathAndQuery: string, opt: {
  method?: string; payload?: unknown; headers?: Record<string, string>;
} = {}): Promise<{ code: number; body: string }> {
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method: opt.method ?? "GET",
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json", ...(opt.headers ?? {}),
    },
    body: opt.payload != null ? JSON.stringify(opt.payload) : undefined,
  });
  return { code: resp.status, body: await resp.text() };
}
async function supaSelect(table: string, query: string): Promise<any[]> {
  const r = await supaFetch(`${table}${query ? "?" + query : ""}`);
  if (r.code < 200 || r.code >= 300) throw new Error(`select ${table} HTTP ${r.code}: ${r.body}`);
  try { return JSON.parse(r.body || "[]"); } catch { return []; }
}
async function supaInsert(table: string, rowOrRows: unknown): Promise<void> {
  const r = await supaFetch(table, {
    method: "POST", payload: Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows],
    headers: { Prefer: "return=minimal" },
  });
  if (r.code < 200 || r.code >= 300) throw new Error(`insert ${table} HTTP ${r.code}: ${r.body}`);
}
async function supaUpsert(table: string, row: unknown, onConflict?: string): Promise<void> {
  const r = await supaFetch(table + (onConflict ? `?on_conflict=${onConflict}` : ""), {
    method: "POST", payload: [row], headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
  });
  if (r.code < 200 || r.code >= 300) throw new Error(`upsert ${table} HTTP ${r.code}: ${r.body}`);
}
async function supaUpdate(table: string, query: string, patch: unknown): Promise<void> {
  const r = await supaFetch(`${table}?${query}`, { method: "PATCH", payload: patch, headers: { Prefer: "return=minimal" } });
  if (r.code < 200 || r.code >= 300) throw new Error(`update ${table} HTTP ${r.code}: ${r.body}`);
}
async function supaDelete(table: string, query: string): Promise<void> {
  const r = await supaFetch(`${table}?${query}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  if (r.code < 200 || r.code >= 300) throw new Error(`delete ${table} HTTP ${r.code}: ${r.body}`);
}
const eq = (v: unknown) => encodeURIComponent((v ?? "").toString());

// ---- Lectores como array-de-arrays en el orden de la hoja vieja ----
async function fichasVals_(empleado: string): Promise<string[][]> {
  const rows = await supaSelect("fichadas",
    `empleado=eq.${eq(empleado)}&order=id&select=fecha,servicio,direccion,tipo,hora,latitud,longitud,link_gps,precision_m,estado,motivo_tardanza`);
  return rows.map((r) => [r.fecha, r.servicio, r.direccion, r.tipo, r.hora, r.latitud, r.longitud,
    r.link_gps, r.precision_m, r.estado, r.motivo_tardanza].map((v) => (v == null ? "" : v)));
}
async function vacacionesVals_(): Promise<string[][]> {
  return (await supaSelect("vacaciones",
    "order=id&select=app_id,empleado,desde,hasta,dias,estado,solicitado,resuelto,tipo"))
    .map((r) => [r.app_id, r.empleado, r.desde, r.hasta, r.dias, r.estado, r.solicitado, r.resuelto, r.tipo]
      .map((v) => (v == null ? "" : v)));
}
async function coberturasVals_(): Promise<string[][]> {
  return (await supaSelect("coberturas",
    "order=id&select=app_id,vacacion_id,servicio,titular,suplente,desde,hasta,asignado"))
    .map((r) => [r.app_id, r.vacacion_id, r.servicio, r.titular, r.suplente, r.desde, r.hasta, r.asignado]
      .map((v) => (v == null ? "" : v)));
}
async function solicitudesVals_(): Promise<string[][]> {
  return (await supaSelect("solicitudes_deptos",
    "order=id&select=app_id,edificio,depto,estado,fecha,desde,hasta,tareas,nota,creado,hecho_por,fecha_hecho,supervisado_por,fecha_supervisado"))
    .map((r) => [r.app_id, r.edificio, r.depto, r.estado, r.fecha, r.desde, r.hasta, r.tareas,
      r.nota, r.creado, r.hecho_por, r.fecha_hecho, r.supervisado_por, r.fecha_supervisado]
      .map((v) => (v == null ? "" : v)));
}
// Cambios de turno entre compañeros (un día puntual). Estados: "Pendiente aceptación"
// (el compañero todavía no aceptó) → "Pendiente aprobación" (aceptó, falta el admin) →
// "Aprobado" / "Rechazado". Al aprobarse, ese día cada uno ficha el servicio del otro
// con el horario del otro (ver misCambiosTurno + exención de faltas en detectarAusencias).
type CambioTurno = { app_id: string; solicitante: string; serv_solicitante: string;
  companero: string; serv_companero: string; fecha: string; estado: string;
  solicitado: string; aceptado: string; resuelto: string };
async function cambiosTurnoRows(): Promise<CambioTurno[]> {
  return (await supaSelect("cambios_turno",
    "order=id&select=app_id,solicitante,serv_solicitante,companero,serv_companero,fecha,estado,solicitado,aceptado,resuelto"))
    .map((r) => ({
      app_id: (r.app_id || "").toString(), solicitante: (r.solicitante || "").toString(),
      serv_solicitante: (r.serv_solicitante || "").toString(), companero: (r.companero || "").toString(),
      serv_companero: (r.serv_companero || "").toString(), fecha: (r.fecha || "").toString(),
      estado: (r.estado || "").toString(), solicitado: (r.solicitado || "").toString(),
      aceptado: (r.aceptado || "").toString(), resuelto: (r.resuelto || "").toString(),
    }));
}

// ============================================================================
// AUTH
// ============================================================================
function normalizarNombre(s: string): string {
  return (s ?? "").toString().trim().toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ");
}
function resolverUsuario(typed: string): string | null {
  const n = normalizarNombre(typed);
  if (!n) return null;
  for (const t of [...EMPLEADOS, ...ADMINS, ...SUPERVISORES, ...CLIENTES]) {
    if (normalizarNombre(t) === n) return t;
  }
  return null;
}
async function leerAuthMap(): Promise<Record<string, { cred: string; fecha: string; obligatorio: boolean }>> {
  const hit = memGet("authmap");
  if (hit) return hit;
  const map: Record<string, { cred: string; fecha: string; obligatorio: boolean }> = {};
  (await supaSelect("usuarios", "select=usuario,credencial,fecha_cambio,cambio_obligatorio")).forEach((r) => {
    const u = (r.usuario || "").toString();
    if (!u) return;
    map[u] = {
      cred: (r.credencial || "").toString(),
      fecha: (r.fecha_cambio || "").toString(),
      obligatorio: r.cambio_obligatorio === true || (r.cambio_obligatorio || "").toString().toLowerCase() === "true",
    };
  });
  memPut("authmap", map, 60);
  return map;
}
async function verificarUsuario(usuario: string, clientHash: string): Promise<{ ok: boolean; mustChange?: boolean }> {
  if (!usuario || !clientHash) return { ok: false };
  const map = await leerAuthMap();
  const entry = map[usuario];
  if (entry && entry.cred) {
    const cred = await credencial(clientHash);
    if (cred && tiempoConstanteIgual(cred, entry.cred)) {
      return { ok: true, mustChange: entry.obligatorio || passwordVencida(entry.fecha) };
    }
    return { ok: false };
  }
  const legacy = LEGACY_HASH[usuario];
  if (legacy && tiempoConstanteIgual(legacy, clientHash)) return { ok: true, mustChange: true };
  return { ok: false };
}
const checkAuth       = async (e: string, h: string) => esEmpleado(e) && (await verificarUsuario(e, h)).ok;
const checkAdmin      = async (a: string, h: string) => esAdminNombre(a) && (await verificarUsuario(a, h)).ok;
const checkSupervisor = async (u: string, h: string) => esSupervisor(u) && (await verificarUsuario(u, h)).ok;
const checkCliente    = async (u: string, h: string) => esCliente(u) && (await verificarUsuario(u, h)).ok;
async function guardarCredencial(usuario: string, cred: string): Promise<void> {
  await supaUpsert("usuarios",
    { usuario, credencial: cred, fecha_cambio: ymdHoy(), cambio_obligatorio: "false" }, "usuario");
  memDel("authmap");
}

// ============================================================================
// HELPERS DE DOMINIO (fechas, horarios, materiales, reportes…)
// ============================================================================
function horaAMin(hora: string): number {
  hora = (hora || "").toString().toLowerCase();
  const m = /(\d{1,2}):(\d{2})/.exec(hora);
  if (!m) return NaN;
  let hh = Number(m[1]);
  if (/p\.?\s*m/.test(hora) && hh < 12) hh += 12;
  if (/a\.?\s*m/.test(hora) && hh === 12) hh = 0;
  return hh * 60 + Number(m[2]);
}
function normalizarHora24(h: string): string {
  h = (h || "").toString().trim();
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(h);
  if (!m) return h;
  let hh = Number(m[1]);
  if (/p\.?\s*m/i.test(h) && hh < 12) hh += 12;
  if (/a\.?\s*m/i.test(h) && hh === 12) hh = 0;
  return pad2(hh) + ":" + m[2] + (m[3] != null ? ":" + m[3] : "");
}
function diaDeSemana(fecha: string): number {
  const m = (fecha || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return NaN;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getDay();
}
function validarHorarioFichada(empleado: string, servicio: string, fecha: string): { ok: boolean; message?: string } {
  const servHor = (HORARIOS[empleado] || {})[servicio];
  if (!servHor) return { ok: true };
  const dow = diaDeSemana(fecha);
  if (!servHor[dow]) return { ok: false, message: `No tenés turno en "${servicio}" los ${DIAS_NOMBRE[dow] || "ese día"}.` };
  return { ok: true };
}
function fechaAInt(fechaStr: string): number {
  const m = (fechaStr || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return NaN;
  return Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]);
}
function fechaADate(fechaStr: string): Date | null {
  const m = (fechaStr || "").toString().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
}
function diasEntre(desde: string, hasta: string): number | "" {
  const a = fechaADate(desde), b = fechaADate(hasta);
  if (!a || !b) return "";
  return Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
}
function aniosCumplidos(alta: string, hoy: string): number {
  const a = fechaADate(alta), h = fechaADate(hoy);
  if (!a || !h) return 0;
  let years = h.getFullYear() - a.getFullYear();
  if (h.getMonth() < a.getMonth() || (h.getMonth() === a.getMonth() && h.getDate() < a.getDate())) years--;
  return Math.max(0, years);
}
function diasCorridosDesde(alta: string, hoy: string): number {
  const a = fechaADate(alta), h = fechaADate(hoy);
  if (!a || !h) return 0;
  return Math.max(0, Math.round((h.getTime() - a.getTime()) / 86400000));
}
function cupoVacaciones(empleado: string, hoy: string): number {
  const cfg = VACAS_CONFIG[empleado];
  if (!cfg) return 0;
  const ac = aniosCumplidos(cfg.alta, hoy);
  if (ac >= 1) return VACAS_DIAS_POR_ANIO * ac;
  return Math.min(VACAS_DIAS_POR_ANIO, Math.floor(diasCorridosDesde(cfg.alta, hoy) / 20));
}
async function saldoVacaciones(empleado: string) {
  const hoy = fechaHoy();
  const corresponden = cupoVacaciones(empleado, hoy);
  const cfg = VACAS_CONFIG[empleado] || ({} as any);
  const previas = cfg.tomadasPrevias || 0;
  let aprobadas = 0, reservados = 0;
  (await vacacionesVals_()).forEach((r) => {
    if ((r[1] || "").toString() !== empleado) return;
    if ((r[8] || "Vacaciones").toString() !== "Vacaciones") return;
    const d = parseInt(r[4], 10) || 0;
    const estado = (r[5] || "").toString();
    if (estado === "Aceptada") aprobadas += d;
    else if (estado === "Pendiente") reservados += d;
  });
  const tomados = previas + aprobadas;
  return { corresponden, tomados, reservados, disponibles: corresponden - tomados - reservados, alta: cfg.alta || "" };
}

function parseEstadoCelda(texto: string) {
  texto = (texto || "").toString().trim();
  if (texto === "") return { estado: "disponible", cantidad: "", fecha: "" };
  const kw = (k: string) => (k === "PEDIDO" ? "pedido" : k === "COMPRADO" ? "comprado" : "retirado");
  let m = texto.match(/^(PEDIDO|COMPRADO|RETIRADO)\s+(\d+)\s+(\d{1,2}\/\d{1,2}\/\d{4})$/);
  if (m) return { estado: kw(m[1]), cantidad: m[2], fecha: m[3] };
  m = texto.match(/^(PEDIDO|COMPRADO|RETIRADO)\s+(\d{1,2}\/\d{1,2}\/\d{4})$/);
  if (m) return { estado: kw(m[1]), cantidad: "1", fecha: m[2] };
  if (texto.indexOf("PEDIDO") === 0) return { estado: "pedido", cantidad: "1", fecha: "" };
  if (texto.indexOf("COMPRADO") === 0) return { estado: "comprado", cantidad: "1", fecha: "" };
  if (texto.indexOf("RETIRADO") === 0) return { estado: "retirado", cantidad: "1", fecha: "" };
  return { estado: "disponible", cantidad: "", fecha: "" };
}
function normalizarCantidad(raw: unknown): number {
  let n = parseInt(raw as string, 10);
  if (isNaN(n) || n < 1) n = 1;
  if (n > 99) n = 99;
  return n;
}
async function materialDe_(servicio: string, producto: string) {
  const rows = await supaSelect("materiales",
    `servicio=eq.${eq(servicio)}&producto=eq.${eq(producto)}&select=estado,cantidad,fecha&limit=1`);
  if (!rows.length) return { estado: "disponible", cantidad: "", fecha: "" };
  const r = rows[0];
  return { estado: (r.estado || "disponible").toString(), cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() };
}
async function setMaterial_(servicio: string, producto: string, estado: string, cantidad?: unknown, fecha?: string) {
  if (estado === "disponible") {
    await supaDelete("materiales", `servicio=eq.${eq(servicio)}&producto=eq.${eq(producto)}`);
  } else {
    await supaUpsert("materiales",
      { servicio, producto, estado, cantidad: String(cantidad), fecha }, "servicio,producto");
  }
}
async function logPedido(empleado: string, servicio: string, producto: string, accion: string, cantidad?: unknown) {
  await supaInsert("historial_pedidos", {
    fecha: fechaHoy(), hora: horaHoy(), empleado, servicio, producto,
    accion, cantidad: (cantidad != null ? String(cantidad) : ""),
  });
}

async function leerSupervisiones(desdeInt: number) {
  const recs: any[] = [];
  (await supaSelect("supervisiones",
    "select=fecha,hora,supervisor,servicio,items,observaciones,latitud,longitud")).forEach((row) => {
    const fecha = (row.fecha || "").toString();
    const fi = fechaAInt(fecha);
    if (desdeInt && (isNaN(fi) || fi < desdeInt)) return;
    const items: Record<string, string> = {};
    const src = row.items || {};
    SUPERVISION_ITEMS.forEach((it) => {
      const v = (src[it] == null ? "" : src[it]).toString().trim();
      if (v) items[it] = v;
    });
    const lat = row.latitud, lon = row.longitud;
    recs.push({
      fecha, hora: (row.hora || "").toString(), supervisor: (row.supervisor || "").toString(),
      servicio: (row.servicio || "").toString(), items, observaciones: (row.observaciones || "").toString(),
      lat, lon, linkGPS: linkDe(lat, lon), fi: isNaN(fi) ? 0 : fi,
    });
  });
  return recs.sort((a, b) => b.fi - a.fi);
}
async function tiempoExtraMap(empleado: string): Promise<Record<string, { minutos: number; estado: string }>> {
  const map: Record<string, { minutos: number; estado: string }> = {};
  (await supaSelect("tiempo_extra",
    `empleado=eq.${eq(empleado)}&estado=neq.Anulada&select=fecha,servicio,minutos,estado`)).forEach((r) => {
    map[(r.fecha || "") + "|" + (r.servicio || "")] = { minutos: Number(r.minutos) || 0, estado: r.estado };
  });
  return map;
}
async function historialDeEmpleado(empleado: string) {
  const rows = await supaSelect("fichadas",
    `empleado=eq.${eq(empleado)}&order=id&select=id,fecha,servicio,direccion,tipo,hora,latitud,longitud,estado,motivo_tardanza`);
  const extraMap = await tiempoExtraMap(empleado);
  return rows.map((r) => ({
    fila: r.id, fecha: r.fecha, servicio: r.servicio, direccion: r.direccion, tipo: r.tipo, hora: r.hora,
    lat: r.latitud, lon: r.longitud, linkGPS: linkDe(r.latitud, r.longitud),
    estado: r.estado || "", motivo: (r.motivo_tardanza || "").toString(),
    extra: (r.tipo === "Salida") ? (extraMap[(r.fecha || "") + "|" + r.servicio] || null) : null,
  })).reverse();
}
async function ultimaFichadaServicio(empleado: string, servicio: string) {
  const vals = await fichasVals_(empleado);
  for (let i = vals.length - 1; i >= 0; i--) {
    if ((vals[i][1] || "").toString() === servicio) {
      return { fecha: vals[i][0], tipo: (vals[i][3] || "").toString(), hora: (vals[i][4] || "").toString() };
    }
  }
  return null;
}
async function yaHayEntradaHoy(empleado: string, servicio: string, fecha: string): Promise<boolean> {
  const vals = await fichasVals_(empleado);
  for (const v of vals) {
    if ((v[1] || "").toString() === servicio && (v[3] || "").toString() === "Entrada" && fmtCell(v[0]) === fecha) return true;
  }
  return false;
}

// ---- Coberturas / horario efectivo ----
async function coberturaActiva(suplente: string, servicio: string, fecha: string) {
  const hoy = fechaAInt(fecha);
  if (isNaN(hoy)) return null;
  for (const r of await coberturasVals_()) {
    if ((r[4] || "").toString() === suplente && (r[2] || "").toString() === servicio) {
      const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
      if (!isNaN(d) && !isNaN(h) && hoy >= d && hoy <= h) {
        return { id: r[0], vacacionId: r[1], servicio: r[2], titular: r[3], suplente: r[4], desde: r[5], hasta: r[6] };
      }
    }
  }
  return null;
}
async function empleadoHorarioEfectivo(empleado: string, servicio: string, fecha: string): Promise<string> {
  if ((HORARIOS[empleado] || {})[servicio]) return empleado;
  const cob = await coberturaActiva(empleado, servicio, fecha);
  return cob ? cob.titular : empleado;
}
function fechasCoberturaPendientes(titular: string, servicio: string, desdeDMY: string, hastaDMY: string, hoyInt: number) {
  const horario = (HORARIOS[titular] || {})[servicio];
  if (!horario) return [];
  const a = fechaADate(desdeDMY), b = fechaADate(hastaDMY);
  if (!a || !b) return [];
  const out: any[] = [];
  const d = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const end = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  let guard = 0;
  while (d <= end && guard < 400) {
    const slot = horario[d.getDay()];
    if (slot) {
      const fInt = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
      if (isNaN(hoyInt) || fInt >= hoyInt) out.push({ fecha: fmtDMY(d), dow: d.getDay(), inicio: slot[0], fin: slot[1] });
    }
    d.setDate(d.getDate() + 1);
    guard++;
  }
  return out;
}
function serviciosRegularesEnFecha(empleado: string, fechaDMY: string) {
  const servHor = HORARIOS[empleado];
  if (!servHor) return [];
  const dow = diaDeSemana(fechaDMY);
  const fi = fechaAInt(fechaDMY);
  if (isNaN(dow)) return [];
  const out: any[] = [];
  Object.keys(servHor).forEach((servicio) => {
    const slot = servHor[servicio][dow];
    if (!slot) return;
    if (servicioPausado(empleado, servicio)) return;
    const desde = servicioDesdeInt(empleado, servicio);
    if (!isNaN(desde) && !isNaN(fi) && fi < desde) return;
    out.push({ servicio, inicio: slot[0], fin: slot[1] });
  });
  return out;
}
async function borrarCoberturasDeFinal(finalId: string) {
  await supaDelete("coberturas", `vacacion_id=eq.${eq(COBERTURA_FO_PREFIX + finalId)}`);
}
// ¿Se pisan en el tiempo [aIni,aFin) y [bIni,bFin)? (test de solapamiento clásico)
function rangosSeSolapan(aIni: string, aFin: string, bIni: string, bFin: string): boolean {
  const a1 = horaAMin(aIni), a2 = horaAMin(aFin), b1 = horaAMin(bIni), b2 = horaAMin(bFin);
  if ([a1, a2, b1, b2].some(isNaN)) return false;
  return a1 < b2 && b1 < a2;
}
// Servicios regulares de un empleado en una fecha que SE PISAN con la ventana
// [inicio,fin] dada (para "Limpieza especial": solo cuenta como conflicto lo que
// se superpone en hora, no toda la jornada).
function serviciosRegularesSolapados(empleado: string, fechaDMY: string, inicio: string, fin: string) {
  return serviciosRegularesEnFecha(empleado, fechaDMY)
    .filter((c: any) => rangosSeSolapan(inicio, fin, c.inicio, c.fin));
}
// Otros eventos (finales / limpiezas especiales) ya asignados a un empleado ese
// día que se pisan en hora con la ventana dada. Solo informativo (aviso): no se
// reasignan solos. `excluir` = app_id a ignorar (al editar el mismo evento).
async function avisosEventosSolapados(empleados: string[], fechaDMY: string, inicio: string, fin: string, excluir: string) {
  const out: { empleado: string; texto: string }[] = [];
  const fInt = fechaAInt(fechaDMY);
  const rows = await supaSelect("finales_obra", "select=app_id,fecha,inicio,fin,empleados,tipo");
  rows.forEach((r: any) => {
    if ((r.app_id || "") === excluir) return;
    if (fechaAInt(r.fecha) !== fInt) return;
    if (!rangosSeSolapan(inicio, fin, (r.inicio || "").toString(), (r.fin || "").toString())) return;
    const emps = (r.empleados || "").toString().split("|").map((s: string) => s.trim());
    empleados.forEach((e) => {
      if (emps.indexOf(e) !== -1) out.push({ empleado: e, texto: `${e}: ya tiene "${r.tipo || "Final de obra"}" ${r.inicio}–${r.fin} ese día` });
    });
  });
  return out;
}
// Arma la lista de conflictos (servicios regulares que se pisan) en el formato
// que espera el panel del front. `ventana` = [inicio,fin] cuando el conflicto es
// por hora (Limpieza especial); si no, se toman TODOS los servicios del día.
function conflictosRegulares(empleados: string[], fechaDMY: string, ventana?: [string, string]) {
  const out: { empleado: string; servicio: string; inicio: string; fin: string; texto: string }[] = [];
  for (const emp of empleados) {
    const lista = ventana
      ? serviciosRegularesSolapados(emp, fechaDMY, ventana[0], ventana[1])
      : serviciosRegularesEnFecha(emp, fechaDMY);
    lista.forEach((c: any) => out.push({ empleado: emp, servicio: c.servicio, inicio: c.inicio, fin: c.fin,
      texto: `${c.inicio}–${c.fin}` }));
  }
  return out;
}
function validarResolucionesFinal(fechaDMY: string, empleados: string[], resoluciones: any[], ventana?: [string, string]): { error?: string; ok?: boolean; aCrear?: string[][] } {
  const resMap: Record<string, any> = {};
  (resoluciones || []).forEach((r) => { resMap[(r.empleado || "") + "||" + (r.servicio || "")] = r; });
  const aCrear: string[][] = [];
  for (const emp of empleados) {
    const regulares = ventana
      ? serviciosRegularesSolapados(emp, fechaDMY, ventana[0], ventana[1])
      : serviciosRegularesEnFecha(emp, fechaDMY);
    for (const conf of regulares) {
      const serv = conf.servicio;
      const r = resMap[emp + "||" + serv];
      if (!r || !r.accion) return { error: `Falta resolver el servicio "${serv}" de ${emp} (${fechaDMY}).` };
      if (r.accion === "titular") continue;
      if (r.accion === "justificar") { aCrear.push([emp, serv, ""]); }
      else if (r.accion === "reasignar") {
        const sup = (r.suplente || "").toString();
        if (!esEmpleado(sup)) return { error: `Suplente inválido para "${serv}".` };
        if (sup === emp) return { error: `El suplente no puede ser el mismo empleado (${serv}).` };
        aCrear.push([emp, serv, sup]);
      } else return { error: `Acción inválida para "${serv}".` };
    }
  }
  return { ok: true, aCrear };
}
async function escribirCoberturasFinal(finalId: string, fechaDMY: string, aCrear: string[][]) {
  await borrarCoberturasDeFinal(finalId);
  if (aCrear && aCrear.length) {
    const tag = COBERTURA_FO_PREFIX + finalId;
    const now = fechaHoraHoy();
    await supaInsert("coberturas", aCrear.map((c) => ({
      app_id: uuid8(), vacacion_id: tag, servicio: c[1], titular: c[0], suplente: c[2],
      desde: fechaDMY, hasta: fechaDMY, asignado: now,
    })));
  }
}
async function aplicarResolucionesFinal(finalId: string, fechaDMY: string, empleados: string[], resoluciones: any[], ventana?: [string, string]) {
  const v = validarResolucionesFinal(fechaDMY, empleados, resoluciones, ventana);
  if (v.error) return { error: v.error };
  await escribirCoberturasFinal(finalId, fechaDMY, v.aCrear!);
  return { ok: true };
}
function fechasDeRango(desdeDMY: string, hastaDMY: string, diasSet: Record<number, boolean>, cap: number): string[] {
  const a = fechaADate(desdeDMY), b = fechaADate(hastaDMY);
  if (!a || !b || a > b) return [];
  const out: string[] = [];
  const d = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const end = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  let guard = 0;
  while (d <= end && guard < 1000) {
    if (diasSet[d.getDay()]) { out.push(fmtDMY(d)); if (cap && out.length >= cap) break; }
    d.setDate(d.getDate() + 1);
    guard++;
  }
  return out;
}

// ---- Ausencias ----
async function detectarAusencias(empleado: string) {
  const servHor = HORARIOS[empleado];
  if (!servHor) return;
  const ck = "ausdet:" + empleado;
  if (memGet(ck)) return;
  memPut(ck, "1", 600);
  const hoy = fechaADate(fechaHoy())!; hoy.setHours(0, 0, 0, 0);
  const desdeCfg = fechaADate(AUSENCIAS_DESDE);
  const alta = fechaADate((VACAS_CONFIG[empleado] || ({} as any)).alta);
  const hace = new Date(hoy.getTime() - AUSENCIAS_LOOKBACK_DIAS * 86400000);
  let startMs = hace.getTime();
  if (desdeCfg) startMs = Math.max(startMs, desdeCfg.getTime());
  if (alta) startMs = Math.max(startMs, alta.getTime());
  const start = new Date(startMs); start.setHours(0, 0, 0, 0);
  const end = new Date(hoy.getTime() - 86400000);
  if (start > end) return;

  const entradaSet: Record<string, boolean> = {};
  const entradasPorDia: Record<number, Set<string>> = {};
  (await fichasVals_(empleado)).forEach((r) => {
    if ((r[3] || "").toString() === "Entrada") {
      const fi = fechaAInt(r[0]);
      if (!isNaN(fi)) {
        const serv = (r[1] || "").toString();
        entradaSet[serv + "|" + fi] = true;
        (entradasPorDia[fi] = entradasPorDia[fi] || new Set()).add(serv);
      }
    }
  });
  // "Trabajó en otro lugar" (decisión de Andi 2026-12-31): ese día fichó en algún
  // servicio que NO es de sus lugares asignados (HORARIOS) → cubrió / fue a otro
  // lado. En ese caso la falta a su(s) lugar(es) asignado(s) NO se cuenta: la
  // planilla lo muestra como "Trabajó" con la obs "Faltó a: … · Fichó en: …".
  const trabajoEnOtroLugar = (fi: number): boolean => {
    const s = entradasPorDia[fi];
    if (!s) return false;
    for (const serv of s) if (!servHor[serv]) return true;
    return false;
  };
  const vacs: number[][] = [];
  (await vacacionesVals_()).forEach((r) => {
    const est = (r[5] || "").toString();
    if ((r[1] || "").toString() === empleado && (est === "Aceptada" || est === "Pendiente")) {
      vacs.push([fechaAInt(r[2]), fechaAInt(r[3])]);
    }
  });
  const cubierto: Record<string, number[][]> = {};
  (await coberturasVals_()).forEach((r) => {
    if ((r[3] || "").toString() !== empleado) return;
    const serv = (r[2] || "").toString();
    const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
    if (isNaN(d) || isNaN(h)) return;
    (cubierto[serv] = cubierto[serv] || []).push([d, h]);
  });
  // Cambios de turno APROBADOS: el día del cambio, el empleado NO hizo su servicio
  // original (lo hizo el compañero) → exento de falta en ese servicio ese día.
  const swapExento: Record<string, boolean> = {}; // "servicio|fi"
  (await cambiosTurnoRows()).forEach((c) => {
    if (c.estado !== "Aprobado") return;
    const fi = fechaAInt(c.fecha);
    if (isNaN(fi)) return;
    if (c.solicitante === empleado) swapExento[c.serv_solicitante + "|" + fi] = true;
    if (c.companero === empleado) swapExento[c.serv_companero + "|" + fi] = true;
  });
  // FERIADOS en la ventana + servicios COMPARTIDOS del empleado: precalculo en qué
  // "servicio|fi" fue un COMPAÑERO (otro asignado fichó) ese feriado → el que no fue
  // queda "a decidir", no falta automática.
  const startInt = start.getFullYear() * 10000 + (start.getMonth() + 1) * 100 + start.getDate();
  const endInt = end.getFullYear() * 10000 + (end.getMonth() + 1) * 100 + end.getDate();
  const feriadosVentana = FERIADOS.filter((f) => { const fi = fechaAInt(f); return !isNaN(fi) && fi >= startInt && fi <= endInt; });
  const compañeroFue: Record<string, boolean> = {}; // "servicio|fi"
  if (feriadosVentana.length) {
    const servsCompartidosDelEmp = Object.keys(servHor).filter((s) => SERVICIOS_COMPARTIDOS[s]);
    for (const serv of servsCompartidosDelEmp) {
      const inFechas = feriadosVentana.map((f) => `"${f}"`).join(",");
      const rows = await supaSelect("fichadas",
        `servicio=eq.${eq(serv)}&tipo=eq.Entrada&fecha=in.(${encodeURIComponent(inFechas)})&select=empleado,fecha`);
      rows.forEach((r) => {
        if ((r.empleado || "").toString() === empleado) return; // tiene que ser OTRO
        const fi = fechaAInt((r.fecha || "").toString());
        if (!isNaN(fi)) compañeroFue[serv + "|" + fi] = true;
      });
    }
  }
  const esFeriadoDecidir = (servicio: string, fi: number) =>
    esFeriado(fi) && SERVICIOS_COMPARTIDOS[servicio] && compañeroFue[servicio + "|" + fi];

  const existentes: Record<string, boolean> = {};
  for (const r of await supaSelect("ausencias", `empleado=eq.${eq(empleado)}&select=app_id,fecha,servicio,clasificacion`)) {
    const serv = (r.servicio || "").toString();
    const fiA = fechaAInt(r.fecha);
    const desdeServ = servicioDesdeInt(empleado, serv);
    if (!isNaN(desdeServ) && !isNaN(fiA) && fiA < desdeServ) {
      await supaDelete("ausencias", `app_id=eq.${eq(r.app_id)}`);
      continue;
    }
    // Trabajó en otro lugar ese día → la falta queda excusada: la borramos (no
    // cuenta). Las ANULADAS quedan como tombstone; no se tocan.
    if ((r.clasificacion || "").toString() !== CLASIF_ANULADA && !isNaN(fiA) && trabajoEnOtroLugar(fiA)) {
      await supaDelete("ausencias", `app_id=eq.${eq(r.app_id)}`);
      continue;
    }
    // Falta de feriado 2+ ya detectada "Sin clasificar": subirla a "a decidir".
    if ((r.clasificacion || "") === "Sin clasificar" && esFeriadoDecidir(serv, fiA)) {
      await supaUpdate("ausencias", `app_id=eq.${eq(r.app_id)}`, { clasificacion: CLASIF_FERIADO_DECIDIR });
    }
    existentes[serv + "|" + fiA] = true;
  }
  const nuevas: any[] = [];
  const now = fechaHoraHoy();
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    const fi = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
    let enVacas = false;
    for (const [vd, vh] of vacs) if (!isNaN(vd) && !isNaN(vh) && fi >= vd && fi <= vh) { enVacas = true; break; }
    if (enVacas) continue;
    if (trabajoEnOtroLugar(fi)) continue;  // fue a otro lugar no asignado → la falta no cuenta
    const fechaStr = fmtDMY(d);
    Object.keys(servHor).forEach((servicio) => {
      if (!servHor[servicio][dow]) return;
      if (servicioPausado(empleado, servicio)) return;
      const desdeServ = servicioDesdeInt(empleado, servicio);
      if (!isNaN(desdeServ) && fi < desdeServ) return;
      const rangos = cubierto[servicio];
      if (rangos && rangos.some((rg) => fi >= rg[0] && fi <= rg[1])) return;
      const key = servicio + "|" + fi;
      if (swapExento[key]) return;                 // cambio de turno aprobado ese día
      if (entradaSet[key]) return;
      if (existentes[key]) return;
      existentes[key] = true;
      // En feriado la falta nace JUSTIFICADA por defecto (nadie trabaja), salvo en
      // servicios de deptos (se limpian igual). El admin puede recategorizar a mano.
      const clasif = (esFeriado(fi) && !esServicioDepto(servicio))
        ? "Justificada"
        : (esFeriadoDecidir(servicio, fi) ? CLASIF_FERIADO_DECIDIR : "Sin clasificar");
      nuevas.push({ app_id: uuid8(), empleado, fecha: fechaStr, servicio, motivo: "", clasificacion: clasif, detectada: now, clasificada: (clasif === "Justificada" ? now : "") });
    });
  }
  if (nuevas.length) await supaInsert("ausencias", nuevas);
}

// ---- Horas / novedades ----
const horasContratoSemanal = (empleado: string) =>
  (empleado === "Milagros Jelvez") ? 24 : 44;  // Milagros Acuña pasó a jornada completa (2026-12-05)
// Cuota de horas CONTRATADAS por día (en minutos), según el día de la semana
// (0=Dom … 6=Sáb). Jornada completa (44): 8 hs L-V + 4 hs sábado. Reducida (24):
// 4 hs L-V + 4 hs sábado. Domingo: 0 (no contratado → lo trabajado cuenta extra).
// Es el umbral contra el que se mide el extra diario (los trabajos fuera de agenda).
// Umbral: el tiempo extra de un día SOLO se computa si supera 1 hora (más de 60 min).
// Evita el ruido de "1 min de extra" y los días de agenda regular que dan ~1 h justa.
const EXTRA_DIARIO_MIN = 60;
function cuotaDiariaMin(empleado: string, dow: number): number {
  if (dow === 0) return 0;
  if (dow === 6) return 4 * 60;
  return (horasContratoSemanal(empleado) === 44 ? 8 : 4) * 60;
}
function horasAsignadasDe(empleado: string) {
  const servHor = HORARIOS[empleado] || {};
  const servicios: any[] = [];
  let total = 0;
  Object.keys(servHor).forEach((serv) => {
    let min = 0, dias = 0;
    Object.keys(servHor[serv]).forEach((dow) => {
      const r = servHor[serv][Number(dow)];
      const dur = horaAMin(r[1]) - horaAMin(r[0]);
      if (!isNaN(dur) && dur > 0) { min += dur; dias++; }
    });
    total += min;
    servicios.push({ nombre: serv, horas: Math.round(min / 60 * 10) / 10, dias });
  });
  servicios.sort((a, b) => a.nombre.localeCompare(b.nombre));
  return { total: Math.round(total / 60 * 10) / 10, servicios };
}
// Horas REALES por día (lo fichado entrada→salida, por servicio, sumado). Base del
// cálculo diario de horas extra y de las novedades. `minInt` = yyyymmdd mínimo (0 = todo).
// Devuelve: fiInfo[fi] = {mes, dow, fecha}, entradaSet["serv|fi"], realMin[fi] (minutos).
function paresRealesPorDia(data: string[][], minInt: number) {
  const pares: Record<string, { ent: number[]; sal: number[] }> = {};
  const fiInfo: Record<number, { mes: string; dow: number; fecha: string }> = {};
  const entradaSet: Record<string, boolean> = {};
  data.forEach((row) => {
    const fechaStr = fmtCell(row[0]);
    const fi = fechaAInt(fechaStr);
    if (isNaN(fi) || (minInt && fi < minInt)) return;
    const dObj = fechaADate(fechaStr);
    if (!dObj) return;
    const servicio = (row[1] || "").toString();
    const tipo = (row[3] || "").toString();
    fiInfo[fi] = { mes: mesDeFechaStr(fechaStr), dow: dObj.getDay(), fecha: fechaStr };
    if (tipo === "Entrada") entradaSet[servicio + "|" + fi] = true;
    const hm = horaAMin(fmtCell(row[4]));
    if (isNaN(hm)) return;
    const k = servicio + "|" + fi;
    const e = pares[k] || (pares[k] = { ent: [], sal: [] });
    (tipo === "Entrada" ? e.ent : e.sal).push(hm);
  });
  const realMin: Record<number, number> = {};
  Object.keys(pares).forEach((k) => {
    const fi = Number(k.split("|")[1]);
    emparejarFichadas(pares[k].ent, pares[k].sal).forEach((ev) => { if (ev.minutos > 0) realMin[fi] = (realMin[fi] || 0) + ev.minutos; });
  });
  return { fiInfo, entradaSet, realMin };
}
async function horasExtraDe(empleado: string) {
  // Modelo DIARIO (2026-12-05): el extra de cada día = horas REALES trabajadas
  // (entrada→salida, sumando todos los servicios) − cuota contratada del día (8 L-V
  // / 4 sáb). Domingo (cuota 0) NO cuenta como extra acá: se destaca aparte. Como
  // usa las horas reales, un turno estirado (ej. cubrir a otro 9h en vez de 8)
  // genera extra aunque sea un servicio regular. Se totaliza por mes. Mira ~120 días.
  const data = await fichasVals_(empleado);
  if (!data.length) return [];
  const hoy = fechaADate(fechaHoy())!; hoy.setHours(0, 0, 0, 0);
  const desde = new Date(hoy.getTime() - 120 * 86400000);
  const minInt = desde.getFullYear() * 10000 + (desde.getMonth() + 1) * 100 + desde.getDate();
  const { fiInfo, realMin } = paresRealesPorDia(data, minInt);
  const tardMes: Record<string, number> = {};
  data.forEach((row) => {
    const fi = fechaAInt(fmtCell(row[0]));
    if (isNaN(fi) || fi < minInt) return;
    if ((row[3] || "").toString() === "Entrada" && (row[9] || "").toString().indexOf("Tarde") === 0) {
      const m = mesDeFechaStr(fmtCell(row[0])); tardMes[m] = (tardMes[m] || 0) + 1;
    }
  });
  const mes: Record<string, any> = {};
  const bucket = (m: string) => mes[m] || (mes[m] = { overtime: 0, trabajadas: 0, domingo: 0, feriado: 0, domingoDias: 0, feriadoDias: 0, tardanzas: 0 });
  Object.keys(fiInfo).forEach((fiStr) => {
    const fi = Number(fiStr);
    const info = fiInfo[fi];
    const real = realMin[fi] || 0;
    const o = bucket(info.mes);
    o.trabajadas += real / 60;
    if (info.dow === 0) { o.domingo += real / 60; if (real > 0) o.domingoDias += 1; }
    if (esFeriado(fi) && real > 0) { o.feriado += real / 60; o.feriadoDias += 1; }
  });
  // Horas extra del mes = las APROBADAS (mismo criterio que la planilla de novedades).
  (await tiempoExtraAprobadoDe(empleado)).forEach((t) => { bucket(t.mes).overtime += t.minutos / 60; });
  Object.keys(tardMes).forEach((m) => { bucket(m).tardanzas += tardMes[m]; });
  const r1 = (x: number) => Math.round(x * 10) / 10;
  return Object.keys(mes).sort().reverse().map((m) => ({
    mes: m, overtime: r1(mes[m].overtime), trabajadas: r1(mes[m].trabajadas),
    domingo: r1(mes[m].domingo), feriado: r1(mes[m].feriado),
    domingoDias: mes[m].domingoDias, feriadoDias: mes[m].feriadoDias, tardanzas: mes[m].tardanzas,
  }));
}
function etiquetaLibre(servicio: string): string {
  if (servicio === "Horas Extras") return "Horas extra";
  if (servicio === "Final de obra") return "Final de obra";
  if (servicio === "Servicios extra dentro del horario") return "Servicio extra";
  if (servicio.indexOf("Suplencia") === 0) return "Suplencia";
  return servicio;
}
function emparejarFichadas(ent: number[], sal: number[]) {
  const e = (ent || []).slice().sort((a, b) => a - b);
  const s = (sal || []).slice().sort((a, b) => a - b);
  const out: any[] = [];
  let i = 0, j = 0;
  while (i < e.length) {
    while (j < s.length && s[j] < e[i]) { out.push({ desde: null, hasta: s[j], minutos: 0, falta: "entrada" }); j++; }
    if (j < s.length) { out.push({ desde: e[i], hasta: s[j], minutos: s[j] - e[i], falta: "" }); i++; j++; }
    else { out.push({ desde: e[i], hasta: null, minutos: 0, falta: "salida" }); i++; }
  }
  while (j < s.length) { out.push({ desde: null, hasta: s[j], minutos: 0, falta: "entrada" }); j++; }
  return out;
}
async function novedadesDe(empleado: string) {
  // Planilla SIMPLE (2026-12-05, pedido de Andi): SOLO 4 cosas, por día:
  //   1) Feriado trabajado · 2) Feriado NO trabajado · 3) Horas extra (horas reales
  //   del día − cuota diaria, L-V/sáb) · 4) Domingo trabajado.
  // NO va el detalle de finales de obra / suplencias / horas-extra-fichadas.
  const data = await fichasVals_(empleado);
  if (!data.length) return { dias: [] };
  const { fiInfo, entradaSet, realMin } = paresRealesPorDia(data, 0);
  const dias: any[] = [];
  // (4) Domingo trabajado (en vivo).
  Object.keys(fiInfo).forEach((fiStr) => {
    const fi = Number(fiStr);
    const info = fiInfo[fi];
    if (info.dow === 0 && (realMin[fi] || 0) > 0) {
      dias.push({ mes: info.mes, fecha: info.fecha, fi, tipo: "Domingo", trabajado: true, minutos: realMin[fi] || 0 });
    }
  });
  // (3) Horas extra: SOLO las APROBADAS por el admin (el extra diario se detecta como
  // "Pendiente" en "Tiempo extra para aprobar"; recién aprobado entra acá).
  (await tiempoExtraAprobadoDe(empleado)).forEach((t) => {
    dias.push({ mes: t.mes, fecha: t.fecha, fi: t.fi, tipo: "Horas extra", minutos: t.minutos });
  });
  // (1)(2) Feriados por DÍA: hizo TODOS sus servicios agendados = trabajado; quedó
  // alguno sin hacer (autorizado o no) = no trabajado. Solo si tenía agenda ese día.
  const hoyIntN = (() => { const d = new Date(); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); })();
  const altaIntN = fechaAInt((VACAS_CONFIG[empleado] || ({} as any)).alta);
  const ausDesdeN = fechaAInt(AUSENCIAS_DESDE);
  let pisoN = isNaN(ausDesdeN) ? -Infinity : ausDesdeN;
  if (!isNaN(altaIntN)) pisoN = Math.max(pisoN, altaIntN);
  // El contador necesita VER TODOS los feriados del mes (no solo los trabajados),
  // con la aclaración de si lo trabajó o no. Por eso se emite una fila por CADA
  // feriado del período, incluso los que no le tocaban al empleado (franco):
  //   - tenía agenda y fichó todos           → trabajado
  //   - tenía agenda y faltó alguno           → noTrabajado (faltó: …)
  //   - NO tenía agenda pero igual fichó algo → trabajado (extra)
  //   - NO tenía agenda y no fichó            → sinAgenda (no le correspondía)
  FERIADOS.forEach((fstr) => {
    const fi = fechaAInt(fstr);
    if (isNaN(fi) || fi < pisoN || fi >= hoyIntN) return;
    const mesF2 = mesDeFechaStr(fstr);
    const servs = serviciosRegularesEnFecha(empleado, fstr);
    if (!servs.length) {
      const trabajo = (realMin[fi] || 0) > 0;
      dias.push({ mes: mesF2, fecha: fstr, fi, servicio: "", tipo: "Feriado",
        trabajado: trabajo, sinAgenda: !trabajo, minutos: realMin[fi] || 0 });
      return;
    }
    const faltan = servs.filter((sv) => !entradaSet[sv.servicio + "|" + fi]);
    if (faltan.length === 0) {
      dias.push({ mes: mesF2, fecha: fstr, fi, servicio: servs.map((s) => s.servicio).join(", "), tipo: "Feriado", trabajado: true, minutos: realMin[fi] || 0 });
    } else {
      dias.push({ mes: mesF2, fecha: fstr, fi, servicio: faltan.map((s) => s.servicio).join(", "), tipo: "Feriado", noTrabajado: true, minutos: 0 });
    }
  });
  // (5) "Trabajó en otro lugar" (decisión de Andi 2026-12-31): faltó a un lugar
  // asignado pero ese día fichó en otro servicio que NO es de los suyos → NO es
  // falta (detectarAusencias la suprime). Fila informativa para la planilla:
  // Situación "Trabajó" + obs "Faltó a: … · Fichó en: …".
  const servHorN = HORARIOS[empleado] || {};
  const entradasPorDiaN: Record<number, Set<string>> = {};
  Object.keys(entradaSet).forEach((k) => {
    const i = k.lastIndexOf("|");
    const fi = Number(k.slice(i + 1));
    if (!isNaN(fi)) (entradasPorDiaN[fi] = entradasPorDiaN[fi] || new Set()).add(k.slice(0, i));
  });
  const otroFis: Record<number, boolean> = {};
  Object.keys(entradasPorDiaN).forEach((fiStr) => {
    const fi = Number(fiStr);
    if (fi < pisoN || fi >= hoyIntN || esFeriado(fi)) return;  // feriados se tratan arriba
    const info = fiInfo[fi];
    if (!info) return;
    const servs = serviciosRegularesEnFecha(empleado, info.fecha);
    if (!servs.length) return;                                  // no tenía agenda → nada que faltar
    const faltoA = servs.filter((sv) => !entradaSet[sv.servicio + "|" + fi]).map((s) => s.servicio);
    if (!faltoA.length) return;                                 // hizo todos sus asignados
    const fichoEn = [...entradasPorDiaN[fi]].filter((serv) => !servHorN[serv]);
    if (!fichoEn.length) return;                                // no fichó en ningún lugar NO asignado → falta real
    otroFis[fi] = true;
    dias.push({ mes: info.mes, fecha: info.fecha, fi, tipo: "TrabajoOtroLugar",
      faltoA, fichoEn, minutos: realMin[fi] || 0 });
  });
  dias.sort((a, b) => a.fi - b.fi);
  // Conteo de DÍAS TRABAJADOS reales (fechas distintas con alguna Entrada fichada).
  const diasTrab: Record<string, string> = {}; // fecha -> fecha (dedup)
  data.forEach((row) => {
    if ((row[3] || "").toString() === "Entrada") {
      const f = fmtCell(row[0]);
      if (!isNaN(fechaAInt(f))) diasTrab[f] = f;
    }
  });
  // Cada día trabajado lleva sus MINUTOS reales (entrada→salida) para la planilla.
  const trabajados = Object.keys(diasTrab).map((f) => ({ fecha: f, minutos: realMin[fechaAInt(f)] || 0 }));
  // Ausencias (clasificación + motivo, para la columna "Observaciones" de la planilla).
  const ausencias = (await supaSelect("ausencias", `empleado=eq.${eq(empleado)}&select=fecha,servicio,clasificacion,motivo`))
    .filter((r) => (r.clasificacion || "").toString() !== CLASIF_ANULADA)
    .filter((r) => !otroFis[fechaAInt((r.fecha || "").toString())])  // trabajó en otro lugar ese día → no cuenta
    .map((r) => ({ fecha: (r.fecha || "").toString(), servicio: (r.servicio || "").toString(), clasificacion: (r.clasificacion || "").toString(), motivo: (r.motivo || "").toString() }));
  return { dias, trabajados, ausencias };
}

// ---- Tiempo extra por fichada ----
// Detecta el TIEMPO EXTRA DIARIO (desde TIEMPO_EXTRA_DESDE = 01/11/2026): por cada
// día COMPLETO (anterior a hoy, no domingo) en que las horas REALES del día superan
// la cuota diaria por MÁS de 1 h, crea un registro "Pendiente" en `tiempo_extra`
// para que el admin lo apruebe (recién aprobado entra a la planilla de novedades).
// Idempotente: un registro por empleado+fecha; no re-crea los ya resueltos.
async function detectarTiempoExtra(empleado: string) {
  const data = await fichasVals_(empleado);
  if (!data.length) return;
  const desde = fechaAInt(TIEMPO_EXTRA_DESDE);
  const hoyInt = (() => { const d = new Date(); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); })();
  const { fiInfo, realMin } = paresRealesPorDia(data, isNaN(desde) ? 0 : desde);
  const existentes: Record<string, boolean> = {};
  (await supaSelect("tiempo_extra", `empleado=eq.${eq(empleado)}&select=fecha`)).forEach((r) => { existentes[(r.fecha || "").toString()] = true; });
  const now = fechaHoraHoy();
  const nuevas: any[] = [];
  Object.keys(fiInfo).forEach((fiStr) => {
    const fi = Number(fiStr);
    const info = fiInfo[fi];
    if (fi >= hoyInt || info.dow === 0) return;        // solo días completos; domingo no es extra
    const ex = (realMin[fi] || 0) - cuotaDiariaMin(empleado, info.dow);
    if (ex <= EXTRA_DIARIO_MIN) return;                // solo si supera 1 h
    if (existentes[info.fecha]) return;                // ya hay un registro de ese día
    nuevas.push({ app_id: uuid8(), empleado, fecha: info.fecha, servicio: "Día", entrada: "", salida: "",
      minutos: String(ex), estado: "Pendiente", detectada: now, resuelto: "" });
  });
  if (nuevas.length) await supaInsert("tiempo_extra", nuevas);
}
// Tiempo extra APROBADO de un empleado (desde TIEMPO_EXTRA_DESDE), para la planilla
// de novedades y el total mensual. [{ mes, fecha, fi, minutos }].
async function tiempoExtraAprobadoDe(empleado: string) {
  const desde = fechaAInt(TIEMPO_EXTRA_DESDE);
  const out: any[] = [];
  (await supaSelect("tiempo_extra", `empleado=eq.${eq(empleado)}&estado=eq.Aprobada&select=fecha,minutos,minutos_aprobados`)).forEach((r) => {
    const fechaStr = (r.fecha || "").toString();
    const fi = fechaAInt(fechaStr);
    if (isNaN(fi) || (!isNaN(desde) && fi < desde)) return;
    // Se aprueba el total o una parte: si hay minutos_aprobados, mandan esos.
    const aprob = (r.minutos_aprobados != null && r.minutos_aprobados !== "") ? Number(r.minutos_aprobados) : Number(r.minutos);
    out.push({ mes: mesDeFechaStr(fechaStr), fecha: fechaStr, fi, minutos: aprob || 0 });
  });
  out.sort((a, b) => a.fi - b.fi);
  return out;
}
function serviciosConocidos(): Record<string, boolean> {
  const set: Record<string, boolean> = {};
  Object.keys(HORARIOS).forEach((emp) => Object.keys(HORARIOS[emp]).forEach((s) => { set[s] = true; }));
  SERVICIOS_LIBRES.forEach((s) => { set[s] = true; });
  return set;
}

// ============================================================================
// Router
// ============================================================================
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const p: Record<string, string> = {};
  for (const [k, v] of url.searchParams) p[k] = v;

  try {
    await refreshHorarios(); // aplica los horarios editados desde la app (cacheado 60s)

    // ---- LOGIN ----
    if (p.action === "login") {
      const usuario = resolverUsuario(p.empleado);
      const role = !usuario ? null
        : esAdminNombre(usuario) ? "admin"
        : esEmpleado(usuario) ? "empleado"
        : esSupervisor(usuario) ? "supervisor"
        : esCliente(usuario) ? "cliente" : null;
      if (usuario && role) {
        const res = await verificarUsuario(usuario, p.hash);
        if (res.ok) {
          return jsonOut({ status: "ok", role, usuario, supervisor: esSupervisor(usuario), mustChangePassword: !!res.mustChange });
        }
      }
      return jsonOut({ status: "error", message: "Usuario o contraseña incorrectos" });
    }

    // ---- CAMBIAR CONTRASEÑA ----
    if (p.action === "cambiarPassword" && p.empleado && p.hash && p.nuevoHash) {
      const usuario = p.empleado;
      if (!esEmpleado(usuario) && !esAdminNombre(usuario) && !esSupervisor(usuario) && !esCliente(usuario)) {
        return jsonOut({ status: "error", message: "Usuario inválido" });
      }
      if (!(await verificarUsuario(usuario, p.hash)).ok) {
        return jsonOut({ status: "error", message: "Contraseña actual incorrecta" });
      }
      if (!/^[0-9a-f]{64}$/.test(p.nuevoHash)) {
        return jsonOut({ status: "error", message: "Contraseña nueva inválida" });
      }
      if (tiempoConstanteIgual(p.nuevoHash, p.hash)) {
        return jsonOut({ status: "error", message: "La nueva contraseña no puede ser igual a la actual" });
      }
      const nuevaCred = await credencial(p.nuevoHash);
      if (!nuevaCred) return jsonOut({ status: "error", message: "Falta inicializar la auth (AUTH_PEPPER)" });
      await guardarCredencial(usuario, nuevaCred);
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: historial de fichadas de un empleado ----
    if (p.action === "adminHistorial" && p.empleado) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return jsonOut({ status: "ok", records: await historialDeEmpleado(p.empleado) });
    }

    // ---- HORAS ASIGNADAS ----
    if (p.action === "adminHorasAsignadas") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return await cachedJson("rep:horasasignadas", 600, () => Promise.resolve({
        status: "ok",
        records: EMPLEADOS.map((e) => {
          const a = horasAsignadasDe(e);
          return { empleado: e, contrato: horasContratoSemanal(e), total: a.total, servicios: a.servicios };
        }),
      }));
    }

    // ---- HORAS EXTRA (admin) ----
    if (p.action === "adminHorasExtra") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return await cachedJson("rep:horasextra", CACHE_TTL_REPORTES, async () => ({
        status: "ok",
        records: await Promise.all(EMPLEADOS.map(async (e) => ({
          empleado: e, contrato: horasContratoSemanal(e), meses: await horasExtraDe(e),
        }))),
      }));
    }

    // ---- MIS HORAS (empleado) ----
    if (p.action === "misHorasExtra" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return jsonOut({ status: "ok", contrato: horasContratoSemanal(p.empleado), meses: await horasExtraDe(p.empleado) });
    }

    // ---- NOVEDADES (admin) ----
    if (p.action === "adminNovedades") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return await cachedJson("rep:novedades", CACHE_TTL_REPORTES, async () => ({
        status: "ok",
        records: await Promise.all(EMPLEADOS.map(async (e) => {
          const n = await novedadesDe(e);
          return { empleado: e, contrato: horasContratoSemanal(e), dias: n.dias, trabajados: n.trabajados, ausencias: n.ausencias };
        })),
      }));
    }

    // ---- SERVICIO GLOBAL: todas las fichadas de un servicio ----
    if (p.action === "adminServicioGlobal" && p.servicio) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      // Servicios conocidos (HORARIOS + libres) o un depto de limpieza ("Depto X · edificio").
      if (!serviciosConocidos()[p.servicio] && !esFichadaDepto(p.servicio)) return jsonOut({ status: "error", message: "Servicio inválido" });
      // Si es un EDIFICIO, traer también sus fichadas viejas por depto ("Depto X · edif").
      let filtro = `servicio=eq.${eq(p.servicio)}`;
      const edif = CLIENTE_EDIFICIOS.find((e) => e.nombre === p.servicio);
      if (edif) {
        const nombres = [p.servicio, ...edif.deptos.map((d) => `Depto ${d} · ${p.servicio}`)];
        filtro = `servicio=in.(${encodeURIComponent(nombres.map((n) => `"${n}"`).join(","))})`;
      }
      const data = await supaSelect("fichadas",
        `${filtro}&order=id&select=id,empleado,fecha,servicio,direccion,tipo,hora,latitud,longitud,estado,motivo_tardanza`);
      const records = data.map((r) => ({
        fila: r.id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, direccion: r.direccion, tipo: r.tipo, hora: r.hora,
        linkGPS: linkDe(r.latitud, r.longitud), estado: r.estado || "", motivo: (r.motivo_tardanza || "").toString(),
      }));
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: cargar una fichada manualmente ----
    if (p.action === "adminFichar" && p.empleado) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!esEmpleado(p.empleado)) return jsonOut({ status: "error", message: "Empleado inválido" });
      if (p.tipo !== "Entrada" && p.tipo !== "Salida") return jsonOut({ status: "error", message: "Tipo inválido" });
      const servicio = (p.servicio || "").toString();
      const fecha = (p.fecha || "").toString();
      const hora = normalizarHora24((p.hora || "").toString());
      if (!servicio || !fecha || !hora) return jsonOut({ status: "error", message: "Faltan datos (servicio, fecha u hora)" });
      await supaInsert("fichadas", {
        empleado: p.empleado, fecha, servicio, direccion: (p.direccion || "").toString(), tipo: p.tipo, hora,
        latitud: "No disponible", longitud: "No disponible", link_gps: "No disponible",
        precision_m: "Carga manual (admin)", estado: (p.estado || "").toString(), motivo_tardanza: "",
      });
      invalidarReportes();
      return jsonOut({ status: "ok" });
    }

    // ---- ANULAR una fichada ----
    if (p.action === "anularFichada" && p.empleado && p.fila) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const id = parseInt(p.fila, 10);
      if (isNaN(id)) return jsonOut({ status: "error", message: "Fila inválida. Recargá y probá de nuevo." });
      const rows = await supaSelect("fichadas", `id=eq.${id}&empleado=eq.${eq(p.empleado)}&select=id,fecha,hora,tipo&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "La fichada ya no existe. Recargá y probá de nuevo." });
      const row = rows[0];
      if ((row.fecha || "") !== (p.fecha || "") || (row.hora || "") !== (p.hora || "") || (row.tipo || "") !== (p.tipo || "")) {
        return jsonOut({ status: "error", message: "La fichada cambió. Recargá y probá de nuevo." });
      }
      await supaDelete("fichadas", `id=eq.${id}`);
      invalidarReportes();
      return jsonOut({ status: "ok" });
    }

    // ---- RESUMEN: fichadas recientes de todos ----
    if (p.action === "adminResumen") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return await cachedJson("rep:resumen", CACHE_TTL_REPORTES, async () => {
        const data = await supaSelect("fichadas",
          "order=id.desc&limit=3000&select=id,empleado,fecha,servicio,direccion,tipo,hora,latitud,longitud,estado,motivo_tardanza");
        return {
          status: "ok",
          records: data.map((r) => ({
            fila: r.id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, direccion: r.direccion,
            tipo: r.tipo, hora: r.hora, linkGPS: linkDe(r.latitud, r.longitud), estado: r.estado || "",
            motivo: (r.motivo_tardanza || "").toString(),
          })),
        };
      });
    }

    // ---- TARDANZAS ----
    if (p.action === "adminTardanzas") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return await cachedJson("rep:tardanzas", CACHE_TTL_REPORTES, async () => {
        const data = await supaSelect("fichadas",
          "estado=like.Tarde*&order=id.desc&limit=2000&select=id,empleado,servicio,tipo,fecha,hora,estado,motivo_tardanza");
        const records: any[] = [];
        data.forEach((r) => {
          const m = (r.estado || "").toString().match(/Tarde\s+(\d+)/);
          if (!m) return;
          records.push({ fila: r.id, empleado: r.empleado, servicio: r.servicio, tipo: r.tipo, fecha: r.fecha, hora: r.hora, minutos: Number(m[1]), motivo: (r.motivo_tardanza || "").toString() });
        });
        return { status: "ok", records };
      });
    }

    // ---- HISTORIAL (empleado) ----
    if (p.action === "historial" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const data = await fichasVals_(p.empleado);
      if (!data.length) return jsonOut({ status: "ok", records: [] });
      const extraMap = TIEMPO_EXTRA_VISIBLE_EMPLEADO ? await tiempoExtraMap(p.empleado) : {};
      const records = data.reverse().map((row) => ({
        fecha: row[0], servicio: row[1], tipo: row[3], hora: row[4], lat: row[5], lon: row[6],
        linkGPS: typeof row[7] === "string" && row[7] ? row[7] : (row[5] && row[6] ? `https://www.google.com/maps?q=${row[5]},${row[6]}` : "No disponible"),
        estado: row[9] || "", motivo: (row[10] || "").toString(),
        extra: (row[3] === "Salida") ? ((extraMap as any)[(row[0] || "") + "|" + row[1]] || null) : null,
      }));
      return jsonOut({ status: "ok", records });
    }

    // ---- MATERIALES: lista de productos con su estado ----
    if (p.action === "materiales" && p.servicio) {
      if (!(await checkAuth(p.empleado, p.hash)) && !(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const map: Record<string, any> = {};
      (await supaSelect("materiales", `servicio=eq.${eq(p.servicio)}&select=producto,estado,cantidad,fecha`)).forEach((r) => {
        map[(r.producto || "").toString()] = { estado: (r.estado || "disponible").toString(), cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() };
      });
      const productos = productosDeServicio(p.servicio).map((nombre) => {
        const e = map[nombre] || { estado: "disponible", cantidad: "", fecha: "" };
        return { nombre, estado: e.estado, cantidad: e.cantidad, fecha: e.fecha };
      });
      return jsonOut({ status: "ok", productos });
    }

    // ---- PEDIR ----
    if (p.action === "pedir" && p.servicio && p.producto) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!esProductoValido(p.servicio, p.producto)) return jsonOut({ status: "error", message: "Producto inválido" });
      const est = await materialDe_(p.servicio, p.producto);
      if (est.estado !== "disponible") return jsonOut({ status: "error", message: "Ese producto ya está pedido para este servicio" });
      const cantidad = normalizarCantidad(p.cantidad);
      await setMaterial_(p.servicio, p.producto, "pedido", cantidad, fechaHoy());
      await logPedido(p.empleado, p.servicio, p.producto, "Pedido", cantidad);
      return jsonOut({ status: "ok" });
    }

    // ---- COMPRAR (admin) ----
    if (p.action === "comprar" && p.servicio && p.producto) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!esProductoValido(p.servicio, p.producto)) return jsonOut({ status: "error", message: "Producto inválido" });
      const est = await materialDe_(p.servicio, p.producto);
      if (est.estado !== "pedido") return jsonOut({ status: "error", message: "Ese producto no está pendiente de compra" });
      await setMaterial_(p.servicio, p.producto, "comprado", est.cantidad, est.fecha);
      await logPedido(p.admin, p.servicio, p.producto, "Comprado", est.cantidad);
      return jsonOut({ status: "ok" });
    }

    // ---- RETIRAR (supervisor/admin) ----
    if (p.action === "retirar" && p.servicio && p.producto) {
      if (!(await checkSupervisor(p.usuario, p.hash)) && !(await checkAdmin(p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!esProductoValido(p.servicio, p.producto)) return jsonOut({ status: "error", message: "Producto inválido" });
      const est = await materialDe_(p.servicio, p.producto);
      if (est.estado !== "comprado") return jsonOut({ status: "error", message: "Ese producto no está comprado (listo para retirar)" });
      await setMaterial_(p.servicio, p.producto, "retirado", est.cantidad, est.fecha);
      await logPedido(p.usuario, p.servicio, p.producto, "Retirado", est.cantidad);
      return jsonOut({ status: "ok" });
    }

    // ---- RECIBIDO (empleado) ----
    if (p.action === "recibido" && p.servicio && p.producto) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!esProductoValido(p.servicio, p.producto)) return jsonOut({ status: "error", message: "Producto inválido" });
      const est = await materialDe_(p.servicio, p.producto);
      if (est.estado === "disponible") return jsonOut({ status: "error", message: "No hay un pedido pendiente para este producto" });
      await setMaterial_(p.servicio, p.producto, "disponible");
      await logPedido(p.empleado, p.servicio, p.producto, "Recibido", est.cantidad);
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: set batch de materiales ----
    if (p.action === "adminSetMaterialesBatch" && p.servicio && p.items) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      let items: any[];
      try { items = JSON.parse(p.items); } catch { items = null as any; }
      if (!Array.isArray(items) || !items.length) return jsonOut({ status: "error", message: "Nada para guardar" });
      if (!serviciosConocidos()[p.servicio]) return jsonOut({ status: "error", message: "Servicio inválido" });
      let aplicados = 0;
      for (const it of items) {
        const producto = (it.producto || "").toString();
        const estado = (it.estado || "").toString().toLowerCase();
        if (!esProductoValido(p.servicio, producto)) continue;
        if (["disponible", "pedido", "comprado", "retirado"].indexOf(estado) === -1) continue;
        const prev = await materialDe_(p.servicio, producto);
        if (estado === "disponible") {
          if (prev.estado !== "disponible") {
            await setMaterial_(p.servicio, producto, "disponible");
            await logPedido(p.admin, p.servicio, producto, "Liberado", prev.cantidad || "");
            aplicados++;
          }
          continue;
        }
        const cant = normalizarCantidad(it.cantidad || prev.cantidad || 1);
        const fecha = prev.fecha || fechaHoy();
        const accion = estado === "pedido" ? "Pedido" : estado === "comprado" ? "Comprado" : "Retirado";
        await setMaterial_(p.servicio, producto, estado, cant, fecha);
        await logPedido(p.admin, p.servicio, producto, accion, cant);
        aplicados++;
      }
      return jsonOut({ status: "ok", aplicados });
    }

    // ---- SUPERVISOR: registrar visita ----
    if (p.action === "registrarSupervision" && p.servicio) {
      if (!(await checkSupervisor(p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (SERVICIOS_SIN_SUPERVISION.indexOf(p.servicio) !== -1) return jsonOut({ status: "error", message: "Ese servicio no se supervisa" });
      const lat = (p.lat || "").toString(), lon = (p.lon || "").toString();
      if (!lat || !lon || lat === "No disponible" || lon === "No disponible") return jsonOut({ status: "error", message: "Falta la ubicación (GPS) de la visita" });
      let itemsObj: any = {};
      try { itemsObj = JSON.parse(p.items || "{}"); } catch { itemsObj = {}; }
      const itemsOut: Record<string, string> = {};
      SUPERVISION_ITEMS.forEach((it) => {
        const nivel = (itemsObj[it] || "").toString().trim();
        if (SUPERVISION_NIVELES.indexOf(nivel) !== -1) itemsOut[it] = nivel;
      });
      if (!Object.keys(itemsOut).length) return jsonOut({ status: "error", message: "Puntuá al menos un ítem de la checklist" });
      await supaInsert("supervisiones", {
        fecha: fechaHoy(), hora: horaHoy(), supervisor: p.usuario, servicio: p.servicio,
        items: itemsOut, observaciones: (p.observaciones || "").toString(),
        latitud: lat, longitud: lon, link_gps: `https://www.google.com/maps?q=${lat},${lon}`, precision_m: (p.precision || "").toString(),
      });
      return jsonOut({ status: "ok" });
    }

    // ---- SUPERVISOR: mis visitas ----
    if (p.action === "misSupervisiones") {
      if (!(await checkSupervisor(p.usuario, p.hash)) && !(await checkAdmin(p.admin || p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
      const desde = new Date(hoy.getTime() - 90 * 86400000);
      const desdeInt = desde.getFullYear() * 10000 + (desde.getMonth() + 1) * 100 + desde.getDate();
      const records = (await leerSupervisiones(desdeInt)).filter((r) => r.supervisor === p.usuario);
      return jsonOut({ status: "ok", records, items: SUPERVISION_ITEMS });
    }

    // ---- ADMIN: todas las supervisiones ----
    if (p.action === "adminSupervisiones") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return jsonOut({ status: "ok", records: await leerSupervisiones(0), items: SUPERVISION_ITEMS });
    }

    // ---- SUPERVISOR: finales de obra a supervisar (ventana ±, con si ya se puntuó) ----
    // El supervisor visita el final de obra y lo puntúa con la misma checklist (vía
    // registrarSupervision, con servicio = clave del final "Final de obra · dir · fecha").
    if (p.action === "supFinalesObra") {
      if (!(await checkSupervisor(p.usuario, p.hash)) && !(await checkAdmin(p.admin || p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
      const desdeInt = (() => { const d = new Date(hoy.getTime() - 45 * 86400000); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); })();
      // Supervisiones ya hechas: set de "servicio" (para saber cuáles finales ya se puntuaron).
      const yaSup = new Set((await supaSelect("supervisiones", "select=servicio")).map((r) => (r.servicio || "").toString()));
      const records = (await supaSelect("finales_obra", "select=app_id,fecha,inicio,fin,direccion,empleados,tipo"))
        .map((r) => {
          const fecha = (r.fecha || "").toString();
          const clave = "Final de obra · " + (r.direccion || "") + " · " + fecha;
          return {
            id: r.app_id, fecha, inicio: r.inicio, fin: r.fin, direccion: r.direccion,
            empleados: (r.empleados || "").toString().split("|").map((s: string) => s.trim()).filter(Boolean),
            tipo: (r.tipo || "Final de obra").toString(), clave, supervisado: yaSup.has(clave),
          };
        })
        .filter((r) => { const fi = fechaAInt(r.fecha); return !isNaN(fi) && fi >= desdeInt; });
      records.sort((a, b) => fechaAInt(b.fecha) - fechaAInt(a.fecha));
      return jsonOut({ status: "ok", records });
    }

    // ---- SUPERVISOR/ADMIN: materiales comprados listos para retirar ----
    if (p.action === "supMaterialesComprados") {
      if (!(await checkSupervisor(p.usuario, p.hash)) && !(await checkAdmin(p.admin || p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("materiales", "estado=eq.comprado&select=servicio,producto,cantidad,fecha"))
        .map((r) => ({ servicio: r.servicio, producto: r.producto, cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() }));
      return jsonOut({ status: "ok", records });
    }

    // ---- SUPERVISOR: historial de un empleado ----
    if (p.action === "supHistorial" && p.empleado) {
      if (!(await checkSupervisor(p.usuario, p.hash)) && !(await checkAdmin(p.admin || p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      return jsonOut({ status: "ok", records: await historialDeEmpleado(p.empleado) });
    }

    // ---- ADMIN: pedidos activos ----
    if (p.action === "adminPedidosActivos") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("materiales", "estado=in.(pedido,comprado)&select=servicio,producto,estado,cantidad,fecha"))
        .map((r) => ({ servicio: r.servicio, producto: r.producto, estado: (r.estado || "").toString(), cantidad: (r.cantidad || "").toString(), fecha: (r.fecha || "").toString() }));
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: resumen de todos los pedidos ----
    if (p.action === "adminResumenPedidos") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("historial_pedidos", "order=id&select=fecha,hora,empleado,servicio,producto,accion,cantidad"))
        .map((r) => ({ fecha: r.fecha, hora: r.hora, empleado: r.empleado, servicio: r.servicio, producto: r.producto, accion: r.accion, cantidad: (r.cantidad != null ? r.cantidad.toString() : "") }));
      return jsonOut({ status: "ok", records });
    }

    // ---- HISTORIAL DE PEDIDOS de un servicio ----
    if (p.action === "historialPedidos" && p.servicio) {
      if (!(await checkAuth(p.empleado, p.hash)) && !(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("historial_pedidos", `servicio=eq.${eq(p.servicio)}&order=id&select=fecha,hora,empleado,producto,accion,cantidad`))
        .reverse()
        .map((r) => ({ fecha: r.fecha, hora: r.hora, empleado: r.empleado, producto: r.producto, accion: r.accion, cantidad: (r.cantidad != null ? r.cantidad.toString() : "") }));
      return jsonOut({ status: "ok", records });
    }

    // ---- VACACIONES: solicitar ----
    if (p.action === "solicitarVacaciones" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const desde = (p.desde || "").toString(), hasta = (p.hasta || "").toString();
      const di = fechaAInt(desde), hi = fechaAInt(hasta);
      if (isNaN(di) || isNaN(hi)) return jsonOut({ status: "error", message: "Fechas inválidas" });
      if (hi < di) return jsonOut({ status: "error", message: "La fecha 'hasta' es anterior a 'desde'" });
      const dias = diasEntre(desde, hasta);
      if (typeof dias !== "number" || dias < 1) return jsonOut({ status: "error", message: "Fechas inválidas" });
      const tipo = (LICENCIA_TIPOS.indexOf(p.tipo) !== -1) ? p.tipo : "Vacaciones";
      if (tipo === "Vacaciones") {
        const saldo = await saldoVacaciones(p.empleado);
        if (saldo.disponibles <= 0) return jsonOut({ status: "error", message: "No tenés días de vacaciones disponibles." });
        if (dias > saldo.disponibles) return jsonOut({ status: "error", message: `No te alcanzan los días: pediste ${dias} y te quedan ${saldo.disponibles}.` });
        if (saldo.disponibles >= 7 && dias % 7 !== 0) return jsonOut({ status: "error", message: "Tenés que pedir 7 días o múltiplos de 7 (7, 14, 21...)." });
      }
      await supaInsert("vacaciones", {
        app_id: uuid8(), empleado: p.empleado, desde, hasta, dias: String(dias),
        estado: "Pendiente", solicitado: fechaHoraHoy(), resuelto: "", tipo,
      });
      return jsonOut({ status: "ok" });
    }

    // ---- VACACIONES: mis solicitudes ----
    if (p.action === "misVacaciones" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const saldo = await saldoVacaciones(p.empleado);
      const records = (await vacacionesVals_())
        .filter((r) => (r[1] || "").toString() === p.empleado)
        .map((r) => ({ id: r[0], desde: r[2], hasta: r[3], dias: r[4], estado: r[5], solicitado: r[6], tipo: (r[8] || "Vacaciones").toString() }))
        .reverse();
      return jsonOut({ status: "ok", records, saldo });
    }

    // ---- ADMIN: ver vacaciones ----
    if (p.action === "adminVacaciones") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await vacacionesVals_()).map((r) => ({
        id: r[0], empleado: r[1], desde: r[2], hasta: r[3], dias: r[4], estado: r[5], solicitado: r[6], tipo: (r[8] || "Vacaciones").toString(),
      })).reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: resolver vacaciones ----
    if (p.action === "resolverVacaciones" && p.id && p.estado) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (["Aceptada", "Rechazada", "Pendiente"].indexOf(p.estado) === -1) return jsonOut({ status: "error", message: "Estado inválido" });
      const existe = await supaSelect("vacaciones", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Solicitud no encontrada" });
      await supaUpdate("vacaciones", `app_id=eq.${eq(p.id)}`, { estado: p.estado, resuelto: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: asignar cobertura ----
    if (p.action === "asignarCobertura" && p.vacacionId && p.servicio && (p.suplente || p.libre)) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const libre = !p.suplente && !!p.libre;
      const suplente = libre ? "" : p.suplente.toString();
      if (!libre && !esEmpleado(suplente)) return jsonOut({ status: "error", message: "Suplente inválido" });
      if (!serviciosConocidos()[p.servicio]) return jsonOut({ status: "error", message: "Servicio inválido" });
      const v = (await vacacionesVals_()).find((r) => (r[0] || "").toString() === p.vacacionId);
      if (!v) return jsonOut({ status: "error", message: "Vacación no encontrada" });
      if ((v[5] || "").toString() !== "Aceptada") return jsonOut({ status: "error", message: "La vacación no está aceptada" });
      const titular = v[1], desde = v[2], hasta = v[3];
      if (!libre && suplente === titular) return jsonOut({ status: "error", message: "El suplente no puede ser el mismo empleado" });
      const dup = await supaSelect("coberturas", `vacacion_id=eq.${eq(p.vacacionId)}&servicio=eq.${eq(p.servicio)}&select=id&limit=1`);
      if (dup.length) return jsonOut({ status: "error", message: "Ese servicio ya tiene una opción asignada" });
      await supaInsert("coberturas", {
        app_id: uuid8(), vacacion_id: p.vacacionId, servicio: p.servicio, titular, suplente, desde, hasta, asignado: fechaHoraHoy(),
      });
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: quitar cobertura ----
    if (p.action === "quitarCobertura" && p.id) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const existe = await supaSelect("coberturas", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Cobertura no encontrada" });
      await supaDelete("coberturas", `app_id=eq.${eq(p.id)}`);
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: ver coberturas ----
    if (p.action === "adminCoberturas") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await coberturasVals_()).map((r) => ({ id: r[0], vacacionId: r[1], servicio: r[2], titular: r[3], suplente: r[4], desde: r[5], hasta: r[6] }));
      return jsonOut({ status: "ok", records });
    }

    // ---- PERMISOS: solicitar ----
    if (p.action === "solicitarPermiso" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const servicio = (p.servicio || "").toString();
      const tipo = (p.tipo || "").toString();
      const fecha = (p.fecha || "").toString();
      const hora = (p.hora || "").toString();
      if (PERMISO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de permiso inválido" });
      if (!(HORARIOS[p.empleado] || {})[servicio]) return jsonOut({ status: "error", message: "Servicio inválido" });
      if (isNaN(fechaAInt(fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      if (!/^\d{1,2}:\d{2}$/.test(hora)) return jsonOut({ status: "error", message: "Hora inválida" });
      await supaInsert("permisos", {
        app_id: uuid8(), empleado: p.empleado, fecha, servicio, tipo, hora, estado: "Pendiente", solicitado: fechaHoraHoy(), motivo: (p.motivo || "").toString(),
      });
      return jsonOut({ status: "ok" });
    }

    // ---- PERMISOS: mis permisos ----
    if (p.action === "misPermisos" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("permisos", `empleado=eq.${eq(p.empleado)}&order=id&select=app_id,fecha,servicio,tipo,hora,estado,motivo`))
        .map((r) => ({ id: r.app_id, fecha: r.fecha, servicio: r.servicio, tipo: r.tipo, hora: r.hora, estado: r.estado, motivo: (r.motivo || "").toString() }))
        .reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: ver permisos ----
    if (p.action === "adminPermisos") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("permisos", "order=id&select=app_id,empleado,fecha,servicio,tipo,hora,estado,motivo"))
        .map((r) => ({ id: r.app_id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, tipo: r.tipo, hora: r.hora, estado: r.estado, motivo: (r.motivo || "").toString() }))
        .reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: resolver permiso ----
    if (p.action === "resolverPermiso" && p.id && p.estado) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (["Aceptada", "Rechazada", "Pendiente"].indexOf(p.estado) === -1) return jsonOut({ status: "error", message: "Estado inválido" });
      const existe = await supaSelect("permisos", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Permiso no encontrado" });
      await supaUpdate("permisos", `app_id=eq.${eq(p.id)}`, { estado: p.estado });
      return jsonOut({ status: "ok" });
    }

    // ---- EMPLEADO: coberturas activas hoy ----
    if (p.action === "misCoberturas" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const hoy = fechaAInt(p.fecha || fechaHoy());
      const records = (await coberturasVals_()).filter((r) => {
        if ((r[4] || "").toString() !== p.empleado) return false;
        const d = fechaAInt(r[5]), h = fechaAInt(r[6]);
        return !isNaN(d) && !isNaN(h) && !isNaN(hoy) && hoy >= d && hoy <= h;
      }).map((r) => ({ servicio: r[2], titular: r[3], desde: r[5], hasta: r[6] }));
      return jsonOut({ status: "ok", records });
    }

    // ---- EMPLEADO: mis suplencias asignadas ----
    if (p.action === "misSuplencias" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const hoyInt = fechaAInt(p.fecha || fechaHoy());
      const records: any[] = [];
      (await coberturasVals_()).forEach((r) => {
        if ((r[4] || "").toString() !== p.empleado) return;
        const servicio = (r[2] || "").toString();
        const titular = (r[3] || "").toString();
        const fechas = fechasCoberturaPendientes(titular, servicio, r[5], r[6], hoyInt);
        if (fechas.length) records.push({ servicio, titular, desde: r[5], hasta: r[6], fechas });
      });
      return jsonOut({ status: "ok", records });
    }

    // ==========================================================
    // CAMBIOS DE TURNO (entre compañeros, un día puntual)
    // ==========================================================

    // ---- El empleado pide un cambio de turno con un compañero ----
    if (p.action === "solicitarCambioTurno" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const companero = (p.companero || "").toString();
      const fecha = (p.fecha || "").toString();
      const servMio = (p.servicio || "").toString();
      const servComp = (p.servCompanero || "").toString();
      if (!esEmpleado(companero)) return jsonOut({ status: "error", message: "Compañero inválido" });
      if (companero === p.empleado) return jsonOut({ status: "error", message: "No podés cambiar turno con vos mismo" });
      if (isNaN(fechaAInt(fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const misServ = serviciosRegularesEnFecha(p.empleado, fecha).map((s) => s.servicio);
      const compServ = serviciosRegularesEnFecha(companero, fecha).map((s) => s.servicio);
      if (misServ.indexOf(servMio) === -1) return jsonOut({ status: "error", message: `No tenés "${servMio}" ese día.` });
      if (compServ.indexOf(servComp) === -1) return jsonOut({ status: "error", message: `${companero} no tiene "${servComp}" ese día.` });
      // No duplicar: un cambio activo (no rechazado) de ese mismo par/servicios/fecha.
      const dup = (await cambiosTurnoRows()).some((c) => c.estado !== "Rechazado" && c.fecha === fecha &&
        c.solicitante === p.empleado && c.companero === companero && c.serv_solicitante === servMio && c.serv_companero === servComp);
      if (dup) return jsonOut({ status: "error", message: "Ya hay un cambio pedido igual para ese día." });
      await supaInsert("cambios_turno", {
        app_id: uuid8(), solicitante: p.empleado, serv_solicitante: servMio,
        companero, serv_companero: servComp, fecha, estado: "Pendiente aceptación",
        solicitado: fechaHoraHoy(), aceptado: "", resuelto: "",
      });
      return jsonOut({ status: "ok" });
    }

    // ---- El empleado ve sus cambios de turno (+ hoy, para inyectar al fichar) ----
    if (p.action === "misCambiosTurno" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const hoyInt = fechaAInt(p.fecha || fechaHoy());
      const rows = (await cambiosTurnoRows()).filter((c) => c.solicitante === p.empleado || c.companero === p.empleado);
      const records = rows.map((c) => ({
        id: c.app_id, solicitante: c.solicitante, servSolicitante: c.serv_solicitante,
        companero: c.companero, servCompanero: c.serv_companero, fecha: c.fecha, estado: c.estado,
        soyCompanero: c.companero === p.empleado,
        esperaMiAceptacion: c.estado === "Pendiente aceptación" && c.companero === p.empleado,
      })).reverse();
      // Para HOY aprobados: qué servicio hace el empleado y con el horario de QUIÉN.
      const hoy: any[] = [];
      rows.forEach((c) => {
        if (c.estado !== "Aprobado" || fechaAInt(c.fecha) !== hoyInt) return;
        if (c.solicitante === p.empleado) hoy.push({ servicio: c.serv_companero, refEmpleado: c.companero });
        if (c.companero === p.empleado) hoy.push({ servicio: c.serv_solicitante, refEmpleado: c.solicitante });
      });
      return jsonOut({ status: "ok", records, hoy });
    }

    // ---- El compañero acepta o rechaza el cambio de turno ----
    if (p.action === "responderCambioTurno" && p.empleado && p.id && p.respuesta) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (["Aceptar", "Rechazar"].indexOf(p.respuesta) === -1) return jsonOut({ status: "error", message: "Respuesta inválida" });
      const c = (await cambiosTurnoRows()).find((x) => x.app_id === p.id);
      if (!c) return jsonOut({ status: "error", message: "Cambio no encontrado" });
      if (c.companero !== p.empleado) return jsonOut({ status: "error", message: "Ese cambio no es tuyo para responder" });
      if (c.estado !== "Pendiente aceptación") return jsonOut({ status: "error", message: "Ese cambio ya no está esperando tu respuesta" });
      const nuevo = p.respuesta === "Aceptar" ? "Pendiente aprobación" : "Rechazado";
      await supaUpdate("cambios_turno", `app_id=eq.${eq(p.id)}`, { estado: nuevo, aceptado: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: ver todos los cambios de turno ----
    if (p.action === "adminCambiosTurno") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await cambiosTurnoRows()).map((c) => ({
        id: c.app_id, solicitante: c.solicitante, servSolicitante: c.serv_solicitante,
        companero: c.companero, servCompanero: c.serv_companero, fecha: c.fecha, estado: c.estado,
      })).reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: crear un cambio de turno directo (queda Aprobado) ----
    // Para agregar uno que los empleados no pidieron, o corregir (eliminar el mal +
    // crear el bueno). No necesita que el compañero acepte: lo crea el admin.
    if (p.action === "adminCrearCambioTurno" && p.solicitante && p.companero) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const solicitante = (p.solicitante || "").toString();
      const companero = (p.companero || "").toString();
      const fecha = (p.fecha || "").toString();
      const servSol = (p.servicio || "").toString();
      const servComp = (p.servCompanero || "").toString();
      if (!esEmpleado(solicitante) || !esEmpleado(companero)) return jsonOut({ status: "error", message: "Empleado inválido" });
      if (solicitante === companero) return jsonOut({ status: "error", message: "Tienen que ser dos empleados distintos" });
      if (isNaN(fechaAInt(fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const solServ = serviciosRegularesEnFecha(solicitante, fecha).map((s) => s.servicio);
      const compServ = serviciosRegularesEnFecha(companero, fecha).map((s) => s.servicio);
      if (solServ.indexOf(servSol) === -1) return jsonOut({ status: "error", message: `${solicitante} no tiene "${servSol}" ese día.` });
      if (compServ.indexOf(servComp) === -1) return jsonOut({ status: "error", message: `${companero} no tiene "${servComp}" ese día.` });
      const now = fechaHoraHoy();
      await supaInsert("cambios_turno", {
        app_id: uuid8(), solicitante, serv_solicitante: servSol, companero, serv_companero: servComp,
        fecha, estado: "Aprobado", solicitado: now + " (admin)", aceptado: now + " (admin)", resuelto: now + " (admin)",
      });
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: eliminar un cambio de turno (corregir uno mal pedido) ----
    if (p.action === "eliminarCambioTurno" && p.id) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const existe = await supaSelect("cambios_turno", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Cambio no encontrado" });
      await supaDelete("cambios_turno", `app_id=eq.${eq(p.id)}`);
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: aprobar o rechazar un cambio de turno (ya aceptado por el compañero) ----
    if (p.action === "resolverCambioTurno" && p.id && p.estado) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (["Aprobado", "Rechazado"].indexOf(p.estado) === -1) return jsonOut({ status: "error", message: "Estado inválido" });
      const c = (await cambiosTurnoRows()).find((x) => x.app_id === p.id);
      if (!c) return jsonOut({ status: "error", message: "Cambio no encontrado" });
      if (c.estado !== "Pendiente aprobación") return jsonOut({ status: "error", message: "El cambio todavía no lo aceptó el compañero (o ya está resuelto)" });
      await supaUpdate("cambios_turno", `app_id=eq.${eq(p.id)}`, { estado: p.estado, resuelto: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- ADMIN: crear Final de obra ----
    if (p.action === "adminCrearFinalObra" && p.fecha && p.direccion && p.empleados) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const inicio = (p.inicio || "").toString().trim();
      const fin = (p.fin || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(inicio) || !reHora.test(fin)) return jsonOut({ status: "error", message: "Horario inválido (usá HH:MM)" });
      const direccion = (p.direccion || "").toString().trim();
      if (!direccion) return jsonOut({ status: "error", message: "Falta la dirección" });
      const empleados = (p.empleados || "").toString().split("|").map((s) => s.trim()).filter(Boolean);
      if (!empleados.length) return jsonOut({ status: "error", message: "Elegí al menos un empleado" });
      for (const e of empleados) if (!esEmpleado(e)) return jsonOut({ status: "error", message: "Empleado inválido: " + e });
      const tipo = (p.tipo || "Final de obra").toString();
      if (EVENTO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de evento inválido" });
      const porServicio = EVENTO_POR_SERVICIO.indexOf(tipo) !== -1;
      const servicio = (p.servicio || "").toString().trim();
      const materiales = (p.materiales || "").toString().trim();
      if (porServicio && !servicio) return jsonOut({ status: "error", message: "Elegí el servicio" });
      const ventana: [string, string] | undefined = porServicio ? [inicio, fin] : undefined;
      let resoluciones: any[] = [];
      if (p.resoluciones) { try { resoluciones = JSON.parse(p.resoluciones) || []; } catch { return jsonOut({ status: "error", message: "Resoluciones inválidas" }); } }
      // Limpieza especial: si hay conflictos de hora y todavía no mandó resoluciones,
      // devolvemos los conflictos para que el admin resuelva (reemplazar/justificar).
      if (porServicio && !p.resoluciones) {
        const conflictos = conflictosRegulares(empleados, p.fecha, ventana);
        if (conflictos.length) {
          const avisos = await avisosEventosSolapados(empleados, p.fecha, inicio, fin, "");
          return jsonOut({ status: "conflictos", conflictos, avisos });
        }
      }
      const id = uuid8();
      const rc = await aplicarResolucionesFinal(id, p.fecha, empleados, resoluciones, ventana);
      if (rc.error) return jsonOut({ status: "error", message: rc.error });
      await supaInsert("finales_obra", {
        app_id: id, fecha: p.fecha, inicio, fin, direccion, empleados: empleados.join(" | "),
        nota: (p.nota || "").toString().trim(), creado: fechaHoraHoy(), tipo, serie_id: "",
        servicio: porServicio ? servicio : "", materiales: porServicio ? materiales : "",
      });
      return jsonOut({ status: "ok", id });
    }

    // ---- ADMIN: crear serie repetida ----
    if (p.action === "adminCrearFinalObraRango" && p.desde && p.hasta && p.direccion && p.empleados && p.dias) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (isNaN(fechaAInt(p.desde)) || isNaN(fechaAInt(p.hasta))) return jsonOut({ status: "error", message: "Rango de fechas inválido" });
      const inicio = (p.inicio || "").toString().trim();
      const fin = (p.fin || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(inicio) || !reHora.test(fin)) return jsonOut({ status: "error", message: "Horario inválido (usá HH:MM)" });
      const direccion = (p.direccion || "").toString().trim();
      if (!direccion) return jsonOut({ status: "error", message: "Falta la dirección" });
      const empleados = (p.empleados || "").toString().split("|").map((s) => s.trim()).filter(Boolean);
      if (!empleados.length) return jsonOut({ status: "error", message: "Elegí al menos un empleado" });
      for (const e of empleados) if (!esEmpleado(e)) return jsonOut({ status: "error", message: "Empleado inválido: " + e });
      const tipo = (p.tipo || "Final de obra").toString();
      if (EVENTO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de evento inválido" });
      if (EVENTO_POR_SERVICIO.indexOf(tipo) !== -1) return jsonOut({ status: "error", message: "La limpieza especial se programa en una sola fecha" });
      const diasSet: Record<number, boolean> = {};
      (p.dias || "").toString().split(",").forEach((d) => { const n = parseInt(d, 10); if (n >= 0 && n <= 6) diasSet[n] = true; });
      if (!Object.keys(diasSet).length) return jsonOut({ status: "error", message: "Elegí al menos un día de la semana" });
      let resoluciones: any[] = [];
      if (p.resoluciones) { try { resoluciones = JSON.parse(p.resoluciones) || []; } catch { return jsonOut({ status: "error", message: "Resoluciones inválidas" }); } }
      const fechas = fechasDeRango(p.desde, p.hasta, diasSet, 150);
      if (!fechas.length) return jsonOut({ status: "error", message: "No hay fechas en ese rango con esos días" });
      for (const f of fechas) { const v = validarResolucionesFinal(f, empleados, resoluciones); if (v.error) return jsonOut({ status: "error", message: v.error }); }
      const serieId = uuid8();
      const now = fechaHoraHoy();
      const nota = (p.nota || "").toString().trim();
      const empStr = empleados.join(" | ");
      const filas: any[] = [];
      for (const f of fechas) {
        const eventId = uuid8();
        const v = validarResolucionesFinal(f, empleados, resoluciones);
        await escribirCoberturasFinal(eventId, f, v.aCrear!);
        filas.push({ app_id: eventId, fecha: f, inicio, fin, direccion, empleados: empStr, nota, creado: now, tipo, serie_id: serieId });
      }
      await supaInsert("finales_obra", filas);
      return jsonOut({ status: "ok", serieId, creados: fechas.length });
    }

    // ---- ADMIN: eliminar serie ----
    if (p.action === "adminEliminarSerie" && p.serieId) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const finales = await supaSelect("finales_obra", `serie_id=eq.${eq(p.serieId)}&select=app_id`);
      if (!finales.length) return jsonOut({ status: "error", message: "Serie no encontrada" });
      for (const f of finales) await borrarCoberturasDeFinal(f.app_id);
      await supaDelete("finales_obra", `serie_id=eq.${eq(p.serieId)}`);
      return jsonOut({ status: "ok", borrados: finales.length });
    }

    // ---- ADMIN: listar finales ----
    if (p.action === "adminFinalesObra") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const records = (await supaSelect("finales_obra", "select=app_id,fecha,inicio,fin,direccion,empleados,nota,tipo,serie_id,servicio,materiales"))
        .map((r) => ({
          id: r.app_id, fecha: r.fecha, inicio: r.inicio, fin: r.fin, direccion: r.direccion,
          empleados: (r.empleados || "").toString().split("|").map((s: string) => s.trim()).filter(Boolean),
          nota: r.nota, tipo: (r.tipo || "Final de obra").toString(), serieId: (r.serie_id || "").toString(),
          servicio: (r.servicio || "").toString(), materiales: (r.materiales || "").toString(),
        }));
      records.sort((a, b) => fechaAInt(b.fecha) - fechaAInt(a.fecha));
      return jsonOut({ status: "ok", records });
    }

    // ---- AGENDA: TODO lo de un rango (servicios, coberturas, finales, suplencias,
    //      deptos, licencias, faltas) por empleado, para el calendario del admin ----
    if (p.action === "agenda" && p.desde) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const startDate = fechaADate(p.desde);
      if (!startDate) return jsonOut({ status: "error", message: "Fecha inválida" });
      const dias = Math.min(Math.max(parseInt((p.dias || "7").toString(), 10) || 7, 1), 31);
      const ymdInt = (d: Date) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();

      const vacs = await vacacionesVals_();
      const cobs = await coberturasVals_();
      const sols = await solicitudesVals_();
      const finales = await supaSelect("finales_obra", "select=app_id,fecha,inicio,fin,direccion,empleados,tipo,servicio,materiales,nota");
      const auslist = await supaSelect("ausencias", "select=app_id,empleado,fecha,servicio,clasificacion");

      // Licencias por empleado (Aceptada/Pendiente)
      const licByEmp: Record<string, { id: string; d: number; h: number; tipo: string; estado: string }[]> = {};
      vacs.forEach((r) => {
        const est = (r[5] || "").toString();
        if (est !== "Aceptada" && est !== "Pendiente") return;
        const emp = (r[1] || "").toString();
        (licByEmp[emp] = licByEmp[emp] || []).push({ id: (r[0] || "").toString(), d: fechaAInt(r[2]), h: fechaAInt(r[3]), tipo: (r[8] || "Vacaciones").toString(), estado: est });
      });
      const enLicencia = (emp: string, fi: number) =>
        (licByEmp[emp] || []).some((l) => !isNaN(l.d) && !isNaN(l.h) && fi >= l.d && fi <= l.h);

      const cobList = cobs.map((r) => ({
        id: (r[0] || "").toString(),
        servicio: (r[2] || "").toString(), titular: (r[3] || "").toString(), suplente: (r[4] || "").toString(),
        d: fechaAInt(r[5]), h: fechaAInt(r[6]),
      }));
      const cubiertoTitular = (titular: string, servicio: string, fi: number) =>
        cobList.some((c) => c.titular === titular && c.servicio === servicio && !isNaN(c.d) && !isNaN(c.h) && fi >= c.d && fi <= c.h);

      const events: any[] = [];
      const base = new Date(startDate); base.setHours(0, 0, 0, 0);
      for (let i = 0; i < dias; i++) {
        const d = new Date(base); d.setDate(d.getDate() + i);
        const dow = d.getDay();
        const fi = ymdInt(d);
        const fstr = fmtDMY(d);

        // Licencias (día completo)
        Object.keys(licByEmp).forEach((emp) => {
          (licByEmp[emp] || []).forEach((l) => {
            if (!isNaN(l.d) && !isNaN(l.h) && fi >= l.d && fi <= l.h)
              events.push({ id: l.id, empleado: emp, fecha: fstr, tipo: "licencia", titulo: l.tipo, estado: l.estado, allDay: true });
          });
        });

        // Servicios regulares del titular (salvo licencia, pausado, antes del alta o cubierto)
        Object.keys(HORARIOS).forEach((emp) => {
          if (enLicencia(emp, fi)) return;
          const servHor = HORARIOS[emp];
          Object.keys(servHor).forEach((serv) => {
            const rango = servHor[serv][dow];
            if (!rango) return;
            if (servicioPausado(emp, serv)) return;
            const desdeServ = servicioDesdeInt(emp, serv);
            if (!isNaN(desdeServ) && fi < desdeServ) return;
            if (cubiertoTitular(emp, serv, fi)) return; // ese día lo hace el suplente
            events.push({ empleado: emp, fecha: fstr, tipo: "servicio", titulo: serv, inicio: rango[0], fin: rango[1] });
          });
        });

        // Coberturas: el suplente hace el servicio del titular con el horario del titular
        cobList.forEach((c) => {
          if (isNaN(c.d) || isNaN(c.h) || fi < c.d || fi > c.h) return;
          const rango = (HORARIOS[c.titular] || {})[c.servicio] ? (HORARIOS[c.titular][c.servicio] as any)[dow] : null;
          if (!rango) return;
          events.push({ id: c.id, empleado: c.suplente, fecha: fstr, tipo: "cobertura",
            titulo: c.servicio + " · cubre a " + c.titular, titular: c.titular, inicio: rango[0], fin: rango[1] });
        });
      }

      const startI = ymdInt(base);
      const endI = ymdInt(new Date(base.getFullYear(), base.getMonth(), base.getDate() + dias - 1));
      const enRango = (f: string) => { const fi = fechaAInt(f); return !isNaN(fi) && fi >= startI && fi <= endI; };

      // Finales + suplencias fuera de TRAPO
      finales.forEach((r) => {
        const fstr = (r.fecha || "").toString();
        if (!enRango(fstr)) return;
        const emps = (r.empleados || "").toString().split("|").map((s: string) => s.trim()).filter(Boolean);
        const tipo = (r.tipo || "Final de obra").toString();
        const kind = tipo === "Limpieza especial" ? "limpieza"
          : tipo.indexOf("Suplencia") === 0 ? "suplencia" : "final";
        const serv = (r.servicio || "").toString();
        const titulo = kind === "limpieza" ? ("Limpieza especial" + (serv ? " · " + serv : ""))
          : kind === "suplencia" ? "Suplencia fuera de TRAPO" : "Final de obra";
        emps.forEach((emp: string) => events.push({
          id: (r.app_id || "").toString(), empleado: emp, fecha: fstr, tipo: kind, titulo,
          inicio: (r.inicio || "").toString(), fin: (r.fin || "").toString(), dir: (r.direccion || "").toString(),
          servicio: serv, materiales: (r.materiales || "").toString(), nota: (r.nota || "").toString(),
        }));
      });

      // Deptos (fila agregada "🏢 Deptos")
      sols.forEach((r) => {
        if ((r[3] || "").toString() !== "Pendiente") return;
        const fstr = (r[4] || "").toString();
        if (!enRango(fstr)) return;
        events.push({ id: (r[0] || "").toString(), empleado: "🏢 Deptos", fecha: fstr, tipo: "depto",
          titulo: "Depto " + (r[2] || "") + " · " + (r[1] || ""), edificio: (r[1] || "").toString(),
          inicio: (r[5] || "").toString(), fin: (r[6] || "").toString() });
      });

      // Faltas
      auslist.forEach((r) => {
        const fstr = (r.fecha || "").toString();
        if (!enRango(fstr)) return;
        if ((r.clasificacion || "") === CLASIF_ANULADA) return;
        events.push({ id: (r.app_id || "").toString(), empleado: (r.empleado || "").toString(), fecha: fstr, tipo: "falta",
          titulo: (r.servicio || "") + (r.clasificacion ? " · " + r.clasificacion : ""), allDay: true });
      });

      return jsonOut({ status: "ok", desde: p.desde, dias, events });
    }

    // ---- HORARIOS: listar servicios con su horario actual (admin, para editar) ----
    if (p.action === "adminHorariosList") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      let edited = new Set<string>();
      try {
        const ov = await supaSelect("horarios_override", "select=empleado,servicio");
        edited = new Set(ov.map((o: any) => (o.empleado || "") + "||" + (o.servicio || "")));
      } catch (_) { /* tabla aún no creada */ }
      const out: any[] = [];
      Object.keys(HORARIOS_BASE).forEach((emp) =>
        Object.keys(HORARIOS_BASE[emp]).forEach((serv) => {
          out.push({ empleado: emp, servicio: serv, dias: (HORARIOS[emp] || {})[serv] || {}, editado: edited.has(emp + "||" + serv) });
        }));
      out.sort((a, b) => a.empleado.localeCompare(b.empleado) || a.servicio.localeCompare(b.servicio));
      return jsonOut({ status: "ok", records: out });
    }

    // ---- HORARIOS: guardar el horario editado de un servicio (admin) ----
    if (p.action === "adminSetHorario" && p.empleado && p.servicio) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!(HORARIOS_BASE[p.empleado] || {})[p.servicio]) return jsonOut({ status: "error", message: "Servicio inválido" });
      let dias: any = {};
      try { dias = JSON.parse(p.dias || "{}"); } catch { return jsonOut({ status: "error", message: "Horario inválido" }); }
      const reHora = /^([01]\d|2[0-3]):[0-5]\d$/;
      const limpio: Record<string, string[]> = {};
      for (const k of Object.keys(dias)) {
        const dow = Number(k);
        if (!(dow >= 0 && dow <= 6)) continue;
        const par = dias[k];
        if (!Array.isArray(par) || par.length !== 2) continue;
        const ini = (par[0] || "").toString(), fin = (par[1] || "").toString();
        if (!reHora.test(ini) || !reHora.test(fin)) return jsonOut({ status: "error", message: `Horario inválido en ${DIAS_NOMBRE[dow] || k}` });
        if (ini >= fin) return jsonOut({ status: "error", message: `El fin debe ser mayor al inicio (${DIAS_NOMBRE[dow] || k})` });
        limpio[String(dow)] = [ini, fin];
      }
      if (!Object.keys(limpio).length) return jsonOut({ status: "error", message: "Poné al menos un día con horario" });
      const clave = p.empleado + "||" + p.servicio;
      const payload = { clave, empleado: p.empleado, servicio: p.servicio, dias: JSON.stringify(limpio), actualizado: fechaHoraHoy() };
      const existe = await supaSelect("horarios_override", `clave=eq.${eq(clave)}&select=id&limit=1`);
      if (existe.length) await supaUpdate("horarios_override", `clave=eq.${eq(clave)}`, { dias: payload.dias, actualizado: payload.actualizado });
      else await supaInsert("horarios_override", payload);
      horariosLoadedAt = 0; // forzar refresco en el próximo request
      return jsonOut({ status: "ok" });
    }

    // ---- HORARIOS: overrides para que el FRONT actualice SERVICIOS (cualquier usuario) ----
    if (p.action === "horariosOverrides") {
      const ok = (await checkAdmin(p.admin, p.hash))
        || (p.empleado && await checkAuth(p.empleado, p.hash))
        || (p.usuario && await checkSupervisor(p.usuario, p.hash));
      if (!ok) return jsonOut({ status: "error", message: "No autorizado" });
      let records: any[] = [];
      try {
        records = (await supaSelect("horarios_override", "select=empleado,servicio,dias")).map((r: any) => {
          let dias: any = {}; try { dias = JSON.parse(r.dias || "{}"); } catch { dias = {}; }
          return { empleado: (r.empleado || "").toString(), servicio: (r.servicio || "").toString(), dias };
        });
      } catch (_) { records = []; }
      return jsonOut({ status: "ok", records });
    }

    // ---- ADMIN: editar final ----
    if (p.action === "adminEditarFinalObra" && p.id && p.fecha && p.direccion && p.empleados) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const inicio = (p.inicio || "").toString().trim();
      const fin = (p.fin || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(inicio) || !reHora.test(fin)) return jsonOut({ status: "error", message: "Horario inválido (usá HH:MM)" });
      const direccion = (p.direccion || "").toString().trim();
      if (!direccion) return jsonOut({ status: "error", message: "Falta la dirección" });
      const empleados = (p.empleados || "").toString().split("|").map((s) => s.trim()).filter(Boolean);
      if (!empleados.length) return jsonOut({ status: "error", message: "Elegí al menos un empleado" });
      for (const e of empleados) if (!esEmpleado(e)) return jsonOut({ status: "error", message: "Empleado inválido: " + e });
      const tipo = (p.tipo || "Final de obra").toString();
      if (EVENTO_TIPOS.indexOf(tipo) === -1) return jsonOut({ status: "error", message: "Tipo de evento inválido" });
      const porServicio = EVENTO_POR_SERVICIO.indexOf(tipo) !== -1;
      const servicio = (p.servicio || "").toString().trim();
      const materiales = (p.materiales || "").toString().trim();
      if (porServicio && !servicio) return jsonOut({ status: "error", message: "Elegí el servicio" });
      const ventana: [string, string] | undefined = porServicio ? [inicio, fin] : undefined;
      let resoluciones: any[] = [];
      if (p.resoluciones) { try { resoluciones = JSON.parse(p.resoluciones) || []; } catch { return jsonOut({ status: "error", message: "Resoluciones inválidas" }); } }
      const existe = await supaSelect("finales_obra", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "No encontrado" });
      if (porServicio && !p.resoluciones) {
        const conflictos = conflictosRegulares(empleados, p.fecha, ventana);
        if (conflictos.length) {
          const avisos = await avisosEventosSolapados(empleados, p.fecha, inicio, fin, p.id);
          return jsonOut({ status: "conflictos", conflictos, avisos });
        }
      }
      const rc = await aplicarResolucionesFinal(p.id, p.fecha, empleados, resoluciones, ventana);
      if (rc.error) return jsonOut({ status: "error", message: rc.error });
      await supaUpdate("finales_obra", `app_id=eq.${eq(p.id)}`, {
        fecha: p.fecha, inicio, fin, direccion, empleados: empleados.join(" | "), nota: (p.nota || "").toString().trim(), tipo,
        servicio: porServicio ? servicio : "", materiales: porServicio ? materiales : "",
      });
      return jsonOut({ status: "ok", id: p.id });
    }

    // ---- ADMIN: eliminar final ----
    if (p.action === "adminEliminarFinalObra" && p.id) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const existe = await supaSelect("finales_obra", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "No encontrado" });
      await supaDelete("finales_obra", `app_id=eq.${eq(p.id)}`);
      await borrarCoberturasDeFinal(p.id);
      return jsonOut({ status: "ok" });
    }

    // ---- EMPLEADO: mis finales ----
    if (p.action === "misFinalesObra" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const hoyInt = fechaAInt(p.fecha || fechaHoy());
      const records: any[] = [];
      (await supaSelect("finales_obra", "select=app_id,fecha,inicio,fin,direccion,empleados,nota,tipo,servicio,materiales")).forEach((r) => {
        const empleados = (r.empleados || "").toString().split("|").map((s: string) => s.trim()).filter(Boolean);
        if (empleados.indexOf(p.empleado) === -1) return;
        const fInt = fechaAInt(r.fecha);
        if (!isNaN(fInt) && !isNaN(hoyInt) && fInt < hoyInt) return;
        records.push({ id: r.app_id, fecha: r.fecha, inicio: r.inicio, fin: r.fin, direccion: r.direccion, nota: r.nota, tipo: (r.tipo || "Final de obra").toString(), servicio: (r.servicio || "").toString(), materiales: (r.materiales || "").toString(), companeros: empleados.filter((e: string) => e !== p.empleado) });
      });
      records.sort((a, b) => fechaAInt(a.fecha) - fechaAInt(b.fecha));
      return jsonOut({ status: "ok", records });
    }

    // ---- DEPTOS: estado para cliente/admin/supervisor/empleado-depto ----
    if (p.action === "deptosClienteEstado") {
      const esAdm = await checkAdmin(p.admin, p.hash);
      const esSup = !esAdm && await checkSupervisor(p.usuario, p.hash);
      const esEmpDepto = !esAdm && !esSup && (await checkAuth(p.empleado, p.hash)) && esDeptoPersona(p.empleado);
      const esCli = !esAdm && !esSup && !esEmpDepto && await checkCliente(p.admin, p.hash);
      if (!esAdm && !esSup && !esEmpDepto && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
      const visibles = (esAdm || esSup || esEmpDepto) ? CLIENTE_EDIFICIOS : edificiosDeCliente(p.admin);
      const nombresVisibles: Record<string, boolean> = {};
      visibles.forEach((e) => { nombresVisibles[e.nombre] = true; });
      const pend: Record<string, any[]> = {};
      const hechas: any[] = [];
      (await solicitudesVals_()).forEach((r, i) => {
        const sol = {
          id: r[0], edificio: r[1], depto: r[2], estado: r[3], fecha: r[4], desde: r[5], hasta: r[6],
          tareas: (r[7] || "").toString().split("|").map((s) => s.trim()).filter(Boolean),
          nota: r[8], creado: r[9], hechoPor: r[10], fechaHecho: r[11], supervisadoPor: r[12], fechaSupervisado: r[13], fila: i,
        };
        if (!nombresVisibles[sol.edificio]) return;
        if (sol.estado === "Pendiente") { const k = sol.edificio + "||" + sol.depto; (pend[k] = pend[k] || []).push(sol); }
        else if (sol.estado === "Hecho" || sol.estado === "Supervisado") hechas.push(sol);
      });
      hechas.sort((a, b) => b.fila - a.fila);
      const edificios = visibles.map((e) => ({
        nombre: e.nombre, cliente: e.cliente, codigo: e.codigo || "",
        deptos: e.deptos.map((d) => {
          const lista = (pend[e.nombre + "||" + d] || []).slice().sort((a, b) =>
            (fechaAInt(a.fecha) - fechaAInt(b.fecha)) || ((a.desde || "").toString().localeCompare((b.desde || "").toString())));
          return { depto: d, pendientes: lista };
        }),
      }));
      return jsonOut({ status: "ok", edificios, items: CHECKLIST_DEPTO, hechas, esCliente: esCli });
    }

    // ---- DEPTOS: solicitar limpieza ----
    if (p.action === "solicitarLimpieza" && p.edificio && p.depto && p.fecha && p.tareas) {
      const esAdm = await checkAdmin(p.admin, p.hash);
      const esCli = !esAdm && await checkCliente(p.admin, p.hash);
      if (!esAdm && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      if (esCli && !edificiosDeCliente(p.admin).some((e) => e.nombre === p.edificio)) return jsonOut({ status: "error", message: "No autorizado" });
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      // Corte: solo se agenda hasta las 19:00 del día anterior. Antes de las 19 → mínimo
      // mañana; a partir de las 19 → mínimo pasado mañana.
      {
        const n = nowParts();
        const base = new Date(Number(n.y), Number(n.mo) - 1, Number(n.d));
        base.setDate(base.getDate() + (Number(n.h) < 19 ? 1 : 2));
        const minInt = base.getFullYear() * 10000 + (base.getMonth() + 1) * 100 + base.getDate();
        if (fechaAInt(p.fecha) < minInt) {
          return jsonOut({ status: "error",
            message: `Solo se puede agendar hasta las 19:00 del día anterior. La fecha más cercana disponible es el ${fmtDMY(base)}.` });
        }
      }
      const desde = (p.desde || "").toString().trim();
      const hasta = (p.hasta || "").toString().trim();
      const reHora = /^\d{1,2}:\d{2}$/;
      if (!reHora.test(desde)) return jsonOut({ status: "error", message: "Poné el horario (desde) en HH:MM" });
      if (hasta && !reHora.test(hasta)) return jsonOut({ status: "error", message: "Horario (hasta) inválido" });
      const tareas = (p.tareas || "").toString().split("|").map((s) => s.trim()).filter((s) => s && esTareaValida(s));
      if (!tareas.length) return jsonOut({ status: "error", message: "Elegí al menos una tarea" });
      const yaHay = await supaSelect("solicitudes_deptos",
        `edificio=eq.${eq(p.edificio)}&depto=eq.${eq(p.depto)}&estado=eq.Pendiente&fecha=eq.${eq(p.fecha)}&select=id&limit=1`);
      if (yaHay.length) return jsonOut({ status: "error", message: "Ese depto ya tiene una limpieza agendada para ese día" });
      const id = uuid8();
      await supaInsert("solicitudes_deptos", {
        app_id: id, edificio: p.edificio, depto: p.depto, estado: "Pendiente", fecha: p.fecha,
        desde, hasta, tareas: tareas.join(" | "), nota: (p.nota || "").toString().trim(), creado: fechaHoraHoy(),
        hecho_por: "", fecha_hecho: "", supervisado_por: "", fecha_supervisado: "",
      });
      // ¿Toca el cubre edredón? (>= 15 días desde el último reset de ESTE depto).
      let cubreEdredon: any = null;
      const lastCubre = await ultimoCubreEdredon(p.edificio, p.depto);
      const dCubre = fechaADate(lastCubre), fCubre = fechaADate(p.fecha);
      if (dCubre && fCubre) {
        const diff = Math.round((fCubre.getTime() - dCubre.getTime()) / 86400000);
        if (diff >= CUBRE_EDREDON_DIAS) {
          await supaInsert("cubre_edredon_reset", { edificio: p.edificio, depto: p.depto, fecha: p.fecha, creado: fechaHoraHoy(), sol_id: id });
          cubreEdredon = { alerta: true, dias: diff, desde: lastCubre };
        }
      }
      return jsonOut({ status: "ok", id, cubreEdredon });
    }

    // ---- DEPTOS: cancelar solicitud ----
    if (p.action === "cancelarLimpieza" && p.id) {
      const esAdm = await checkAdmin(p.admin, p.hash);
      const esCli = !esAdm && await checkCliente(p.admin, p.hash);
      if (!esAdm && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
      const rows = await supaSelect("solicitudes_deptos", `app_id=eq.${eq(p.id)}&estado=eq.Pendiente&select=edificio&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada o ya resuelta" });
      if (esCli) {
        const edif = (rows[0].edificio || "").toString();
        if (!edificiosDeCliente(p.admin).some((e) => e.nombre === edif)) return jsonOut({ status: "error", message: "No autorizado" });
      }
      await supaDelete("solicitudes_deptos", `app_id=eq.${eq(p.id)}`);
      // Si esta agenda había disparado el reset del cubre edredón, lo revierto (así
      // el conteo no avanza por una limpieza que al final no se hizo).
      await supaDelete("cubre_edredon_reset", `sol_id=eq.${eq(p.id)}`);
      return jsonOut({ status: "ok" });
    }

    // ---- DEPTOS: marcar hecha ----
    // Punto 2 (separar roles): el SUPERVISOR (Alejandro) NO puede marcar "Hecho"
    // (su rol es solo certificar). Lo marcan el empleado de deptos NO-supervisor
    // (Mili Jelvez) o el admin — así quien certifica valida trabajo que marcó OTRO.
    // Punto 3 (traba por fecha): el worker no puede marcar hecha una limpieza
    // agendada para una fecha FUTURA; solo el admin puede adelantarla.
    if (p.action === "marcarLimpiezaHecha" && p.id) {
      const esAdm = await checkAdmin(p.admin, p.hash);
      const esWorker = !esAdm &&
        (await checkAuth(p.empleado, p.hash)) && esDeptoPersona(p.empleado) && !esSupervisor(p.empleado);
      if (!esAdm && !esWorker) return jsonOut({ status: "error", message: "No autorizado" });
      const quien = (esWorker ? p.empleado : p.admin || "").toString();
      const rows = await supaSelect("solicitudes_deptos", `app_id=eq.${eq(p.id)}&estado=eq.Pendiente&select=id,fecha&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada o ya resuelta" });
      const fAgendada = (rows[0].fecha || "").toString();
      if (esWorker && fechaAInt(fAgendada) > fechaAInt(fechaHoy())) {
        return jsonOut({ status: "error", message: `Esta limpieza está agendada para el ${fAgendada}: no se puede marcar como hecha antes de esa fecha. Si hay que adelantarla, la tiene que marcar el administrador.` });
      }
      await supaUpdate("solicitudes_deptos", `app_id=eq.${eq(p.id)}&estado=eq.Pendiente`, { estado: "Hecho", hecho_por: quien, fecha_hecho: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- DEPTOS: certificar supervisado (solo admin/supervisor; exige "Hecho") ----
    if (p.action === "supervisarLimpieza" && p.id) {
      const quien = (p.admin || p.usuario || "").toString();
      if (!(await checkAdmin(p.admin, p.hash)) && !(await checkSupervisor(p.usuario, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const rows = await supaSelect("solicitudes_deptos", `app_id=eq.${eq(p.id)}&estado=eq.Hecho&select=id&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada o no está en estado Hecho" });
      await supaUpdate("solicitudes_deptos", `app_id=eq.${eq(p.id)}&estado=eq.Hecho`, { estado: "Supervisado", supervisado_por: quien, fecha_supervisado: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- DEPTOS: admin deshace un estado (punto 1: echar atrás errores de otros) ----
    // Supervisado -> Hecho (limpia la certificación) ; Hecho -> Pendiente (vuelve a
    // agendada, limpia el "hecho por"). Solo admin.
    if (p.action === "revertirLimpieza" && p.id) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const rows = await supaSelect("solicitudes_deptos", `app_id=eq.${eq(p.id)}&select=estado&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "No encontrada" });
      const estado = (rows[0].estado || "").toString();
      if (estado === "Supervisado") {
        await supaUpdate("solicitudes_deptos", `app_id=eq.${eq(p.id)}`, { estado: "Hecho", supervisado_por: "", fecha_supervisado: "" });
        return jsonOut({ status: "ok", estado: "Hecho" });
      }
      if (estado === "Hecho") {
        await supaUpdate("solicitudes_deptos", `app_id=eq.${eq(p.id)}`, { estado: "Pendiente", hecho_por: "", fecha_hecho: "" });
        return jsonOut({ status: "ok", estado: "Pendiente" });
      }
      return jsonOut({ status: "error", message: "No hay nada para deshacer en esta limpieza." });
    }

    // ---- DEPTOS: corregir el edificio/depto de una limpieza (Milagros se confundió
    // de depto) sin perder su estado. Solo admin. El destino tiene que existir. ----
    if (p.action === "corregirDepto" && p.id && p.edificio && p.depto) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto destino inválido" });
      const rows = await supaSelect("solicitudes_deptos", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "Limpieza no encontrada" });
      await supaUpdate("solicitudes_deptos", `app_id=eq.${eq(p.id)}`, { edificio: p.edificio, depto: p.depto });
      return jsonOut({ status: "ok" });
    }

    // ---- DEPTOS: edificios fichables hoy por empleado de deptos ----
    // Se ficha por EDIFICIO (no por depto): si hay alguna limpieza agendada hoy en ese
    // edificio, aparece el edificio para fichar entrada/salida (libre, sin horario). Lo
    // que hace en cada depto se controla aparte (supervisión + marcar "Limpio" por depto).
    if (p.action === "misDeptosFichables" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash)) || !esDeptoPersona(p.empleado)) return jsonOut({ status: "ok", records: [] });
      const hoy = fechaAInt((p.fecha || "").toString());
      const codigoPorEdificio: Record<string, string> = {};
      CLIENTE_EDIFICIOS.forEach((e) => { codigoPorEdificio[e.nombre] = e.codigo || ""; });
      const out: any[] = [];
      const vistos: Record<string, boolean> = {};
      (await supaSelect("solicitudes_deptos", "estado=in.(Pendiente,Hecho)&select=edificio,fecha")).forEach((r) => {
        const edificio = (r.edificio || "").toString();
        if (!(edificio in codigoPorEdificio)) return;
        if (!isNaN(hoy) && fechaAInt((r.fecha || "").toString()) !== hoy) return;
        if (vistos[edificio]) return;
        vistos[edificio] = true;
        out.push({ nombre: edificio, dir: edificio, codigo: codigoPorEdificio[edificio] });
      });
      out.sort((a, b) => a.nombre.localeCompare(b.nombre));
      return jsonOut({ status: "ok", records: out });
    }

    // ---- INVENTARIO: estado ----
    if (p.action === "inventarioDeptos") {
      const esAdm = await checkAdmin(p.admin, p.hash);
      const esCli = !esAdm && await checkCliente(p.admin, p.hash);
      if (!esAdm && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
      const visibles = esAdm ? CLIENTE_EDIFICIOS : edificiosDeCliente(p.admin);
      const scope: Record<string, boolean> = {};
      visibles.forEach((e) => { scope[e.nombre] = true; });
      const data: Record<string, any> = {};
      const sinStockList: any[] = [];
      (await supaSelect("inventario_deptos", "select=edificio,depto,item,cantidad,sin_stock")).forEach((r) => {
        const ed = (r.edificio || "").toString();
        if (!scope[ed]) return;
        const depto = (r.depto || "").toString();
        const item = (r.item || "").toString();
        const key = ed + "||" + depto;
        (data[key] = data[key] || { cant: {}, sinStock: {}, control: null });
        data[key].cant[item] = Number(r.cantidad) || 0;
        const sin = (r.sin_stock || "").toString().trim();
        if (sin) { data[key].sinStock[item] = sin; sinStockList.push({ edificio: ed, depto, item, desde: sin }); }
      });
      (await supaSelect("control_inventario", "order=id&select=edificio,depto,fecha,hora,quien,detalle,faltantes")).forEach((r) => {
        const ed = (r.edificio || "").toString();
        if (!scope[ed]) return;
        const key = ed + "||" + (r.depto || "").toString();
        (data[key] = data[key] || { cant: {}, sinStock: {}, control: null });
        let detalle: any[] = [];
        try { detalle = JSON.parse(r.detalle || "[]") || []; } catch { /* noop */ }
        data[key].control = { fecha: r.fecha, hora: r.hora, quien: r.quien, detalle, faltantes: r.faltantes };
      });
      sinStockList.sort((a, b) => (a.item.localeCompare(b.item)) || (a.depto.localeCompare(b.depto)));
      return jsonOut({ status: "ok", items: INVENTARIO_ITEMS, itemsFijos: INVENTARIO_FIJOS, itemsConsumibles: INVENTARIO_CONSUMIBLES, data, sinStock: sinStockList });
    }

    // ---- INVENTARIO: marcar sin stock ----
    if (p.action === "marcarSinStock" && p.edificio && p.depto && p.item) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      if (!esConsumibleInv(p.item)) return jsonOut({ status: "error", message: "Ese ítem no es un consumible" });
      const sin = (p.sin === "true" || p.sin === "1");
      const marca = sin ? fechaHoy() : "";
      const filtro = `edificio=eq.${eq(p.edificio)}&depto=eq.${eq(p.depto)}&item=eq.${eq(p.item)}`;
      const existe = await supaSelect("inventario_deptos", filtro + "&select=id&limit=1");
      if (existe.length) await supaUpdate("inventario_deptos", filtro, { sin_stock: marca });
      else await supaInsert("inventario_deptos", { edificio: p.edificio, depto: p.depto, item: p.item, cantidad: "0", sin_stock: marca });
      return jsonOut({ status: "ok" });
    }

    // ---- INVENTARIO: guardar cantidades ----
    if (p.action === "guardarInventario" && p.edificio && p.depto && p.cantidades) {
      const esAdm = await checkAdmin(p.admin, p.hash);
      const esCli = !esAdm && await checkCliente(p.admin, p.hash);
      if (!esAdm && !esCli) return jsonOut({ status: "error", message: "No autorizado" });
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      if (esCli && !edificiosDeCliente(p.admin).some((e) => e.nombre === p.edificio)) return jsonOut({ status: "error", message: "No autorizado" });
      let cant: any;
      try { cant = JSON.parse(p.cantidades) || {}; } catch { return jsonOut({ status: "error", message: "Cantidades inválidas" }); }
      const tiene: Record<string, boolean> = {};
      (await supaSelect("inventario_deptos", `edificio=eq.${eq(p.edificio)}&depto=eq.${eq(p.depto)}&select=item`)).forEach((r) => { tiene[(r.item || "").toString()] = true; });
      const nuevas: any[] = [];
      for (const item of INVENTARIO_ITEMS) {
        if (!(item in cant)) continue;
        let n = parseInt(cant[item], 10);
        if (isNaN(n) || n < 0) n = 0;
        if (n > 9999) n = 9999;
        if (tiene[item]) await supaUpdate("inventario_deptos", `edificio=eq.${eq(p.edificio)}&depto=eq.${eq(p.depto)}&item=eq.${eq(item)}`, { cantidad: String(n) });
        else nuevas.push({ edificio: p.edificio, depto: p.depto, item, cantidad: String(n), sin_stock: "" });
      }
      if (nuevas.length) await supaInsert("inventario_deptos", nuevas);
      return jsonOut({ status: "ok" });
    }

    // ---- INVENTARIO: control al limpiar ----
    if (p.action === "controlarInventario" && p.edificio && p.depto && p.encontradas) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!edificioConDepto(p.edificio, p.depto)) return jsonOut({ status: "error", message: "Edificio o depto inválido" });
      let enc: any;
      try { enc = JSON.parse(p.encontradas) || {}; } catch { return jsonOut({ status: "error", message: "Datos inválidos" }); }
      const decl: Record<string, number> = {};
      (await supaSelect("inventario_deptos", `edificio=eq.${eq(p.edificio)}&depto=eq.${eq(p.depto)}&select=item,cantidad`)).forEach((r) => { decl[(r.item || "").toString()] = Number(r.cantidad) || 0; });
      const detalle: any[] = [], faltantes: string[] = [];
      INVENTARIO_FIJOS.forEach((item) => {
        const d = decl[item] || 0;
        let e = parseInt(enc[item], 10);
        if (isNaN(e) || e < 0) e = 0;
        detalle.push({ i: item, d, e });
        if (e < d) faltantes.push(`${item} (${e}/${d})`);
      });
      await supaInsert("control_inventario", {
        app_id: uuid8(), edificio: p.edificio, depto: p.depto, fecha: fechaHoy(), hora: horaHoyMin(),
        quien: (p.admin || "").toString(), detalle: JSON.stringify(detalle), faltantes: faltantes.join("; "),
      });
      return jsonOut({ status: "ok", faltantes });
    }

    // ---- AUSENCIAS: mis faltas ----
    if (p.action === "misAusencias" && p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      await detectarAusencias(p.empleado);
      // Las de feriado "a decidir" NO se le muestran al empleado hasta que el admin
      // resuelva (no es su falta todavía; si el admin rechaza pasa a injustificada y ahí sí).
      const records = (await supaSelect("ausencias", `empleado=eq.${eq(p.empleado)}&order=id&select=app_id,fecha,servicio,motivo,clasificacion`))
        .filter((r) => (r.clasificacion || "") !== CLASIF_FERIADO_DECIDIR && (r.clasificacion || "") !== CLASIF_ANULADA)
        .map((r) => ({ id: r.app_id, fecha: r.fecha, servicio: r.servicio, motivo: r.motivo, clasificacion: r.clasificacion }))
        .reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- AUSENCIAS: cargar motivo ----
    if (p.action === "motivoAusencia" && p.empleado && p.id) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const existe = await supaSelect("ausencias", `app_id=eq.${eq(p.id)}&empleado=eq.${eq(p.empleado)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Falta no encontrada" });
      await supaUpdate("ausencias", `app_id=eq.${eq(p.id)}&empleado=eq.${eq(p.empleado)}`, { motivo: (p.motivo || "").toString() });
      return jsonOut({ status: "ok" });
    }

    // ---- AUSENCIAS: admin ver todas ----
    if (p.action === "adminAusencias") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      await Promise.all(EMPLEADOS.map((e) => detectarAusencias(e)));
      const records = (await supaSelect("ausencias", "order=id&select=app_id,empleado,fecha,servicio,motivo,clasificacion"))
        .filter((r) => (r.clasificacion || "") !== CLASIF_ANULADA)
        .map((r) => ({ id: r.app_id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, motivo: r.motivo, clasificacion: r.clasificacion }))
        .reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- AUSENCIAS: clasificar ----
    if (p.action === "clasificarAusencia" && p.id && p.clasificacion) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (["Justificada", "Injustificada", "Sin clasificar"].indexOf(p.clasificacion) === -1) return jsonOut({ status: "error", message: "Clasificación inválida" });
      const existe = await supaSelect("ausencias", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Falta no encontrada" });
      await supaUpdate("ausencias", `app_id=eq.${eq(p.id)}`, { clasificacion: p.clasificacion, clasificada: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- AUSENCIAS: anular ----
    if (p.action === "anularAusencia" && p.id) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      const existe = await supaSelect("ausencias", `app_id=eq.${eq(p.id)}&select=id&limit=1`);
      if (!existe.length) return jsonOut({ status: "error", message: "Falta no encontrada" });
      // Tombstone: marcar "Anulada" (no borrar), si no detectarAusencias la recrea.
      await supaUpdate("ausencias", `app_id=eq.${eq(p.id)}`, { clasificacion: CLASIF_ANULADA, clasificada: fechaHoraHoy() });
      return jsonOut({ status: "ok" });
    }

    // ---- AUSENCIAS: cargar una a mano (admin), ya clasificada ----
    if (p.action === "crearAusenciaManual" && p.empleado && p.fecha && p.clasificacion) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (EMPLEADOS.indexOf(p.empleado) === -1) return jsonOut({ status: "error", message: "Empleado inválido" });
      if (["Justificada", "Injustificada"].indexOf(p.clasificacion) === -1) return jsonOut({ status: "error", message: "Elegí justificada o injustificada" });
      if (isNaN(fechaAInt(p.fecha))) return jsonOut({ status: "error", message: "Fecha inválida" });
      const servicio = (p.servicio || "").toString().trim();
      const motivo = (p.motivo || "").toString().trim();
      const dup = await supaSelect("ausencias",
        `empleado=eq.${eq(p.empleado)}&fecha=eq.${eq(p.fecha)}&servicio=eq.${eq(servicio)}&select=id&limit=1`);
      if (dup.length) return jsonOut({ status: "error", message: "Ya hay una falta cargada para ese empleado, día y servicio" });
      const now = fechaHoraHoy();
      await supaInsert("ausencias", {
        app_id: uuid8(), empleado: p.empleado, fecha: p.fecha, servicio, motivo,
        clasificacion: p.clasificacion, detectada: now + " (manual)", clasificada: now,
      });
      return jsonOut({ status: "ok" });
    }

    // ---- TIEMPO EXTRA: admin listar ----
    if (p.action === "adminTiempoExtra") {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (!memGet("te:backfill")) {
        await Promise.all(EMPLEADOS.map((e) => detectarTiempoExtra(e)));
        memPut("te:backfill", "1", 300);
      }
      const desdeTE = fechaAInt(TIEMPO_EXTRA_DESDE);
      const data = await supaSelect("tiempo_extra", "order=id&select=app_id,empleado,fecha,servicio,entrada,salida,minutos,minutos_aprobados,estado");
      const records = data
        .filter((r) => { const fi = fechaAInt((r.fecha || "").toString()); return isNaN(desdeTE) || (!isNaN(fi) && fi >= desdeTE); })
        .map((r) => ({ id: r.app_id, empleado: r.empleado, fecha: r.fecha, servicio: r.servicio, entrada: r.entrada, salida: r.salida,
          minutos: Number(r.minutos) || 0,
          minutosAprobados: (r.minutos_aprobados != null && r.minutos_aprobados !== "") ? Number(r.minutos_aprobados) : null,
          estado: r.estado })).reverse();
      return jsonOut({ status: "ok", records });
    }

    // ---- TIEMPO EXTRA: resolver (aprobar TODO o una PARTE del tiempo) ----
    if (p.action === "resolverTiempoExtra" && p.id && p.estado) {
      if (!(await checkAdmin(p.admin, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (["Aprobada", "Anulada", "Pendiente"].indexOf(p.estado) === -1) return jsonOut({ status: "error", message: "Estado inválido" });
      const rows = await supaSelect("tiempo_extra", `app_id=eq.${eq(p.id)}&select=id,minutos&limit=1`);
      if (!rows.length) return jsonOut({ status: "error", message: "Registro no encontrado" });
      const patch: Record<string, string> = { estado: p.estado, resuelto: fechaHoraHoy() };
      if (p.estado === "Aprobada") {
        // minutosAprobados: cuánto del tiempo detectado se aprueba (default = todo).
        const det = Number(rows[0].minutos) || 0;
        let aprob = (p.minutosAprobados != null && p.minutosAprobados !== "") ? parseInt(p.minutosAprobados, 10) : det;
        if (isNaN(aprob) || aprob < 0) aprob = det;
        if (aprob > det) aprob = det;              // no se puede aprobar más de lo detectado
        patch.minutos_aprobados = String(aprob);
      } else {
        patch.minutos_aprobados = "";              // al anular/pendientizar, se limpia
      }
      await supaUpdate("tiempo_extra", `app_id=eq.${eq(p.id)}`, patch);
      invalidarReportes();
      return jsonOut({ status: "ok" });
    }

    // ---- REGISTRAR ENTRADA/SALIDA (catch-all con empleado, sin action) ----
    if (p.empleado) {
      if (!(await checkAuth(p.empleado, p.hash))) return jsonOut({ status: "error", message: "No autorizado" });
      if (p.tipo !== "Entrada" && p.tipo !== "Salida") return jsonOut({ status: "error", message: "Tipo de registro inválido" });

      const empleado = p.empleado;
      const servicio = p.servicio || "";
      const direccion = p.direccion || "";
      const tipo = p.tipo;
      const fecha = p.fecha || "";
      const hora = normalizarHora24(p.hora || "");
      const lat = p.lat || "", lon = p.lon || "", precision = p.precision || "";
      const estado = p.estado || "", motivo = p.motivo || "";
      const linkGPS = (lat && lon) ? `https://www.google.com/maps?q=${lat},${lon}` : "No disponible";

      const ultima = await ultimaFichadaServicio(empleado, servicio);
      const ultimoTipo = ultima ? ultima.tipo : null;

      const desdeServ = servicioDesdeInt(empleado, servicio);
      if (!isNaN(desdeServ) && fechaAInt(fecha) < desdeServ) {
        return jsonOut({ status: "error", message: `El servicio "${servicio}" arranca el ${SERVICIOS_DESDE[empleado + "|" + servicio]}.` });
      }
      if (servicioPausado(empleado, servicio)) {
        return jsonOut({ status: "error", message: `El servicio "${servicio}" está en pausa.` });
      }
      if (tipo === "Entrada" && ultimoTipo === "Entrada") {
        return jsonOut({ status: "error", message: `Ya marcaste una entrada en "${servicio}" sin salida. Marcá la salida primero.` });
      }
      if (tipo === "Salida" && ultimoTipo !== "Entrada") {
        return jsonOut({ status: "error", message: `No hay una entrada abierta en "${servicio}". Marcá la entrada primero.` });
      }
      if (tipo === "Entrada" && SERVICIOS_LIBRES.indexOf(servicio) === -1 && await yaHayEntradaHoy(empleado, servicio, fecha)) {
        return jsonOut({ status: "error", message: `Ya fichaste "${servicio}" hoy. Solo se puede una vez por día.` });
      }
      const entradaMin = (tipo === "Salida" && ultima && ultima.tipo === "Entrada") ? horaAMin(ultima.hora) : null;
      const empHor = await empleadoHorarioEfectivo(empleado, servicio, fecha);
      const vHor = validarHorarioFichada(empHor, servicio, fecha);
      if (!vHor.ok) return jsonOut({ status: "error", message: vHor.message });
      if (/^(Tarde|Salida anticipada|Salida tardía)/.test(estado) && !motivo.trim()) {
        return jsonOut({ status: "error", message: "Falta el motivo (fichada fuera del horario pactado)." });
      }

      await supaInsert("fichadas", {
        empleado, fecha, servicio, direccion, tipo, hora,
        latitud: (lat || "No disponible"), longitud: (lon || "No disponible"),
        link_gps: (lat && lon) ? linkGPS : "No disponible",
        precision_m: (precision || "No disponible"), estado, motivo_tardanza: motivo,
      });

      // El tiempo extra ya NO se calcula por fichada: es diario (horas reales del día
      // − cuota) y lo detecta detectarTiempoExtra como "Pendiente" para aprobar.
      invalidarReportes();
      return jsonOut({ status: "ok", extra: 0 });
    }

    return jsonOut({ status: "ok", message: "Mozo nuevo (Supabase) activo ✅" });
  } catch (err) {
    return jsonOut({ status: "error", message: String(err) });
  }
});

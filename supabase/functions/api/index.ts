// ============================================================================
// TRAPO — "Mozo nuevo" (backend) en Supabase Edge Functions (Deno).
// Reemplaza a Google Apps Script: mismo comportamiento y MISMA seguridad
// (valida contraseñas con el mismo sistema HMAC + pepper, server-side), pero
// sin el límite/cuelgues de Google. Habla con la base (Supabase) por REST.
//
// Secretos (Supabase los inyecta solos salvo AUTH_PEPPER):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  -> automáticos en Edge Functions
//   AUTH_PEPPER                              -> lo carga Andi (mismo valor que
//                                               estaba en Apps Script Script Properties)
//
// Migración B1→B2 (2026-12-04): porteo incremental. Etapa 1 = login.
// ============================================================================

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SERVICE_KEY") ?? "";
const PEPPER       = Deno.env.get("AUTH_PEPPER") ?? "";

const TZ = "America/Argentina/Buenos_Aires";

// ---- Config (espejo del backend viejo; los nombres no son secretos) ----
const EMPLEADOS = [
  "Maria Decimas", "Celeste Freire", "Rocio Medina", "Brisa Medina",
  "Sabrina Scarampo", "Rebeca Ayala", "Alejandro Jelvez", "Milagros Acuña",
  "Milagros Jelvez",
];
const ADMINS = ["Andrés Blaiotta", "Martín Fiorentino"];
const SUPERVISORES = ["Alejandro Jelvez"];
const CLIENTES = ["Milagros Salim"];
const DEPTOS_PERSONAS = ["Alejandro Jelvez", "Milagros Jelvez"];
const PASSWORD_MAX_AGE_DAYS = 90;

const esEmpleado    = (u: string) => EMPLEADOS.indexOf(u) !== -1;
const esAdminNombre = (u: string) => ADMINS.indexOf(u) !== -1;
const esSupervisor  = (u: string) => SUPERVISORES.indexOf(u) !== -1;
const esCliente     = (u: string) => CLIENTES.indexOf(u) !== -1;
const esDeptoPersona = (u: string) => DEPTOS_PERSONAS.indexOf(u) !== -1;

// ---- Respuesta JSON con CORS (la app la llama desde otro dominio) ----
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

// ---- Fecha/hora en zona AR ----
function fmt(d: Date, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("es-AR", { timeZone: TZ, ...opts }).format(d);
}
function hoyDMY(): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return `${g("day")}/${g("month")}/${g("year")}`;
}

// ---- Seguridad: credencial = base64(HMAC-SHA256(pepper, clientHash)) ----
// IDÉNTICO a Apps Script (Utilities.computeHmacSha256Signature(clientHash, pepper)).
async function credencial(clientHash: string): Promise<string | null> {
  if (!PEPPER) return null;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(PEPPER),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(clientHash));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
// Comparación en tiempo constante.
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
  const dias = (Date.now() - fecha.getTime()) / 86400000;
  return dias > PASSWORD_MAX_AGE_DAYS;
}

// ---- Capa de datos: REST a Supabase (como el supaFetch_ viejo pero async) ----
async function supaFetch(pathAndQuery: string, opt: {
  method?: string; payload?: unknown; headers?: Record<string, string>;
} = {}): Promise<{ code: number; body: string }> {
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method: opt.method ?? "GET",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(opt.headers ?? {}),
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
const eq = (v: unknown) => encodeURIComponent((v ?? "").toString());

// ---- Auth (lee la tabla usuarios de la base) ----
function normalizarNombre(s: string): string {
  return (s ?? "").toString().trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
}
function resolverUsuario(typed: string): string | null {
  const n = normalizarNombre(typed);
  if (!n) return null;
  const todos = [...EMPLEADOS, ...ADMINS, ...SUPERVISORES, ...CLIENTES];
  for (const t of todos) if (normalizarNombre(t) === n) return t;
  return null;
}
async function verificarUsuario(usuario: string, clientHash: string): Promise<{ ok: boolean; mustChange?: boolean }> {
  if (!usuario || !clientHash) return { ok: false };
  const rows = await supaSelect("usuarios",
    `usuario=eq.${eq(usuario)}&select=credencial,fecha_cambio,cambio_obligatorio&limit=1`);
  const entry = rows[0];
  if (entry && entry.credencial) {
    const cred = await credencial(clientHash);
    if (cred && tiempoConstanteIgual(cred, entry.credencial)) {
      const obligatorio = entry.cambio_obligatorio === true ||
        (entry.cambio_obligatorio ?? "").toString().toLowerCase() === "true";
      return { ok: true, mustChange: obligatorio || passwordVencida(entry.fecha_cambio) };
    }
  }
  return { ok: false };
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
    // ---- Ping / health ----
    if (!p.action) {
      return jsonOut({ status: "ok", message: "Mozo nuevo (Supabase) activo ✅" });
    }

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
          return jsonOut({
            status: "ok", role, usuario,
            supervisor: esSupervisor(usuario),
            mustChangePassword: !!res.mustChange,
          });
        }
      }
      return jsonOut({ status: "error", message: "Usuario o contraseña incorrectos" });
    }

    // TODO: resto de los endpoints (porteo incremental).
    return jsonOut({ status: "error", message: "Acción no disponible todavía (porteo en curso)" });
  } catch (err) {
    return jsonOut({ status: "error", message: String(err) });
  }
});

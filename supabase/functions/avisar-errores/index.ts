// Brami3D — Edge Function programada "avisar-errores"
// Cada mañana (cron de sql/040) mira los errores que la app ha registrado sola en
// `error_logs` desde el último aviso y manda UN resumen al owner. Sin errores, no
// manda nada. Antes solo se veían entrando a la base de datos.
//
// Auth: x-cron-secret (obligatorio). "Verify JWT" debe estar OFF.
// Secretos: RESEND_API_KEY, CRON_SECRET.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const OWNER_EMAIL = "brami3d@gmail.com";
const NOMBRE = "avisar-errores";
const MAX_FILAS = 1000;

const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
type Fila = { user_id: string; message: string; stack: string; url: string; ua: string; created_at: string };

// Función de la app donde saltó: "at cargarRegistroFiscal (https://…" → cargarRegistroFiscal
const parte = (stack: string) => (String(stack || "").match(/\bat (?:async )?([\w$.]+) \(/) || [])[1] || "sin identificar";
// Solo la pantalla (#pedidos): la URL completa puede llevar parámetros privados.
const pantalla = (url: string) => (String(url || "").match(/#([\w-]+)/) || [])[1] || "";
const hora = (iso: string) => new Date(iso).toLocaleString("es-ES", { timeZone: "Atlantic/Canary", dateStyle: "short", timeStyle: "short" });

Deno.serve(async (req) => {
  if (!CRON_SECRET || req.headers.get("x-cron-secret") !== CRON_SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });

  try {
    const ahora = new Date().toISOString();
    const leer = async (q: string) => {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${q}`, { headers: H });
      if (!r.ok) throw new Error(`lectura ${q.split("?")[0]} falló (HTTP ${r.status})`);
      return await r.json();
    };
    // Desde el último aviso correcto: si un día falla, el siguiente recupera lo pendiente.
    const lat = await leer(`cron_heartbeat?select=ultimo&nombre=eq.${NOMBRE}`);
    const desde = lat[0]?.ultimo || new Date(Date.now() - 864e5).toISOString();
    const filas: Fila[] = await leer(
      `error_logs?select=user_id,message,stack,url,ua,created_at&created_at=gt.${encodeURIComponent(desde)}` +
      `&created_at=lte.${encodeURIComponent(ahora)}&order=created_at.desc&limit=${MAX_FILAS}`);

    if (filas.length) {
      const quien = new Map<string, string>();
      for (const id of new Set(filas.map((f) => f.user_id))) {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${id}`, { headers: H });
        const u = r.ok ? await r.json() : {};
        const nombre = u.user_metadata?.name;
        quien.set(id, nombre ? `${nombre} (${u.email})` : u.email || id);
      }
      const grupos = new Map<string, { f: Fila; n: number }>();
      for (const f of filas) {
        const k = `${f.user_id}|${f.message}|${parte(f.stack)}`;
        const g = grupos.get(k);
        if (g) g.n++; else grupos.set(k, { f, n: 1 });
      }
      const n = filas.length;
      const texto =
        `La app ha registrado ${n === 1 ? "un error" : `${n} errores`} desde el último aviso.\n\n` +
        [...grupos.values()].map(({ f, n }) =>
          `• ${quien.get(f.user_id)}\n` +
          `  Veces: ${n} · Último: ${hora(f.created_at)}\n` +
          `  Parte de la app: ${parte(f.stack)}${pantalla(f.url) ? ` (pantalla ${pantalla(f.url)})` : ""}\n` +
          `  Equipo: ${/android|iphone|ipad|mobile/i.test(f.ua || "") ? "móvil" : "ordenador"}\n` +
          `  Error: ${String(f.message || "").slice(0, 200)}`).join("\n\n") +
        (n === MAX_FILAS ? "\n\nHay más errores de los que caben en este resumen." : "") +
        `\n\nPásale este correo a Claude para que lo revise y lo arregle.`;
      const rs = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "Brami3D <hola@brami3d.app>", to: OWNER_EMAIL,
          subject: `⚠️ Brami3D: ${n === 1 ? "1 error" : `${n} errores`} en la app`, text: texto,
        }),
      });
      if (!rs.ok) throw new Error(`Resend respondió HTTP ${rs.status}`);
    }

    // El latido marca hasta dónde se ha avisado (lo vigila verificar-crons.yml).
    const rl = await fetch(`${SUPABASE_URL}/rest/v1/cron_heartbeat?on_conflict=nombre`, {
      method: "POST",
      headers: { ...H, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ nombre: NOMBRE, ultimo: ahora, resultado: { errores: filas.length } }),
    });
    if (!rl.ok) throw new Error(`latido falló (HTTP ${rl.status})`);
    return json({ ok: true, desde, errores: filas.length });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

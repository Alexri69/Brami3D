// Brami3D — Edge Function "reportar-fallo"
// Botón «Avisar de un fallo» de la app: manda al owner lo que escribe el usuario,
// con la pantalla, el equipo y sus últimos errores registrados. El correo lleva
// responder-a con el email del usuario, para contestarle directamente.
//
// Auth: x-user-token (sesión de la app). "Verify JWT" debe estar OFF.
// Secretos: RESEND_API_KEY. Body: { texto, pantalla }

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-user-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const OWNER_EMAIL = "brami3d@gmail.com";
// Comparte contador diario con enviar-doc (15 gratis / 50 Pro): el tope es más alto
// para poder avisar también cuando el problema es ese límite.
const LIMITE_DIA = 60;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
  try {
    const token = req.headers.get("x-user-token") || "";
    if (!token) return json({ error: "No autorizado" }, 401);
    const ru = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: `Bearer ${token}`, apikey: SERVICE } });
    if (!ru.ok) return json({ error: "Sesión no válida" }, 401);
    const user = await ru.json();
    if (!user?.id || !user?.email) return json({ error: "Sesión no válida" }, 401);

    const b = await req.json().catch(() => ({}));
    const texto = String(b.texto || "").trim().slice(0, 3000);
    if (texto.length < 5) return json({ error: "Falta el texto" }, 400);
    const pantalla = String(b.pantalla || "").replace(/[^\w-]/g, "").slice(0, 40);

    const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
    const rl = await fetch(`${SUPABASE_URL}/rest/v1/rpc/email_envio_check`, {
      method: "POST", headers: H, body: JSON.stringify({ p_uid: user.id, p_limite: LIMITE_DIA }),
    });
    if (!rl.ok) return json({ error: "Servicio no disponible" }, 503);
    if ((await rl.json()) === false) return json({ error: "Límite diario alcanzado" }, 429);

    // Últimos errores de ese usuario (7 días): ayuda a encontrar la causa. Best-effort.
    let errores = "";
    try {
      const desde = encodeURIComponent(new Date(Date.now() - 7 * 864e5).toISOString());
      const re = await fetch(`${SUPABASE_URL}/rest/v1/error_logs?select=created_at,message,stack&user_id=eq.${user.id}&created_at=gt.${desde}&order=created_at.desc&limit=5`, { headers: H });
      if (re.ok) {
        errores = (await re.json()).map((e: Record<string, string>) =>
          `• ${e.created_at.slice(0, 16).replace("T", " ")} UTC · ${(e.message || "").slice(0, 160)} · ${(String(e.stack || "").match(/\bat (?:async )?([\w$.]+) \(/) || [])[1] || ""}`).join("\n");
      }
    } catch (_) { /* sin errores no pasa nada */ }

    const nombre = String(user.user_metadata?.name || "").replace(/[\r\n]/g, " ").slice(0, 60);
    const rs = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "Brami3D <hola@brami3d.app>", to: OWNER_EMAIL, reply_to: user.email,
        subject: `🐞 Aviso de fallo en la app: ${nombre || user.email}`,
        text:
          `${nombre ? `${nombre} (${user.email})` : user.email} ha avisado de un fallo:\n\n` +
          `«${texto}»\n\n` +
          `Pantalla: ${pantalla || "no indicada"}\n` +
          `Equipo: ${(req.headers.get("user-agent") || "").slice(0, 250)}\n\n` +
          (errores ? `Errores que la app registró en sus últimos 7 días:\n${errores}\n\n` : "La app no registró errores suyos en los últimos 7 días.\n\n") +
          `Si respondes a este correo, le llega directamente a esa persona.`,
      }),
    });
    if (!rs.ok) return json({ error: "No se pudo enviar" }, 502);
    return json({ ok: true });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

// Brami3D — Edge Function "bienvenida"
// Envía UNA sola vez el correo con el vídeo tutorial (3 min) a cada usuario nuevo,
// en cuanto confirma su cuenta. La dispara el trigger enviar_bienvenida de
// auth.users (sql/039) vía pg_net. Mismo texto que scripts/bienvenida_video.py
// (envío manual): si se cambia uno, cambiar el otro.
//
// Auth: x-cron-secret (obligatorio). "Verify JWT" debe estar OFF.
// Secretos: RESEND_API_KEY, CRON_SECRET.
// Body: { user_id }  ← el email se lee de auth, nunca del body.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";
const RESEND = Deno.env.get("RESEND_API_KEY") || "";

const FROM = "Brami3D <hola@brami3d.app>";
const OWNER_EMAIL = "brami3d@gmail.com";
const ASUNTO = "Bienvenido a Brami3D: así funciona la app en 3 minutos";
const TEXTO =
  "Hola \u{1F44B}\n\n" +
  "Gracias por registrarte en Brami3D.\n\n" +
  "Hemos preparado un vídeo corto, de 3 minutos, en el que te enseñamos paso a paso " +
  "cómo llevar tu taller de impresión 3D con la app: configurar tus impresoras " +
  "y filamentos, crear clientes y pedidos, soltar el archivo del laminador " +
  "(G-code o 3MF) para calcular el coste y el precio, mandar el presupuesto " +
  "para que tu cliente lo acepte con un clic, y cobrar y facturar.\n\n" +
  "▶ Mira el vídeo aquí: https://youtu.be/aAl9ciOPreE\n\n" +
  "Cuando quieras, entra en la app: https://app.brami3d.app\n\n" +
  "Si tienes cualquier duda, responde a este correo y te contestamos personalmente.\n\n" +
  "Un saludo,\nEl equipo de Brami3D\nbrami3d.app";

const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
const TABLA = `${SUPABASE_URL}/rest/v1/bienvenida_enviado`;

const enviar = (to: string, subject: string, text: string) =>
  fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to, reply_to: OWNER_EMAIL, subject, text }),
  });

Deno.serve(async (req) => {
  if (!CRON_SECRET || req.headers.get("x-cron-secret") !== CRON_SECRET) {
    return new Response("forbidden", { status: 403 });
  }
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });

  const { user_id } = await req.json().catch(() => ({}));
  if (!/^[0-9a-f-]{36}$/i.test(String(user_id || ""))) return json({ error: "user_id no válido" }, 400);

  let email = "";
  let reservado = false;
  try {
    const ru = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${user_id}`, { headers: H });
    if (!ru.ok) throw new Error(`lectura del usuario falló (HTTP ${ru.status})`);
    const u = await ru.json();
    email = u.email || "";
    if (!email || !u.email_confirmed_at) return json({ ok: true, enviado: false, motivo: "sin confirmar" });

    // Reservar ANTES de enviar: con dos llamadas a la vez, solo una obtiene la fila.
    const rr = await fetch(`${TABLA}?on_conflict=user_id`, {
      method: "POST",
      headers: { ...H, Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ user_id }),
    });
    if (!rr.ok) throw new Error(`registro del envío falló (HTTP ${rr.status})`);
    if (!(await rr.json()).length) return json({ ok: true, enviado: false, motivo: "ya enviado" });
    reservado = true;

    const rs = await enviar(email, ASUNTO, TEXTO);
    if (!rs.ok) throw new Error(`Resend respondió HTTP ${rs.status}`);
    return json({ ok: true, enviado: true });
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    if (reservado) {
      await fetch(`${TABLA}?user_id=eq.${user_id}`, { method: "DELETE", headers: H }).catch(() => {});
    }
    await enviar(OWNER_EMAIL, "⚠️ Brami3D: no salió un correo de bienvenida",
      `No se pudo enviar el vídeo de bienvenida a ${email || user_id}.\n\nMotivo: ${msg}\n\n` +
      `Para enviarlo a mano: python scripts/bienvenida_video.py --to ${email || "correo"}`).catch(() => {});
    return json({ error: msg }, 500);
  }
});

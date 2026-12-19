// Brami3D — Edge Function "borrar-cuenta" (RGPD / derecho al olvido)
// Borra los datos del usuario logueado y su cuenta de autenticación.
// Auth: x-user-token (el propio usuario). "Verify JWT" debe estar OFF.
// (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los inyecta Supabase solos.)
//
// Facturas: el registro fiscal (facturas_registro / facturas_eventos) es
// inmutable (trigger que bloquea DELETE incluso al service role) y la ley
// obliga a conservarlo varios años (RGPD art. 17.3.b). Si el usuario ha
// emitido facturas NO se borra la cuenta de auth —el borrado en cascada
// chocaría con ese trigger—: se borra todo lo demás y la cuenta se anonimiza
// (email ficticio, sin metadatos) y se bloquea para siempre.

import Stripe from "https://esm.sh/stripe@14.21.0?target=deno";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-user-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const PUBLISHABLE = "sb_publishable_4gEjOV3kyfh8_I0f861iow__6b1ueIi";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const STRIPE_KEY = Deno.env.get("STRIPE_SECRET_KEY") || "";

// Tablas con columna user_id que hay que vaciar para este usuario. Las del
// registro fiscal NO están: son inmutables y de conservación obligatoria.
const TABLES = [
  "error_logs", "push_subscriptions", "reenganche_enviado", "email_envios",
  "telegram_pendientes", "telegram_vinculos", "telegram_codigos",
  "gastos", "archivos", "piezas", "pedidos", "filamentos",
  "impresoras", "clientes", "contadores", "config", "user_plans",
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const userToken = req.headers.get("x-user-token") || "";
    if (!userToken) return json({ error: "No autorizado" }, 401);
    const uResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${userToken}`, apikey: PUBLISHABLE },
    });
    if (!uResp.ok) return json({ error: "Sesión no válida" }, 401);
    const user = await uResp.json();
    const uid = user?.id;
    if (!uid) return json({ error: "Usuario no encontrado" }, 400);

    const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` };

    // 0) ¿Tiene facturas registradas? Decide entre borrar o anonimizar la cuenta.
    //    Si la consulta falla no seguimos: borrar a ciegas dejaba la cuenta a medias.
    const fr = await fetch(`${SUPABASE_URL}/rest/v1/facturas_registro?user_id=eq.${uid}&select=id&limit=1`, { headers: H });
    if (!fr.ok) return json({ error: "No se pudo comprobar el registro fiscal (" + fr.status + ")" }, 500);
    const tieneFacturas = ((await fr.json()) as unknown[]).length > 0;

    // 0b) Cancelar suscripciones activas en Stripe ANTES de borrar user_plans/cuenta,
    //     para que no se siga cobrando a un usuario cuya cuenta ya no existe.
    if (STRIPE_KEY) {
      const stripe = new Stripe(STRIPE_KEY, { httpClient: Stripe.createFetchHttpClient() });
      const custIds = new Set<string>();
      const subIds = new Set<string>();
      const pr = await fetch(`${SUPABASE_URL}/rest/v1/user_plans?user_id=eq.${uid}&select=stripe_customer_id,stripe_subscription_id`, { headers: H });
      if (pr.ok) {
        const row = ((await pr.json()) as { stripe_customer_id?: string; stripe_subscription_id?: string }[])[0];
        if (row?.stripe_customer_id) custIds.add(row.stripe_customer_id);
        if (row?.stripe_subscription_id) subIds.add(row.stripe_subscription_id);
      }
      if (user?.email && !String(user.email).endsWith("@deleted.brami3d.app")) {
        const found = await stripe.customers.list({ email: user.email, limit: 10 });
        for (const c of found.data) custIds.add(c.id);
      }
      for (const cid of custIds) {
        const subs = await stripe.subscriptions.list({ customer: cid, status: "all", limit: 20 });
        for (const s of subs.data) {
          if (["active", "trialing", "past_due", "unpaid", "incomplete"].includes(s.status)) subIds.add(s.id);
        }
      }
      for (const sid of subIds) {
        try {
          const s = await stripe.subscriptions.retrieve(sid);
          if (s.status !== "canceled") await stripe.subscriptions.cancel(sid);
        } catch (e) {
          const msg = String((e as Error)?.message || e);
          if (!/No such subscription/i.test(msg)) {
            return json({ error: "No se pudo cancelar la suscripción activa en Stripe antes de borrar la cuenta: " + msg }, 502);
          }
        }
      }
    }

    // 1) Borrar las filas del usuario en cada tabla (service role → ignora RLS).
    for (const tabla of TABLES) {
      await fetch(`${SUPABASE_URL}/rest/v1/${tabla}?user_id=eq.${uid}`, {
        method: "DELETE", headers: { ...H, Prefer: "return=minimal" },
      }).catch(() => {});   // si una tabla no existe, se ignora
    }
    // Referidos usa referrer_user_id / referred_user_id en vez de user_id:
    // importante limpiarla sobre todo cuando la cuenta solo se anonimiza.
    await fetch(`${SUPABASE_URL}/rest/v1/referidos?or=(referrer_user_id.eq.${uid},referred_user_id.eq.${uid})`, {
      method: "DELETE", headers: { ...H, Prefer: "return=minimal" },
    }).catch(() => {});

    // 2) Borrar los ficheros de Storage del usuario (bucket `archivos`, prefijo
    //    {uid}/…). El derecho al olvido incluye los binarios, no solo las filas.
    const listar = async (prefix: string, depth = 0): Promise<string[]> => {
      if (depth > 4) return [];
      const files: string[] = [];
      for (let offset = 0; ; offset += 1000) {
        const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/archivos`, {
          method: "POST",
          headers: { ...H, "Content-Type": "application/json" },
          body: JSON.stringify({ prefix, limit: 1000, offset }),
        });
        if (!r.ok) return files;
        const items: { id?: string; name: string }[] = await r.json();
        for (const it of items) {
          if (it.id) files.push(`${prefix}/${it.name}`);                 // fichero
          else files.push(...await listar(`${prefix}/${it.name}`, depth + 1)); // carpeta
        }
        if (items.length < 1000) break;
      }
      return files;
    };
    try {
      const ficheros = await listar(uid);
      for (let i = 0; i < ficheros.length; i += 100) {
        await fetch(`${SUPABASE_URL}/storage/v1/object/archivos`, {
          method: "DELETE",
          headers: { ...H, "Content-Type": "application/json" },
          body: JSON.stringify({ prefixes: ficheros.slice(i, i + 100) }),
        });
      }
    } catch (_) { /* best-effort: no bloquea el borrado de la cuenta */ }

    // 3a) Con facturas: anonimizar + bloquear (no se puede borrar el usuario).
    if (tieneFacturas) {
      const upd = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${uid}`, {
        method: "PUT",
        headers: { ...H, "Content-Type": "application/json" },
        body: JSON.stringify({
          email: `borrado-${uid}@deleted.brami3d.app`,
          email_confirm: true,
          password: crypto.randomUUID() + crypto.randomUUID(),
          user_metadata: {},
          ban_duration: "876000h",   // ~100 años
        }),
      });
      if (!upd.ok) return json({ error: "No se pudo anonimizar la cuenta (" + upd.status + ")" }, 500);
      return json({ ok: true, conservadoRegistroFiscal: true });
    }

    // 3b) Sin facturas: borrar antes los eventos del SIF («inicio»…), que son
    //     inmutables y bloquean el ON DELETE CASCADE (sql/030), y luego la cuenta.
    const ev = await fetch(`${SUPABASE_URL}/rest/v1/rpc/borrar_eventos_sin_facturas`, {
      method: "POST",
      headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ p_uid: uid }),
    });
    if (!ev.ok) return json({ error: "No se pudo limpiar el registro de eventos (" + ev.status + ")" }, 500);
    const del = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${uid}`, { method: "DELETE", headers: H });
    if (!del.ok && del.status !== 404) {
      return json({ error: "No se pudo eliminar la cuenta (" + del.status + ")" }, 500);
    }

    return json({ ok: true });
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

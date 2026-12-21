// Brami3D — Edge Function "avisar-aceptacion"
// Avisa al taller (email vía Resend + Web Push PWA) en el instante en que un
// cliente acepta online su presupuesto desde p.html.
//
// Seguridad e idempotencia:
//   - "Verify JWT" OFF (el cliente en p.html no tiene sesión).
//   - Solo actúa si el token corresponde a un pedido REAL con aceptado = true.
//   - Bloqueo atómico (CAS) sobre pedidos.aviso_aceptado = false → true:
//     aunque se llame 100 veces con el mismo token, envía COMO MÁXIMO 1 aviso.

import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const RESEND = Deno.env.get("RESEND_API_KEY") || "";
const VAPID_PUB = Deno.env.get("VAPID_PUBLIC_KEY") || "";
const VAPID_PRIV = Deno.env.get("VAPID_PRIVATE_KEY") || "";

if (VAPID_PUB && VAPID_PRIV) {
  try {
    webpush.setVapidDetails("mailto:brami3d@gmail.com", VAPID_PUB, VAPID_PRIV);
  } catch (_) { /* ignore */ }
}

const H = {
  apikey: SERVICE,
  Authorization: `Bearer ${SERVICE}`,
  "Content-Type": "application/json",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

  if (req.method !== "POST") return json({ error: "method" }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const tok = String(body?.tok || "").trim();
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(tok)) return json({ error: "token" }, 400);

    // 1) Buscar el pedido aceptado por share_token.
    const pr = await fetch(
      `${SUPABASE_URL}/rest/v1/pedidos?share_token=eq.${encodeURIComponent(tok)}&aceptado=is.true&select=id,user_id,cliente_id,proyecto,pres_num,precio_publico,precio_final,aceptado_fecha&limit=1`,
      { headers: H },
    );
    const rows = await pr.json().catch(() => []);
    const p = Array.isArray(rows) ? rows[0] : null;
    if (!p || !p.id) return json({ error: "not_found" }, 404);

    // 2) Bloqueo atómico idempotente: solo el primer aviso pasa de false → true.
    const lockResp = await fetch(
      `${SUPABASE_URL}/rest/v1/pedidos?id=eq.${encodeURIComponent(p.id)}&aviso_aceptado=is.false`,
      {
        method: "PATCH",
        headers: { ...H, Prefer: "return=representation" },
        body: JSON.stringify({ aviso_aceptado: true }),
      },
    );
    const locked = await lockResp.json().catch(() => []);
    if (!Array.isArray(locked) || locked.length === 0) {
      return json({ ok: true, ya_avisado: true });
    }

    // 3) Datos del taller y del cliente.
    const [cfgRows, cliRows] = await Promise.all([
      fetch(
        `${SUPABASE_URL}/rest/v1/config?user_id=eq.${p.user_id}&select=empresa,email,moneda,tipo_iva,tipo_iva2,impuesto_incluido&limit=1`,
        { headers: H },
      ).then((r) => r.json()).catch(() => []),
      p.cliente_id
        ? fetch(
          `${SUPABASE_URL}/rest/v1/clientes?id=eq.${encodeURIComponent(p.cliente_id)}&select=nombre,email,telefono&limit=1`,
          { headers: H },
        ).then((r) => r.json()).catch(() => [])
        : Promise.resolve([]),
    ]);
    const cfg = (Array.isArray(cfgRows) && cfgRows[0]) || {};
    const cli = (Array.isArray(cliRows) && cliRows[0]) || {};

    const mon = cfg.moneda || "€";
    const base = Number(p.precio_publico ?? p.precio_final ?? 0);
    const tt = Number(cfg.tipo_iva || 0) + Number(cfg.tipo_iva2 || 0);
    const total = cfg.impuesto_incluido === true ? base : base * (1 + tt / 100);
    const totalFmt = `${total.toFixed(2)} ${mon}`;

    // Email de destino del taller: config.email o el email de auth.users.
    let destEmail = String(cfg.email || "").trim();
    if (!destEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destEmail)) {
      try {
        const ur = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${p.user_id}`, { headers: H });
        if (ur.ok) {
          const uj = await ur.json().catch(() => ({}));
          if (uj?.email) destEmail = String(uj.email).trim();
        }
      } catch (_) { /* ignore */ }
    }

    // 4) Enviar correo por Resend.
    let emailOk = false;
    if (RESEND && destEmail && !destEmail.endsWith("@deleted.brami3d.app")) {
      const ref = p.pres_num ? ` (${p.pres_num})` : "";
      const fechaStr = new Date(p.aceptado_fecha || Date.now()).toLocaleString("es-ES", {
        timeZone: "Europe/Madrid",
      });
      const lineas = [
        `¡Buenas noticias! Tu cliente ha aceptado el presupuesto online ✅`,
        ``,
        `Pedido:   ${p.proyecto || "—"}${ref}`,
        cli.nombre ? `Cliente:  ${cli.nombre}` : "",
        cli.telefono ? `Teléfono: ${cli.telefono}` : "",
        cli.email ? `Email:    ${cli.email}` : "",
        `Importe:  ${totalFmt}`,
        `Fecha:    ${fechaStr}`,
        ``,
        `El pedido ya está en estado «pendiente» en tu cola de producción:`,
        `https://app.brami3d.app/brami3d_supabase.html`,
      ].filter((x) => x !== null && x !== undefined).join("\n").replace(/\n{3,}/g, "\n\n");

      const payloadEmail: Record<string, unknown> = {
        from: "Brami3D <hola@brami3d.app>",
        to: destEmail,
        subject: `✅ Presupuesto aceptado — ${p.proyecto || "Pedido"}${ref}`,
        text: lineas,
      };
      if (cli.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(cli.email).trim())) {
        payloadEmail.reply_to = String(cli.email).trim();
      }
      const er = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
        body: JSON.stringify(payloadEmail),
      });
      emailOk = er.ok;
    }

    // 5) Enviar notificación Web Push a los dispositivos del taller.
    let pushSent = 0;
    if (VAPID_PUB && VAPID_PRIV) {
      try {
        const sr = await fetch(
          `${SUPABASE_URL}/rest/v1/push_subscriptions?user_id=eq.${p.user_id}&select=endpoint,p256dh,auth`,
          { headers: H },
        );
        const subs = await sr.json().catch(() => []);
        if (Array.isArray(subs) && subs.length) {
          const pushPayload = JSON.stringify({
            title: "✅ Presupuesto aceptado",
            body: `${cli.nombre ? cli.nombre + " · " : ""}${p.proyecto || "Pedido"} (${totalFmt})`,
            url: "https://app.brami3d.app/brami3d_supabase.html",
          });
          for (const s of subs) {
            try {
              await webpush.sendNotification(
                { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
                pushPayload,
              );
              pushSent++;
            } catch (err: any) {
              if (err?.statusCode === 404 || err?.statusCode === 410) {
                await fetch(
                  `${SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`,
                  { method: "DELETE", headers: H },
                ).catch(() => {});
              }
            }
          }
        }
      } catch (_) { /* push best-effort */ }
    }

    return json({ ok: true, email: emailOk, push: pushSent });
  } catch (e) {
    console.error("avisar-aceptacion:", e);
    return json({ error: "interno" }, 500);
  }
});

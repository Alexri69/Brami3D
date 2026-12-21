// Brami3D — Edge Function "solicitud-web"
// Recibe las solicitudes de presupuesto del formulario de brami3d.app (CF7 810,
// enganche en functions.php del tema hijo) y las deja en la app del taller:
//   1) reutiliza el cliente si ya existe (mismo email o teléfono) o lo crea;
//   2) crea un pedido en estado 'solicitud' (sin precio: lo pone Alex tras laminar);
//   3) registra los archivos en `archivos` (con pedido_id, sql/034) y devuelve
//      URLs firmadas de subida para que WordPress suba cada archivo a Storage.
//
// Auth: x-solicitud-secret (obligatorio, SOLICITUD_SECRET). "Verify JWT" OFF.
// Secretos: SOLICITUD_SECRET, SOLICITUD_USER_ID (uuid de la cuenta del taller).
// Límite: 30 solicitudes / 24 h (por si se filtrara el secreto).

import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SECRET = Deno.env.get("SOLICITUD_SECRET") || "";
const OWNER = Deno.env.get("SOLICITUD_USER_ID") || "";
const VAPID_PUB = Deno.env.get("VAPID_PUBLIC_KEY") || "";
const VAPID_PRIV = Deno.env.get("VAPID_PRIVATE_KEY") || "";

if (VAPID_PUB && VAPID_PRIV) {
  try {
    webpush.setVapidDetails("mailto:brami3d@gmail.com", VAPID_PUB, VAPID_PRIV);
  } catch (_) { /* ignore */ }
}

const MAX_FILES = 3;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PER_DAY = 30;
const EXT_OK = ["stl", "3mf", "step", "stp", "obj", "zip", "jpg", "jpeg", "png", "pdf"];
const MATERIALES = ["PLA", "PETG", "ABS / ASA", "TPU"];

const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });

function igualSeguro(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const txt = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
const soloDigitos = (s: string) => s.replace(/\D/g, "").replace(/^(00)?34(?=\d{9}$)/, "");

async function rest(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const body = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${path.split("?")[0]}: ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!SECRET || !OWNER || !igualSeguro(req.headers.get("x-solicitud-secret") || "", SECRET)) {
    return json({ error: "forbidden" }, 403);
  }
  try {
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== "object") return json({ error: "body" }, 400);

    const nombre = txt(b.nombre, 120);
    const email = txt(b.email, 160).toLowerCase();
    const telefono = txt(b.telefono, 40);
    const cp = txt(b.cp, 12);
    const pieza = txt(b.pieza, 140);
    const materialIn = txt(b.material, 30);
    const material = MATERIALES.includes(materialIn) ? materialIn : "";
    const color = txt(b.color, 80);
    const cantidad = Math.min(Math.max(parseInt(String(b.cantidad)) || 1, 1), 10000);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha || "")) ? String(b.fecha) : null;
    const enlace = /^https?:\/\//i.test(txt(b.enlace, 500)) ? txt(b.enlace, 500) : "";
    const notasCli = txt(b.notas, 4000);
    if (!nombre || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "nombre/email" }, 400);

    // Límite diario (protección si se filtra el secreto).
    const desde = new Date(Date.now() - 864e5).toISOString();
    const recientes = await rest(
      `pedidos?select=id&user_id=eq.${OWNER}&estado=eq.solicitud&created_at=gte.${encodeURIComponent(desde)}`,
    );
    if ((recientes || []).length >= MAX_PER_DAY) return json({ error: "limite" }, 429);

    // 1) Cliente: mismo email (sin mayúsculas) o mismo teléfono.
    const clientes: Array<{ id: string; email: string | null; telefono: string | null }> =
      (await rest(`clientes?select=id,email,telefono&user_id=eq.${OWNER}`)) || [];
    const tel = soloDigitos(telefono);
    let cliente = clientes.find((c) => (c.email || "").trim().toLowerCase() === email) ||
      (tel.length >= 9 ? clientes.find((c) => soloDigitos(c.telefono || "") === tel) : undefined);
    let clienteNuevo = false;
    if (!cliente) {
      const ins = await rest("clientes", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: OWNER, nombre, email, telefono,
          direccion: cp ? `CP ${cp}` : "",
          notas: "Alta automática desde el formulario de presupuesto de brami3d.app",
        }),
      });
      cliente = ins[0];
      clienteNuevo = true;
    }

    // 2) Pedido en estado 'solicitud'.
    const lineaId = crypto.randomUUID();
    const notas = [
      "🌐 Solicitud desde brami3d.app",
      material ? `Material: ${material}` : "Material: que lo recomendemos",
      color ? `Color: ${color}` : "",
      `Cantidad: ${cantidad}`,
      fecha ? `Fecha límite: ${fecha}` : "",
      cp ? `CP de entrega: ${cp}` : "",
      telefono ? `Teléfono: ${telefono}` : "",
      enlace ? `Archivos grandes: ${enlace}` : "",
      notasCli ? `\nNotas del cliente:\n${notasCli}` : "",
    ].filter(Boolean).join("\n");
    const ped = await rest("pedidos", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: OWNER,
        cliente_id: cliente!.id,
        proyecto: pieza || `Solicitud web de ${nombre}`,
        material: material || null,
        estado: "solicitud",
        fecha: new Date().toISOString().slice(0, 10),
        fecha_entrega: fecha,
        notas,
        lineas: [{
          id: lineaId, nombre: pieza || "Pieza del cliente", qty: String(cantidad), peso: "",
          tiempoImpresion: "", material: material || "", piezaId: "",
          filamentoId: "__manual__", filamentos: [{ filamentoId: "__manual__", peso: "", precioKg: null }],
        }],
      }),
    });
    const pedidoId: string = ped[0].id;

    // Limpieza oportunista de registros en `archivos` cuya subida firmada desde WP hubiera fallado (>2 min).
    await rest("rpc/purgar_archivos_fantasma", {
      method: "POST",
      body: JSON.stringify({ p_uid: OWNER }),
    }).catch(() => null);

    // 3) Archivos: fila en `archivos` + URL firmada de subida para cada uno.
    const files = Array.isArray(b.files) ? b.files.slice(0, MAX_FILES) : [];
    const uploads: Array<{ name: string; url: string }> = [];
    for (let idx = 0; idx < files.length; idx++) {
      const f = files[idx];
      const name = txt(f?.name, 120).replace(/[\\/]/g, "_");
      const size = parseInt(String(f?.size)) || 0;
      const ext = (name.split(".").pop() || "").toLowerCase();
      if (!name || !EXT_OK.includes(ext) || size <= 0 || size > MAX_FILE_BYTES) continue;
      const safe = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]/g, "_");
      const path = `${OWNER}/solicitudes/${pedidoId}/${idx + 1}_${safe}`;
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/upload/sign/archivos/${path}`, {
        method: "POST", headers: H, body: "{}",
      });
      const sig = await r.json().catch(() => ({}));
      if (!r.ok || !sig.url) continue;
      const isImage = ["jpg", "jpeg", "png"].includes(ext);
      await rest("archivos", {
        method: "POST",
        body: JSON.stringify({
          user_id: OWNER, pedido_id: pedidoId, name, size, storage_path: path,
          type: txt(f?.type, 80) || "application/octet-stream",
          is_image: isImage, is_stl: ["stl", "3mf", "obj", "step", "stp"].includes(ext),
        }),
      });
      uploads.push({ name, url: `${SUPABASE_URL}/storage/v1${sig.url}` });
    }

    // 4) Notificación Web Push instantánea al taller (best-effort, nunca bloquea el formulario).
    if (VAPID_PUB && VAPID_PRIV) {
      try {
        const subs = await rest(`push_subscriptions?user_id=eq.${OWNER}&select=endpoint,p256dh,auth`).catch(() => []);
        if (Array.isArray(subs) && subs.length) {
          const pushBody = JSON.stringify({
            title: "🌐 Nueva solicitud web",
            body: `${nombre} · ${pieza || "Presupuesto"} (${cantidad} ud${cantidad > 1 ? "s" : ""})`,
            url: "https://app.brami3d.app/brami3d_supabase.html",
          });
          for (const s of subs) {
            try {
              await webpush.sendNotification(
                { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
                pushBody,
              );
            } catch (err: any) {
              if (err?.statusCode === 404 || err?.statusCode === 410) {
                await rest(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: "DELETE" }).catch(() => null);
              }
            }
          }
        }
      } catch (_) { /* ignore */ }
    }

    return json({ ok: true, pedido_id: pedidoId, cliente_nuevo: clienteNuevo, uploads });
  } catch (e) {
    console.error("solicitud-web:", e);
    return json({ error: "interno" }, 500);
  }
});

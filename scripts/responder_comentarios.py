#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Robot de comentarios de Brami3D (Instagram + Facebook).

Cada pasada (GitHub Actions, cada ~15 min):
  - Instagram: lee los comentarios de las publicaciones de los ultimos 30 dias y
    contesta solo los "normales" (disfraces, votos A/B/C, etiquetas, nombres de
    mascotas, emojis, elogios). La palabra BRAMI recibe el enlace de la app por
    privado (y, si el privado falla, en la respuesta publica).
  - Preguntas de precio, encargos, quejas o cualquier duda: NO improvisa. Si es una
    pregunta de compra deja una respuesta corta que manda al WhatsApp, y en todos
    los casos avisa a Alex por correo para que la conteste el.
  - Facebook: el token aun no tiene `pages_manage_engagement`, asi que solo lee los
    comentarios nuevos de la Pagina y los manda por correo.

Nunca contesta dos veces: mira si la cuenta ya respondio al comentario y guarda los
ids tratados en social/comentarios-estado.json (en CI se conserva con actions/cache).
El texto de los comentarios es de terceros: solo se clasifica con palabras clave,
nunca se ejecuta ni se copia en la respuesta.

Uso:
  python scripts/responder_comentarios.py                 # pasada real
  python scripts/responder_comentarios.py --simular       # no publica, no envia, no guarda
  python scripts/responder_comentarios.py --probar "texto" [--contexto carnaval]
"""
import argparse, hashlib, json, os, re, sys, time, unicodedata
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import publicar as P  # noqa: E402  (load_env, get, post, page_token)

ESTADO = os.path.join(HERE, "..", "social", "comentarios-estado.json")
DIAS_PUBLICACIONES = 30      # publicaciones de Instagram que se vigilan
DIAS_COMENTARIO = 7          # comentarios mas viejos no se contestan (y el privado ya no se puede)
MAX_RESPUESTAS = 15          # tope por pasada, por si algo se descontrola
WHATSAPP = "648 93 15 30"
ENLACE_APP = "https://app.brami3d.app/?registro"

# ---------------------------------------------------------------- clasificacion

def _norm(t):
    t = unicodedata.normalize("NFD", (t or "").lower())
    return "".join(c for c in t if unicodedata.category(c) != "Mn")


NEGATIVO = re.compile(r"\b(estafa|timo|fraude|horrible|basura|malisim|fatal|queja|reclam|devol|no (me )?(ha )?llegad|"
                      r"cutre|feo|fea|caro|cara|robo|denunci|spam|mentira)\w*")
COMPRA = re.compile(r"\b(precio|precios|cuanto|cuesta|cuestan|cobr|presupuest|encarg|pedido|pedir|comprar|"
                    r"compro|envio|envios|enviais|mandais|disponible|stock|me interesa|"
                    r"quiero (uno|una|dos|tres|el|la|los|las)|info|informacion|dm|md|privado)\b|€|\beur(os)?\b")
BRAMI = re.compile(r"\bbrami\b")
VOTO = re.compile(r"^\s*(opcion\s*)?([a-d])\s*[\).:!-]?\s*[^\w]*$")
SOLO_ETIQUETAS = re.compile(r"^(\s*@[\w.]+\s*)+[^\w]*$")
URL = re.compile(r"https?://|www\.|\.com\b|\.es\b")


def clasificar(texto, contexto):
    """Devuelve (accion, motivo). accion: brami | responder | responder_y_avisar | avisar."""
    t = _norm(texto).strip()
    if not re.search(r"[a-z0-9@]", t):
        return "responder", "emoji"
    if URL.search(t):
        return "avisar", "lleva un enlace (posible spam)"
    if BRAMI.search(t):
        return "brami", "pide el enlace de la app"
    if NEGATIVO.search(t):
        return "avisar", "parece una queja o critica"
    if contexto == "cifra" and "?" not in t and len(t) <= 120:
        return "responder", "cifra"   # «2 € la hora» o «15 € en monedas» contesta al reto, no es compra
    if COMPRA.search(t):
        return "responder_y_avisar", "pregunta de precio o encargo"
    if contexto == "adivina" and len(t) <= 120:
        return "responder", "adivina" # «¿Es una guagua de Titsa?» es una apuesta del juego, no una duda comercial
    if "?" in t and len(t) > 12:
        return "avisar", "es una pregunta"
    if VOTO.match(t):
        return "responder", "voto"
    if SOLO_ETIQUETAS.match(t):
        return "responder", "etiqueta"
    if len(t) > 220:
        return "avisar", "comentario largo"
    return "responder", contexto


def contexto_de(caption):
    c = _norm(caption)
    if "carnaval" in c or "disfraz" in c:
        return "carnaval"
    if "peludo" in c or "comedero" in c or "mascota" in c:
        return "mascota"
    if "regalarias" in c or "etiquet" in c:
        return "regalo"
    if "contesta con la letra" in c:
        return "encuesta"
    if "cobras por hora" in c or "di tu cifra" in c or "dinos una cifra" in c or "cuantas monedas" in c:
        return "cifra"
    if "adivina" in c:
        return "adivina"
    return "general"


PLANTILLAS = {
    "carnaval": [
        "¡Me encanta! 🎭 Seguro que te queda espectacular. Si te hace falta un escudo o un complemento para el disfraz, te lo imprimimos a medida.",
        "¡Buena elección! ⚔️ Si quieres darle un toque único, te hacemos el escudo a medida aquí en Tenerife.",
        "¡Ese disfraz pide un buen complemento! 😄 Cuando quieras, te imprimimos lo que necesites para el Carnaval.",
        "¡Qué ganas de verlo! 🎉 Si necesitas algún accesorio impreso en 3D, escríbenos al WhatsApp " + WHATSAPP + ".",
    ],
    "mascota": [
        "¡Qué nombre tan bonito! 🐾 Le quedaría genial en su comedero.",
        "¡Nos encanta! 🐶🐱 Ese nombre en relieve iba a quedar precioso.",
        "¡Saludos a tu peludo! 🐾 Si algún día quieres su comedero con su nombre, ya sabes dónde estamos.",
    ],
    "regalo": [
        "¡Seguro que le encanta! 🎁 Un regalo con su nombre no lo tiene nadie más.",
        "¡Buena idea de regalo! 🎲 Si te animas, te lo preparamos con su nombre.",
    ],
    "encuesta": [
        "¡Anotado! 🙌 Gracias por votar.",
        "¡Gracias por participar! 📊 Vamos a ver qué opción gana.",
        "¡Voto contado! 😄 Gracias por contestar.",
    ],
    "cifra": [
        "¡Gracias por compartirlo! 🙌 Así vemos cómo va el día a día.",
        "¡Buen dato! 🙌 Gracias por participar en los comentarios.",
    ],
    "adivina": [
        "👀 ¡Apuntada tu apuesta! En unos días desvelamos qué sale de la impresora.",
        "🤔 ¡Frío o caliente! Muy pronto enseñamos la pieza terminada.",
        "🙌 ¡Gracias por jugar! Quédate atento, que pronto enseñamos el resultado.",
    ],
    "voto": [
        "¡Anotado! 🙌 Gracias por votar.",
        "¡Gracias por participar! 📊",
        "¡Voto contado! 😄",
    ],
    "etiqueta": [
        "¡Gracias por etiquetar! 🙌 Seguro que le gusta.",
        "¡Gracias por compartirlo! 💛",
    ],
    "emoji": [
        "¡Muchas gracias! 🙌",
        "¡Gracias por el apoyo! 💛",
        "¡Mil gracias! 😊",
    ],
    "general": [
        "¡Muchas gracias por comentar! 🙌",
        "¡Gracias! 💛 Cualquier cosa que necesites imprimir en 3D, aquí estamos.",
        "¡Mil gracias por el apoyo! 😊",
    ],
    "compra": [
        "¡Gracias por tu interés! 😊 Escríbenos por WhatsApp al " + WHATSAPP + " y te damos precio cerrado sin compromiso.",
        "¡Claro que sí! 🙌 Mándanos un WhatsApp al " + WHATSAPP + " y lo vemos juntos.",
    ],
}


def elegir(categoria, cid):
    lista = PLANTILLAS.get(categoria) or PLANTILLAS["general"]
    n = int(hashlib.sha1(str(cid).encode()).hexdigest(), 16)
    return lista[n % len(lista)]


def respuesta_para(accion, motivo, contexto, cid):
    if accion == "responder_y_avisar":
        return elegir("compra", cid)
    if accion == "responder":
        if motivo == "voto":
            return elegir("encuesta", cid)
        if motivo == "etiqueta":
            return elegir("regalo" if contexto == "regalo" else "etiqueta", cid)
        return elegir(motivo, cid)  # emoji o el contexto de la publicacion
    return None

# ---------------------------------------------------------------- estado

def leer_estado():
    try:
        with open(ESTADO, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"tratados": {}}


def guardar_estado(est):
    limite = (datetime.now(timezone.utc) - timedelta(days=45)).isoformat()
    est["tratados"] = {k: v for k, v in est["tratados"].items() if v.get("cuando", "") >= limite}
    os.makedirs(os.path.dirname(ESTADO), exist_ok=True)
    with open(ESTADO, "w", encoding="utf-8") as f:
        json.dump(est, f, ensure_ascii=False, indent=1)


def _fecha(s):
    return datetime.strptime(s[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)

# ---------------------------------------------------------------- Instagram

def instagram(env, est, simular, avisos):
    tok, ig = env["META_ACCESS_TOKEN"], env["META_IG_USER_ID"]
    yo = P.get(ig, {"fields": "username", "access_token": tok}).get("username", "")
    ahora = datetime.now(timezone.utc)
    medios = P.get(f"{ig}/media", {"fields": "id,caption,timestamp,permalink,comments_count",
                                    "limit": 30, "access_token": tok}).get("data", [])
    hechas = 0
    for m in medios:
        if _fecha(m["timestamp"]) < ahora - timedelta(days=DIAS_PUBLICACIONES):
            continue
        if not m.get("comments_count"):
            continue
        ctx = contexto_de(m.get("caption", ""))
        coms = P.get(f"{m['id']}/comments", {"fields": "id,text,username,timestamp,replies{username}",
                                              "limit": 50, "access_token": tok}).get("data", [])
        for c in coms:
            cid = c["id"]
            if cid in est["tratados"] or c.get("username") == yo:
                continue
            if any(r.get("username") == yo for r in (c.get("replies") or {}).get("data", [])):
                est["tratados"][cid] = {"cuando": ahora.isoformat(), "accion": "ya_respondido"}
                continue
            if _fecha(c["timestamp"]) < ahora - timedelta(days=DIAS_COMENTARIO):
                continue
            accion, motivo = clasificar(c.get("text", ""), ctx)
            texto = respuesta_para(accion, motivo, ctx, cid)
            linea = f"[Instagram] @{c.get('username')}: «{c.get('text', '')}» — {m.get('permalink')}"
            if accion == "brami":
                if hechas >= MAX_RESPUESTAS:
                    continue
                if simular:
                    print(f"SIMULAR brami -> {linea}")
                else:
                    privado_ok = True
                    try:
                        P.post(f"{ig}/messages", {
                            "recipient": json.dumps({"comment_id": cid}),
                            "message": json.dumps({"text": "¡Hola! Soy Alex, de Brami3D 👋 Aquí tienes el enlace para "
                                                   f"probar la app gratis: {ENLACE_APP} Cualquier duda, me escribes por aquí."}),
                            "access_token": tok})
                    except Exception as e:
                        privado_ok = False
                        print(f"Aviso: el privado a @{c.get('username')} fallo ({str(e)[:160]})")
                    publico = ("¡Hecho! 📩 Te acabo de mandar el enlace por privado." if privado_ok
                               else f"¡Aquí lo tienes! 👉 {ENLACE_APP} Pruébala gratis y me cuentas.")
                    P.post(f"{cid}/replies", {"message": publico, "access_token": tok})
                    print(f"RESPONDIDO (brami, privado={'si' if privado_ok else 'no'}) -> {linea}")
                    time.sleep(2)
                hechas += 1
            elif texto:
                if hechas >= MAX_RESPUESTAS:
                    continue
                if simular:
                    print(f"SIMULAR {motivo} -> {linea}\n      respuesta: {texto}")
                else:
                    P.post(f"{cid}/replies", {"message": texto, "access_token": tok})
                    print(f"RESPONDIDO ({motivo}) -> {linea}")
                    time.sleep(2)
                hechas += 1
            if accion in ("avisar", "responder_y_avisar"):
                extra = " (ya le he dicho que escriba al WhatsApp)" if accion == "responder_y_avisar" else ""
                avisos.append(f"{linea}\n    Motivo: {motivo}{extra}")
                if simular:
                    print(f"SIMULAR aviso -> {linea} ({motivo})")
            if not simular:
                est["tratados"][cid] = {"cuando": ahora.isoformat(), "accion": accion}
    return hechas

# ---------------------------------------------------------------- Facebook (solo lectura)

def facebook(env, est, simular, avisos):
    page = env["META_PAGE_ID"]
    ptok = P.page_token(env)
    ahora = datetime.now(timezone.utc)
    campos = "id,message,from,created_time"
    vistos = []
    # Solo reels: los comentarios del muro (fotos y carruseles) piden `pages_read_user_content`,
    # que este token no tiene (probado el 30-nov-2026).
    for edge, cap in (("video_reels", "description"),):
        try:
            r = P.get(f"{page}/{edge}", {"fields": f"id,{cap},permalink_url,comments.limit(50){{{campos}}}",
                                         "limit": 15, "access_token": ptok})
        except Exception as e:
            print(f"Aviso Facebook {edge}: {str(e)[:160]}")
            continue
        for p in r.get("data", []):
            for c in (p.get("comments") or {}).get("data", []):
                vistos.append((p, c))
    nuevos = 0
    for p, c in vistos:
        cid = c["id"]
        if cid in est["tratados"] or (c.get("from") or {}).get("id") == page:
            continue
        if _fecha(c["created_time"]) < ahora - timedelta(days=DIAS_COMENTARIO):
            continue
        quien = (c.get("from") or {}).get("name", "alguien")
        enlace = p.get("permalink_url") or f"https://www.facebook.com/{p['id']}"
        avisos.append(f"[Facebook] {quien}: «{c.get('message', '')}» — {enlace}\n    Motivo: Facebook aún no deja contestar solo")
        nuevos += 1
        if simular:
            print(f"SIMULAR aviso Facebook -> {quien}: {c.get('message', '')}")
        else:
            est["tratados"][cid] = {"cuando": ahora.isoformat(), "accion": "avisar_fb"}
    return nuevos

# ---------------------------------------------------------------- main

def enviar_aviso(to_addr, asunto, texto):
    import urllib.request
    key = os.environ.get("RESEND_API_KEY") or P.load_env().get("RESEND_API_KEY")
    if not key:
        print("Aviso: falta RESEND_API_KEY, no se envia el correo.")
        return
    esc = texto.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    html = ("<div style='font-family:Segoe UI,system-ui,sans-serif;max-width:760px;margin:auto;'>"
            "<h2 style='color:#1F4FB8;'>Comentarios para contestar tú</h2>"
            f"<pre style='white-space:pre-wrap;font-family:inherit;font-size:15px;line-height:1.5'>{esc}</pre></div>")
    data = json.dumps({"from": "Brami3D Robot <hola@brami3d.app>", "to": [to_addr],
                       "subject": asunto, "text": texto, "html": html}).encode("utf-8")
    req = urllib.request.Request("https://api.resend.com/emails", data=data, method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json",
                                          "User-Agent": "brami3d-comentarios/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        print(f"Correo de aviso enviado (status {r.status}).")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--simular", action="store_true", help="no publica, no envia correo, no guarda estado")
    ap.add_argument("--probar", help="clasifica un texto de ejemplo y muestra la respuesta")
    ap.add_argument("--contexto", default="general")
    ap.add_argument("--email", help="correo al que avisar de lo que debe contestar Alex")
    a = ap.parse_args()

    if a.probar is not None:
        accion, motivo = clasificar(a.probar, a.contexto)
        print(f"accion={accion} motivo={motivo}")
        print(f"respuesta={respuesta_para(accion, motivo, a.contexto, a.probar)}")
        return

    env = P.load_env()
    est = leer_estado()
    avisos = []
    n_ig = instagram(env, est, a.simular, avisos)
    try:
        n_fb = facebook(env, est, a.simular, avisos)
    except Exception as e:
        n_fb = 0
        print(f"Aviso Facebook: {str(e)[:200]}")
    print(f"Instagram: {n_ig} respuesta(s). Facebook: {n_fb} comentario(s) nuevo(s). Avisos: {len(avisos)}.")

    if avisos and a.email and not a.simular:
        cuerpo = ("Estos comentarios los tienes que contestar tú (el robot no improvisa con precios, "
                  "encargos, quejas ni preguntas):\n\n" + "\n\n".join(avisos))
        try:
            enviar_aviso(a.email, f"Brami3D · {len(avisos)} comentario(s) para contestar tú", cuerpo)
        except Exception as e:
            print(f"Aviso: no se pudo enviar el correo ({str(e)[:160]})")
    if not a.simular:
        guardar_estado(est)


if __name__ == "__main__":
    main()

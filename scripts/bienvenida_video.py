#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Bienvenida con vídeo: envía a los usuarios de la app el tutorial de bienvenida
(https://youtu.be/aAl9ciOPreE) vía Resend / Edge Function enviar-doc. Sale de
hola@brami3d.app con responder-a brami3d@gmail.com.

Desde el 2026-12-27 sale sola al confirmar la cuenta (Edge Function `bienvenida`,
sql/039); este script queda para envíos a mano. Mismo mecanismo que encuesta_inactivos.py. La lista se pasa por --to.
Credenciales en ../.env: DEMO_USER / DEMO_PASS (cuenta para autenticar el envío).

Uso:
  python scripts/bienvenida_video.py --to a@b.com c@d.com
  python scripts/bienvenida_video.py --to a@b.com --dry      (previsualiza, no envía)
"""
import os, sys, json, argparse, urllib.request, urllib.error

# La consola de Windows (cp1252) revienta al imprimir emojis; forzamos UTF-8.
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

SUPA_URL = "https://uzgzfxizpoigzcnlunpr.supabase.co"
PUB = "sb_publishable_4gEjOV3kyfh8_I0f861iow__6b1ueIi"
REPLY_TO = "brami3d@gmail.com"

ASUNTO = "Bienvenido a Brami3D: así funciona la app en 3 minutos"
TEXTO = (
    "Hola \U0001f44b\n\n"
    "Gracias por registrarte en Brami3D.\n\n"
    "Hemos preparado un vídeo corto, de 3 minutos, en el que te enseñamos paso a paso "
    "cómo llevar tu taller de impresión 3D con la app: configurar tus impresoras "
    "y filamentos, crear clientes y pedidos, soltar el archivo del laminador "
    "(G-code o 3MF) para calcular el coste y el precio, mandar el presupuesto "
    "para que tu cliente lo acepte con un clic, y cobrar y facturar.\n\n"
    "▶ Mira el vídeo aquí: https://youtu.be/aAl9ciOPreE\n\n"
    "Cuando quieras, entra en la app: https://app.brami3d.app\n\n"
    "Si tienes cualquier duda, responde a este correo y te contestamos personalmente.\n\n"
    "Un saludo,\nEl equipo de Brami3D\nbrami3d.app"
)


def env(k):
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "..", ".env"), encoding="utf-8", errors="ignore") as f:
        for line in f:
            if line.startswith(k + "="):
                return line.split("=", 1)[1].strip()
    return None


def post(url, headers, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST")
    for k, v in headers.items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--to", nargs="+", required=True, help="emails destinatarios")
    ap.add_argument("--dry", action="store_true", help="previsualiza sin enviar")
    a = ap.parse_args()

    print(f"ASUNTO: {ASUNTO}\n{'-'*60}\n{TEXTO}\n{'-'*60}")
    print(f"Destinatarios ({len(a.to)}): {', '.join(a.to)}\n")
    if a.dry:
        print("[dry] No se envió nada.")
        return

    # Envío directo por Resend (como ga_informe.py / informe_redes.py): la
    # contraseña de la demo del .env ya no vale (2026-12-07).
    key = env("RESEND_API_KEY")
    if not key:
        raise SystemExit("Falta RESEND_API_KEY en el .env.")

    for to in a.to:
        st, res = post("https://api.resend.com/emails",
                       {"Authorization": f"Bearer {key}", "Content-Type": "application/json",
                        "User-Agent": "curl/8.4.0"},
                       {"from": "Brami3D <hola@brami3d.app>", "to": [to],
                        "reply_to": REPLY_TO, "subject": ASUNTO, "text": TEXTO})
        ok = 200 <= st < 300 and res.get("id")
        print(f"  {'ENVIADO' if ok else 'FALLO  '} -> {to}"
              + (f"  (id {res['id']})" if ok else f"  : {st} {res.get('message') or res}"))


if __name__ == "__main__":
    main()

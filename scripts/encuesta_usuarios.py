#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Encuesta de opinión a los usuarios de la app (se contesta respondiendo al correo).
Dos versiones: --activos (la usan) y --probaron (se registraron y casi no la usan).
Sale de hola@brami3d.app con responder-a brami3d@gmail.com, vía Resend.

El repo es público: NO escribir aquí nombres ni correos de usuarios, van por parámetro.

Uso:
  python scripts/encuesta_usuarios.py --activos "Ana=a@b.com" --probaron "Luis=c@d.com" \
      --cuando 2027-01-07T15:00:00Z [--dry]     (Resend admite hasta 30 días vista)
  python scripts/encuesta_usuarios.py --cancelar ID [ID ...]
"""
import argparse
from bienvenida_video import env, post, REPLY_TO

FIRMA = "\n\nGracias y un saludo,\nAlex\nBrami3D · brami3d.app"
TEXTOS = {
    "activos": ("¿Qué tal te va con Brami3D?",
        "Hola, {n}:\n\n"
        "Soy Alex, de Brami3D. Veo que usas la app en tu taller y me gustaría saber tu "
        "opinión para mejorarla:\n\n"
        "1. ¿Qué es lo que más te sirve?\n"
        "2. ¿Qué fallo has visto o qué te resulta incómodo?\n"
        "3. ¿Qué echas en falta?\n\n"
        "Responde a este correo con lo que se te ocurra, aunque sea una línea. "
        "Lo leo yo personalmente." + FIRMA),
    "probaron": ("¿Qué te frenó con Brami3D? Me vale con una línea",
        "Hola, {n}:\n\n"
        "Soy Alex, de Brami3D. Te registraste en la app, pero creo que no llegaste a "
        "usarla mucho. ¿Qué te frenó?\n\n"
        "- No vi cómo empezar\n"
        "- Algo me falló\n"
        "- Me faltaba algo que necesitaba\n"
        "- No era lo que buscaba\n"
        "- No he tenido tiempo\n\n"
        "Responde a este correo, con una línea me vale. Y si quieres, te ayudo a dejar "
        "tu taller montado." + FIRMA),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--activos", nargs="*", default=[], help='"Nombre=correo"')
    ap.add_argument("--probaron", nargs="*", default=[], help='"Nombre=correo"')
    ap.add_argument("--cuando", help="fecha ISO en UTC; sin ella sale ya")
    ap.add_argument("--cancelar", nargs="*", default=[], help="ids de Resend programados")
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()

    key = None if a.dry else env("RESEND_API_KEY")
    if not a.dry and not key:
        raise SystemExit("Falta RESEND_API_KEY en el .env.")
    h = {"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": "curl/8.4.0"}

    for i in a.cancelar:
        st, res = post(f"https://api.resend.com/emails/{i}/cancel", h, {})
        print(f"  {'CANCELADO' if 200 <= st < 300 else 'FALLO'} {i} {'' if st < 300 else res}")

    for grupo in ("activos", "probaron"):
        asunto, texto = TEXTOS[grupo]
        for par in getattr(a, grupo):
            nombre, _, correo = par.partition("=")
            if not nombre or "@" not in correo:
                raise SystemExit(f'Formato no válido: "{par}" (es "Nombre=correo")')
            body = {"from": "Alex de Brami3D <hola@brami3d.app>", "to": [correo], "reply_to": REPLY_TO,
                    "subject": asunto, "text": texto.format(n=nombre)}
            if a.cuando:
                body["scheduled_at"] = a.cuando
            if a.dry:
                print(f"--- {correo} · {a.cuando or 'ya'} · {asunto}\n{body['text']}\n")
                continue
            # Clave de idempotencia: repetir la orden el mismo día no duplica el correo.
            st, res = post("https://api.resend.com/emails",
                           {**h, "Idempotency-Key": f"encuesta-{grupo}-{a.cuando}-{correo}"}, body)
            ok = 200 <= st < 300 and res.get("id")
            print(f"  {'PROGRAMADO' if ok and a.cuando else 'ENVIADO' if ok else 'FALLO'} -> {correo} "
                  + (f"(id {res['id']})" if ok else f": {st} {res.get('message') or res}"))


if __name__ == "__main__":
    main()

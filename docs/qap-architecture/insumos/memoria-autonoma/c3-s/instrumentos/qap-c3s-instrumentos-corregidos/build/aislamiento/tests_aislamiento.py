#!/usr/bin/env python3
"""Tests sintéticos de autorización/aislamiento C3-S. Sin material sellado
real: el 'sealed/' de aquí es un directorio temporal con texto de juguete,
y la verificación de manifiesto prueba que ni siquiera se abre (la entrada
sellada apunta a un archivo inexistente y aun así verifica).

Ejecutar: python3 tests_aislamiento.py   (exit 0 = todo PASS)
"""
from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import autorizacion as a  # noqa: E402

AHORA = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)
FUTURO = (AHORA + timedelta(days=1)).isoformat()
PASADO = (AHORA - timedelta(days=1)).isoformat()

RESULTADOS = []


def check(nombre, fn):
    try:
        fn()
    except AssertionError as exc:
        RESULTADOS.append((nombre, False, str(exc)))
    except Exception as exc:  # noqa: BLE001
        RESULTADOS.append((nombre, False, f"excepción inesperada: {exc!r}"))
    else:
        RESULTADOS.append((nombre, True, ""))


def espera_error(tipo, fn, fragmento=""):
    try:
        fn()
    except tipo as exc:
        assert fragmento in str(exc), f"{fragmento!r} no está en {exc!r}"
        return
    raise AssertionError(f"se esperaba {tipo.__name__} y no se lanzó")


def escenario(td: Path):
    """Paquete sintético: instrumento + manifiesto con entrada sellada
    (inexistente en disco a propósito) + autorización válida."""
    raiz = td / "paquete"
    raiz.mkdir()
    instrumento = raiz / "harness.py"
    instrumento.write_text("# instrumento sintético\n", encoding="utf-8")
    h_inst = hashlib.sha256(instrumento.read_bytes()).hexdigest()
    h_sellado_declarado = "0" * 64
    manifiesto = raiz / "MANIFEST.sha256"
    manifiesto.write_text(
        f"{h_inst}  ./harness.py\n"
        f"{h_sellado_declarado}  ./build/referencia/sealed/inexistente.json\n",
        encoding="utf-8")
    auth = td / "autorizacion.json"
    auth.write_text(json.dumps(a.plantilla_autorizacion(
        manifiesto, identidad="autorizante-sintetico", expiracion=FUTURO)),
        encoding="utf-8")
    entrada = raiz / "entrada.json"
    entrada.write_text('{"registros": []}', encoding="utf-8")
    return raiz, manifiesto, auth, entrada


def con_auth(td, manifiesto, **cambios):
    datos = a.plantilla_autorizacion(
        manifiesto, identidad="autorizante-sintetico", expiracion=FUTURO)
    datos.update(cambios)
    ruta = td / "auth-variante.json"
    ruta.write_text(json.dumps(datos), encoding="utf-8")
    return ruta


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        td = Path(tmp)
        raiz, manifiesto, auth, entrada = escenario(td)

        # --- autorización: match sintético ---
        check("match: autorización vinculada al manifiesto pasa", lambda: (
            a.autorizar_ejecucion(auth, manifiesto, entrada, base=raiz, ahora=AHORA)
            ["autorizado"] is True or (_ for _ in ()).throw(AssertionError())))
        check("match: identidad esperada correcta pasa", lambda:
              a.validar_autorizacion(auth, manifiesto, ahora=AHORA,
                                     identidad_esperada="autorizante-sintetico"))

        # --- autorización: mismatches bloquean ---
        check("mismatch: manifest_sha256 distinto bloquea", lambda: espera_error(
            a.AutorizacionError,
            lambda: a.validar_autorizacion(
                con_auth(td, manifiesto, manifest_sha256="f" * 64),
                manifiesto, ahora=AHORA), "no coincide"))
        check("mismatch: alcance distinto bloquea", lambda: espera_error(
            a.AutorizacionError,
            lambda: a.validar_autorizacion(
                con_auth(td, manifiesto, alcance="smoke-desarrollo"),
                manifiesto, ahora=AHORA), "alcance"))
        check("mismatch: expirada bloquea", lambda: espera_error(
            a.AutorizacionError,
            lambda: a.validar_autorizacion(
                con_auth(td, manifiesto, expiracion=PASADO),
                manifiesto, ahora=AHORA), "expirada"))
        check("mismatch: expiración sin zona horaria bloquea", lambda: espera_error(
            a.AutorizacionError,
            lambda: a.validar_autorizacion(
                con_auth(td, manifiesto, expiracion="2027-01-01T00:00:00"),
                manifiesto, ahora=AHORA), "zona horaria"))
        check("mismatch: identidad distinta bloquea", lambda: espera_error(
            a.AutorizacionError,
            lambda: a.validar_autorizacion(auth, manifiesto, ahora=AHORA,
                                           identidad_esperada="otra-persona"),
            "identidad"))
        check("mismatch: sin manifest_sha256 bloquea (archivo no vacío ya no basta)",
              lambda: espera_error(
                  a.AutorizacionError,
                  lambda: a.validar_autorizacion(
                      con_auth(td, manifiesto, manifest_sha256="autorizo"),
                      manifiesto, ahora=AHORA), "manifest_sha256"))
        check("mismatch: autorización inexistente bloquea", lambda: espera_error(
            a.AutorizacionError,
            lambda: a.validar_autorizacion(td / "no-existe.json", manifiesto,
                                           ahora=AHORA), "inexistente"))

        # --- orden: mismatch bloquea ANTES de tocar la entrada ---
        # Entrada sellada e inexistente: si se tocara primero daría
        # AislamientoError; debe dar AutorizacionError.
        check("orden: mismatch bloquea antes de leer entrada/sellado",
              lambda: espera_error(
                  a.AutorizacionError,
                  lambda: a.autorizar_ejecucion(
                      con_auth(td, manifiesto, manifest_sha256="f" * 64),
                      manifiesto, raiz / "sealed" / "no-existe.json",
                      base=raiz, ahora=AHORA), "no coincide"))

        # --- aislamiento de rutas ---
        sellado = raiz / "sealed"
        sellado.mkdir()
        (sellado / "juguete.json").write_text("{}", encoding="utf-8")
        check("aislamiento: entrada dentro de sealed/ rechazada aun con auth válida",
              lambda: espera_error(
                  a.AislamientoError,
                  lambda: a.autorizar_ejecucion(
                      auth, manifiesto, sellado / "juguete.json",
                      base=raiz, ahora=AHORA), "sellada"))
        check("aislamiento: componente sellado en mayúsculas rechazado",
              lambda: espera_error(a.AislamientoError,
                                   lambda: a.resolver_ruta_segura(raiz / "SEALED" / "x")))
        enlace_sellado = raiz / "inocuo.json"
        enlace_sellado.symlink_to(sellado / "juguete.json")
        check("aislamiento: symlink inocuo -> sealed/ rechazado",
              lambda: espera_error(a.AislamientoError,
                                   lambda: a.validar_ruta_entrada(enlace_sellado, base=raiz),
                                   "sellado"))
        fuera = td / "fuera.json"
        fuera.write_text("{}", encoding="utf-8")
        enlace_fuera = raiz / "escape.json"
        enlace_fuera.symlink_to(fuera)
        check("aislamiento: symlink que escapa de la base rechazado",
              lambda: espera_error(a.AislamientoError,
                                   lambda: a.validar_ruta_entrada(enlace_fuera, base=raiz),
                                   "escapa"))
        check("aislamiento: traversal ../ fuera de la base rechazado",
              lambda: espera_error(a.AislamientoError,
                                   lambda: a.validar_ruta_entrada(
                                       raiz / ".." / "fuera.json", base=raiz), "escapa"))
        enlace_interno = raiz / "alias-entrada.json"
        enlace_interno.symlink_to(entrada)
        check("aislamiento: symlink interno no sellado permitido",
              lambda: a.validar_ruta_entrada(enlace_interno, base=raiz))

        # --- manifiesto sin leer sellado ---
        def verifica_sin_sellado():
            r = a.verificar_entradas_manifiesto(manifiesto, raiz)
            assert r["ok"], r
            assert r["verificadas"] == ["./harness.py"], r
            omitidas = r["selladas_omitidas_sin_leer"]
            assert len(omitidas) == 1 and "sealed" in omitidas[0]["nombre"], r
            # La entrada sellada no existe en disco: si se hubiera abierto,
            # habría fallado. Verificar el manifiesto no lee sellado.
        check("manifiesto: verifica instrumentos sin abrir la entrada sellada",
              verifica_sin_sellado)
        check("manifiesto: partición deja sellado solo nombre/hash",
              lambda: (lambda p: len(p["instrumentos"]) == 1
                       and len(p["selladas_solo_nombre_hash"]) == 1
                       or (_ for _ in ()).throw(AssertionError(p)))(
                           a.particionar_manifiesto(manifiesto)))

        # --- paquete de instrumentos ---
        zip_ok = td / "instrumentos.zip"
        with zipfile.ZipFile(zip_ok, "w") as z:
            z.writestr("harness.py", "# sintético")
            z.writestr("MANIFEST.sha256", manifiesto.read_text(encoding="utf-8"))
        check("zip: instrumentos sin sellado pasa (solo namelist)",
              lambda: a.auditar_zip_instrumentos(zip_ok))
        zip_malo = td / "instrumentos-con-sellado.zip"
        with zipfile.ZipFile(zip_malo, "w") as z:
            z.writestr("harness.py", "# sintético")
            z.writestr("build/referencia/sealed/x.json", "{}")
        check("zip: sellado en claro rechazado",
              lambda: espera_error(a.AislamientoError,
                                   lambda: a.auditar_zip_instrumentos(zip_malo),
                                   "sellado en claro"))
        check("zip: traversal en nombres rechazado",
              lambda: espera_error(a.AislamientoError,
                                   lambda: a.auditar_nombres_paquete(["../fuera.py"]),
                                   "traversal"))

    fallos = 0
    for nombre, ok, detalle in RESULTADOS:
        fallos += not ok
        print(f"{'PASS' if ok else 'FAIL'} {nombre}" + (f" -- {detalle}" if detalle else ""))
    print(f"tests_aislamiento: {len(RESULTADOS) - fallos}/{len(RESULTADOS)} PASS")
    return 1 if fallos else 0


if __name__ == "__main__":
    raise SystemExit(main())

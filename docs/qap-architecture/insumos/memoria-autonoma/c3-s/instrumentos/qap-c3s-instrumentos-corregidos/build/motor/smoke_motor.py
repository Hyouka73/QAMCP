#!/usr/bin/env python3
"""Smoke de DESARROLLO del motor empresarial C3-S. NO es dictamen:
no ejecuta evaluacion definitiva, ni 0D, ni el nucleo productivo.
Genera fuentes, transpila, cuenta derivacion de elegibles, corre sondas
muestra (1 por constructo; --sondas-todas para las 288) y mutaciones.
Imprime JSON.
"""
import collections
import json
import os
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)
sys.path.insert(0, os.path.join(AQUI, "apps", "empresarial"))

from app import AppEmpresarial, smoke as smoke_app          # noqa: E402
from evaluador_ir import nivel                              # noqa: E402
from generar_fuentes import generar                         # noqa: E402
from mutaciones import ejecutar_mutaciones                  # noqa: E402
from sondas import ejecutar_sonda, ejecutar_sondas, payload_base  # noqa: E402
from transpiladores import clave_nodo, transpile_fuentes    # noqa: E402

OBLIGACIONES = os.path.join(AQUI, "..", "referencia",
                            "empresarial_obligaciones.json")


def main():
    todas = "--sondas-todas" in sys.argv
    gen = generar()
    with open(os.path.join(AQUI, "apps/empresarial/openapi.json"),
              encoding="utf-8") as f:
        openapi = json.load(f)
    with open(os.path.join(AQUI, "apps/empresarial/schema.sql"),
              encoding="utf-8") as f:
        schema_sql = f.read()
    with open(OBLIGACIONES, encoding="utf-8") as f:
        obs = json.load(f)["obligaciones"]
    elegibles = [o for o in obs if o["elegible"]]

    ir = transpile_fuentes(openapi, schema_sql)
    por_clave = {}
    for n in ir:
        k = (n["familia_fuente"], n["entidad"], n["constructo"]) \
            if n["constructo"] == "additional_properties" else clave_nodo(n)
        por_clave.setdefault(k, []).append(n)

    derivadas = nodo_exacto = 0
    diferencias = []
    for o in elegibles:
        r = o["regla"]
        k = (o["familia_fuente"], r["entidad"], o["constructo"]) \
            if o["constructo"] == "additional_properties" else (
                o["familia_fuente"], r["entidad"], r["campo"], o["constructo"])
        ns = por_clave.get(k, [])
        if len(ns) != 1:
            diferencias.append({"id": o["id"], "problema":
                                "nodos IR para la clave: %d" % len(ns)})
            continue
        n = ns[0]
        if n["nodo_fuente"] == o["nodo_fuente"]:
            nodo_exacto += 1
        pred = {kk: vv for kk, vv in r["predicado"].items()
                if kk != "ejemplo_valor"}
        dif = {kk: [vv, n["predicado"].get(kk)] for kk, vv in pred.items()
               if n["predicado"].get(kk) != vv}
        # additional_properties: la fuente no declara campo; es la unica
        # diferencia admitida y se reporta, no se oculta
        if set(dif) <= {"campo"} and o["constructo"] == "additional_properties":
            derivadas += 1
            diferencias.append({"id": o["id"], "problema":
                                "campo de additional_properties no declarado "
                                "en la fuente (obligacion: %r)" % r["campo"]})
        elif dif:
            diferencias.append({"id": o["id"], "predicado_difiere": dif})
        else:
            derivadas += 1

    calibracion_desarrollo = {"openapi_json_schema": True, "ddl": True}
    niveles = collections.Counter(nivel(n, calibracion_desarrollo)
                                  for n in ir)

    app = AppEmpresarial()
    if todas:
        sondas, problemas_base = ejecutar_sondas(ir, app, openapi)
    else:
        por_entidad = {}
        for n in ir:
            por_entidad.setdefault(n["entidad"], []).append(n)
        muestra, vistos = [], set()
        for n in sorted(ir, key=lambda x: (x["constructo"],
                                           x["nodo_fuente"])):
            if n["constructo"] not in vistos:
                vistos.add(n["constructo"])
                muestra.append(n)
        sondas, problemas_base = [], {}
        for n in muestra:
            campos = list(openapi["components"]["schemas"]
                          [n["entidad"] + "Input"]["properties"])
            payload, contexto, problemas = payload_base(
                n["entidad"], por_entidad[n["entidad"]], campos)
            if problemas:
                problemas_base[n["entidad"]] = problemas
            sondas.append(ejecutar_sonda(n, app, payload, contexto,
                                         por_entidad[n["entidad"]]))
    mutaciones = ejecutar_mutaciones(openapi, schema_sql, ir)

    print(json.dumps({
        "smoke_motor_empresarial": True,
        "nota": "smoke de desarrollo, NO dictamen; sin evaluacion definitiva, "
                "sin 0D, sin nucleo productivo",
        "generacion": gen,
        "app": smoke_app(),
        "obligaciones": {"total": len(obs), "elegibles": len(elegibles),
                         "inelegibles_discovery_only":
                             len(obs) - len(elegibles)},
        "ir": {"nodos": len(ir),
               "por_familia": dict(collections.Counter(
                   n["familia_fuente"] for n in ir)),
               "no_parseados": [n["nodo_fuente"] for n in ir
                                if n["predicado"]["operador"] == "no_parseado"],
               "niveles_con_calibracion_bool_ignorada_fail_closed": dict(niveles),
               "niveles_sin_calibracion": dict(collections.Counter(
                   nivel(n) for n in ir))},
        "derivacion_elegibles": {
            "derivadas": derivadas, "de": len(elegibles),
            "nodo_fuente_exacto": nodo_exacto,
            "diferencias": diferencias},
        "sondas": {"modo": "todas" if todas else "muestra_1_por_constructo",
                   "n": len(sondas),
                   "clasificacion": dict(collections.Counter(
                       s["clasificacion"] for s in sondas)),
                   "no_bound_compliant": [s for s in sondas
                                          if s["clasificacion"]
                                          != "bound_compliant"],
                   "problemas_payload_base": problemas_base},
        "mutaciones": {"n": len(mutaciones),
                       "detectadas": sum(1 for m in mutaciones
                                         if m["detectada"]),
                       "detalle": mutaciones},
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

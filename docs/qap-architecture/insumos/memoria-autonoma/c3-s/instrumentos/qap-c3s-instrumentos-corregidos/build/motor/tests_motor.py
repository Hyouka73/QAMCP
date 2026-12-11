#!/usr/bin/env python3
"""Tests de DESARROLLO del motor corregido (carril B).

Casos inventados e independientes: ninguna fuente, politica ni app del
paquete C3-S. No ejecuta C3-S ni toca el nucleo; umbrales intactos (aqui
no hay umbrales). Ejecutable: python3 tests_motor.py -> JSON + exit 0/1.
"""
import copy
import hashlib
import json
import os
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)

from evaluador_ir import (evaluar, identidad_evaluador,  # noqa: E402
                          identidad_transpilador, nivel,
                          registro_calibracion, verificar_certificado)
from transpiladores import (transpile_ddl, transpile_openapi,  # noqa: E402
                            transpile_policy_as_code)

N = 0
FALLOS = []


def check(nombre, cond, detalle=""):
    global N
    N += 1
    if not cond:
        FALLOS.append({"test": nombre, "detalle": str(detalle)[:400]})


def hash_obj(obj):
    return hashlib.sha256(json.dumps(
        obj, sort_keys=True, ensure_ascii=False,
        separators=(",", ":")).encode("utf-8")).hexdigest()


def calibracion(*familias):
    cal = {}
    for fam in familias:
        cal.update(registro_calibracion(
            fam, hashlib.sha256(("evidencia-desarrollo-" + fam)
                                .encode()).hexdigest()))
    return cal


def confianza_para(nodo, fuente_hash):
    return {"transpilador_id": identidad_transpilador(),
            "evaluador_id": identidad_evaluador(),
            "fuente_hash": fuente_hash}


# ---------- fuentes inventadas ----------
SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["cantidad", "estado"],
    "properties": {
        "cantidad": {"type": "integer", "minimum": 1, "maximum": 10},
        "estado": {"type": "string", "enum": ["abierta", "cerrada"]},
        "nota": {"type": "string", "maxLength": 20},
    },
    "allOf": [{"if": {"properties": {"rol": {"const": "supervisor"}}},
               "then": {"properties": {"cantidad": {"maximum": 3}}}}],
}
OPENAPI = {"paths": {"/reservas": {"post": {"requestBody": {"content": {
    "application/json": {"schema": {
        "$ref": "#/components/schemas/ReservaInput"}}}}}}},
    "components": {"schemas": {"ReservaInput": SCHEMA}}}
DDL = """CREATE TABLE reserva (
  id INTEGER NOT NULL,
  codigo TEXT NOT NULL,
  CONSTRAINT ck_reserva_codigo_unique_simple UNIQUE (codigo),
  CONSTRAINT ck_reserva_cantidad_check_rango CHECK (cantidad BETWEEN 1 AND 10)
);
"""
POLICY = {
    "id": "acceso-documento-dev", "version": "1", "entidad": "documento",
    "combinador": "deny_overrides", "default": "deny",
    "reglas": [
        {"id": "permit-editor", "efecto": "permit",
         "subject": {"roles": ["editor", "admin"]}, "action": ["read", "write"],
         "resource": {"tipo": "documento"},
         "condiciones": [
             {"atributo": "resource.nivel", "operador": "<=", "valor": 3},
             {"atributo": "context.tenant", "operador": "==",
              "valor": "tenant-dev"},
             {"atributo": "context.fecha", "operador": "entre",
              "valor": ["2026-01-01", "2026-12-31"]}]},
        {"id": "deny-archivado", "efecto": "deny", "action": "write",
         "condiciones": [{"atributo": "resource.estado", "operador": "in",
                          "valores": ["archivado", "sellado"]},
                         {"atributo": "subject.rol", "operador": "not_in",
                          "valores": ["admin"]}]},
    ],
}
POLICY_SOLO_PERMITS = {
    "id": "lectura-dev", "version": "1", "entidad": "documento",
    "combinador": "deny_overrides", "default": "deny",
    "reglas": [
        {"id": "p-lector", "efecto": "permit", "subject": {"rol": "lector"},
         "action": "read"},
        {"id": "p-auditor", "efecto": "permit", "subject": {"rol": "auditor"},
         "action": "read"},
    ],
}

nodos_oa = transpile_openapi(OPENAPI)
nodos_ddl = transpile_ddl(DDL)
nodos_pol = transpile_policy_as_code(POLICY)
CAL = calibracion("openapi_json_schema", "ddl", "policy_as_code")


def buscar(nodos, constructo, campo="__any__"):
    return next(n for n in nodos if n["constructo"] == constructo
                and (campo == "__any__" or n["campo"] == campo))


# ---------- (1) S2 valido: prueba verificada contra ancla independiente --
rango = buscar(nodos_oa, "rango_numerico", "cantidad")
# fuente_hash calculado en el test desde la fuente inventada, no del nodo
fh_oa = hash_obj({"tipo": "openapi_schema", "endpoint": "/reservas",
                  "schema_nombre": "ReservaInput", "schema": SCHEMA})
conf = confianza_para(rango, fh_oa)
prueba = verificar_certificado(rango, conf)
check("s2_prueba_verificada", prueba["estado"] == "verificada", prueba)
check("s2_metodo_simbolico", prueba["metodo_prueba"] ==
      "normalizacion_simbolica" and prueba["sondas"] >= 4, prueba)
r = evaluar(rango, {"payload": {"cantidad": 5}}, CAL, conf)
check("s2_pass", (r["nivel"], r["decision"], r["veredicto"],
                  r["cuenta_obligacion_completa"]) ==
      ("S2", "accept", "PASS", True), r)
r = evaluar(rango, {"payload": {"cantidad": 99}}, CAL, conf)
check("s2_fail", (r["nivel"], r["decision"], r["veredicto"]) ==
      ("S2", "reject", "FAIL"), r)
enum = buscar(nodos_oa, "enum", "estado")
prueba_enum = verificar_certificado(enum, confianza_para(enum, fh_oa))
check("s2_enum_finito_exhaustivo",
      prueba_enum["estado"] == "verificada"
      and prueba_enum["metodo_prueba"] == "dominio_finito_exhaustivo"
      and prueba_enum["sondas"] == 3, prueba_enum)  # 2 valores + centinela
# sin ancla: consistente pero maximo S1, no cuenta obligacion completa
r = evaluar(rango, {"payload": {"cantidad": 5}}, CAL)
check("sin_ancla_maximo_s1", r["nivel"] == "S1"
      and r["prueba"]["estado"] == "sin_ancla"
      and not r["cuenta_obligacion_completa"], r)
# auto-declaracion de nivel/fragmento no otorga S2 ni cambia relacion
falso = copy.deepcopy(rango)
falso["nivel"] = "S2"
del falso["certificado"], falso["fuente_fragmento"]
check("autodeclaracion_no_s2", nivel(falso, CAL, conf) == "S1")
unique = buscar(nodos_ddl, "unique_simple", "codigo")
falso2 = copy.deepcopy(unique)
falso2["fragmento"] = {"necesario": True, "suficiente": True,
                       "relacion": "equivalente"}
del falso2["certificado"], falso2["fuente_fragmento"]
r = evaluar(falso2, {"payload": {"codigo": "A1", "tenant_id": "t"},
                     "existentes": []}, CAL)
check("fragmento_autodeclarado_ignorado",
      r["relacion"] == "necesario" and r["decision"] == "abstain", r)

# ---------- (1) S2 manipulado: degrada a abstain, nunca PASS/FAIL ----------
def manipulado(nombre, mutar):
    nodo = copy.deepcopy(rango)
    mutar(nodo)
    r = evaluar(nodo, {"payload": {"cantidad": 5}}, CAL, conf)
    check(nombre, r["decision"] == "abstain" and not r["concluyente"]
          and r["nivel"] != "S2" and r["prueba"]["estado"] == "invalida", r)


manipulado("manipulado_ir", lambda n: n["predicado"].update(maximo=1000))
manipulado("manipulado_fuente", lambda n: n["fuente_fragmento"]["schema"]
           ["properties"]["cantidad"].update(maximum=1000))
manipulado("manipulado_certificado", lambda n: n["certificado"].update(
    forma_normal_hash="0" * 64))
manipulado("manipulado_fragmento", lambda n: n["fragmento"].update(
    relacion="necesario", suficiente=False))
manipulado("manipulado_identidad", lambda n: n["certificado"].update(
    transpilador_id="sha256:" + "0" * 64))
# ancla que no coincide con la fuente real
r = evaluar(rango, {"payload": {"cantidad": 5}}, CAL,
            confianza_para(rango, "f" * 64))
check("ancla_fuente_distinta_abstain",
      r["decision"] == "abstain" and r["prueba"]["estado"] == "invalida", r)

# ---------- (2) S1 no calibrado: nunca concluyente ----------
for nombre, cal in [("sin_calibracion", None),
                    ("bool_autodeclarado", {"openapi_json_schema": True}),
                    ("sin_evidencia", {"openapi_json_schema": {
                        "calibrada": True,
                        "transpilador_id": identidad_transpilador(),
                        "evaluador_id": identidad_evaluador()}})]:
    r = evaluar(rango, {"payload": {"cantidad": 99}}, cal, conf)
    check("s1_no_calibrado_" + nombre,
          r["nivel"] == "S1" and r["decision"] == "abstain"
          and r["veredicto"] == "no_concluyente", r)

# ---------- (2) S1 calibrado: necesario / suficiente / equivalente / ninguno
# necesario (unique): FAIL al violar, abstain al cumplir, no cuenta completa
r = evaluar(unique, {"payload": {"codigo": "A1", "tenant_id": "t"},
                     "existentes": [{"codigo": "A1", "tenant_id": "t"}]}, CAL)
check("s1_necesario_fail", r["decision"] == "reject" and r["concluyente"]
      and not r["cuenta_obligacion_completa"], r)
r = evaluar(unique, {"payload": {"codigo": "A1", "tenant_id": "t"},
                     "existentes": []}, CAL)
check("s1_necesario_cumplir_no_pass", r["decision"] == "abstain", r)
# suficiente (permit entre varias, sin deny): PASS al cumplir, no FAIL
nodos_sp = transpile_policy_as_code(POLICY_SOLO_PERMITS)
permit = next(n for n in nodos_sp if n["constructo"] == "policy_permit")
caso_lector = {"subject": {"rol": "lector"}, "action": "read"}
r = evaluar(permit, caso_lector, CAL)
check("s1_suficiente_pass", r["relacion"] == "suficiente"
      and r["decision"] == "accept"
      and not r["cuenta_obligacion_completa"], r)
r = evaluar(permit, {"subject": {"rol": "otro"}, "action": "read"}, CAL)
check("s1_suficiente_violar_no_fail", r["decision"] == "abstain", r)
# equivalente S1 calibrado sin ancla: ambos sentidos en alcance, nivel S1
r = evaluar(rango, {"payload": {"cantidad": 99}}, CAL)
check("s1_equivalente_fail", r["nivel"] == "S1"
      and r["decision"] == "reject"
      and not r["cuenta_obligacion_completa"], r)
# ninguno (permit bajo deny-overrides): nunca concluyente por si solo
permit_pol = next(n for n in nodos_pol
                  if n["constructo"] == "policy_permit")
caso_ok = {"subject": {"rol": "editor"}, "action": "read",
           "resource": {"tipo": "documento", "nivel": 2, "estado": "vigente"},
           "contexto": {"tenant": "tenant-dev", "fecha": "2026-06-15"}}
r = evaluar(permit_pol, caso_ok, CAL)
check("s1_ninguno_no_concluyente", r["relacion"] == "ninguno"
      and r["decision"] == "abstain", r)
# necesario (deny): FAIL si dispara, abstain si no
deny_pol = next(n for n in nodos_pol if n["constructo"] == "policy_deny")
caso_deny = copy.deepcopy(caso_ok)
caso_deny.update(action="write")
caso_deny["resource"]["estado"] = "archivado"
r = evaluar(deny_pol, caso_deny, CAL)
check("s1_deny_necesario_fail", r["relacion"] == "necesario"
      and r["decision"] == "reject"
      and not r["cuenta_obligacion_completa"], r)
r = evaluar(deny_pol, caso_ok, CAL)
check("s1_deny_no_dispara_abstain", r["decision"] == "abstain", r)
# fuera de alcance: condicional que no aplica no es PASS
cond = buscar(nodos_oa, "condicional_if_then", "cantidad")
r = evaluar(cond, {"payload": {"cantidad": 99},
                   "contexto": {"rol": "lector"}}, CAL)
check("fuera_de_alcance_abstain", r["decision"] == "abstain"
      and r["alcance"] == "fuera", r)
r = evaluar(cond, {"payload": {"cantidad": 99},
                   "contexto": {"rol": "supervisor"}}, CAL)
check("condicional_en_alcance_fail", r["decision"] == "reject", r)

# ---------- (3) policy_as_code: decision completa y no_parseado ----------
decision = buscar(nodos_pol, "policy_decision")
fh_pol = hash_obj({"tipo": "policy_as_code", "politica": POLICY})
conf_pol = confianza_para(decision, fh_pol)
r = evaluar(decision, caso_ok, CAL, conf_pol)
check("policy_s2_permit", (r["nivel"], r["decision"],
                           r["cuenta_obligacion_completa"]) ==
      ("S2", "accept", True), r)
r = evaluar(decision, caso_deny, CAL, conf_pol)
check("policy_deny_overrides", r["decision"] == "reject"
      and r["nivel"] == "S2", r)
caso_admin = copy.deepcopy(caso_deny)
caso_admin["subject"]["rol"] = "admin"  # not_in admin: deny no dispara
r = evaluar(decision, caso_admin, CAL, conf_pol)
check("policy_condicional_not_in", r["decision"] == "accept", r)
for nombre, cambio in [
        ("rol_no_autorizado", lambda c: c["subject"].update(rol="lector")),
        ("tenant_ajeno", lambda c: c["contexto"].update(tenant="otro")),
        ("nivel_excedido", lambda c: c["resource"].update(nivel=9)),
        ("fuera_vigencia", lambda c: c["contexto"].update(
            fecha="2027-06-15")),
        ("accion_no_permitida", lambda c: c.update(action="delete"))]:
    caso = copy.deepcopy(caso_ok)
    cambio(caso)
    r = evaluar(decision, caso, CAL, conf_pol)
    check("policy_default_deny_" + nombre, r["decision"] == "reject", r)
caso_sin_nivel = copy.deepcopy(caso_ok)
del caso_sin_nivel["resource"]["nivel"]
r = evaluar(decision, caso_sin_nivel, CAL, conf_pol)
check("policy_indeterminado_abstain", r["decision"] == "abstain"
      and r["alcance"] == "indeterminado", r)
# no parseado fail-closed: operador desconocido y combinador no soportado
pol_mala = copy.deepcopy(POLICY)
pol_mala["reglas"][0]["condiciones"].append(
    {"atributo": "subject.rol", "operador": "regex_magica", "valor": "x"})
nodos_malos = transpile_policy_as_code(pol_mala)
dec_mala = buscar(nodos_malos, "policy_decision")
r = evaluar(dec_mala, caso_ok, CAL)
check("policy_no_parseado_s0", dec_mala["predicado"]["operador"] ==
      "no_parseado" and r["nivel"] == "S0" and r["decision"] == "abstain", r)
pol_mala2 = dict(POLICY, combinador="permit_overrides")
dec_mala2 = buscar(transpile_policy_as_code(pol_mala2), "policy_decision")
check("policy_combinador_no_soportado_no_parseado",
      dec_mala2["predicado"]["operador"] == "no_parseado", dec_mala2)
# familia policy elegible solo con calibracion/prueba (como las demas)
r = evaluar(decision, caso_ok, None, conf_pol)
check("policy_sin_calibracion_abstain", r["decision"] == "abstain"
      and r["nivel"] == "S1", r)
# DDL constraint desconocida visible como no_parseado, no omitida
ddl_raro = DDL.replace("UNIQUE (codigo)", "CHECK (codigo GLOB 'A*')")
nodos_raros = transpile_ddl(ddl_raro)
check("ddl_no_parseado_visible", any(
    n["predicado"]["operador"] == "no_parseado" for n in nodos_raros),
    [n["nodo_fuente"] for n in nodos_raros])

print(json.dumps({"tests_motor": N, "fallos": len(FALLOS),
                  "detalle_fallos": FALLOS,
                  "nodos": {"openapi": len(nodos_oa), "ddl": len(nodos_ddl),
                            "policy": len(nodos_pol)}},
                 ensure_ascii=False, indent=2))
sys.exit(1 if FALLOS else 0)

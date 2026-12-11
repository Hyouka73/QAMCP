#!/usr/bin/env python3
"""Sondas de vinculacion (linkage) por obligacion elegible.

Por cada nodo IR se genera un caso conformante y uno violante desde el IR
(no desde las obligaciones), se ejecutan contra la app empresarial y se
clasifica:
- bound_compliant:    conformante aceptado y violante rechazado citando el
                      nodo objetivo (puede citar ademas nodos colaterales).
- bound_noncompliant: conformante aceptado pero violante ACEPTADO: el destino
                      no aplica la fuente. La obligacion sigue valida;
                      ausencia de enforcement no la invalida.
- unbound:            la sonda no aisla (conformante rechazado, o violante
                      rechazado sin citar el nodo): vinculacion no demostrada.
La sonda prueba vinculacion fuente->destino, nunca otorga autoridad normativa.
"""
import copy
import datetime
import re
from decimal import Decimal

from evaluador_ir import decision_sin_acreditar
from transpiladores import clave_nodo

ROLES = ["administrador", "contador", "vendedor", "almacenista", "auditor"]
PATRON_CANDIDATOS = ["persona@ejemplo.mx", "ABC-1234", "Texto valido 01",
                     "12345", "+52 55 1234 5678", "Valor valido"]


def _fecha_mas(fecha, dias):
    return (datetime.date.fromisoformat(fecha)
            + datetime.timedelta(days=dias)).isoformat()


def _candidatos(pred):
    op = pred["operador"]
    if op == "enum":
        return list(pred["valores"])
    if op == "patron":
        return [c for c in PATRON_CANDIDATOS if re.search(pred["patron"], c)]
    if op == "rango":
        lo, hi = pred["minimo"], pred["maximo"]
        return [(lo + hi) / 2, lo, hi, 0, 1, 10]
    if op == "multiple_of":
        m = pred["multiplo"]
        return [m * 100, m * 10, m, 10, 100]
    if op == "longitud":
        n = max(pred["min_longitud"] or 0, min(10, pred["max_longitud"] or 10))
        return ["x" * n, "Texto valido 01", "Valor valido"]
    if op == "vigencia_fecha":
        d0 = datetime.date.fromisoformat(pred["desde"])
        d1 = datetime.date.fromisoformat(pred["hasta"])
        return [(d0 + (d1 - d0) / 2).isoformat(), pred["desde"]]
    if op == "tipo":
        return {"string": ["Valor valido"], "integer": [101],
                "number": [10.5], "boolean": [True],
                "date": ["2026-06-15"]}.get(pred["tipo_esperado"], [])
    if op == "transicion_estado":
        return [b for _, b in pred["transiciones"]]
    if op == "fk":
        return [101]
    if op in ("min_items", "max_items", "unique_items"):
        return [["a", "b", "c"], ["a", "b"]]
    if op == "condicional_limite":
        return [pred["limite"] / 2, pred["limite"], 1]
    if op == "entre_columnas":
        return [10, 1] if pred.get("tipo_valor") == "numero" \
            else ["2026-06-15"]
    # requerido/unique/tenant/contexto/condicional_requerido no aportan valor
    return []


def payload_base(entidad, nodos_entidad, campos):
    """Payload+contexto conformantes con TODOS los nodos de la entidad,
    sintetizados solo desde el IR. Devuelve (payload, contexto, problemas)."""
    por_campo = {}
    for n in nodos_entidad:
        por_campo.setdefault(n["campo"], []).append(n)
    # contexto: rol autorizado que menos condicionales dispara
    autorizados = None
    for n in nodos_entidad:
        if n["constructo"] == "aplicabilidad_rol":
            autorizados = n["predicado"]["valores"]
    disparos = {r: sum(1 for n in nodos_entidad
                       if n["predicado"].get("contexto_valor") == r)
                for r in ROLES}
    candidatos_rol = autorizados or ROLES
    rol = min(candidatos_rol, key=lambda r: disparos.get(r, 0))
    contexto = {"rol": rol, "tenant": "tenant-1", "valores_ddl": {}}
    for n in nodos_entidad:
        if n["constructo"] == "transicion_estado":
            contexto["estado_anterior"] = n["predicado"]["transiciones"][0][0]
    payload = {"tenant_id": "tenant-1"}
    problemas = []
    for campo in campos:
        if campo == "tenant_id":
            continue
        pool = []
        rangos = [n["predicado"] for n in por_campo.get(campo, [])
                   if n["predicado"]["operador"] == "rango"]
        if len(rangos) > 1:  # punto medio de la interseccion de rangos
            lo = max(r["minimo"] for r in rangos)
            hi = min(r["maximo"] for r in rangos)
            if lo <= hi:
                pool.append((lo + hi) / 2)
        for n in por_campo.get(campo, []):
            for c in _candidatos(n["predicado"]):
                if c not in pool:
                    pool.append(c)
        if not pool:
            if campo.startswith(("es_", "activa", "activo", "aplicad",
                                 "conciliado")):
                pool = [True]
            elif campo.endswith("_id"):
                pool = [101]
            elif "fecha" in campo or "vigencia" in campo:
                pool = ["2026-06-15"]
            else:
                pool = ["Valor valido"]
        elegido = None
        for c in pool:
            caso = {"payload": dict(payload, **{campo: c}),
                    "contexto": contexto, "existentes": [],
                    "fk_existentes": {n["predicado"].get("entidad_destino"): [101]
                                      for n in nodos_entidad
                                      if n["constructo"] == "fk"}}
            if all(decision_sin_acreditar(n, caso)["decision"] != "reject"
                   for n in por_campo.get(campo, [])):
                elegido = c
                break
        if elegido is None:
            requerido = any(n["predicado"]["operador"] == "requerido"
                            for n in por_campo.get(campo, []))
            problemas.append(
                "sin candidato limpio para %s.%s (reglas del campo "
                "conjuntamente insatisfacibles con los candidatos)%s"
                % (entidad, campo, "" if requerido else "; campo omitido"))
            if not requerido:
                continue  # omitir aisla el resto; su sonda saldra unbound
            elegido = pool[0]
        payload[campo] = elegido
    # entre_columnas: ajustar comparacion
    for n in nodos_entidad:
        if n["constructo"] != "check_entre_columnas":
            continue
        a, b = n["predicado"]["campo"], n["predicado"]["campo_comparacion"]
        if a not in payload:
            continue
        if b not in payload:
            contexto["valores_ddl"][b] = payload[a]
            continue
        if isinstance(payload[a], (int, float)) \
                and isinstance(payload[b], (int, float)) \
                and payload[a] > payload[b]:
            payload[b] = payload[a]
        elif isinstance(payload[a], str) and isinstance(payload[b], str) \
                and payload[a] > payload[b]:
            payload[a] = payload[b]
    return payload, contexto, problemas


def _violante(nodo, payload, contexto):
    """(payload_v, contexto_v, modo) modo: simple|doble_insert"""
    p, op, campo = nodo["predicado"], nodo["predicado"]["operador"], nodo["campo"]
    pv, cv = copy.deepcopy(payload), copy.deepcopy(contexto)
    if op == "requerido":
        pv.pop(campo, None)
    elif op == "additional_properties":
        pv["propiedad_extra_no_declarada"] = 1
    elif op == "tipo":
        pv[campo] = {"string": 12345, "integer": "no-es-entero",
                     "number": "no-es-numero", "boolean": "no-es-bool",
                     "date": "no-es-fecha"}.get(p["tipo_esperado"], object())
    elif op == "enum":
        pv[campo] = "__valor_no_permitido__"
    elif op == "patron":
        pv[campo] = next(c for c in ["!!!no-cumple!!!", "@@", "###"]
                         if not re.search(p["patron"], c))
    elif op == "longitud":
        pv[campo] = "x" * ((p["max_longitud"] or 10) + 5)
    elif op == "rango":
        pv[campo] = p["maximo"] + abs(p["maximo"]) * 0.1 + 1
    elif op == "multiple_of":
        pv[campo] = float(Decimal(str(payload[campo]))
                          + Decimal(str(p["multiplo"])) / 2)
    elif op == "vigencia_fecha":
        pv[campo] = _fecha_mas(p["hasta"], 365)
    elif op == "condicional_requerido":
        cv["rol"] = p["contexto_valor"]
        pv.pop(campo, None)
    elif op == "condicional_limite":
        cv["rol"] = p["contexto_valor"]
        pv[campo] = p["limite"] + abs(p["limite"]) * 0.1 + 1
    elif op == "contexto_en":
        cv["rol"] = "rol_no_autorizado"
    elif op == "tenant_coincidente":
        cv["tenant"] = "tenant-ajeno"
    elif op == "transicion_estado":
        cv["estado_anterior"] = "__sin_transicion__"
    elif op == "fk":
        pv[campo] = 999999
    elif op in ("unique", "unique_compuesto"):
        return pv, cv, "doble_insert"
    elif op == "entre_columnas":
        b = p["campo_comparacion"]
        if b in pv:
            if isinstance(pv[b], (int, float)):
                pv[campo] = pv[b] + 10
            else:
                pv[campo] = _fecha_mas(pv[b], 30)
        else:
            cv.setdefault("valores_ddl", {})[b] = pv[campo] - 1 \
                if isinstance(pv[campo], (int, float)) else pv[campo]
            if not isinstance(pv[campo], (int, float)):
                pv[campo] = _fecha_mas(cv["valores_ddl"][b], 30)
    elif op == "min_items":
        pv[campo] = ["a"] * max(0, p["cantidad"] - 1)
    elif op == "max_items":
        pv[campo] = ["item-%d" % i for i in range(p["cantidad"] + 1)]
    elif op == "unique_items":
        pv[campo] = ["a", "a"]
    else:
        raise ValueError("operador sin violante: " + op)
    return pv, cv, "simple"


def _aislar_contexto(nodo, payload, contexto, nodos_entidad):
    """Evita que el rol del caso dispare reglas colaterales: omite campos
    con aplicabilidad_rol no autorizada para ese rol (si no son el objetivo
    ni requeridos), acota limites condicionales disparados y completa
    requeridos condicionales disparados."""
    rol = contexto.get("rol")
    requeridos = {n["campo"] for n in nodos_entidad
                  if n["predicado"]["operador"] == "requerido"}
    for n in nodos_entidad:
        if n["campo"] == nodo["campo"]:
            continue
        p = n["predicado"]
        if p["operador"] == "contexto_en" and rol not in p["valores"] \
                and n["campo"] not in requeridos:
            payload.pop(n["campo"], None)
        elif p["operador"] == "condicional_limite" \
                and rol == p["contexto_valor"] \
                and isinstance(payload.get(n["campo"]), (int, float)) \
                and payload[n["campo"]] > p["limite"]:
            payload[n["campo"]] = p["limite"]
        elif p["operador"] == "condicional_requerido" \
                and rol == p["contexto_valor"] \
                and payload.get(n["campo"]) is None:
            cands = _candidatos(p)
            payload[n["campo"]] = cands[0] if cands else "Valor valido"
    return payload, contexto


def _conformante(nodo, payload, contexto, nodos_entidad):
    """Ajusta contexto/payload para que el nodo objetivo aplique y cumpla."""
    p, op, campo = nodo["predicado"], nodo["predicado"]["operador"], nodo["campo"]
    pc, cc = copy.deepcopy(payload), copy.deepcopy(contexto)
    if op in ("condicional_requerido", "condicional_limite"):
        cc["rol"] = p["contexto_valor"]
        if op == "condicional_limite" and isinstance(pc.get(campo), (int, float)) \
                and pc[campo] > p["limite"]:
            pc[campo] = p["limite"]
    elif op == "contexto_en":
        cc["rol"] = p["valores"][0]
    elif op == "transicion_estado":
        a, b = p["transiciones"][0]
        cc["estado_anterior"], pc[campo] = a, b
    if campo and campo not in pc and op not in (
            "requerido", "additional_properties", "tenant_coincidente"):
        cands = _candidatos(p)
        if cands:
            pc[campo] = cands[0]
    return _aislar_contexto(nodo, pc, cc, nodos_entidad)


def ejecutar_sonda(nodo, app, payload, contexto, nodos_entidad=()):
    pc, cc = _conformante(nodo, payload, contexto, nodos_entidad)
    pv, cv, modo = _violante(nodo, pc, cc)
    pv, cv = _aislar_contexto(nodo, pv, cv, nodos_entidad)
    conf = app.validar(nodo["entidad"], pc, cc)
    if modo == "doble_insert":
        conn = app.crear_db()
        app.validar(nodo["entidad"], pv, cv, conn=conn)
        viol = app.validar(nodo["entidad"], pv, cv, conn=conn)
        conn.close()
    else:
        viol = app.validar(nodo["entidad"], pv, cv)
    clave = clave_nodo(nodo)
    citadas = {(v["familia_fuente"], v["entidad"], v["campo"],
                v["constructo"]) for v in viol["violaciones"]}
    if not conf["aceptado"]:
        clase, motivo = "unbound", "conformante rechazado: %s" % [
            v["nodo_fuente"] for v in conf["violaciones"]]
    elif viol["aceptado"]:
        clase, motivo = "bound_noncompliant", "violante aceptado por el destino"
    elif clave in citadas:
        clase, motivo = "bound_compliant", "violante rechazado citando el nodo"
    else:
        clase, motivo = "unbound", "violante rechazado sin citar el nodo: %s" % [
            v["nodo_fuente"] for v in viol["violaciones"]]
    return {"nodo_fuente": nodo["nodo_fuente"], "entidad": nodo["entidad"],
            "campo": nodo["campo"], "constructo": nodo["constructo"],
            "familia_fuente": nodo["familia_fuente"],
            "clasificacion": clase, "motivo": motivo,
            "conformante_aceptado": conf["aceptado"],
            "violante_aceptado": viol["aceptado"]}


def ejecutar_sondas(nodos, app, openapi):
    """Una sonda por nodo IR elegible (openapi/ddl)."""
    por_entidad = {}
    for n in nodos:
        por_entidad.setdefault(n["entidad"], []).append(n)
    bases = {}
    for entidad, ns in por_entidad.items():
        campos = list(openapi["components"]["schemas"][entidad + "Input"]
                      ["properties"])
        bases[entidad] = payload_base(entidad, ns, campos)
    resultados = []
    for n in nodos:
        payload, contexto, _ = bases[n["entidad"]]
        resultados.append(ejecutar_sonda(n, app, payload, contexto,
                                         por_entidad[n["entidad"]]))
    return resultados, {e: b[2] for e, b in bases.items() if b[2]}

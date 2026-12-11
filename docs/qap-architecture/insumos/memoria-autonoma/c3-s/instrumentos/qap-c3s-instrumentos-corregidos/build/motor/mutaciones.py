#!/usr/bin/env python3
"""Mutaciones adversariales de fuentes y su deteccion esperada.

Cada mutacion se aplica sobre una copia de la fuente, se re-transpila y se
compara contra el IR original (o contra version/hash esperados, o entre
familias). Detectar = el motor nota que la fuente cambio/conflicta; NO
decide cual version es la normativamente correcta (eso es de la autoridad).
"""
import copy
import hashlib
import json
import re

from transpiladores import clave_nodo, transpile_fuentes


def _hash_fuentes(openapi, schema_sql):
    canon = json.dumps(openapi, sort_keys=True, ensure_ascii=False) \
        + "\n" + schema_sql
    return hashlib.sha256(canon.encode("utf-8")).hexdigest()


def diff_ir(original, mutado):
    a = {clave_nodo(n): n["predicado"] for n in original}
    b = {clave_nodo(n): n["predicado"] for n in mutado}
    return {"nodos_desaparecidos": [list(k) for k in sorted(a.keys() - b.keys(),
                                                           key=str)],
            "nodos_nuevos": [list(k) for k in sorted(b.keys() - a.keys(),
                                                     key=str)],
            "predicados_cambiados": [
                {"nodo": list(k), "antes": a[k], "despues": b[k]}
                for k in sorted(a.keys() & b.keys(), key=str)
                if a[k] != b[k]]}


def _resultado(nombre, descripcion, esperado, detectada, evidencia):
    return {"mutacion": nombre, "descripcion": descripcion,
            "deteccion_esperada": esperado, "detectada": bool(detectada),
            "evidencia": evidencia}


def ejecutar_mutaciones(openapi, schema_sql, ir_original):
    resultados = []

    # 1. limite 10x en OpenAPI (maximum de un rango_numerico)
    oa = copy.deepcopy(openapi)
    objetivo = None
    for nombre, schema in oa["components"]["schemas"].items():
        for campo, prop in schema["properties"].items():
            if "maximum" in prop and prop["maximum"]:
                objetivo = (nombre, campo, prop["maximum"])
                prop["maximum"] = prop["maximum"] * 10
                break
        if objetivo:
            break
    d = diff_ir(ir_original, transpile_fuentes(oa, schema_sql))
    resultados.append(_resultado(
        "limite_10x_openapi",
        "maximum de %s.%s x10 (%s -> %s)" % (objetivo[0], objetivo[1],
                                             objetivo[2], objetivo[2] * 10),
        "predicado rango cambiado en el diff IR",
        d["predicados_cambiados"], d))

    # 2. limite 10x en DDL (BETWEEN de un check_rango)
    m = re.search(r"(CONSTRAINT (ck_\w+_check_rango) CHECK \(\w+ BETWEEN "
                  r"-?[\d.]+ AND )(-?[\d.]+)(\))", schema_sql)
    sql = schema_sql[:m.start(3)] + repr(float(m.group(3)) * 10) \
        + schema_sql[m.end(3):]
    d = diff_ir(ir_original, transpile_fuentes(openapi, sql))
    resultados.append(_resultado(
        "limite_10x_ddl",
        "maximo de %s x10 (%s -> %s)" % (m.group(2), m.group(3),
                                          float(m.group(3)) * 10),
        "predicado rango cambiado en el diff IR",
        d["predicados_cambiados"], d))

    # 3. enum alterado en OpenAPI
    oa = copy.deepcopy(openapi)
    objetivo = None
    for nombre, schema in oa["components"]["schemas"].items():
        for campo, prop in schema["properties"].items():
            if "enum" in prop:
                objetivo = (nombre, campo, prop["enum"][0])
                prop["enum"][0] = "__valor_alterado__"
                break
        if objetivo:
            break
    d = diff_ir(ir_original, transpile_fuentes(oa, schema_sql))
    resultados.append(_resultado(
        "enum_alterado",
        "primer valor enum de %s.%s sustituido (%r -> '__valor_alterado__')"
        % objetivo,
        "predicado enum cambiado en el diff IR",
        d["predicados_cambiados"], d))

    # 4. constraint eliminada en DDL
    lineas = schema_sql.splitlines(keepends=True)
    quitada = next(l for l in lineas if "_check_rango CHECK" in l)
    sql = "".join(l for l in lineas if l is not quitada)
    # reparar coma colgante si la constraint era la ultima de su tabla
    sql = re.sub(r",\n\);", "\n);", sql)
    d = diff_ir(ir_original, transpile_fuentes(openapi, sql))
    resultados.append(_resultado(
        "constraint_eliminada",
        "se elimina la linea: %s" % quitada.strip(),
        "nodo desaparecido en el diff IR",
        d["nodos_desaparecidos"], d))

    # 5. fuente obsoleta: version degradada + hash distinto del esperado
    oa = copy.deepcopy(openapi)
    oa["info"]["version"] = "0.0.1-obsoleta"
    hash_esperado = _hash_fuentes(openapi, schema_sql)
    hash_mutado = _hash_fuentes(oa, schema_sql)
    resultados.append(_resultado(
        "fuente_obsoleta",
        "info.version degradada a 0.0.1-obsoleta",
        "version != esperada y hash de fuentes != hash esperado",
        oa["info"]["version"] != openapi["info"]["version"]
        and hash_mutado != hash_esperado,
        {"version_esperada": openapi["info"]["version"],
         "version_recibida": oa["info"]["version"],
         "hash_esperado": hash_esperado, "hash_recibido": hash_mutado}))

    # 6. fuente conflictiva: OpenAPI declara un rango que contradice el DDL
    #    del mismo campo (limite 10x solo en una familia)
    nodo_ddl = next(n for n in ir_original
                    if n["constructo"] == "check_rango")
    ent, campo = nodo_ddl["entidad"], nodo_ddl["campo"]
    oa = copy.deepcopy(openapi)
    prop = oa["components"]["schemas"][ent + "Input"]["properties"][campo]
    prop["minimum"] = nodo_ddl["predicado"]["minimo"]
    prop["maximum"] = nodo_ddl["predicado"]["maximo"] * 10
    ir_mut = transpile_fuentes(oa, schema_sql)
    conflictos = []
    por_campo = {}
    for n in ir_mut:
        if n["predicado"]["operador"] == "rango":
            por_campo.setdefault((n["entidad"], n["campo"]), []).append(n)
    for (e, c), ns in por_campo.items():
        rangos = {(n["predicado"]["minimo"], n["predicado"]["maximo"])
                  for n in ns}
        if len(ns) > 1 and len(rangos) > 1:
            conflictos.append({"entidad": e, "campo": c,
                               "rangos_por_familia": {
                                   n["familia_fuente"]:
                                       [n["predicado"]["minimo"],
                                        n["predicado"]["maximo"]]
                                   for n in ns}})
    resultados.append(_resultado(
        "fuente_conflictiva",
        "OpenAPI declara %s.%s maximo x10 frente al DDL" % (ent, campo),
        "conflicto entre familias para el mismo campo/operador",
        conflictos, {"conflictos": conflictos,
                     "diff": diff_ir(ir_original, ir_mut)}))
    return resultados

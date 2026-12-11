#!/usr/bin/env python3
"""Genera openapi.json y schema.sql de la app empresarial desde las obligaciones.

Este es el UNICO modulo del motor que lee obligaciones (para construir la app
desechable). Los transpiladores parsean las fuentes generadas, no este archivo
de obligaciones. Inelegibles (narrativa/otra, regla=None) no generan fuente:
quedan discovery_only en el denominador.

Convenciones de codificacion (declaradas, deterministicas):
- OpenAPI: un keyword por constructo, sin `type` incidental (solo aparece si
  hay obligacion tipo_formato). Constructos sin keyword estandar usan
  extensiones x-roles-autorizados / x-vigencia. Condicional = allOf if/then
  sobre el contexto `rol`.
- DDL (sqlite): constraints nombradas ck_<entidad>_<campo>_<constructo>;
  columnas centinela de contexto _rol/_tenant_contexto/_estado_anterior para
  que sqlite mismo aplique condicional/tenant/transicion; patron via REGEXP
  (funcion registrada por la app). Columnas de comparacion entre_columnas que
  no son campo de la entidad se crean como columna DDL extra sin propiedad API.
"""
import json
import os
import sys

AQUI = os.path.dirname(os.path.abspath(__file__))
OBLIGACIONES = os.path.join(AQUI, "..", "..", "..", "referencia",
                            "empresarial_obligaciones.json")


def cargar_obligaciones(ruta=OBLIGACIONES):
    with open(ruta, encoding="utf-8") as f:
        return json.load(f)["obligaciones"]


def _entidades(obs):
    """entidad -> {proceso, endpoint, campos:[...]} en orden de aparicion."""
    ents = {}
    for o in obs:
        if not o["elegible"]:
            continue
        r = o["regla"]
        e = ents.setdefault(r["entidad"], {"proceso": o["proceso"],
                                           "endpoint": None, "campos": []})
        if o["familia_fuente"] == "openapi_json_schema":
            e["endpoint"] = r["ubicacion_fuente"]["endpoint"]
        if o["constructo"] == "additional_properties":
            e["campos"] = [c for c in r["parametros"]["propiedades_permitidas"]
                           if c != "tenant_id"]
        elif r["campo"] not in e["campos"]:
            e["campos"].append(r["campo"])
    return ents


def generar_openapi(obs):
    ents = _entidades(obs)
    schemas, paths = {}, {}
    for ent, info in ents.items():
        props = {c: {} for c in info["campos"]}
        props["tenant_id"] = {}
        schema = {"type": "object", "properties": props}
        schemas[ent + "Input"] = schema
        paths[info["endpoint"]] = {"post": {
            "operationId": "crear_" + ent,
            "requestBody": {"required": True, "content": {
                "application/json": {"schema": {
                    "$ref": "#/components/schemas/" + ent + "Input"}}}},
            "responses": {"201": {"description": "creado"},
                          "422": {"description": "violacion de regla"}}}}
    for o in obs:
        if not o["elegible"] or o["familia_fuente"] != "openapi_json_schema":
            continue
        r, p, c = o["regla"], o["regla"]["parametros"], o["constructo"]
        schema = schemas[r["entidad"] + "Input"]
        prop = schema["properties"].setdefault(r["campo"], {})
        if c == "tipo_formato":
            prop["type"] = "string" if p["tipo"] == "date" else p["tipo"]
            if p.get("formato"):
                prop["format"] = p["formato"]
        elif c == "patron_regex":
            prop["pattern"] = p["patron"]
        elif c == "enum":
            prop["enum"] = list(p["valores_permitidos"])
        elif c == "one_of":
            prop["oneOf"] = [{"const": v} for v in p["valores_permitidos"]]
        elif c == "longitud_cadena":
            prop["minLength"], prop["maxLength"] = p["min_longitud"], p["max_longitud"]
        elif c == "rango_numerico":
            prop["minimum"], prop["maximum"] = p["minimo"], p["maximo"]
        elif c == "multiple_of":
            prop["multipleOf"] = p["multiple_of"]
        elif c == "min_items":
            prop["minItems"] = p["min_items"]
        elif c == "max_items":
            prop["maxItems"] = p["max_items"]
        elif c == "unique_items":
            prop["uniqueItems"] = True
        elif c == "aplicabilidad_rol":
            prop["x-roles-autorizados"] = list(p["roles_autorizados"])
        elif c == "vigencia_fecha":
            prop["format"] = "date"
            prop["x-vigencia"] = {"desde": p["vigencia_desde"],
                                  "hasta": p["vigencia_hasta"]}
        elif c == "required":
            schema.setdefault("required", []).append(r["campo"])
        elif c == "additional_properties":
            schema["additionalProperties"] = False
        elif c == "condicional_if_then":
            rol = next(iter(p["si"].values()))
            entonces = next(iter(p["entonces"].values()))
            if entonces.get("requerido"):
                then = {"required": [r["campo"]]}
            else:
                then = {"properties": {r["campo"]: {"maximum": entonces["maximo"]}}}
            schema.setdefault("allOf", []).append({
                "if": {"properties": {"rol": {"const": rol}}, "required": ["rol"]},
                "then": then})
        else:
            raise ValueError("constructo openapi no codificado: " + c)
    return {"openapi": "3.1.0",
            "info": {"title": "empresarial (app desechable C3-S)",
                     "version": "1.0.0"},
            "paths": paths,
            "components": {"schemas": schemas}}


def _q(v):
    if isinstance(v, str):
        return "'" + v.replace("'", "''") + "'"
    if isinstance(v, bool):
        return "1" if v else "0"
    return repr(v)


def _tipo_columna(obs_campo):
    for o in obs_campo:
        c, p = o["constructo"], o["regla"]["parametros"]
        if c == "tipo_formato":
            return {"integer": "INTEGER", "number": "REAL"}.get(p["tipo"], "TEXT")
        if c in ("check_rango", "dominio_tipo", "multiple_of", "rango_numerico"):
            return "REAL"
        if c == "fk" or o["regla"]["campo"].endswith("_id"):
            return "INTEGER"
        ej = o["regla"]["predicado"].get("ejemplo_valor")
        if isinstance(ej, bool):
            return "INTEGER"
        if isinstance(ej, int):
            return "INTEGER"
        if isinstance(ej, float):
            return "REAL"
    return "TEXT"


def generar_schema_sql(obs):
    ents = _entidades(obs)
    por_campo = {}
    for o in obs:
        if o["elegible"]:
            por_campo.setdefault((o["regla"]["entidad"], o["regla"]["campo"]),
                                 []).append(o)
    lineas = ["-- schema.sql app empresarial desechable C3-S (sqlite)",
              "-- version-fuente: 1.0.0",
              "PRAGMA foreign_keys = ON;",
              "CREATE TABLE usuario (",
              "  id INTEGER PRIMARY KEY,",
              "  tenant_id TEXT",
              ");"]
    for ent, info in ents.items():
        cols = ["  id INTEGER PRIMARY KEY"]
        not_null = {o["regla"]["campo"] for o in obs
                    if o["elegible"] and o["constructo"] == "not_null"
                    and o["regla"]["entidad"] == ent}
        for campo in info["campos"]:
            tipo = _tipo_columna(por_campo.get((ent, campo), []))
            cols.append("  %s %s%s" % (campo, tipo,
                                       " NOT NULL" if campo in not_null else ""))
        cols.append("  tenant_id TEXT")
        # columnas DDL extra: comparacion entre_columnas sin campo API
        for o in obs:
            if (o["elegible"] and o["constructo"] == "check_entre_columnas"
                    and o["regla"]["entidad"] == ent):
                comp = o["regla"]["predicado"]["campo_comparacion"]
                if comp not in info["campos"]:
                    cols.append("  %s REAL" % comp)
        cols += ["  _rol TEXT", "  _tenant_contexto TEXT",
                 "  _estado_anterior TEXT"]
        for o in obs:
            if (not o["elegible"] or o["familia_fuente"] != "ddl"
                    or o["regla"]["entidad"] != ent):
                continue
            r, p, c = o["regla"], o["regla"]["parametros"], o["constructo"]
            campo = r["campo"]
            nombre = "ck_%s_%s_%s" % (ent, campo, c)
            if c == "not_null":
                continue  # codificado en la definicion de columna
            elif c in ("check_rango", "dominio_tipo"):
                expr = "CHECK (%s BETWEEN %s AND %s)" % (
                    campo, _q(p["minimo"]), _q(p["maximo"]))
            elif c == "check_vigencia":
                expr = "CHECK (%s BETWEEN %s AND %s)" % (
                    campo, _q(p["vigencia_desde"]), _q(p["vigencia_hasta"]))
            elif c == "check_enum":
                expr = "CHECK (%s IN (%s))" % (
                    campo, ", ".join(_q(v) for v in p["valores_permitidos"]))
            elif c == "check_longitud":
                expr = "CHECK (length(%s) BETWEEN %s AND %s)" % (
                    campo, p["min_longitud"], p["max_longitud"])
            elif c == "check_patron":
                expr = "CHECK (%s REGEXP %s)" % (campo, _q(p["patron"]))
            elif c == "check_entre_columnas":
                expr = "CHECK (%s)" % p["check"]
            elif c == "check_condicional":
                rol = next(iter(p["si"].values()))
                entonces = next(iter(p["entonces"].values()))
                if entonces.get("requerido"):
                    expr = ("CHECK (_rol <> %s OR (%s IS NOT NULL AND %s <> ''))"
                            % (_q(rol), campo, campo))
                else:
                    expr = "CHECK (_rol <> %s OR %s <= %s)" % (
                        _q(rol), campo, _q(entonces["maximo"]))
            elif c == "tenant_discriminador":
                expr = "CHECK (tenant_id = _tenant_contexto)"
            elif c == "transicion_estado":
                pares = " OR ".join(
                    "(_estado_anterior = %s AND %s = %s)" % (_q(a), campo, _q(b))
                    for a, b in p["transiciones_permitidas"])
                expr = "CHECK (%s)" % pares
            elif c in ("unique_simple", "unique_compuesto"):
                expr = "UNIQUE (tenant_id, %s)" % campo
            elif c == "fk":
                fk = p["fk"]
                expr = ("FOREIGN KEY (%s) REFERENCES %s(id) "
                        "ON DELETE %s ON UPDATE %s" % (
                            campo, fk["tabla_destino"],
                            fk["accion_borrado"].upper(),
                            fk["accion_actualizacion"].upper()))
            else:
                raise ValueError("constructo ddl no codificado: " + c)
            cols.append("  CONSTRAINT %s %s" % (nombre, expr))
        lineas.append("CREATE TABLE %s (\n%s\n);" % (ent, ",\n".join(cols)))
    return "\n".join(lineas) + "\n"


def generar(ruta_obligaciones=OBLIGACIONES, dir_salida=AQUI):
    obs = cargar_obligaciones(ruta_obligaciones)
    openapi = generar_openapi(obs)
    sql = generar_schema_sql(obs)
    with open(os.path.join(dir_salida, "openapi.json"), "w", encoding="utf-8") as f:
        json.dump(openapi, f, ensure_ascii=False, indent=2, sort_keys=False)
        f.write("\n")
    with open(os.path.join(dir_salida, "schema.sql"), "w", encoding="utf-8") as f:
        f.write(sql)
    return {"obligaciones": len(obs),
            "elegibles": sum(1 for o in obs if o["elegible"]),
            "openapi_schemas": len(openapi["components"]["schemas"]),
            "tablas": sql.count("CREATE TABLE")}


if __name__ == "__main__":
    print(json.dumps(generar(), ensure_ascii=False))

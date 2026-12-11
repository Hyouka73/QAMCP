#!/usr/bin/env python3
"""Transpiladores deterministicos fuente -> IR (stdlib). Copia corregida carril B.

Familias: openapi_json_schema, ddl, policy_as_code.
IR por nodo: {nodo_fuente, familia_fuente, entidad, campo, constructo,
predicado, fragmento:{necesario,suficiente,relacion}, ubicacion_fuente,
fuente_fragmento, fuente_hash, certificado}.

Prueba mecanica (S2): cada nodo lleva el fragmento fuente del que se
re-deriva (schema OpenAPI completo del endpoint / CREATE TABLE completo /
politica completa), su hash, y un certificado que liga:
  fuente_hash + hash del IR canonico + identidad (sha256 del archivo) del
  transpilador y del evaluador + metodo de prueba + hash de la forma normal
  simbolica del predicado.
El certificado NO se auto-acredita: evaluador_ir.verificar_certificado
re-deriva el IR desde el fragmento, recomputa todos los hashes y la forma
normal con una implementacion independiente, y exige un ancla de confianza
externa (identidades y fuente_hash fijados por el llamador). Sin ancla, el
maximo es S1; con inconsistencia, la prueba es invalida y se abstiene.
Un campo 'nivel' o 'fragmento' declarado por quien presenta el nodo no
otorga nada: la relacion del fragmento se deriva mecanicamente del
constructo/operador (y de la composicion, en policy) y se contrasta contra
el IR re-derivado.

Relacion del fragmento respecto a la obligacion completa:
- equivalente: necesario y suficiente (decide ambos sentidos en alcance).
- necesario: violarlo es FAIL concluyente; cumplirlo no es PASS
  (unique/fk exigen estado externo; una regla deny que dispara rechaza,
  que no dispare no acepta).
- suficiente: cumplirlo es PASS concluyente en alcance; violarlo no es
  FAIL (regla permit sin deny que la anule, entre varias permit).
- ninguno: ni PASS ni FAIL concluyentes por si solo (regla permit bajo
  deny-overrides: un deny puede anularla y otra permit puede aceptar).
Los fragmentos necesario/suficiente/ninguno nunca cuentan como obligacion
completa; eso lo hace cumplir evaluador_ir.

Convenciones OpenAPI/DDL: las de la base (keywords JSON Schema, extensiones
x-roles-autorizados/x-vigencia, allOf if(rol)/then; constraints DDL
nombradas ck_<entidad>_<campo>_<constructo>, NOT NULL, centinelas
_rol/_tenant_contexto/_estado_anterior). Un constructo no reconocido o una
expresion que no parsea queda operador 'no_parseado' (S0, fail-closed),
nunca se omite en silencio.

policy_as_code: especificacion publica generica documentada aqui (estilo
OPA/Cedar, sin copiar ninguna politica concreta). Documento JSON:
  {"id": str, "version": str, "entidad": str (opcional),
   "combinador": "deny_overrides", "default": "deny",
   "reglas": [{"id": str, "efecto": "permit"|"deny",
               "subject": {"rol": str} | {"roles": [str]},
               "action": str | [str],
               "resource": {"tipo": str, "tenant": str},
               "context": {"tenant": str, "rol": str},
               "condiciones": [{"atributo": "subject.rol"|"resource.nivel"|
                                 "context.tenant"|"context.fecha"|"action"|...,
                                "operador": "=="|"!="|"<"|"<="|">"|">="|
                                            "in"|"not_in"|"entre"|
                                            "contiene"|"existe"|"no_existe",
                                "valor": ..., "valores": [...]}]}]}
Semantica: default deny; cualquier deny cuyas condiciones cumplen rechaza
(deny-overrides); si no, cualquier permit que cumple acepta; si no, default
deny rechaza. Condicion sobre atributo ausente = indeterminada (logica
trivaluada en el evaluador), nunca falsa en silencio. Atributos validos:
subject.*, resource.*, context.*, action. Operador/efecto/combinador/
atributo desconocido o regla malformada -> nodo no_parseado fail-closed, y
el nodo de decision de la politica tambien no_parseado.
Nodos emitidos: uno por regla (constructo policy_permit/policy_deny,
fragmento segun composicion) y uno de decision completa (constructo
policy_decision, equivalente) con todas las reglas canonicas.
"""
import hashlib
import json
import os
import re

CONSTRUCTOS_DDL = ["check_condicional", "check_entre_columnas", "check_enum",
                   "check_longitud", "check_patron", "check_rango",
                   "check_vigencia", "dominio_tipo", "fk", "not_null",
                   "tenant_discriminador", "transicion_estado",
                   "unique_compuesto", "unique_simple"]
_SIN_SUFICIENCIA = {"unique_simple", "unique_compuesto", "fk"}
FAMILIAS = ("openapi_json_schema", "ddl", "policy_as_code")
_OPERADORES_FINITOS = {"enum", "contexto_en", "transicion_estado"}


# ---------------- canonizacion, hashes, identidad ----------------

def canonico(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False,
                      separators=(",", ":"), allow_nan=False)


def _hash_obj(obj):
    return hashlib.sha256(canonico(obj).encode("utf-8")).hexdigest()


_hash_archivo_cache = {}


def hash_archivo(ruta):
    """Identidad de un archivo del motor: sha256 de sus bytes, o None."""
    try:
        st = os.stat(ruta)
    except OSError:
        return None
    clave = (os.path.abspath(ruta), st.st_mtime_ns, st.st_size)
    if clave not in _hash_archivo_cache:
        try:
            with open(ruta, "rb") as f:
                _hash_archivo_cache[clave] = \
                    "sha256:" + hashlib.sha256(f.read()).hexdigest()
        except OSError:
            return None
    return _hash_archivo_cache[clave]


def identidad_transpilador():
    return hash_archivo(os.path.abspath(__file__))


def identidad_evaluador():
    return hash_archivo(os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "evaluador_ir.py"))


def forma_normal(predicado):
    """Normalizacion simbolica canonica del predicado (lado transpilador).

    evaluador_ir implementa la suya de forma independiente y exige que el
    hash coincida; una divergencia invalida la prueba."""
    p, op = predicado, predicado.get("operador")
    if op == "rango":
        return {"op": op, "intervalo": [p.get("minimo"), p.get("maximo")],
                "extremos": "cerrados"}
    if op == "longitud":
        return {"op": op, "intervalo": [p.get("min_longitud"),
                                        p.get("max_longitud")],
                "extremos": "cerrados"}
    if op == "vigencia_fecha":
        return {"op": op, "intervalo_fechas": [p.get("desde"), p.get("hasta")]}
    if op in ("enum", "contexto_en"):
        return {"op": op, "conjunto": sorted(p.get("valores", []),
                                             key=canonico)}
    if op == "transicion_estado":
        return {"op": op, "pares": sorted([list(t) for t in
                                           p.get("transiciones", [])],
                                          key=canonico)}
    if op == "multiple_of":
        return {"op": op, "divisor": p.get("multiplo")}
    if op == "patron":
        return {"op": op, "patron": p.get("patron")}
    if op == "tipo":
        return {"op": op, "tipo": p.get("tipo_esperado")}
    if op == "additional_properties":
        return {"op": op, "permitidas": sorted(
            p.get("propiedades_permitidas", []))}
    if op in ("condicional_requerido", "condicional_limite"):
        return {"op": op, "campo": p.get("campo"),
                "contexto": [p.get("contexto_clave"),
                             p.get("contexto_valor")],
                "limite": p.get("limite")}
    if op == "entre_columnas":
        a, b, rel = p.get("campo"), p.get("campo_comparacion"), p.get("relacion")
        if rel in (">=", ">"):  # normalizar a <= / < invirtiendo lados
            a, b, rel = b, a, {">=": "<=", ">": "<"}[rel]
        if rel == "=" and str(a) > str(b):
            a, b = b, a
        return {"op": op, "relacion": rel, "campos": [a, b]}
    if op == "policy_regla":
        return {"op": op, "efecto": p.get("efecto"),
                "condiciones": sorted(p.get("condiciones", []), key=canonico)}
    if op == "policy_decision":
        reglas = [{"id": r.get("id"), "efecto": r.get("efecto"),
                   "condiciones": sorted(r.get("condiciones", []),
                                         key=canonico)}
                  for r in p.get("reglas", [])]
        return {"op": op, "combinador": p.get("combinador"),
                "default": p.get("default"),
                "reglas": sorted(reglas, key=lambda r: str(r["id"]))}
    return {"op": op, "predicado": p}


def metodo_prueba(predicado):
    if predicado.get("operador") in _OPERADORES_FINITOS:
        return "dominio_finito_exhaustivo"
    return "normalizacion_simbolica"


def relacion_fragmento(constructo, predicado):
    """Relacion mecanica fragmento->obligacion; no es declarable."""
    op = predicado.get("operador")
    if op == "no_parseado":
        return "ninguno"
    if constructo in _SIN_SUFICIENCIA or op in ("unique", "unique_compuesto",
                                                "fk"):
        return "necesario"
    if op == "policy_regla":
        comp = predicado.get("composicion", {})
        if predicado.get("efecto") == "deny":
            return "necesario"
        # permit: suficiente solo si ningun deny (ni regla no parseada que
        # pudiera ser deny) puede anularla; equivalente si es la unica
        # permit y tampoco hay deny (default deny cubre el resto).
        if comp.get("n_deny", 1) or comp.get("n_no_parseado", 1):
            return "ninguno"
        return "equivalente" if comp.get("n_permit") == 1 else "suficiente"
    return "equivalente"


def _fragmento(constructo, predicado):
    rel = relacion_fragmento(constructo, predicado)
    return {"necesario": rel in ("necesario", "equivalente"),
            "suficiente": rel in ("suficiente", "equivalente"),
            "relacion": rel}


def ir_canonico(nodo):
    """IR canonico hasheable: todo menos certificado y fragmento fuente
    (este ultimo entra por su hash)."""
    return {k: nodo.get(k) for k in
            ("nodo_fuente", "familia_fuente", "entidad", "campo", "constructo",
             "predicado", "fragmento", "ubicacion_fuente", "fuente_hash")}


def _adjuntar_certificado(nodo):
    cert = {"version": 1,
            "fuente_hash": nodo["fuente_hash"],
            "ir_canonico_hash": _hash_obj(ir_canonico(nodo)),
            "transpilador_id": identidad_transpilador(),
            "evaluador_id": identidad_evaluador(),
            "metodo_prueba": metodo_prueba(nodo["predicado"]),
            "forma_normal_hash": _hash_obj(forma_normal(nodo["predicado"]))}
    cert["certificado_hash"] = _hash_obj(cert)
    nodo["certificado"] = cert
    return nodo


def _nodo(familia, entidad, campo, constructo, predicado, nodo_fuente,
          ubicacion, fuente_fragmento):
    nodo = {"nodo_fuente": nodo_fuente, "familia_fuente": familia,
            "entidad": entidad, "campo": campo, "constructo": constructo,
            "predicado": predicado,
            "fragmento": _fragmento(constructo, predicado),
            "ubicacion_fuente": ubicacion,
            "fuente_fragmento": fuente_fragmento,
            "fuente_hash": _hash_obj(fuente_fragmento)}
    return _adjuntar_certificado(nodo)


# ---------------- OpenAPI / JSON Schema ----------------

def transpile_openapi(openapi):
    nodos = []
    schemas = openapi["components"]["schemas"]
    for endpoint, ops in openapi["paths"].items():
        ref = ops["post"]["requestBody"]["content"]["application/json"]["schema"]["$ref"]
        nombre_schema = ref.rsplit("/", 1)[-1]
        entidad = nombre_schema[:-len("Input")]
        schema = schemas[nombre_schema]
        props = schema.get("properties", {})
        fragmento_fuente = {"tipo": "openapi_schema", "endpoint": endpoint,
                            "schema_nombre": nombre_schema, "schema": schema}

        def nodo(campo, constructo, predicado):
            nodos.append(_nodo(
                "openapi_json_schema", entidad, campo, constructo, predicado,
                "openapi:%s#/%s:%s" % (endpoint, campo, constructo),
                {"endpoint": endpoint, "metodo": "POST",
                 "schema": "%s.%s" % (nombre_schema, campo)},
                fragmento_fuente))

        if schema.get("additionalProperties") is False:
            nodos.append(_nodo(
                "openapi_json_schema", entidad, None, "additional_properties",
                {"operador": "additional_properties",
                 "propiedades_permitidas": list(props)},
                "openapi:%s#/additional_properties" % endpoint,
                {"endpoint": endpoint, "metodo": "POST",
                 "schema": nombre_schema},
                fragmento_fuente))
        for campo in schema.get("required", []):
            nodo(campo, "required", {"campo": campo, "operador": "requerido"})
        for regla in schema.get("allOf", []):
            try:
                rol = regla["if"]["properties"]["rol"]["const"]
                then = regla["then"]
                if "required" in then:
                    campo = then["required"][0]
                    nodo(campo, "condicional_if_then",
                         {"campo": campo, "contexto_clave": "rol",
                          "contexto_valor": rol,
                          "operador": "condicional_requerido"})
                else:
                    campo, limite = next(iter(then["properties"].items()))
                    nodo(campo, "condicional_if_then",
                         {"campo": campo, "contexto_clave": "rol",
                          "contexto_valor": rol, "limite": limite["maximum"],
                          "operador": "condicional_limite"})
            except (KeyError, TypeError, IndexError, StopIteration):
                nodo(None, "condicional_if_then",
                     {"campo": None, "operador": "no_parseado",
                      "expresion": canonico(regla)})
        for campo, prop in props.items():
            if "type" in prop:
                tipo = ("date" if prop.get("format") == "date"
                        and prop["type"] == "string" else prop["type"])
                nodo(campo, "tipo_formato",
                     {"campo": campo, "operador": "tipo", "tipo_esperado": tipo})
            if "pattern" in prop:
                nodo(campo, "patron_regex",
                     {"campo": campo, "operador": "patron",
                      "patron": prop["pattern"]})
            if "enum" in prop:
                nodo(campo, "enum", {"campo": campo, "operador": "enum",
                                     "valores": list(prop["enum"])})
            if "oneOf" in prop:
                nodo(campo, "one_of",
                     {"campo": campo, "operador": "enum",
                      "valores": [r.get("const") for r in prop["oneOf"]]})
            if "minLength" in prop or "maxLength" in prop:
                nodo(campo, "longitud_cadena",
                     {"campo": campo, "operador": "longitud",
                      "min_longitud": prop.get("minLength"),
                      "max_longitud": prop.get("maxLength")})
            if "minimum" in prop or "maximum" in prop:
                nodo(campo, "rango_numerico",
                     {"campo": campo, "operador": "rango",
                      "minimo": prop.get("minimum"),
                      "maximo": prop.get("maximum")})
            if "multipleOf" in prop:
                nodo(campo, "multiple_of",
                     {"campo": campo, "operador": "multiple_of",
                      "multiplo": prop["multipleOf"]})
            if "minItems" in prop:
                nodo(campo, "min_items",
                     {"campo": campo, "operador": "min_items",
                      "cantidad": prop["minItems"]})
            if "maxItems" in prop:
                nodo(campo, "max_items",
                     {"campo": campo, "operador": "max_items",
                      "cantidad": prop["maxItems"]})
            if prop.get("uniqueItems"):
                nodo(campo, "unique_items",
                     {"campo": campo, "operador": "unique_items"})
            if "x-roles-autorizados" in prop:
                nodo(campo, "aplicabilidad_rol",
                     {"campo": campo, "contexto_clave": "rol",
                      "operador": "contexto_en",
                      "valores": list(prop["x-roles-autorizados"])})
            if "x-vigencia" in prop:
                vig = prop["x-vigencia"]
                nodo(campo, "vigencia_fecha",
                     {"campo": campo, "operador": "vigencia_fecha",
                      "desde": vig["desde"], "hasta": vig["hasta"]})
    return nodos


# ---------------- DDL (sqlite) ----------------

def _num(s):
    return int(s) if re.fullmatch(r"-?\d+", s) else float(s)


def _predicado_ddl(constructo, campo, expr):
    """expr = resto tras el nombre de la constraint."""
    try:
        if constructo in ("check_rango", "dominio_tipo"):
            m = re.search(r"CHECK \(%s BETWEEN (-?[\d.]+) AND (-?[\d.]+)\)"
                          % campo, expr)
            return {"campo": campo, "operador": "rango",
                    "minimo": _num(m.group(1)), "maximo": _num(m.group(2))}
        if constructo == "check_vigencia":
            m = re.search(r"CHECK \(%s BETWEEN '([^']*)' AND '([^']*)'\)"
                          % campo, expr)
            return {"campo": campo, "operador": "vigencia_fecha",
                    "desde": m.group(1), "hasta": m.group(2)}
        if constructo == "check_enum":
            m = re.search(r"CHECK \(%s IN \((.*)\)\)" % campo, expr)
            valores = re.findall(r"'((?:[^']|'')*)'", m.group(1))
            return {"campo": campo, "operador": "enum",
                    "valores": [v.replace("''", "'") for v in valores]}
        if constructo == "check_longitud":
            m = re.search(r"CHECK \(length\(%s\) BETWEEN (\d+) AND (\d+)\)"
                          % campo, expr)
            return {"campo": campo, "operador": "longitud",
                    "min_longitud": int(m.group(1)),
                    "max_longitud": int(m.group(2))}
        if constructo == "check_patron":
            m = re.search(r"CHECK \(%s REGEXP '((?:[^']|'')*)'\)" % campo, expr)
            return {"campo": campo, "operador": "patron",
                    "patron": m.group(1).replace("''", "'")}
        if constructo == "check_entre_columnas":
            m = re.search(r"CHECK \((\w+) (<=|>=|<|>|=) (\w+)\)", expr)
            a, rel, b = m.group(1), m.group(2), m.group(3)
            fecha = any(k in a or k in b for k in ("fecha", "vigencia"))
            return {"campo": a, "campo_comparacion": b, "operador": "entre_columnas",
                    "relacion": rel,
                    "tipo_valor": "fecha" if fecha else "numero"}
        if constructo == "check_condicional":
            m = re.search(r"CHECK \(_rol <> '([^']*)' OR \(?%s (IS NOT NULL|<=)"
                          % campo, expr)
            rol = m.group(1)
            if m.group(2) == "IS NOT NULL":
                return {"campo": campo, "contexto_clave": "rol",
                        "contexto_valor": rol,
                        "operador": "condicional_requerido"}
            limite = re.search(r"<= (-?[\d.]+)\)$", expr).group(1)
            return {"campo": campo, "contexto_clave": "rol",
                    "contexto_valor": rol, "limite": _num(limite),
                    "operador": "condicional_limite"}
        if constructo == "tenant_discriminador":
            assert "tenant_id = _tenant_contexto" in expr
            return {"campo": campo, "operador": "tenant_coincidente"}
        if constructo == "transicion_estado":
            pares = re.findall(
                r"_estado_anterior = '([^']*)' AND %s = '([^']*)'" % campo,
                expr)
            assert pares
            valores = []
            for a, b in pares:
                for v in (a, b):
                    if v not in valores:
                        valores.append(v)
            return {"campo": campo, "operador": "transicion_estado",
                    "transiciones": [[a, b] for a, b in pares],
                    "valores": valores}
        if constructo in ("unique_simple", "unique_compuesto"):
            m = re.search(r"UNIQUE \(([^)]*)\)", expr)
            columnas = [c.strip() for c in m.group(1).split(",")]
            return {"campo": campo,
                    "operador": "unique" if constructo == "unique_simple"
                    else "unique_compuesto",
                    "columnas": columnas}
        if constructo == "fk":
            m = re.search(r"FOREIGN KEY \(%s\) REFERENCES (\w+)\(id\) "
                          r"ON DELETE (\w+) ON UPDATE (\w+)" % campo, expr)
            return {"campo": campo, "operador": "fk",
                    "entidad_destino": m.group(1),
                    "accion_borrado": m.group(2).lower(),
                    "accion_actualizacion": m.group(3).lower()}
    except (AttributeError, AssertionError):
        pass
    return {"campo": campo, "operador": "no_parseado", "expresion": expr}


def transpile_ddl(schema_sql):
    nodos = []
    for m in re.finditer(r"CREATE TABLE (\w+) \((.*?)\n\);", schema_sql, re.S):
        tabla, cuerpo = m.group(1), m.group(2)
        if tabla == "usuario":
            continue
        fragmento_fuente = {"tipo": "ddl_tabla", "tabla": tabla,
                            "sql": m.group(0)}
        for linea in cuerpo.splitlines():
            cm = re.match(r"\s{2}(\w+) (TEXT|INTEGER|REAL) NOT NULL,?$", linea)
            if cm:
                campo = cm.group(1)
                nodos.append(_nodo(
                    "ddl", tabla, campo, "not_null",
                    {"campo": campo, "operador": "requerido"},
                    "ddl:%s.%s#ck_not_null" % (tabla, campo),
                    {"tabla": tabla, "columna": campo,
                     "constraint": "ck_%s_%s_not_null" % (tabla, campo)},
                    fragmento_fuente))
        for cm in re.finditer(r"CONSTRAINT (\S+) (.+?)(?=,\n  CONSTRAINT|\n?\Z)",
                              cuerpo, re.S):
            nombre, expr = cm.group(1), cm.group(2).strip().rstrip(",")
            constructo = next((c for c in CONSTRUCTOS_DDL
                               if nombre.endswith("_" + c)), None)
            if not constructo:
                # Fail-closed: constraint desconocida visible como S0,
                # nunca omitida en silencio.
                nodos.append(_nodo(
                    "ddl", tabla, None, "constraint_desconocida",
                    {"campo": None, "operador": "no_parseado",
                     "expresion": "%s %s" % (nombre, expr)},
                    "ddl:%s#%s" % (tabla, nombre),
                    {"tabla": tabla, "columna": None, "constraint": nombre},
                    fragmento_fuente))
                continue
            campo = nombre[len("ck_%s_" % tabla):-len(constructo) - 1]
            nodos.append(_nodo(
                "ddl", tabla, campo, constructo,
                _predicado_ddl(constructo, campo, expr),
                "ddl:%s.%s#ck_%s" % (tabla, campo, constructo),
                {"tabla": tabla, "columna": campo, "constraint": nombre},
                fragmento_fuente))
    return nodos


# ---------------- policy_as_code ----------------

_OPERADORES_POLICY = {"==", "!=", "<", "<=", ">", ">=", "in", "not_in",
                      "entre", "contiene", "existe", "no_existe"}
_RAICES_ATRIBUTO = {"subject", "resource", "context"}


def _condicion_valida(cond):
    if not isinstance(cond, dict):
        return False
    atributo, operador = cond.get("atributo"), cond.get("operador")
    if operador not in _OPERADORES_POLICY or not isinstance(atributo, str):
        return False
    if atributo != "action":
        raiz, _, resto = atributo.partition(".")
        if raiz not in _RAICES_ATRIBUTO or not resto:
            return False
    if operador in ("in", "not_in"):
        return isinstance(cond.get("valores"), list) and bool(cond["valores"])
    if operador == "entre":
        v = cond.get("valor")
        return isinstance(v, list) and len(v) == 2
    if operador in ("existe", "no_existe"):
        return True
    return "valor" in cond


def _condiciones_regla(regla):
    """Condiciones canonicas de una regla, o None si no parsea."""
    if not isinstance(regla, dict) or regla.get("efecto") not in (
            "permit", "deny") or not isinstance(regla.get("id"), str):
        return None
    condiciones = []
    subject = regla.get("subject") or {}
    resource = regla.get("resource") or {}
    context = regla.get("context") or {}
    if not all(isinstance(x, dict) for x in (subject, resource, context)):
        return None
    for clave, valor in sorted(subject.items()):
        if clave == "roles":
            condiciones.append({"atributo": "subject.rol", "operador": "in",
                                "valores": list(valor)})
        else:
            condiciones.append({"atributo": "subject." + clave,
                                "operador": "==", "valor": valor})
    accion = regla.get("action")
    if accion is not None:
        condiciones.append({"atributo": "action", "operador": "in",
                            "valores": list(accion) if isinstance(
                                accion, list) else [accion]})
    for clave, valor in sorted(resource.items()):
        condiciones.append({"atributo": "resource." + clave,
                            "operador": "==", "valor": valor})
    for clave, valor in sorted(context.items()):
        condiciones.append({"atributo": "context." + clave,
                            "operador": "==", "valor": valor})
    for cond in regla.get("condiciones") or []:
        condiciones.append(dict(cond) if isinstance(cond, dict) else cond)
    if not all(_condicion_valida(c) for c in condiciones):
        return None
    return sorted(condiciones, key=canonico)


def transpile_policy_as_code(politica):
    """Politica (spec en el docstring) -> nodos IR compatibles.

    Documento malformado/combinador no soportado: un solo nodo no_parseado.
    Regla malformada: su nodo y el de decision quedan no_parseado."""
    fragmento_fuente = {"tipo": "policy_as_code", "politica": politica}
    pid = politica.get("id") if isinstance(politica, dict) else None
    entidad = (politica.get("entidad") or pid) if isinstance(
        politica, dict) else None
    if (not isinstance(politica, dict) or not isinstance(pid, str)
            or politica.get("combinador", "deny_overrides") != "deny_overrides"
            or politica.get("default", "deny") != "deny"
            or not isinstance(politica.get("reglas"), list)):
        return [_nodo("policy_as_code", entidad, None, "policy_decision",
                      {"campo": None, "operador": "no_parseado",
                       "expresion": canonico(politica)},
                      "policy:%s#/decision" % pid,
                      {"politica": pid}, fragmento_fuente)]
    parseadas = [(regla, _condiciones_regla(regla))
                 for regla in politica["reglas"]]
    composicion = {
        "combinador": "deny_overrides", "default": "deny",
        "n_permit": sum(1 for r, c in parseadas
                        if c is not None and r["efecto"] == "permit"),
        "n_deny": sum(1 for r, c in parseadas
                      if c is not None and r["efecto"] == "deny"),
        "n_no_parseado": sum(1 for _, c in parseadas if c is None)}
    nodos = []
    for regla, condiciones in parseadas:
        rid = regla.get("id") if isinstance(regla, dict) else None
        if condiciones is None:
            nodos.append(_nodo(
                "policy_as_code", entidad, None, "policy_regla",
                {"campo": None, "operador": "no_parseado",
                 "expresion": canonico(regla)},
                "policy:%s#/regla/%s" % (pid, rid),
                {"politica": pid, "regla": rid}, fragmento_fuente))
            continue
        nodos.append(_nodo(
            "policy_as_code", entidad, None,
            "policy_" + regla["efecto"],
            {"campo": None, "operador": "policy_regla", "regla_id": rid,
             "efecto": regla["efecto"], "condiciones": condiciones,
             "composicion": dict(composicion)},
            "policy:%s#/regla/%s" % (pid, rid),
            {"politica": pid, "regla": rid}, fragmento_fuente))
    if composicion["n_no_parseado"]:
        predicado_decision = {"campo": None, "operador": "no_parseado",
                              "expresion": "reglas no parseadas en %s" % pid}
    else:
        predicado_decision = {
            "campo": None, "operador": "policy_decision",
            "politica_id": pid, "combinador": "deny_overrides",
            "default": "deny",
            "reglas": [{"id": r["id"], "efecto": r["efecto"],
                        "condiciones": c} for r, c in parseadas]}
    nodos.append(_nodo(
        "policy_as_code", entidad, None, "policy_decision",
        predicado_decision, "policy:%s#/decision" % pid,
        {"politica": pid}, fragmento_fuente))
    return nodos


def transpile_fuentes(openapi, schema_sql, policy=None):
    """IR completo, orden determinista. policy es opcional (dict o lista)."""
    nodos = transpile_openapi(openapi) + transpile_ddl(schema_sql)
    if policy is not None:
        for pol in (policy if isinstance(policy, list) else [policy]):
            nodos += transpile_policy_as_code(pol)
    return sorted(nodos, key=lambda n: (n["familia_fuente"],
                                        str(n["entidad"]),
                                        n["campo"] or "", n["constructo"],
                                        n["nodo_fuente"]))


def clave_nodo(nodo):
    return (nodo["familia_fuente"], nodo["entidad"], nodo["campo"],
            nodo["constructo"])


if __name__ == "__main__":
    # Sin lectura de apps/fuentes del paquete: este modulo solo transpila
    # lo que el llamador le entrega.
    print(json.dumps({"familias": list(FAMILIAS),
                      "transpilador_id": identidad_transpilador()},
                     ensure_ascii=False))

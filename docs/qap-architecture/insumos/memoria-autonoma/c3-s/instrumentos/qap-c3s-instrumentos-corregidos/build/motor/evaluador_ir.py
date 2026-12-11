#!/usr/bin/env python3
"""Evaluador IR corregido (carril B): accept / reject / abstain, S2/S1/S0.

caso = {payload:{...}, contexto:{rol, tenant, estado_anterior, fecha,...},
        existentes:[payload,...] (unique; None = sin estado),
        fk_existentes:{entidad:[ids]} (fk; None = sin estado),
        subject/sujeto:{...}, resource/recurso:{...}, action/accion:str}
        (policy_as_code; subject.rol/tenant caen a contexto si faltan,
         resource.<campo> cae a payload)

Niveles (ninguno se auto-declara; un 'nivel'/'fragmento' en el nodo
presentado se ignora y se deriva mecanicamente):
- S2: familia elegible + fragmento equivalente + calibracion valida +
  prueba mecanica VERIFICADA: verificar_certificado re-deriva el IR
  canonico desde el fragmento fuente hasheado, recomputa identidad
  (sha256 de archivo) de transpilador y evaluador, forma normal simbolica
  (implementacion independiente de la del transpilador) y, segun el
  predicado, chequeo exhaustivo de dominio finito o sondas de frontera de
  la normalizacion simbolica contra una semantica de referencia. Ademas
  exige ancla de confianza externa fijada por el llamador:
    confianza = {"transpilador_id": "sha256:...", "evaluador_id": "sha256:...",
                 "fuente_hash": "<hash del fragmento de este nodo>"}
    (o "fuentes_hash": {nodo_fuente: hash}). Sin ancla completa la prueba
    queda 'sin_ancla' y el maximo es S1: un hash que cualquiera puede
    recomputar no es una firma.
- S1: familia elegible parseada sin prueba verificada (o fragmento
  parcial). S1 NO calibrado: nunca veredicto concluyente (abstain).
  S1 calibrado: respeta la relacion del fragmento y el alcance:
    necesario   -> solo FAIL (reject) concluyente al violar;
    suficiente  -> solo PASS (accept) concluyente en alcance;
    equivalente -> PASS y FAIL concluyentes en alcance;
    ninguno     -> nunca concluyente.
  Fuera de alcance o alcance indeterminado: abstain siempre.
  Fragmentos necesario/suficiente/ninguno nunca cuentan como obligacion
  completa (cuenta_obligacion_completa solo con S2 equivalente concluyente).
- S0: familia no elegible o predicado no_parseado -> abstain
  (discovery_only, nunca oraculo).

Calibracion: registro estructurado por familia, no un bool auto-declarado:
  calibracion = {familia: {"calibrada": True, "evidencia_hash": "<64 hex>",
                           "transpilador_id": ..., "evaluador_id": ...}}
Las identidades deben coincidir con los archivos actuales; un bool suelto,
evidencia ausente o identidad distinta = no calibrada (fail-closed).

Manipulacion: si el nodo trae certificado/fragmento y la verificacion
detecta inconsistencia (fuente, IR, forma normal, identidades o hash del
certificado alterados, o ancla que no coincide) la prueba es 'invalida' y
el veredicto es abstain, aunque hubiera calibracion: no se decide sobre un
nodo cuya prueba presentada no cuadra. Sin certificado presentado, el nodo
vale como maximo S1 (y solo decide si esta calibrado).
"""
import datetime
import hashlib
import importlib.util
import json
import os
import re
import sys
from decimal import Decimal, InvalidOperation

FAMILIAS_ELEGIBLES = ("openapi_json_schema", "ddl", "policy_as_code")
_SIN_SUFICIENCIA = {"unique_simple", "unique_compuesto", "fk"}


def _cargar_transpiladores():
    """El transpilador hermano de este archivo (identidad ligada a el)."""
    aqui = os.path.dirname(os.path.abspath(__file__))
    ruta = os.path.join(aqui, "transpiladores.py")
    mod = sys.modules.get("transpiladores")
    if mod is not None and os.path.abspath(
            getattr(mod, "__file__", "")) == ruta:
        return mod
    spec = importlib.util.spec_from_file_location(
        "transpiladores_hermano", ruta)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_T = _cargar_transpiladores()


# ---------------- canonizacion / identidad (independiente) ----------------

def _canonico(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False,
                      separators=(",", ":"), allow_nan=False)


def _hash_obj(obj):
    return hashlib.sha256(_canonico(obj).encode("utf-8")).hexdigest()


def _hash_archivo(ruta):
    try:
        with open(ruta, "rb") as f:
            return "sha256:" + hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def identidad_evaluador():
    return _hash_archivo(os.path.abspath(__file__))


def identidad_transpilador():
    return _hash_archivo(os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "transpiladores.py"))


def _forma_normal(predicado):
    """Normalizacion simbolica, implementacion independiente del evaluador.
    Debe coincidir con la del transpilador; si no, la prueba es invalida."""
    p, op = predicado, predicado.get("operador")
    if op in ("rango", "longitud"):
        claves = ("minimo", "maximo") if op == "rango" else (
            "min_longitud", "max_longitud")
        return {"op": op, "intervalo": [p.get(claves[0]), p.get(claves[1])],
                "extremos": "cerrados"}
    if op == "vigencia_fecha":
        return {"op": op, "intervalo_fechas": [p.get("desde"), p.get("hasta")]}
    if op in ("enum", "contexto_en"):
        return {"op": op, "conjunto": sorted(p.get("valores", []),
                                             key=_canonico)}
    if op == "transicion_estado":
        return {"op": op, "pares": sorted(
            (list(t) for t in p.get("transiciones", [])), key=_canonico)}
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
        if rel == ">=":
            a, b, rel = b, a, "<="
        elif rel == ">":
            a, b, rel = b, a, "<"
        elif rel == "=" and str(a) > str(b):
            a, b = b, a
        return {"op": op, "relacion": rel, "campos": [a, b]}
    if op == "policy_regla":
        return {"op": op, "efecto": p.get("efecto"),
                "condiciones": sorted(p.get("condiciones", []),
                                      key=_canonico)}
    if op == "policy_decision":
        reglas = [{"id": r.get("id"), "efecto": r.get("efecto"),
                   "condiciones": sorted(r.get("condiciones", []),
                                         key=_canonico)}
                  for r in p.get("reglas", [])]
        return {"op": op, "combinador": p.get("combinador"),
                "default": p.get("default"),
                "reglas": sorted(reglas, key=lambda r: str(r["id"]))}
    return {"op": op, "predicado": p}


def _metodo_esperado(predicado):
    if predicado.get("operador") in ("enum", "contexto_en",
                                     "transicion_estado"):
        return "dominio_finito_exhaustivo"
    return "normalizacion_simbolica"


def relacion_mecanica(nodo):
    """Relacion fragmento->obligacion derivada, nunca la declarada."""
    p = nodo.get("predicado", {})
    op = p.get("operador")
    if op == "no_parseado" or nodo.get("familia_fuente") not in \
            FAMILIAS_ELEGIBLES:
        return "ninguno"
    if nodo.get("constructo") in _SIN_SUFICIENCIA or op in (
            "unique", "unique_compuesto", "fk"):
        return "necesario"
    if op == "policy_regla":
        comp = p.get("composicion", {})
        if p.get("efecto") == "deny":
            return "necesario"
        if comp.get("n_deny", 1) or comp.get("n_no_parseado", 1):
            return "ninguno"
        return "equivalente" if comp.get("n_permit") == 1 else "suficiente"
    return "equivalente"


def _fragmento_derivado(nodo):
    rel = relacion_mecanica(nodo)
    return {"necesario": rel in ("necesario", "equivalente"),
            "suficiente": rel in ("suficiente", "equivalente"),
            "relacion": rel}


def _calibrada(familia, calibracion):
    reg = (calibracion or {}).get(familia)
    if not isinstance(reg, dict) or reg.get("calibrada") is not True:
        return False
    evidencia = reg.get("evidencia_hash")
    if not (isinstance(evidencia, str)
            and re.fullmatch(r"[0-9a-f]{64}", evidencia)):
        return False
    return (reg.get("transpilador_id") == identidad_transpilador()
            and reg.get("evaluador_id") == identidad_evaluador())


def registro_calibracion(familia, evidencia_hash):
    """Ayuda para construir el registro que exige _calibrada."""
    return {familia: {"calibrada": True, "evidencia_hash": evidencia_hash,
                      "transpilador_id": identidad_transpilador(),
                      "evaluador_id": identidad_evaluador()}}


# ---------------- verificacion de la prueba S2 ----------------

def _rederivar(nodo):
    """Re-deriva el nodo desde su fragmento fuente; None si no cuadra."""
    frag = nodo.get("fuente_fragmento")
    if not isinstance(frag, dict):
        return None
    familia = nodo.get("familia_fuente")
    try:
        if familia == "openapi_json_schema" and frag.get("tipo") == \
                "openapi_schema":
            nombre = frag["schema_nombre"]
            doc = {"paths": {frag["endpoint"]: {"post": {"requestBody": {
                "content": {"application/json": {"schema": {
                    "$ref": "#/components/schemas/" + nombre}}}}}}},
                "components": {"schemas": {nombre: frag["schema"]}}}
            candidatos = _T.transpile_openapi(doc)
        elif familia == "ddl" and frag.get("tipo") == "ddl_tabla":
            candidatos = _T.transpile_ddl(frag["sql"])
        elif familia == "policy_as_code" and frag.get("tipo") == \
                "policy_as_code":
            candidatos = _T.transpile_policy_as_code(frag["politica"])
        else:
            return None
    except Exception:
        return None
    iguales = [c for c in candidatos
               if c["nodo_fuente"] == nodo.get("nodo_fuente")]
    return iguales[0] if len(iguales) == 1 else None


def _ir_canonico(nodo):
    return {k: nodo.get(k) for k in
            ("nodo_fuente", "familia_fuente", "entidad", "campo", "constructo",
             "predicado", "fragmento", "ubicacion_fuente", "fuente_hash")}


def _sondas_prueba(nodo):
    """Casos (caso, decision_cruda_esperada) de la prueba mecanica.

    Dominio finito: enumeracion exhaustiva (valores + centinela fuera).
    Simbolico: fronteras de la forma normal contra la referencia."""
    p, op, campo = nodo["predicado"], nodo["predicado"].get("operador"), \
        nodo["predicado"].get("campo")
    campo = campo or "campo_prueba"
    sondas = []
    if op == "enum":
        for v in list(p["valores"]) + ["__fuera_de_catalogo__"]:
            sondas.append(({"payload": {campo: v}},
                           "accept" if v in p["valores"] else "reject"))
    elif op == "contexto_en":
        for rol in list(p["valores"]) + ["__rol_fuera__"]:
            sondas.append(({"payload": {campo: 1}, "contexto": {"rol": rol}},
                           "accept" if rol in p["valores"] else "reject"))
    elif op == "transicion_estado":
        pares = [list(t) for t in p["transiciones"]]
        for a in list(p["valores"]) + ["__fuera__"]:
            for b in list(p["valores"]) + ["__fuera__"]:
                sondas.append(({"payload": {campo: b},
                                "contexto": {"estado_anterior": a}},
                               "accept" if [a, b] in pares else "reject"))
    elif op == "rango":
        lo, hi = p.get("minimo"), p.get("maximo")
        for v in [x for x in (lo, hi) if x is not None]:
            sondas.append(({"payload": {campo: v}}, "accept"))
        if lo is not None:
            sondas.append(({"payload": {campo: lo - 1}}, "reject"))
        if hi is not None:
            sondas.append(({"payload": {campo: hi + 1}}, "reject"))
        if lo is not None and hi is not None:
            sondas.append(({"payload": {campo: (lo + hi) / 2}}, "accept"))
    elif op == "longitud":
        lo, hi = p.get("min_longitud"), p.get("max_longitud")
        for n, esp in [(lo, "accept"), (hi, "accept"),
                       (None if lo is None else lo - 1, "reject"),
                       (None if hi is None else hi + 1, "reject")]:
            if n is not None and n >= 0:
                sondas.append(({"payload": {campo: "x" * n}}, esp))
    elif op == "vigencia_fecha":
        d0 = datetime.date.fromisoformat(p["desde"])
        d1 = datetime.date.fromisoformat(p["hasta"])
        for d, esp in [(d0, "accept"), (d1, "accept"),
                       (d0 - datetime.timedelta(days=1), "reject"),
                       (d1 + datetime.timedelta(days=1), "reject")]:
            sondas.append(({"payload": {campo: d.isoformat()}}, esp))
    elif op == "multiple_of":
        m = p["multiplo"]
        sondas.append(({"payload": {campo: m * 3}}, "accept"))
        sondas.append(({"payload": {campo: float(
            Decimal(str(m)) * 3 + Decimal(str(m)) / 2)}}, "reject"))
    elif op == "condicional_limite":
        ctx = {"rol": p["contexto_valor"]}
        sondas.append(({"payload": {campo: p["limite"]}, "contexto": ctx},
                       "accept"))
        sondas.append(({"payload": {campo: p["limite"] + 1},
                        "contexto": ctx}, "reject"))
        sondas.append(({"payload": {campo: p["limite"] + 1},
                        "contexto": {"rol": "__otro__"}}, "abstain"))
    elif op == "entre_columnas":
        otro = p["campo_comparacion"]
        for a, b in [(1, 2), (2, 2), (3, 2)]:
            ok = {"<=": a <= b, ">=": a >= b, "<": a < b, ">": a > b,
                  "=": a == b}[p["relacion"]]
            sondas.append(({"payload": {campo: a, otro: b}},
                           "accept" if ok else "reject"))
    return sondas


def verificar_certificado(nodo, confianza=None):
    """-> {estado: verificada|sin_ancla|sin_prueba|invalida|no_aplica,
           motivo, metodo_prueba, sondas}"""
    p = nodo.get("predicado", {})
    if nodo.get("familia_fuente") not in FAMILIAS_ELEGIBLES or \
            p.get("operador") == "no_parseado":
        return {"estado": "no_aplica", "motivo": "S0: sin prueba acreditable",
                "metodo_prueba": None, "sondas": 0}
    cert = nodo.get("certificado")
    if not isinstance(cert, dict) or "fuente_fragmento" not in nodo:
        return {"estado": "sin_prueba",
                "motivo": "sin certificado/fragmento presentado: maximo S1",
                "metodo_prueba": None, "sondas": 0}

    def invalida(motivo):
        return {"estado": "invalida", "motivo": motivo,
                "metodo_prueba": cert.get("metodo_prueba"), "sondas": 0}

    if cert.get("version") != 1:
        return invalida("version de certificado no soportada")
    sin_hash = {k: v for k, v in cert.items() if k != "certificado_hash"}
    try:
        if cert.get("certificado_hash") != _hash_obj(sin_hash):
            return invalida("certificado_hash no cuadra (prueba manipulada)")
        fuente_hash = _hash_obj(nodo["fuente_fragmento"])
    except (TypeError, ValueError):
        return invalida("fragmento/certificado no canonizable")
    if fuente_hash != nodo.get("fuente_hash") or \
            fuente_hash != cert.get("fuente_hash"):
        return invalida("fuente_hash no cuadra (fuente manipulada)")
    if cert.get("transpilador_id") != identidad_transpilador() or \
            cert.get("evaluador_id") != identidad_evaluador():
        return invalida("identidad transpilador/evaluador no coincide con "
                        "los archivos actuales")
    rederivado = _rederivar(nodo)
    if rederivado is None:
        return invalida("el fragmento fuente no re-deriva este nodo")
    if _canonico(_ir_canonico(rederivado)) != _canonico(_ir_canonico(nodo)):
        return invalida("IR presentado != IR re-derivado desde la fuente "
                        "(IR/fragmento manipulado)")
    if _canonico(rederivado["fuente_fragmento"]) != _canonico(
            nodo["fuente_fragmento"]):
        return invalida("fragmento fuente != fragmento re-derivado")
    if cert.get("ir_canonico_hash") != _hash_obj(_ir_canonico(nodo)):
        return invalida("ir_canonico_hash no cuadra")
    if cert.get("metodo_prueba") != _metodo_esperado(p):
        return invalida("metodo_prueba no es el del predicado")
    if cert.get("forma_normal_hash") != _hash_obj(_forma_normal(p)):
        return invalida("forma normal simbolica no cuadra")
    sondas = _sondas_prueba(nodo)
    for caso, esperada in sondas:
        if _decision_cruda(nodo, caso)[0] != esperada:
            return invalida("sonda de prueba %s != referencia %s"
                            % (caso, esperada))
    # Ancla de confianza externa: sin ella, consistencia interna no basta.
    conf = confianza or {}
    fuente_fijada = conf.get("fuente_hash") or (
        conf.get("fuentes_hash") or {}).get(nodo.get("nodo_fuente"))
    fijados = {"transpilador_id": conf.get("transpilador_id"),
               "evaluador_id": conf.get("evaluador_id"),
               "fuente_hash": fuente_fijada}
    actuales = {"transpilador_id": identidad_transpilador(),
                "evaluador_id": identidad_evaluador(),
                "fuente_hash": fuente_hash}
    for clave, fijado in fijados.items():
        if fijado is not None and fijado != actuales[clave]:
            return invalida("ancla de confianza %s no coincide" % clave)
    if any(v is None for v in fijados.values()):
        return {"estado": "sin_ancla",
                "motivo": "prueba internamente consistente pero sin ancla "
                          "de confianza completa: maximo S1",
                "metodo_prueba": cert["metodo_prueba"],
                "sondas": len(sondas)}
    return {"estado": "verificada",
            "motivo": "re-derivacion, identidades, forma normal y sondas "
                      "verificadas contra ancla externa",
            "metodo_prueba": cert["metodo_prueba"], "sondas": len(sondas)}


def nivel(nodo, calibracion=None, confianza=None):
    if nodo.get("familia_fuente") not in FAMILIAS_ELEGIBLES or \
            nodo.get("predicado", {}).get("operador") == "no_parseado":
        return "S0"
    if relacion_mecanica(nodo) == "equivalente" and _calibrada(
            nodo["familia_fuente"], calibracion) and \
            verificar_certificado(nodo, confianza)["estado"] == "verificada":
        return "S2"
    return "S1"


# ---------------- decision cruda (sin nivel ni relacion) ----------------

def _es_fecha(val):
    if not isinstance(val, str) or len(val) != 10:
        return False
    try:
        datetime.date.fromisoformat(val)
        return True
    except ValueError:
        return False


def _numero(val):
    return isinstance(val, (int, float)) and not isinstance(val, bool)


_AUSENTE = object()


def _atributo_policy(atributo, caso):
    payload = caso.get("payload", {})
    ctx = caso.get("contexto", {})
    if atributo == "action":
        return caso.get("action", caso.get("accion",
                                           ctx.get("accion", _AUSENTE)))
    raiz, _, clave = atributo.partition(".")
    if raiz == "subject":
        sujeto = caso.get("subject") or caso.get("sujeto") or {}
        if clave in sujeto:
            return sujeto[clave]
        return ctx.get(clave, _AUSENTE)  # rol/tenant del contexto
    if raiz == "resource":
        recurso = caso.get("resource") or caso.get("recurso") or {}
        if clave in recurso:
            return recurso[clave]
        return payload.get(clave, _AUSENTE)
    if raiz == "context":
        return ctx.get(clave, _AUSENTE)
    return _AUSENTE


def _condicion_policy(cond, caso):
    """True / False / None (indeterminada: atributo ausente o incomparable)."""
    val = _atributo_policy(cond["atributo"], caso)
    op = cond["operador"]
    if op == "existe":
        return val is not _AUSENTE
    if op == "no_existe":
        return val is _AUSENTE
    if val is _AUSENTE:
        return None
    try:
        if op == "==":
            return val == cond["valor"]
        if op == "!=":
            return val != cond["valor"]
        if op == "in":
            return val in cond["valores"]
        if op == "not_in":
            return val not in cond["valores"]
        if op == "contiene":
            return isinstance(val, (list, str)) and cond["valor"] in val
        if op == "entre":
            lo, hi = cond["valor"]
            return lo <= val <= hi
        return {"<": val < cond["valor"], "<=": val <= cond["valor"],
                ">": val > cond["valor"], ">=": val >= cond["valor"]}[op]
    except TypeError:
        return None


def _regla_policy(condiciones, caso):
    """True cumple / False no cumple / None indeterminada (AND trivaluado)."""
    resultados = [_condicion_policy(c, caso) for c in condiciones]
    if False in resultados:
        return False
    return None if None in resultados else True


def _decision_cruda(nodo, caso):
    """-> (accept|reject|abstain, alcance dentro|fuera|indeterminado, motivo)
    Sin aplicar nivel, calibracion ni relacion del fragmento."""
    p = nodo["predicado"]
    op, campo = p.get("operador"), p.get("campo")
    payload = caso.get("payload", {})
    ctx = caso.get("contexto", {})
    presente = campo in payload and payload[campo] is not None

    if op == "policy_regla":
        cumple = _regla_policy(p["condiciones"], caso)
        if cumple is None:
            return "abstain", "indeterminado", "condiciones indeterminadas"
        if p["efecto"] == "deny":
            return (("reject", "dentro", "regla deny dispara") if cumple
                    else ("accept", "fuera", "regla deny no dispara"))
        if cumple:
            return "accept", "dentro", "regla permit cumple"
        # Permit unica sin deny: equivalente (default deny cubre el resto),
        # no cumplir es FAIL en alcance; en otro caso es fragmento.
        alcance = "dentro" if relacion_mecanica(nodo) == "equivalente" \
            else "fuera"
        return "reject", alcance, "regla permit no cumple"
    if op == "policy_decision":
        estados = [(r["efecto"], _regla_policy(r["condiciones"], caso))
                   for r in p["reglas"]]
        if any(e == "deny" and s is True for e, s in estados):
            return "reject", "dentro", "deny-overrides: deny dispara"
        if any(s is None for _, s in estados):
            return "abstain", "indeterminado", \
                "regla indeterminada: no se decide"
        if any(e == "permit" and s is True for e, s in estados):
            return "accept", "dentro", "permit cumple y ningun deny dispara"
        return "reject", "dentro", "default deny: ningun permit cumple"
    if op == "requerido":
        ok = presente and payload[campo] != ""
        return ("accept" if ok else "reject"), "dentro", \
            "presente no vacio" if ok else "ausente/nulo/vacio"
    if op == "additional_properties":
        extras = sorted(set(payload) - set(p["propiedades_permitidas"]))
        return ("reject" if extras else "accept"), "dentro", \
            "extras %s" % extras if extras else "sin extras"
    if op == "contexto_en":
        if "rol" not in ctx:
            return "abstain", "indeterminado", "sin rol en contexto"
        if not presente:
            return "abstain", "fuera", "campo ausente: no se opera sobre el"
        ok = ctx["rol"] in p["valores"]
        return ("accept" if ok else "reject"), "dentro", \
            "rol autorizado" if ok else "rol no autorizado"
    if op in ("condicional_requerido", "condicional_limite"):
        if "rol" not in ctx:
            return "abstain", "indeterminado", "sin rol en contexto"
        if ctx["rol"] != p["contexto_valor"]:
            return "abstain", "fuera", "condicion no aplica (fuera de alcance)"
        if op == "condicional_requerido":
            ok = presente and payload[campo] != ""
            return ("accept" if ok else "reject"), "dentro", \
                "condicional presente" if ok else "condicional ausente"
        if not presente or not _numero(payload[campo]):
            return "abstain", "indeterminado", "valor ausente/no numerico"
        ok = payload[campo] <= p["limite"]
        return ("accept" if ok else "reject"), "dentro", \
            "dentro del limite condicional" if ok else "supera limite"
    if op == "tenant_coincidente":
        if "tenant" not in ctx:
            return "abstain", "indeterminado", "sin tenant en contexto"
        ok = payload.get("tenant_id") == ctx["tenant"]
        return ("accept" if ok else "reject"), "dentro", \
            "tenant coincide" if ok else "tenant ajeno"
    if op == "transicion_estado":
        if "estado_anterior" not in ctx or not presente:
            return "abstain", "indeterminado", \
                "sin estado_anterior o campo ausente"
        ok = [ctx["estado_anterior"], payload[campo]] in \
            [list(t) for t in p["transiciones"]]
        return ("accept" if ok else "reject"), "dentro", \
            "transicion permitida" if ok else "transicion no permitida"
    if op in ("unique", "unique_compuesto"):
        if caso.get("existentes") is None:
            return "abstain", "indeterminado", "sin estado de existentes"
        if not presente:
            return "abstain", "fuera", "campo ausente"
        dup = any(e.get(campo) == payload[campo]
                  and e.get("tenant_id") == payload.get("tenant_id")
                  for e in caso["existentes"])
        return ("reject" if dup else "accept"), "dentro", \
            "duplicado en tenant" if dup else "sin duplicado"
    if op == "fk":
        if caso.get("fk_existentes") is None:
            return "abstain", "indeterminado", "sin estado de destino FK"
        if not presente:
            return "abstain", "fuera", "campo ausente"
        ids = caso["fk_existentes"].get(p["entidad_destino"], [])
        ok = payload[campo] in ids
        return ("accept" if ok else "reject"), "dentro", \
            "destino existe" if ok else "destino inexistente"

    if not presente:
        return "abstain", "fuera", "campo ausente: decide otra regla"
    val = payload[campo]
    if op == "tipo":
        t = p["tipo_esperado"]
        ok = {"string": isinstance(val, str),
              "integer": isinstance(val, int) and not isinstance(val, bool),
              "number": _numero(val),
              "boolean": isinstance(val, bool),
              "date": _es_fecha(val),
              "array": isinstance(val, list),
              "object": isinstance(val, dict)}.get(t)
        if ok is None:
            return "abstain", "indeterminado", "tipo esperado desconocido %r" % t
        return ("accept" if ok else "reject"), "dentro", "tipo %s" % t
    if op == "enum":
        ok = val in p["valores"]
        return ("accept" if ok else "reject"), "dentro", \
            "en catalogo" if ok else "fuera de catalogo"
    if op == "patron":
        if not isinstance(val, str):
            return "abstain", "indeterminado", "valor no string"
        ok = re.search(p["patron"], val) is not None
        return ("accept" if ok else "reject"), "dentro", \
            "patron cumple" if ok else "patron no cumple"
    if op == "longitud":
        if not isinstance(val, (str, list)):
            return "abstain", "indeterminado", "valor sin longitud"
        ok = (p["min_longitud"] is None or len(val) >= p["min_longitud"]) \
            and (p["max_longitud"] is None or len(val) <= p["max_longitud"])
        return ("accept" if ok else "reject"), "dentro", \
            "longitud en rango" if ok else "longitud fuera de rango"
    if op == "rango":
        if not _numero(val):
            return "abstain", "indeterminado", "valor no numerico"
        ok = (p["minimo"] is None or val >= p["minimo"]) \
            and (p["maximo"] is None or val <= p["maximo"])
        return ("accept" if ok else "reject"), "dentro", \
            "en rango" if ok else "fuera de rango"
    if op == "multiple_of":
        if not _numero(val):
            return "abstain", "indeterminado", "valor no numerico"
        try:
            ok = Decimal(str(val)) % Decimal(str(p["multiplo"])) == 0
        except InvalidOperation:
            return "abstain", "indeterminado", "multiplo no decimal"
        return ("accept" if ok else "reject"), "dentro", \
            "multiplo exacto" if ok else "no multiplo"
    if op == "vigencia_fecha":
        if not isinstance(val, str):
            return "abstain", "indeterminado", "valor no string"
        ok = _es_fecha(val) and p["desde"] <= val <= p["hasta"]
        return ("accept" if ok else "reject"), "dentro", \
            "en vigencia" if ok else "fuera de vigencia"
    if op == "entre_columnas":
        otro = payload.get(p["campo_comparacion"],
                           ctx.get("valores_ddl", {}).get(
                               p["campo_comparacion"]))
        if otro is None:
            return "abstain", "indeterminado", "columna de comparacion ausente"
        if not ((_numero(val) and _numero(otro))
                or (isinstance(val, str) and isinstance(otro, str))):
            return "abstain", "indeterminado", "tipos no comparables"
        ok = {"<=": val <= otro, ">=": val >= otro, "<": val < otro,
              ">": val > otro, "=": val == otro}[p["relacion"]]
        return ("accept" if ok else "reject"), "dentro", \
            "relacion cumple" if ok else "relacion no cumple"
    if op in ("min_items", "max_items", "unique_items"):
        if not isinstance(val, list):
            return "abstain", "indeterminado", "valor no lista"
        if op == "min_items":
            ok = len(val) >= p["cantidad"]
        elif op == "max_items":
            ok = len(val) <= p["cantidad"]
        else:
            ok = len({_canonico(x) for x in val}) == len(val)
        return ("accept" if ok else "reject"), "dentro", \
            op + " cumple" if ok else op + " no cumple"
    return "abstain", "indeterminado", "operador desconocido %r" % op


def decision_sin_acreditar(nodo, caso):
    """Decision cruda SOLO para sintesis interna (p.ej. payload de sonda).

    Nunca es veredicto: concluyente=False siempre y no acredita nivel.
    Los veredictos pasan por evaluar() con calibracion/prueba."""
    decision, alcance, motivo = _decision_cruda(nodo, caso)
    return {"decision": decision, "alcance": alcance, "motivo": motivo,
            "concluyente": False, "veredicto": "no_concluyente",
            "nivel": None, "cuenta_obligacion_completa": False}


# ---------------- evaluacion con nivel / relacion / alcance ----------------

def evaluar(nodo, caso, calibracion=None, confianza=None):
    relacion = relacion_mecanica(nodo)
    base = {"nodo_fuente": nodo.get("nodo_fuente"),
            "fragmento": _fragmento_derivado(nodo), "relacion": relacion}

    def resultado(niv, decision, alcance, motivo, prueba):
        concluyente = decision in ("accept", "reject")
        return dict(base, nivel=niv, decision=decision, alcance=alcance,
                    concluyente=concluyente,
                    veredicto={"accept": "PASS", "reject": "FAIL"}.get(
                        decision, "no_concluyente"),
                    cuenta_obligacion_completa=bool(
                        niv == "S2" and relacion == "equivalente"
                        and concluyente),
                    prueba=prueba, motivo=motivo)

    if nodo.get("familia_fuente") not in FAMILIAS_ELEGIBLES or \
            nodo.get("predicado", {}).get("operador") == "no_parseado":
        return resultado("S0", "abstain", "indeterminado",
                         "S0 discovery_only: familia/predicado no acreditable",
                         {"estado": "no_aplica"})
    prueba = verificar_certificado(nodo, confianza)
    if prueba["estado"] == "invalida":
        return resultado("S1", "abstain", "indeterminado",
                         "prueba presentada invalida: " + prueba["motivo"],
                         prueba)
    calibrada = _calibrada(nodo["familia_fuente"], calibracion)
    es_s2 = (relacion == "equivalente" and calibrada
             and prueba["estado"] == "verificada")
    niv = "S2" if es_s2 else "S1"
    if not calibrada:
        return resultado(niv, "abstain", "indeterminado",
                         "S1 no calibrado: nunca veredicto concluyente",
                         prueba)
    decision, alcance, motivo = _decision_cruda(nodo, caso)
    if decision == "abstain" or alcance != "dentro":
        return resultado(niv, "abstain", alcance,
                         motivo + "; no concluyente fuera de alcance"
                         if alcance != "dentro" else motivo, prueba)
    # Relacion del fragmento: que lado puede ser concluyente.
    if relacion == "necesario" and decision == "accept":
        return resultado(niv, "abstain", alcance,
                         motivo + "; fragmento necesario: cumplir no es PASS",
                         prueba)
    if relacion == "suficiente" and decision == "reject":
        return resultado(niv, "abstain", alcance,
                         motivo + "; fragmento suficiente: violar no es FAIL",
                         prueba)
    if relacion == "ninguno":
        return resultado(niv, "abstain", alcance,
                         motivo + "; fragmento sin relacion concluyente",
                         prueba)
    return resultado(niv, decision, alcance, motivo, prueba)

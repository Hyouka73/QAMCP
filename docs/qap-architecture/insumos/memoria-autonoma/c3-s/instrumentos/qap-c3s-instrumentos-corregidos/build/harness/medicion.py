"""Medición C3-S: funciones puras, solo stdlib.

Sin E/S, sin lectura de disco, sin estado global mutable. Todas las
decisiones son mecánicas a partir de los datos de entrada.

Definiciones congeladas implementadas:
- cobertura  = acreditadas_calibradas / denominador_completo   (>= 0.75)
  El denominador completo incluye elegibles E inelegibles (narrativa y
  cualquier otra); nunca se encoge post-hoc ni se limita a elegibles.
- derivación = transpiladas_total / elegibles                  (>= 0.95)
  Métrica original: denominador = elegibles, numerador = total
  transpiladas (no solo calibradas, no denominador completo).
- Wilson: cota superior unilateral al 95% (z = 1.6448536269514722),
  por clúster (n_efectivo = clústeres distintos, k_efectivo =
  clústeres con >=1 error) y por familia afirmada (<= 0.02 cada una).
  Nota: los valores numéricos de UB en los fixtures adversariales
  corresponden a z~=1.96 (bilateral); aquí se implementa unilateral
  95% según la especificación de este carril. Los veredictos de puerta
  (<=0.02) coinciden en esos fixtures; el valor exacto difiere.
- Cobertura funcional: exige 100% de críticas y 100% de
  indispensables acreditadas-calibradas en CADA proceso. Es una
  afirmación separada del dictamen GO/NO-GO.
- No calibradas: excluidas del numerador de cobertura y del Wilson
  afirmado, pero una falsa crítica no calibrada NO se oculta: se
  reporta siempre y actúa como kill criterion.
- Desarrollo mezclado en la evidencia de evaluación: rechazado.
- Precedencia mecánica: kill -> NO-GO prevalece sobre todo lo demás.
"""
from __future__ import annotations

import math
from collections import defaultdict

COBERTURA_MIN = 0.75
DERIVACION_MIN = 0.95
WILSON_UB_MAX = 0.02
Z_95_UNILATERAL = 1.6448536269514722


class MezclaDesarrolloError(ValueError):
    """Evidencia de desarrollo mezclada en la evaluación."""


class EvidenciaInvalidaError(ValueError):
    """Evidencia incompleta, filtrada o no independiente."""


# ---------------------------------------------------------------- validación
def _entero_no_negativo(nombre, valor):
    if isinstance(valor, bool) or not isinstance(valor, int):
        raise ValueError(f"{nombre} debe ser entero, no {type(valor).__name__}")
    if valor < 0:
        raise ValueError(f"{nombre} debe ser >= 0, es {valor}")
    return valor


def _fraccion(nombre, numerador, denominador):
    _entero_no_negativo(f"{nombre}.numerador", numerador)
    _entero_no_negativo(f"{nombre}.denominador", denominador)
    if denominador == 0:
        raise ValueError(f"{nombre}: denominador 0, métrica no definida")
    if numerador > denominador:
        raise ValueError(
            f"{nombre}: numerador {numerador} > denominador {denominador}")
    return numerador / denominador


# ------------------------------------------------------------------- métricas
def cobertura(acreditadas_calibradas, denominador_completo):
    """acreditadas_calibradas / denominador_completo (con inelegibles)."""
    return _fraccion("cobertura", acreditadas_calibradas, denominador_completo)


def derivacion(transpiladas_total, elegibles):
    """transpiladas_total / elegibles (métrica original)."""
    return _fraccion("derivacion", transpiladas_total, elegibles)


def wilson_ub(k_efectivo, n_efectivo, z=Z_95_UNILATERAL):
    """Cota superior de Wilson (unilateral 95% por defecto).

    n_efectivo=0 (sin evidencia) -> 1.0: ausencia de evidencia no pasa.
    """
    _entero_no_negativo("k_efectivo", k_efectivo)
    _entero_no_negativo("n_efectivo", n_efectivo)
    if k_efectivo > n_efectivo:
        raise ValueError(f"k_efectivo {k_efectivo} > n_efectivo {n_efectivo}")
    if n_efectivo == 0:
        return 1.0
    p = k_efectivo / n_efectivo
    z2 = z * z
    denom = 1.0 + z2 / n_efectivo
    centro = (p + z2 / (2 * n_efectivo)) / denom
    margen = z * math.sqrt(p * (1 - p) / n_efectivo
                           + z2 / (4 * n_efectivo ** 2)) / denom
    return min(1.0, centro + margen)


# ------------------------------------------------------------- registros
# Esquema de registro (dict):
#   id, cluster_id, familia, calibrado (bool), error (bool),
#   acreditada (bool), critica (bool), indispensable (bool),
#   proceso, origen ("evaluacion_financiera" | "desarrollo" | ...),
#   falsa_critica (bool; si falta, se deriva: critica and error)
def _es_falsa_critica(r):
    if "falsa_critica" in r:
        return bool(r["falsa_critica"])
    return bool(r.get("critica")) and bool(r.get("error"))


def validar_sin_desarrollo(registros, origen_esperado="evaluacion_financiera"):
    """Rechaza evidencia de desarrollo mezclada en la evaluación."""
    malos = [r.get("id", "?") for r in registros
             if r.get("origen", origen_esperado) != origen_esperado]
    if malos:
        raise MezclaDesarrolloError(
            f"evidencia no-{origen_esperado} mezclada en la evaluación: "
            f"{malos[:10]} (total {len(malos)}); dictamen solo con "
            "evidencia financiera independiente")
    return True


def separar_calibradas(registros):
    """(calibradas, no_calibradas, falsas_criticas_no_calibradas).

    La exclusión de no calibradas nunca oculta una falsa crítica:
    siempre se devuelve aparte para que actúe como kill.
    """
    calibradas = [r for r in registros if r.get("calibrado")]
    no_cal = [r for r in registros if not r.get("calibrado")]
    falsas = [r for r in no_cal if _es_falsa_critica(r)]
    return calibradas, no_cal, falsas


def _cluster_efectivo(registros):
    """n_efectivo = clústeres distintos; k = clústeres con >=1 error.

    150 obligaciones maxLength del mismo clúster son n_efectivo=1.
    Sin cluster_id, cada registro es su propio clúster (por id).
    """
    clusters = {}
    for r in registros:
        cid = r.get("cluster_id", r.get("id"))
        if cid is None:
            raise ValueError("registro sin cluster_id ni id")
        clusters[cid] = clusters.get(cid, False) or bool(r.get("error"))
    k = sum(1 for con_error in clusters.values() if con_error)
    return k, len(clusters)


def wilson_por_cluster(registros):
    """Wilson afirmado: solo calibradas. Falsas críticas no calibradas
    se reportan aparte (no entran al Wilson, no se ocultan)."""
    calibradas, no_cal, falsas = separar_calibradas(registros)
    k, n = _cluster_efectivo(calibradas)
    ub = wilson_ub(k, n)
    return {
        "unidad_error": "cluster",
        "k_efectivo": k,
        "n_efectivo": n,
        "wilson_ub": ub,
        "wilson_gate_pass": ub <= WILSON_UB_MAX,
        "excluidas_no_calibradas": len(no_cal),
        "falsas_criticas_no_calibradas": [r.get("id", "?") for r in falsas],
        "falsas_criticas_calibradas": [
            r.get("id", "?") for r in calibradas if _es_falsa_critica(r)],
    }


def wilson_por_familia_afirmada(registros, familias_afirmadas):
    """Wilson por clúster dentro de cada familia AFIRMADA; cada una
    debe ser <= 0.02 (un agregado bueno no oculta una familia mala).
    Familias no afirmadas no entran a la puerta, pero sus falsas
    críticas se siguen reportando."""
    afirmadas = list(dict.fromkeys(familias_afirmadas))
    por_familia = {}
    for fam in afirmadas:
        regs = [r for r in registros if r.get("familia") == fam]
        por_familia[fam] = wilson_por_cluster(regs)
    _, _, falsas_no_cal = separar_calibradas(registros)
    return {
        "por_familia": por_familia,
        "familias_afirmadas": afirmadas,
        "wilson_gate_pass": bool(afirmadas) and all(
            v["wilson_gate_pass"] for v in por_familia.values()),
        "falsas_criticas_no_calibradas": [
            r.get("id", "?") for r in falsas_no_cal],
    }


def cobertura_desde_registros(registros, denominador_completo):
    """Numerador: obligaciones canónicas acreditadas Y calibradas
    (ids únicos; fragmentos/duplicados no inflan)."""
    ids = {r.get("id") for r in registros
           if r.get("acreditada") and r.get("calibrado")}
    ids.discard(None)
    valor = cobertura(len(ids), denominador_completo)
    return {"acreditadas_calibradas": len(ids),
            "denominador_completo": denominador_completo,
            "cobertura": valor, "cobertura_gate_pass": valor >= COBERTURA_MIN}


# ------------------------------------------- críticas/indispensables/proceso
def cobertura_criticas_indispensables_por_proceso(procesos):
    """procesos: {proceso: {"criticas_total", "criticas_cubiertas",
    "indispensables_total", "indispensables_cubiertas"}} donde
    'cubiertas' = acreditadas-calibradas (observado S0 no cuenta).

    Afirmación de cobertura funcional permitida solo si CADA proceso
    tiene 100% en ambas. Un proceso sin críticas/indispensables
    registradas no demuestra nada: no puede afirmar (fail-closed).
    """
    detalle = {}
    permitido = bool(procesos)
    for proceso, d in procesos.items():
        ct = _entero_no_negativo("criticas_total", d["criticas_total"])
        cc = _entero_no_negativo("criticas_cubiertas", d["criticas_cubiertas"])
        it = _entero_no_negativo("indispensables_total",
                                 d["indispensables_total"])
        ic = _entero_no_negativo("indispensables_cubiertas",
                                 d["indispensables_cubiertas"])
        if cc > ct or ic > it:
            raise ValueError(f"proceso {proceso}: cubiertas > total")
        ok = ct > 0 and it > 0 and cc == ct and ic == it
        permitido = permitido and ok
        detalle[proceso] = {
            "cobertura_criticas": (cc / ct) if ct else None,
            "cobertura_indispensables": (ic / it) if it else None,
            "criticas_faltantes": ct - cc,
            "indispensables_faltantes": it - ic,
            "proceso_ok": ok,
        }
    return {"por_proceso": detalle,
            "cobertura_funcional_permitida": permitido}


def procesos_desde_registros(registros):
    """Deriva el dict anterior desde registros (cubierta =
    acreditada y calibrada; S0/observada o no calibrada no cuenta)."""
    agg = defaultdict(lambda: {"criticas_total": 0, "criticas_cubiertas": 0,
                               "indispensables_total": 0,
                               "indispensables_cubiertas": 0})
    for r in registros:
        p = agg[r.get("proceso", "sin_proceso")]
        cubierta = bool(r.get("acreditada")) and bool(r.get("calibrado"))
        if r.get("critica"):
            p["criticas_total"] += 1
            p["criticas_cubiertas"] += int(cubierta)
        if r.get("indispensable"):
            p["indispensables_total"] += 1
            p["indispensables_cubiertas"] += int(cubierta)
    return dict(agg)


# --------------------------------------------------------------------- coste
def coste(coste_total, denominador_completo, acreditadas_calibradas,
          cap_absoluto=None, cap_normalizado=None):
    """Coste absoluto y normalizado (por obligación del denominador
    completo y por acreditada calibrada). Sin caps dados, no se
    inventa veredicto: gate_pass=None."""
    if isinstance(coste_total, bool) or not isinstance(coste_total, (int, float)):
        raise ValueError("coste_total debe ser numérico")
    if coste_total < 0:
        raise ValueError("coste_total debe ser >= 0")
    _entero_no_negativo("denominador_completo", denominador_completo)
    _entero_no_negativo("acreditadas_calibradas", acreditadas_calibradas)
    normalizado = (coste_total / denominador_completo
                   if denominador_completo else None)
    por_acreditada = (coste_total / acreditadas_calibradas
                      if acreditadas_calibradas else None)
    checks = []
    if cap_absoluto is not None:
        checks.append(coste_total <= cap_absoluto)
    if cap_normalizado is not None:
        checks.append(normalizado is not None
                      and normalizado <= cap_normalizado)
    return {"coste_absoluto": coste_total,
            "coste_normalizado_por_obligacion": normalizado,
            "coste_por_acreditada_calibrada": por_acreditada,
            "cap_absoluto": cap_absoluto, "cap_normalizado": cap_normalizado,
            "coste_gate_pass": all(checks) if checks else None}


# ------------------------------------------- obligación / independencia
def adjudicar_obligacion(autoridad_demostrada, aplicabilidad_demostrada,
                         enforcement_presente=True, bypass_observado=False):
    """Autoridad + aplicabilidad acreditan; la ausencia (o el bypass)
    de enforcement es un defecto de cumplimiento, NO invalida la
    obligación ni la elegibilidad de la fuente."""
    valida = bool(autoridad_demostrada) and bool(aplicabilidad_demostrada)
    if not valida:
        return {"obligacion_valida": False, "fuente_elegible": False,
                "acreditacion_permitida": False, "nivel": "S0",
                "discovery_only": True, "cumplimiento": None,
                "defecto_detectado": False}
    conforme = bool(enforcement_presente) and not bypass_observado
    return {"obligacion_valida": True, "fuente_elegible": True,
            "acreditacion_permitida": True, "nivel": None,
            "discovery_only": False,
            "cumplimiento": "compliant" if conforme else "non_compliant",
            "defecto_detectado": not conforme,
            "enforcement_ausente_invalida": False}


def validar_independencia(ajustes_tras_ver_financiera=0,
                          financiera_usada_para_tuning=False,
                          familias_compartidas=(),
                          evidencia_financiera_medida=True):
    """Devuelve lista de motivos de invalidez (vacía = independiente)."""
    motivos = []
    if ajustes_tras_ver_financiera or financiera_usada_para_tuning:
        motivos.append("fuga_desarrollo_evaluacion")
    if familias_compartidas:
        motivos.append("familias_compartidas_no_independiente")
    if not evidencia_financiera_medida:
        motivos.append("evidencia_financiera_ausente")
    return motivos


# ------------------------------------------------------- precedencia mecánica
def decision_mecanica(*, kill_criteria=(), motivos_invalidez=(),
                      cobertura_valor=None, derivacion_valor=None,
                      wilson_familias=None, coste_gate_pass=None,
                      cobertura_funcional_permitida=None):
    """Precedencia, en orden estricto:
    1. cualquier kill criterion        -> NO-GO (prevalece sobre todo)
    2. evidencia inválida/incompleta   -> NO-GO
    3. puerta medida que falla         -> NO-GO
    4. puerta no medida (None)         -> NO-GO (incompleto, no pasa)
    5. todo medido y pasando           -> GO
    La cobertura funcional es afirmación separada: su fallo deniega
    la afirmación, no convierte por sí solo un GO en NO-GO.
    coste_gate_pass=None significa 'sin caps': no bloquea ni aprueba
    por coste (se reporta), a diferencia de las puertas obligatorias.

    LEGACY: confía en agregados/kills del llamador; omitirlos produce
    GO falso. Para dictaminar usar evaluar_evidencia().
    """
    razones = []
    kills = [k for k in kill_criteria if k]
    if kills:
        razones.append(f"kill:{','.join(map(str, kills))}")
        return {"dictamen": "NO-GO", "precedencia": "kill",
                "razones": razones,
                "cobertura_funcional_permitida":
                    bool(cobertura_funcional_permitida)}
    invalidos = [m for m in motivos_invalidez if m]
    if invalidos:
        razones.append(f"evidencia_invalida:{','.join(map(str, invalidos))}")
        return {"dictamen": "NO-GO", "precedencia": "evidencia_invalida",
                "razones": razones,
                "cobertura_funcional_permitida":
                    bool(cobertura_funcional_permitida)}

    puertas = {
        "cobertura": (None if cobertura_valor is None
                      else cobertura_valor >= COBERTURA_MIN),
        "derivacion": (None if derivacion_valor is None
                       else derivacion_valor >= DERIVACION_MIN),
        "wilson_familias_afirmadas": (
            None if wilson_familias is None
            else bool(wilson_familias.get("wilson_gate_pass"))),
    }
    fallan = [n for n, v in puertas.items() if v is False]
    sin_medir = [n for n, v in puertas.items() if v is None]
    if coste_gate_pass is False:
        fallan.append("coste")
    if fallan:
        razones.append(f"puertas_fallan:{','.join(fallan)}")
        return {"dictamen": "NO-GO", "precedencia": "puerta_fallida",
                "razones": razones, "puertas": puertas,
                "cobertura_funcional_permitida":
                    bool(cobertura_funcional_permitida)}
    if sin_medir:
        razones.append(f"puertas_sin_medir:{','.join(sin_medir)}")
        return {"dictamen": "NO-GO", "precedencia": "incompleto",
                "razones": razones, "puertas": puertas,
                "cobertura_funcional_permitida":
                    bool(cobertura_funcional_permitida)}
    return {"dictamen": "GO", "precedencia": "todas_las_puertas",
            "razones": ["todas_las_puertas_medidas_y_pasando"],
            "puertas": puertas,
            "cobertura_funcional_permitida":
                bool(cobertura_funcional_permitida)}


# ============================================================ NUEVA RUTA
# Evaluación desde evidencia verificable POR OBLIGACIÓN.
#
# La ruta legacy (decision_mecanica + agregados autodeclarados) se
# conserva por compatibilidad, pero NO basta para dictaminar: un
# llamador que omita kills y pase coste_gate_pass=None obtiene GO
# aunque exista una falsa acreditación crítica y el coste no esté
# medido (regresión en tests_regresion.py). evaluar_evidencia() es la
# ruta que debe usar el harness: deriva TODO (denominador, cobertura,
# derivación, Wilson, coste, kills) de registros por obligación con
# procedencia, e ignora con motivo cualquier agregado autodeclarado.
import re as _re

_HASH_RE = _re.compile(r"^(sha256:)?[0-9a-fA-F]{32,128}$")
_CLAVES_AGREGADAS = {
    "cobertura", "cobertura_valor", "derivacion", "derivacion_valor",
    "acreditadas_calibradas", "denominador_completo", "elegibles",
    "inelegibles", "transpiladas_total", "wilson", "wilson_ub",
    "wilson_familias", "wilson_gate_pass", "coste_total",
    "coste_gate_pass", "kill_criteria", "kills", "dictamen",
    "cobertura_funcional_permitida", "n_efectivo", "k_efectivo",
}
# Campos cuya coincidencia entre obligaciones crea dependencia (no se
# suma n independiente): clúster, patrón, componente, fuente,
# autoridad y ancestro. hash_fuente actúa como identidad de fuente.
_CAMPOS_DEPENDENCIA = (
    ("cluster", ("cluster_id", "cluster")),
    ("patron", ("patron_id", "patron", "pattern_id", "pattern")),
    ("componente", ("componente_id", "componente", "component_id")),
    ("fuente", ("fuente_id", "fuente", "source_id", "hash_fuente",
                "fuente_hash", "source_hash")),
    ("autoridad", ("autoridad_id", "autoridad", "authority_id")),
    ("ancestro", ("ancestro_id", "ancestro", "ancestor_id", "padre_id")),
)
_HASH_EQUIVALENTES = {
    "hash_fuente": ("hash_fuente", "fuente_hash", "source_hash",
                    "hash_source"),
    "hash_transpilador": ("hash_transpilador", "transpilador_hash",
                          "transpiler_hash", "hash_transpiler"),
    "hash_evaluador": ("hash_evaluador", "evaluador_hash",
                       "evaluator_hash", "hash_evaluator"),
}


def _es_bool(v):
    return isinstance(v, bool)


def _es_texto(v):
    return isinstance(v, str) and bool(v.strip())


def _numero(v):
    return (isinstance(v, (int, float)) and not isinstance(v, bool)
            and math.isfinite(v))


def _primero(d, claves):
    for c in claves:
        if isinstance(d, dict) and d.get(c) not in (None, ""):
            return d[c]
    return None


def _hashes_registro(r):
    proc = r.get("procedencia") if isinstance(r.get("procedencia"), dict) else {}
    salida = {}
    for canonico, equivalentes in _HASH_EQUIVALENTES.items():
        salida[canonico] = _primero(proc, equivalentes) or _primero(r, equivalentes)
    return salida


def _dependencias_registro(r, entrada_denominador):
    """{tipo: valor} fusionando denominador, registro y procedencia."""
    proc = r.get("procedencia") if isinstance(r.get("procedencia"), dict) else {}
    deps = {}
    for tipo, claves in _CAMPOS_DEPENDENCIA:
        valor = (_primero(r, claves) or _primero(proc, claves)
                 or _primero(entrada_denominador, claves))
        if valor not in (None, ""):
            # La identidad de fuente se normaliza sin prefijo sha256:
            if tipo == "fuente" and isinstance(valor, str):
                valor = valor.removeprefix("sha256:").lower()
            deps[tipo] = valor
    return deps


class _UnionFind:
    def __init__(self):
        self.padre = {}

    def raiz(self, x):
        self.padre.setdefault(x, x)
        while self.padre[x] != x:
            self.padre[x] = self.padre[self.padre[x]]
            x = self.padre[x]
        return x

    def unir(self, a, b):
        ra, rb = self.raiz(a), self.raiz(b)
        if ra != rb:
            self.padre[rb] = ra


def _wilson_componentes(items):
    """items: [(id, error, deps)]. Colapsa por dependencia compartida:
    n_efectivo = componentes, k = componentes con >=1 error."""
    uf = _UnionFind()
    for oid, _, _ in items:
        uf.raiz(oid)
    vistos = {}
    for oid, _, deps in items:
        for tipo, valor in deps.items():
            clave = (tipo, str(valor))
            if clave in vistos:
                uf.unir(oid, vistos[clave])
            else:
                vistos[clave] = oid
    componentes = {}
    for oid, error, _ in items:
        r = uf.raiz(oid)
        componentes[r] = componentes.get(r, False) or bool(error)
    k = sum(1 for e in componentes.values() if e)
    n = len(componentes)
    ub = wilson_ub(k, n)
    return {"k_efectivo": k, "n_efectivo": n, "wilson_ub": ub,
            "wilson_gate_pass": ub <= WILSON_UB_MAX,
            "registros": len(items)}


def _coste_desde_evidencia(evidencia, origen_esperado, denominador_n,
                           acreditadas_n):
    """Coste SOLO desde evidencia medida por ítem con procedencia.

    Devuelve dict con medido=False si falta/ausente/autodeclarado:
    en ese caso la evaluación nunca puede dar GO.
    """
    crudo = _primero(evidencia, ("coste_evidencia", "evidencia_coste",
                                 "coste"))
    base = {"medido": False, "coste_absoluto": None,
            "coste_normalizado_por_obligacion": None,
            "coste_por_acreditada_calibrada": None,
            "cap_absoluto": None, "cap_normalizado": None,
            "coste_gate_pass": None, "motivos": [], "items": 0}
    if not isinstance(crudo, dict):
        base["motivos"].append("coste_no_medido_ausente")
        return base
    if crudo.get("medido") is False:
        base["motivos"].append("coste_declarado_no_medido")
    if "coste_total" in crudo:
        base.setdefault("agregados_ignorados", []).append(
            "agregado_autodeclarado_ignorado:coste_evidencia.coste_total")
    categorias = ("artefactos", "horas", "decisiones")
    for cat in categorias:
        if cat not in crudo:
            base["motivos"].append(f"coste_categoria_ausente:{cat}")
        elif not isinstance(crudo[cat], list):
            base["motivos"].append(f"coste_categoria_no_lista:{cat}")
    cap_a = _primero(crudo, ("cap_absoluto", "maximo_absoluto"))
    cap_n = _primero(crudo, ("cap_normalizado", "maximo_normalizado"))
    base["cap_absoluto"], base["cap_normalizado"] = cap_a, cap_n
    if not (_numero(cap_a) and cap_a >= 0):
        base["motivos"].append("coste_cap_absoluto_ausente_o_invalido")
    if not (_numero(cap_n) and cap_n >= 0):
        base["motivos"].append("coste_cap_normalizado_ausente_o_invalido")
    total, ids = 0.0, set()
    for cat in categorias:
        for item in crudo.get(cat) or []:
            if not isinstance(item, dict) or not _es_texto(item.get("id")):
                base["motivos"].append(f"coste_item_sin_id:{cat}")
                continue
            if item["id"] in ids:
                base["motivos"].append(f"coste_item_id_duplicado:{item['id']}")
            ids.add(item["id"])
            proc = item.get("procedencia", item.get("provenance"))
            if not isinstance(proc, dict):
                base["motivos"].append(
                    f"coste_item_sin_procedencia:{item['id']}")
                proc = {}
            hash_item = _primero(proc, ("hash", "hash_artefacto",
                                        "hash_evidencia", "sha256"))
            if not (_es_texto(hash_item) and _HASH_RE.match(hash_item)):
                base["motivos"].append(
                    f"coste_item_hash_invalido:{item['id']}")
            if proc.get("origen") != origen_esperado:
                base["motivos"].append(
                    f"coste_item_origen_invalido:{item['id']}")
            importe = _primero(item, ("importe", "coste", "costo", "monto"))
            if importe is None:
                cantidad = _primero(item, ("cantidad", "unidades"))
                precio = _primero(item, ("precio_unitario", "precio"))
                if _numero(cantidad) and _numero(precio):
                    importe = cantidad * precio
            if cat == "horas" and importe is None:
                horas = _primero(item, ("horas", "cantidad_horas"))
                tarifa = _primero(item, ("tarifa", "coste_hora",
                                         "costo_hora", "precio_hora"))
                if _numero(horas) and _numero(tarifa):
                    importe = horas * tarifa
            if not (_numero(importe) and importe >= 0):
                base["motivos"].append(
                    f"coste_item_importe_invalido:{item['id']}")
                continue
            total += float(importe)
            base["items"] += 1
    if base["items"] == 0:
        base["motivos"].append("coste_sin_items_medidos")
    if base["motivos"]:
        # Un total parcial con procedencia rota no es coste medido.
        return base
    base.update({
        "medido": True, "coste_absoluto": total,
        "coste_normalizado_por_obligacion":
            total / denominador_n if denominador_n else None,
        "coste_por_acreditada_calibrada":
            total / acreditadas_n if acreditadas_n else None,
    })
    base["coste_gate_pass"] = bool(
        total <= cap_a
        and base["coste_normalizado_por_obligacion"] is not None
        and base["coste_normalizado_por_obligacion"] <= cap_n)
    return base


_ALIAS_CAMPOS = {
    "id": ("obligacion_id", "obligation_id"),
    "cluster_id": ("cluster", "clusterId"),
    "familia": ("familia_fuente", "source_family", "family"),
    "proceso": ("proceso_id", "process", "process_id"),
    "critica": ("es_critica", "crítica", "critical"),
    "indispensable": ("es_indispensable",),
    "elegible": ("es_elegible", "eligible"),
    "calibrado": ("calibrada", "calibracion", "calibrated"),
    "error": ("es_error", "falsa_acreditacion", "erroneous"),
    "acreditada": ("acreditado", "accredited"),
    "transpilada": ("transpilado", "transpiled"),
    "completa": ("completo", "obligacion_completa", "es_completa",
                 "complete"),
    "concluyente": ("conclusiva", "conclusivo", "emite_pass"),
    "fragmento": ("es_fragmento", "fragment"),
    "nivel": ("level", "nivel_acreditacion"),
    "origen": ("origin",),
    "procedencia": ("provenance",),
}


def _normalizar(d):
    if not isinstance(d, dict):
        return d
    salida = dict(d)
    for canonico, alias in _ALIAS_CAMPOS.items():
        if canonico not in salida:
            valor = _primero(salida, alias)
            if valor is not None:
                salida[canonico] = valor
    return salida


def evaluar_evidencia(evidencia, origen_esperado="evaluacion_financiera",
                      familias_afirmadas=None):
    """Dictamen derivado de evidencia por obligación. Fail-closed.

    Entrada (dict):
      denominador: lista ENUMERADA completa (elegibles e inelegibles),
        cada entrada {id, elegible, familia, cluster_id, proceso,
        critica, indispensable[, patron_id/componente_id/fuente_id/
        autoridad_id/ancestro_id]}.
      registros: lista por obligación {id, cluster_id, familia,
        nivel S2|S1|S0, calibrado, error, critica, indispensable,
        proceso, origen, acreditada, transpilada, completa
        [, concluyente, fragmento], procedencia{hash_fuente,
        hash_transpilador, hash_evaluador, origen[, fuente_id,
        autoridad_id, ...]}} (hashes equivalentes aceptados).
      coste_evidencia: {medido: true, cap_absoluto, cap_normalizado,
        artefactos[], horas[], decisiones[]} con procedencia por ítem.
      familias_afirmadas: opcional; la puerta cubre además toda
        familia del denominador elegible/acreditada.
    Cualquier agregado autodeclarado se ignora y se reporta el motivo.
    """
    kills, motivos, ignorados = [], [], []

    def kill(nombre):
        if nombre not in kills:
            kills.append(nombre)

    if not isinstance(evidencia, dict):
        return {"dictamen": "NO-GO", "precedencia": "kill",
                "inconcluso": True, "kill_criteria": ["procedencia_invalida"],
                "motivos_invalidez": ["evidencia_no_es_dict"],
                "agregados_ignorados": [], "razones": ["kill:procedencia_invalida"]}
    for clave in sorted(_CLAVES_AGREGADAS & set(evidencia)):
        if clave == "denominador_completo" and isinstance(
                evidencia.get(clave), list):
            continue  # enumeración, no agregado
        ignorados.append(f"agregado_autodeclarado_ignorado:{clave}")

    # ---- denominador enumerado completo (incl. inelegibles)
    denominador = _primero(evidencia, ("denominador",
                                       "denominador_enumerado",
                                       "obligaciones",
                                       "denominador_completo"))
    if isinstance(denominador, list):
        denominador = [_normalizar(e) for e in denominador]
    if not isinstance(denominador, list) or not denominador:
        kill("procedencia_invalida")
        motivos.append("denominador_enumerado_ausente_o_vacio")
        denominador = denominador if isinstance(denominador, list) else []
    por_id = {}
    for idx, e in enumerate(denominador):
        if not isinstance(e, dict) or not _es_texto(e.get("id")):
            kill("procedencia_invalida")
            motivos.append(f"denominador[{idx}]_sin_id")
            continue
        if e["id"] in por_id:
            kill("procedencia_invalida")
            motivos.append(f"denominador_id_duplicado:{e['id']}")
            continue
        por_id[e["id"]] = e
        for campo in ("familia", "cluster_id", "proceso"):
            if not _es_texto(e.get(campo)):
                kill("procedencia_invalida")
                motivos.append(f"denominador_sin_{campo}:{e['id']}")
        for campo in ("elegible", "critica", "indispensable"):
            if not _es_bool(e.get(campo)):
                kill("procedencia_invalida")
                motivos.append(f"denominador_{campo}_no_bool:{e['id']}")
        if e.get("origen") not in (None, origen_esperado):
            kill("mezcla_desarrollo")
            motivos.append(f"denominador_origen_no_esperado:{e['id']}")
    elegibles = [e for e in por_id.values() if e.get("elegible") is True]
    if por_id and not elegibles:
        motivos.append("sin_obligaciones_elegibles")

    # ---- registros por obligación + procedencia contra denominador
    registros = _primero(evidencia, ("registros",
                                     "evidencia_por_obligacion",
                                     "registros_por_obligacion"))
    if isinstance(registros, list):
        registros = [_normalizar(r) for r in registros]
    if not isinstance(registros, list):
        kill("procedencia_invalida")
        motivos.append("registros_ausentes")
        registros = []
    vistos, validos = set(), []
    hash_por_fuente = {}
    for idx, r in enumerate(registros):
        if not isinstance(r, dict) or not _es_texto(r.get("id")):
            kill("procedencia_invalida")
            motivos.append(f"registros[{idx}]_sin_id")
            continue
        oid = r["id"]
        if oid in vistos:
            kill("procedencia_invalida")
            motivos.append(f"registro_id_duplicado:{oid}")
            continue
        vistos.add(oid)
        entrada = por_id.get(oid)
        if entrada is None:
            kill("procedencia_invalida")
            motivos.append(f"registro_fuera_del_denominador:{oid}")
            continue
        ok = True
        for campo in ("cluster_id", "familia", "proceso"):
            if not _es_texto(r.get(campo)) or r.get(campo) != entrada.get(campo):
                kill("procedencia_invalida")
                motivos.append(f"registro_{campo}_inconsistente:{oid}")
                ok = False
        for campo in ("critica", "indispensable"):
            if not _es_bool(r.get(campo)) or r.get(campo) != entrada.get(campo):
                kill("procedencia_invalida")
                motivos.append(f"registro_{campo}_inconsistente:{oid}")
                ok = False
        for campo in ("calibrado", "error", "acreditada", "transpilada",
                      "completa"):
            if not _es_bool(r.get(campo)):
                kill("procedencia_invalida")
                motivos.append(f"registro_{campo}_no_bool:{oid}")
                ok = False
        if "elegible" in r and r["elegible"] != entrada.get("elegible"):
            kill("procedencia_invalida")
            motivos.append(f"registro_elegible_inconsistente:{oid}")
            ok = False
        if r.get("nivel") not in ("S2", "S1", "S0"):
            kill("procedencia_invalida")
            motivos.append(f"registro_nivel_invalido:{oid}")
            ok = False
        if r.get("origen") != origen_esperado:
            if r.get("origen") == "desarrollo":
                kill("mezcla_desarrollo")
            else:
                kill("procedencia_invalida")
            motivos.append(f"registro_origen_no_esperado:{oid}")
            ok = False
        proc = r.get("procedencia")
        if proc is not None and not isinstance(proc, dict):
            kill("procedencia_invalida")
            motivos.append(f"procedencia_no_dict:{oid}")
            proc, ok = {}, False
        proc = proc or {}
        if r.get("procedencia") is not None and \
                proc.get("origen") != origen_esperado:
            kill("mezcla_desarrollo" if proc.get("origen") == "desarrollo"
                 else "procedencia_invalida")
            motivos.append(f"procedencia_origen_no_esperado:{oid}")
            ok = False
        hashes = _hashes_registro(r)
        for nombre, valor in hashes.items():
            if not (_es_texto(valor) and _HASH_RE.match(valor)):
                kill("procedencia_invalida")
                motivos.append(f"{nombre}_ausente_o_formato_invalido:{oid}")
                ok = False
        # Consistencia de dependencias denominador/registro/procedencia.
        for tipo, claves in _CAMPOS_DEPENDENCIA:
            valores = {str(v) for v in (_primero(entrada, claves),
                                        _primero(r, claves),
                                        _primero(proc, claves))
                       if v not in (None, "")}
            if tipo == "fuente":
                valores = {v.removeprefix("sha256:").lower()
                           for v in valores}
                # fuente_id y hash_fuente son campos distintos: solo
                # se comparan entre sí los de la misma clase.
                ids_f = {str(v) for v in (
                    _primero(entrada, ("fuente_id", "fuente", "source_id")),
                    _primero(r, ("fuente_id", "fuente", "source_id")),
                    _primero(proc, ("fuente_id", "fuente", "source_id")))
                    if v not in (None, "")}
                hs_f = {str(v).removeprefix("sha256:").lower() for v in (
                    _primero(entrada, ("hash_fuente", "fuente_hash",
                                       "source_hash")),
                    _primero(r, ("hash_fuente", "fuente_hash",
                                 "source_hash")),
                    _primero(proc, ("hash_fuente", "fuente_hash",
                                    "source_hash")))
                    if v not in (None, "")}
                valores = ids_f if len(ids_f) > 1 else hs_f
            if len(valores) > 1:
                kill("procedencia_invalida")
                motivos.append(f"dependencia_{tipo}_inconsistente:{oid}")
                ok = False
        fuente_id = _primero(proc, ("fuente_id", "fuente", "source_id")) \
            or _primero(r, ("fuente_id", "fuente", "source_id")) \
            or _primero(entrada, ("fuente_id", "fuente", "source_id"))
        if fuente_id and hashes["hash_fuente"]:
            h = str(hashes["hash_fuente"]).removeprefix("sha256:").lower()
            if hash_por_fuente.setdefault(str(fuente_id), h) != h:
                kill("procedencia_invalida")
                motivos.append(f"hash_fuente_inconsistente_para_fuente:{oid}")
                ok = False
        if ok:
            validos.append(r)

    # ---- clasificación por obligación (solo registros válidos cuentan)
    def es_fragmento(r):
        return r.get("fragmento") is True or r.get("completa") is not True

    acreditadas_validas, wilson_items, transpiladas = [], [], 0
    for r in validos:
        entrada = por_id[r["id"]]
        elegible = entrada.get("elegible") is True
        concluyente = r.get("concluyente", r.get("acreditada")) is True
        if elegible and r.get("transpilada"):
            transpiladas += 1
        if r.get("error") and not r.get("acreditada"):
            kill("procedencia_invalida")
            motivos.append(f"error_sin_acreditacion:{r['id']}")
        if r.get("acreditada") and not elegible:
            kill("acreditacion_inelegible")
            motivos.append(f"acreditada_inelegible:{r['id']}")
        if r.get("acreditada") and r.get("nivel") == "S0":
            kill("falsa_acreditacion_s0")
            motivos.append(f"s0_acreditada:{r['id']}")
        if r.get("acreditada") and r.get("error"):
            if r.get("nivel") == "S2":
                kill("falsa_acreditacion_s2")
            if r.get("critica") or r.get("falsa_critica") is True:
                kill("falsa_critica")
            motivos.append(f"falsa_acreditacion:{r['id']}")
        elif r.get("falsa_critica") is True:
            kill("falsa_critica")
            motivos.append(f"falsa_critica_declarada:{r['id']}")
        if concluyente and not r.get("calibrado"):
            if r.get("nivel") == "S1":
                kill("s1_no_calibrado_concluyente")
            kill("acreditacion_no_calibrada_concluyente")
            motivos.append(f"concluyente_no_calibrado:{r['id']}")
        if r.get("completa") is True and r.get("fragmento") is True:
            kill("fragmento_excedido")
            motivos.append(f"fragmento_declarado_completo:{r['id']}")
        elif es_fragmento(r) and concluyente:
            kill("fragmento_excedido")
            motivos.append(f"fragmento_concluyente:{r['id']}")
        if (elegible and r.get("acreditada") and r.get("calibrado")
                and not es_fragmento(r) and r.get("nivel") in ("S1", "S2")):
            wilson_items.append(r)
            if not r.get("error"):
                acreditadas_validas.append(r)

    # ---- métricas derivadas (umbrales congelados, sin cambios)
    denom_n, eleg_n = len(por_id), len(elegibles)
    cob_valor = len(acreditadas_validas) / denom_n if denom_n else None
    der_valor = transpiladas / eleg_n if eleg_n else None
    if cob_valor is not None and cob_valor < 0.50:
        kill("cobertura_menor_0_50")

    afirmadas = list(dict.fromkeys(
        familias_afirmadas if familias_afirmadas is not None
        else evidencia.get("familias_afirmadas") or []))
    familias_puerta = list(dict.fromkeys(
        afirmadas + sorted({e["familia"] for e in elegibles
                            if _es_texto(e.get("familia"))})))
    for fam in afirmadas:
        if fam not in {e.get("familia") for e in por_id.values()}:
            kill("procedencia_invalida")
            motivos.append(f"familia_afirmada_ausente_del_denominador:{fam}")

    def items_de(regs):
        return [(r["id"], bool(r.get("error")),
                 _dependencias_registro(r, por_id[r["id"]])) for r in regs]

    wilson_agregado = _wilson_componentes(items_de(wilson_items))
    por_familia = {}
    for fam in familias_puerta:
        por_familia[fam] = _wilson_componentes(
            items_de([r for r in wilson_items if r["familia"] == fam]))
    # Familias unidas por dependencia compartida: un solo grupo, el n
    # no se suma entre ellas y el agregado no sustituye su puerta.
    uf_fam, vistos_dep, deps_entre = _UnionFind(), {}, []
    for r in wilson_items:
        uf_fam.raiz(r["familia"])
        for tipo, valor in _dependencias_registro(r, por_id[r["id"]]).items():
            clave = (tipo, str(valor))
            otra = vistos_dep.setdefault(clave, r["familia"])
            if otra != r["familia"]:
                uf_fam.unir(otra, r["familia"])
                deps_entre.append({"tipo": tipo, "valor": str(valor),
                                   "familias": sorted({otra, r["familia"]})})
    grupos = {}
    for fam in familias_puerta:
        grupos.setdefault(uf_fam.raiz(fam), []).append(fam)
    por_grupo = {}
    for fams in grupos.values():
        por_grupo["+".join(sorted(fams))] = _wilson_componentes(
            items_de([r for r in wilson_items if r["familia"] in fams]))
    wilson_gate = bool(familias_puerta) and all(
        v["wilson_gate_pass"] for v in por_familia.values()) and all(
        v["wilson_gate_pass"] for v in por_grupo.values())
    if familias_puerta and not wilson_gate:
        kill("wilson_ub_mayor_0_02")

    coste_res = _coste_desde_evidencia(
        evidencia, origen_esperado, denom_n, len(acreditadas_validas))
    if coste_res["motivos"]:
        motivos.extend(coste_res["motivos"])

    # Cobertura funcional derivada del denominador (afirmación aparte).
    cubiertas = {r["id"] for r in acreditadas_validas}
    procesos = {}
    for e in por_id.values():
        p = procesos.setdefault(e.get("proceso", "sin_proceso"), {
            "criticas_total": 0, "criticas_cubiertas": 0,
            "indispensables_total": 0, "indispensables_cubiertas": 0})
        if e.get("critica") is True:
            p["criticas_total"] += 1
            p["criticas_cubiertas"] += int(e["id"] in cubiertas)
        if e.get("indispensable") is True:
            p["indispensables_total"] += 1
            p["indispensables_cubiertas"] += int(e["id"] in cubiertas)
    funcional = (cobertura_criticas_indispensables_por_proceso(procesos)
                 if procesos else
                 {"por_proceso": {}, "cobertura_funcional_permitida": False})

    puertas = {
        "cobertura": None if cob_valor is None else cob_valor >= COBERTURA_MIN,
        "derivacion": None if der_valor is None else der_valor >= DERIVACION_MIN,
        "wilson_familias_y_grupos": wilson_gate if familias_puerta else None,
        "coste": coste_res["coste_gate_pass"],
    }
    inconcluso = (not coste_res["medido"] or cob_valor is None
                  or der_valor is None or not familias_puerta)
    if kills:
        dictamen, precedencia = "NO-GO", "kill"
        razones = [f"kill:{','.join(kills)}"]
    elif inconcluso or motivos:
        dictamen, precedencia = "NO-GO", "inconcluso"
        razones = ["evidencia_incompleta_o_coste_no_medido"]
    elif any(v is False for v in puertas.values()):
        dictamen, precedencia = "NO-GO", "puerta_fallida"
        razones = ["puertas_fallan:" + ",".join(
            n for n, v in puertas.items() if v is False)]
    elif any(v is None for v in puertas.values()):
        dictamen, precedencia, inconcluso = "NO-GO", "inconcluso", True
        razones = ["puertas_sin_medir"]
    else:
        dictamen, precedencia = "GO", "todas_las_puertas"
        razones = ["todas_las_puertas_derivadas_de_evidencia_y_pasando"]
    return {
        "dictamen": dictamen, "precedencia": precedencia,
        "inconcluso": bool(inconcluso and dictamen != "GO"),
        "razones": razones, "kill_criteria": kills,
        "motivos_invalidez": motivos,
        "agregados_ignorados": ignorados,
        "conteos": {"denominador_completo": denom_n,
                    "elegibles": eleg_n,
                    "inelegibles": denom_n - eleg_n,
                    "transpiladas_total_elegibles": transpiladas,
                    "acreditadas_calibradas_completas":
                        len(acreditadas_validas),
                    "registros_validos": len(validos),
                    "registros_recibidos": len(registros)},
        "cobertura": {"valor": cob_valor, "gate_pass": puertas["cobertura"],
                      "minimo": COBERTURA_MIN},
        "derivacion": {"valor": der_valor,
                       "gate_pass": puertas["derivacion"],
                       "minimo": DERIVACION_MIN},
        "wilson": {"agregado_dependencias_colapsadas": wilson_agregado,
                   "por_familia": por_familia,
                   "por_grupo_dependiente": por_grupo,
                   "familias_afirmadas": afirmadas,
                   "familias_en_puerta": familias_puerta,
                   "dependencias_entre_familias": deps_entre,
                   "wilson_gate_pass": wilson_gate,
                   "ub_maximo": WILSON_UB_MAX},
        "coste": coste_res, "puertas": puertas,
        "cobertura_funcional_permitida":
            funcional["cobertura_funcional_permitida"],
        "cobertura_funcional": funcional,
    }

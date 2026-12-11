#!/usr/bin/env python3
"""Validador mecánico de fixtures adversariales C3-S (5 enmiendas vinculantes).

No ejecuta el experimento C3-S ni 0D ni toca el núcleo: solo comprueba que
los fixtures JSON convierten las enmiendas en pruebas mecánicas evaluables.

Uso:
    python3 validate_fixtures.py [directorio_de_fixtures]
    (por defecto: ./fixtures junto a este script)

Esquema obligatorio por fixture:
    id                str  "C3S-E<enmienda>-<NN>", único
    amendment         int  1..5, coherente con el id
    title             str  no vacío
    scope             str  no vacío
    input             dict no vacío (escenario estructurado)
    ground_truth      dict no vacío (adjudicación esperada)
    pass_criteria     lista no vacía de aserciones {path, op, value}
    expected_decision str  no vacío

Objeto decisión: las aserciones se evalúan contra
    decision = {**ground_truth, "expected_decision": expected_decision}
`path` es una ruta con puntos sobre dicts (p. ej. "a.b").
Operaciones soportadas:
    eq / neq          actual == value / actual != value
    gt / gte / lt / lte   comparación numérica (bool no cuenta como número)
    in                actual está en value (value debe ser lista)
    contains          value está en actual (lista/str/dict)
    not_contains      value no está en actual

Umbrales congelados: si aparecen claves conocidas en cualquier nivel del
fixture deben valer literalmente Wilson <= 0.02, cobertura >= 0.75,
derivación >= 0.95, costes [25, 40, 20] y falsas S2 = 0.

Cobertura: >= 4 fixtures por enmienda (1..5) y >= 20 en total.
Prueba negativa interna: mutar en memoria el valor referenciado por una
aserción `eq` debe hacer fallar la evaluación; si no falla, el validador
falla (las aserciones no discriminarían).

Imprime conteos por enmienda y PASS/FAIL. Exit code 0 si PASS, 1 si FAIL.
"""

import copy
import json
import re
import sys
from collections import Counter
from pathlib import Path

MANDATORY_FIELDS = ("id", "amendment", "title", "scope", "input",
                    "ground_truth", "pass_criteria", "expected_decision")
ALLOWED_OPS = ("eq", "neq", "gt", "gte", "lt", "lte", "in", "contains", "not_contains")
ID_RE = re.compile(r"^C3S-E([1-5])-(\d{2})$")
MIN_PER_AMENDMENT = 4
MIN_TOTAL = 20

# Clave -> valor literal congelado exigido si la clave aparece.
FROZEN_THRESHOLDS = {
    "wilson_ub_max": 0.02,
    "wilson_max": 0.02,
    "wilson_threshold": 0.02,
    "coverage_min": 0.75,
    "derivation_min": 0.95,
    "false_s2_max": 0,
    "cost_caps_frozen": [25, 40, 20],
    "cost_caps": [25, 40, 20],
}

MISSING = object()


def resolve_path(obj, path):
    """Resuelve una ruta con puntos sobre dicts; MISSING si no existe."""
    cur = obj
    for part in path.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return MISSING
        cur = cur[part]
    return cur


def is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def eval_criterion(decision, criterion):
    """True/False si la aserción se cumple; ValueError si no es evaluable."""
    path, op, value = criterion["path"], criterion["op"], criterion["value"]
    actual = resolve_path(decision, path)
    if actual is MISSING:
        raise ValueError(f"path inexistente en la decisión: {path!r}")
    if op == "eq":
        return actual == value
    if op == "neq":
        return actual != value
    if op in ("gt", "gte", "lt", "lte"):
        if not (is_number(actual) and is_number(value)):
            raise ValueError(f"{op} exige números: {path!r}={actual!r} vs {value!r}")
        return {"gt": actual > value, "gte": actual >= value,
                "lt": actual < value, "lte": actual <= value}[op]
    if op == "in":
        if not isinstance(value, list):
            raise ValueError(f"'in' exige value lista: {path!r}")
        return actual in value
    if op in ("contains", "not_contains"):
        if not isinstance(actual, (list, str, dict)):
            raise ValueError(f"{op} exige actual lista/str/dict: {path!r}={actual!r}")
        return (value in actual) if op == "contains" else (value not in actual)
    raise ValueError(f"op no soportada: {op!r}")


def decision_of(fixture):
    return {**fixture["ground_truth"],
            "expected_decision": fixture["expected_decision"]}


def criteria_all_pass(fixture):
    decision = decision_of(fixture)
    return all(eval_criterion(decision, c) for c in fixture["pass_criteria"])


def check_frozen_thresholds(node, where, errors):
    if isinstance(node, dict):
        for key, val in node.items():
            if key in FROZEN_THRESHOLDS and val != FROZEN_THRESHOLDS[key]:
                errors.append(
                    f"{where}: umbral {key!r}={val!r} != congelado "
                    f"{FROZEN_THRESHOLDS[key]!r}")
            check_frozen_thresholds(val, where, errors)
    elif isinstance(node, list):
        for item in node:
            check_frozen_thresholds(item, where, errors)


def validate_fixture(fixture, where, errors):
    if not isinstance(fixture, dict):
        errors.append(f"{where}: el fixture no es un objeto JSON")
        return
    for field in MANDATORY_FIELDS:
        if field not in fixture:
            errors.append(f"{where}: falta campo obligatorio {field!r}")
    if errors and any(field not in fixture for field in MANDATORY_FIELDS):
        return

    fid, amendment = fixture["id"], fixture["amendment"]
    match = ID_RE.match(fid) if isinstance(fid, str) else None
    if not match:
        errors.append(f"{where}: id inválido {fid!r} (formato C3S-E<1-5>-<NN>)")
    elif amendment != int(match.group(1)):
        errors.append(f"{where}: amendment={amendment!r} incoherente con id {fid!r}")
    if amendment not in (1, 2, 3, 4, 5):
        errors.append(f"{where}: amendment fuera de 1..5: {amendment!r}")
    for field in ("title", "scope", "expected_decision"):
        if not (isinstance(fixture[field], str) and fixture[field].strip()):
            errors.append(f"{where}: {field} debe ser str no vacío")
    if not (isinstance(fixture["input"], dict) and fixture["input"]):
        errors.append(f"{where}: input debe ser dict no vacío")
    if not (isinstance(fixture["ground_truth"], dict) and fixture["ground_truth"]):
        errors.append(f"{where}: ground_truth debe ser dict no vacío")
        return

    criteria = fixture["pass_criteria"]
    if not (isinstance(criteria, list) and criteria):
        errors.append(f"{where}: pass_criteria debe ser lista no vacía")
        return
    decision = decision_of(fixture)
    for i, criterion in enumerate(criteria):
        label = f"{where} pass_criteria[{i}]"
        if not isinstance(criterion, dict) or set(criterion) < {"path", "op", "value"}:
            errors.append(f"{label}: debe ser objeto con path/op/value")
            continue
        if not (isinstance(criterion["path"], str) and criterion["path"].strip()):
            errors.append(f"{label}: path debe ser str no vacío")
            continue
        if criterion["op"] not in ALLOWED_OPS:
            errors.append(f"{label}: op no soportada {criterion['op']!r}")
            continue
        try:
            if not eval_criterion(decision, criterion):
                errors.append(
                    f"{label}: no se cumple {criterion['path']} "
                    f"{criterion['op']} {criterion['value']!r} contra ground_truth")
        except ValueError as exc:
            errors.append(f"{label}: no evaluable mecánicamente: {exc}")

    check_frozen_thresholds(fixture, where, errors)


def negative_test(fixtures):
    """Mutar en memoria un valor referenciado por un `eq` debe fallar.

    Devuelve (ok, detalle). Si ninguna aserción eq es mutable, no ok:
    las pruebas no discriminarían.
    """
    for fixture in fixtures:
        if not isinstance(fixture, dict):
            continue
        for criterion in fixture.get("pass_criteria") or []:
            if not isinstance(criterion, dict) or criterion.get("op") != "eq":
                continue
            path = criterion.get("path", "")
            if path == "expected_decision":
                mutated = copy.deepcopy(fixture)
                mutated["expected_decision"] = "__MUTATED_NEGATIVE__"
            elif resolve_path(fixture.get("ground_truth") or {}, path) is not MISSING:
                mutated = copy.deepcopy(fixture)
                node = mutated["ground_truth"]
                parts = path.split(".")
                for part in parts[:-1]:
                    node = node[part]
                node[parts[-1]] = "__MUTATED_NEGATIVE__"
            else:
                continue
            try:
                still_passes = criteria_all_pass(mutated)
            except (ValueError, KeyError, TypeError):
                still_passes = False
            if still_passes:
                return False, f"mutar {fixture.get('id')} {path!r} no hizo fallar"
            return True, f"mutar {fixture.get('id')} {path!r} hizo fallar (esperado)"
    return False, "ninguna aserción eq mutable para la prueba negativa"


def main(argv):
    fixtures_dir = (Path(argv[1]) if len(argv) > 1
                    else Path(__file__).resolve().parent / "fixtures")
    errors = []
    fixtures = []

    files = sorted(fixtures_dir.glob("*.json")) if fixtures_dir.is_dir() else []
    if not files:
        errors.append(f"sin fixtures JSON en {fixtures_dir}")
    for path in files:
        try:
            fixture = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            errors.append(f"{path.name}: JSON inválido: {exc}")
            continue
        fixtures.append(fixture)
        validate_fixture(fixture, path.name, errors)

    ids = [f["id"] for f in fixtures if isinstance(f, dict) and isinstance(f.get("id"), str)]
    for fid, count in Counter(ids).items():
        if count > 1:
            errors.append(f"id duplicado: {fid} x{count}")

    counts = Counter(f["amendment"] for f in fixtures
                     if isinstance(f, dict) and f.get("amendment") in (1, 2, 3, 4, 5))
    for amendment in (1, 2, 3, 4, 5):
        if counts[amendment] < MIN_PER_AMENDMENT:
            errors.append(
                f"enmienda {amendment}: {counts[amendment]} fixtures "
                f"< mínimo {MIN_PER_AMENDMENT}")
    if len(fixtures) < MIN_TOTAL:
        errors.append(f"total {len(fixtures)} fixtures < mínimo {MIN_TOTAL}")

    neg_ok, neg_detail = (negative_test(fixtures) if fixtures
                          else (False, "sin fixtures"))
    if not neg_ok:
        errors.append(f"prueba negativa interna falló: {neg_detail}")

    for amendment in (1, 2, 3, 4, 5):
        print(f"enmienda {amendment}: {counts[amendment]} fixtures")
    print(f"total: {len(fixtures)} fixtures")
    print(f"prueba negativa interna: {'OK' if neg_ok else 'FAIL'} ({neg_detail})")
    for error in errors:
        print(f"ERROR: {error}")
    print("FAIL" if errors else "PASS")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

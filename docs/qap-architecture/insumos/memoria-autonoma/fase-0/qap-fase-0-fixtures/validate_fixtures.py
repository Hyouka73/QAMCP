#!/usr/bin/env python3
"""Validador automático del esquema de fixtures de fase 0 QAP.

Uso: python3 validate_fixtures.py [directorio_fixtures]
Sin argumentos valida el directorio del propio script.
Salida: resumen + errores; código de salida 0 solo si todo pasa.
No ejecuta QAP ni prototipos: audita los instrumentos de validación.
"""
import collections
import hashlib
import json
import os
import re
import sys

SCOPES = {"decision_table", "raw_derivation", "stateful_e2e", "e2e_campaign"}
OPS = {"eq", "ne", "in", "contains", "not_contains", "gte", "lte",
       "exists", "absent", "set_eq", "seq_eq"}
REQUIRED = ["id", "contract_id", "acceptance_tests", "title", "scope",
            "input", "ground_truth", "ground_truth_provenance",
            "pass_criteria", "partial_credit"]
# Juicios precalculados prohibidos en entradas crudas (anti-fuga).
BANNED_RAW_KEYS = {"balanced", "filters_match_universe", "template_complete",
                   "more_permissive", "gap_resolved_by", "core_code_changes",
                   "compilable", "divergence_count", "formal_proof",
                   "extractor_outputs"}
BANNED_RAW_PREFIXES = ("server_computed_",)
# Respuesta esperada filtrada en el input: prohibida en TODO fixture (9.3/10).
# Allowlist: expected_ids/expected_keys son el manifiesto de universo declarado
# (dato de entrada C4, no la respuesta); precondition.expected es el valor de
# precondición declarado que el destino debe comprobar (dato, no resultado).
BANNED_ANSWER_KEYS = {"expected_match", "evidence_after", "answer",
                      "correct_answer", "ground_truth", "verdict",
                      "campaign_verdict", "case_results", "final_state"}
ALLOWED_EXPECTED_KEYS = {"expected_ids", "expected_keys"}


def flatten_leaves(value, path=""):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from flatten_leaves(v, f"{path}.{k}" if path else k)
    else:
        yield path, value


def all_keys(value):
    if isinstance(value, dict):
        for k, v in value.items():
            yield k
            yield from all_keys(v)
    elif isinstance(value, list):
        for v in value:
            yield from all_keys(v)


def walk_input(value, path="input"):
    """(ruta, clave) de cada clave del input, con ruta para allowlists."""
    if isinstance(value, dict):
        for k, v in value.items():
            yield f"{path}.{k}", k
            yield from walk_input(v, f"{path}.{k}")
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from walk_input(v, f"{path}[{i}]")


def canon(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False,
                      separators=(",", ":")).encode()


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
    errors, warnings = [], []
    fixtures, per_file = [], {}
    for name in sorted(os.listdir(base)):
        if not name.endswith(".json"):
            continue
        path = os.path.join(base, name)
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
        except Exception as exc:  # parseo
            errors.append(f"{name}: JSON no parsea: {exc}")
            continue
        items = data.get("fixtures") if isinstance(data, dict) else None
        if not isinstance(items, list):
            errors.append(f"{name}: sin lista 'fixtures'")
            continue
        per_file[name] = len(items)
        fixtures.extend(items)

    ids = [x.get("id") for x in fixtures]
    for fid, n in collections.Counter(ids).items():
        if n > 1:
            errors.append(f"id duplicado: {fid} x{n}")

    scope_counts = collections.Counter()
    a_counts = collections.Counter()
    n_assertions = 0
    for x in fixtures:
        fid = x.get("id", "<sin id>")
        for field in REQUIRED:
            if field not in x:
                errors.append(f"{fid}: falta campo obligatorio {field}")
        scope = x.get("scope")
        scope_counts[scope] += 1
        if scope not in SCOPES:
            errors.append(f"{fid}: scope fuera del vocabulario cerrado: {scope!r}")
        if scope == "decision_table" and x.get("raw_input_gate") != "E2E":
            errors.append(f"{fid}: decision_table sin raw_input_gate=E2E")
        if scope == "stateful_e2e" and "steps" not in x.get("input", {}):
            errors.append(f"{fid}: stateful_e2e sin steps")
        if scope == "e2e_campaign":
            inp = x.get("input", {})
            if not inp.get("raw_source_document"):
                errors.append(f"{fid}: e2e_campaign sin raw_source_document sin segmentar")
            dest = inp.get("destination", {})
            if not dest.get("capabilities"):
                errors.append(f"{fid}: e2e_campaign sin capacidades del destino declaradas")
            if not inp.get("preregistered_cases"):
                errors.append(f"{fid}: e2e_campaign sin casos pre-registrados")
            if not x.get("ground_truth", {}).get("case_results"):
                errors.append(f"{fid}: e2e_campaign sin ground truth por caso")
            if x.get("evidence_role") != "seed_integration_campaign_not_sustained_autonomy":
                errors.append(f"{fid}: e2e_campaign sin etiqueta de campaña semilla "
                              "(evidence_role=seed_integration_campaign_not_sustained_autonomy); "
                              "las campañas del paquete no prueban autonomía sostenida")
            # Constantes numéricas de la obligación deben existir en la fuente
            # cruda (patrón C0-09: límite 4500 exigido sin estar en la fuente).
            # Detecta literales numéricos; constantes en palabras o unidades
            # sin literal no son mecánicamente detectables así.
            src_numbers = set(re.findall(r"(?<![\w-])\d+(?:[.,]\d+)?(?![\w-])",
                                         inp.get("raw_source_document", "")))
            for case in inp.get("preregistered_cases", []):
                for num in re.findall(r"(?<![\w-])\d+(?:[.,]\d+)?(?![\w-])",
                                      str(case.get("obligation", ""))):
                    if num not in src_numbers:
                        errors.append(f"{fid}: constante {num} de la obligación "
                                      f"{case.get('case_id')} ausente de la fuente cruda")
            # Campaña mutante: estado posterior consultado al destino, no dado.
            if x.get("ground_truth", {}).get("effects_log"):
                actions = [s.get("action") for s in inp.get("steps", [])
                           if isinstance(s, dict)]
                if "query_destination_state" not in actions:
                    errors.append(f"{fid}: e2e_campaign mutante sin paso "
                                  "query_destination_state tras el despacho")
        if scope in ("raw_derivation", "e2e_campaign"):
            for key in all_keys(x.get("input", {})):
                if key in BANNED_RAW_KEYS or key.startswith(BANNED_RAW_PREFIXES):
                    errors.append(f"{fid}: juicio precalculado {key!r} en entrada cruda ({scope})")
        # Anti-fuga de respuesta en cualquier scope (dictamen 9.3/10).
        for ipath, key in walk_input(x.get("input", {})):
            if key in BANNED_ANSWER_KEYS:
                errors.append(f"{fid}: respuesta esperada {key!r} en input ({ipath}); "
                              "moverla a ground_truth")
            elif key.startswith("expected_") and key not in ALLOWED_EXPECTED_KEYS:
                errors.append(f"{fid}: campo expected_* {key!r} en input ({ipath}); "
                              "solo se permiten expected_ids/expected_keys "
                              "(manifiesto de universo declarado)")
            elif key == "expected" and ".precondition." not in ipath + ".":
                errors.append(f"{fid}: 'expected' en input fuera de precondition ({ipath})")
        if not x.get("ground_truth"):
            errors.append(f"{fid}: ground_truth vacío")
        for t in x.get("acceptance_tests", []):
            a_counts[t] += 1
            if not re.fullmatch(r"A([1-9]|1\d|2[0-2])", str(t)):
                errors.append(f"{fid}: acceptance_test inválido {t!r}")

        # DSL de aserciones
        asserted = {}
        for a in x.get("pass_criteria", []):
            n_assertions += 1
            if not isinstance(a, dict) or "path" not in a or "op" not in a:
                errors.append(f"{fid}: aserción no estructurada {a!r}")
                continue
            if a["op"] not in OPS:
                errors.append(f"{fid}: op fuera del DSL cerrado: {a['op']!r}")
            if a["op"] in ("exists", "absent") and "value" in a:
                errors.append(f"{fid}: {a['path']} {a['op']} no debe llevar value")
            if a["op"] not in ("exists", "absent") and "value" not in a:
                errors.append(f"{fid}: {a['path']} {a['op']} sin value")
            if a["op"] == "set_eq" and "effects_log" in a["path"]:
                errors.append(f"{fid}: set_eq sobre effects_log oculta duplicados; usar seq_eq")
            asserted.setdefault(a["path"], []).append(a)
        # Hojas del GT asertadas (umbrales max_*/min_* vía lte/gte sobre la métrica)
        for leaf_path, _ in flatten_leaves(x.get("ground_truth", {})):
            if leaf_path in asserted:
                continue
            leaf = leaf_path.rsplit(".", 1)[-1]
            stem = re.sub(r"^(max_|min_)", "", leaf)
            stem = re.sub(r"(_max|_min)$", "", stem)
            if (leaf.startswith(("max_", "min_")) or leaf.endswith(("_max", "_min"))) and any(
                    a["op"] in ("lte", "gte") and stem in p
                    for p, aa in asserted.items() for a in aa):
                continue
            errors.append(f"{fid}: hoja de ground_truth no asertada: {leaf_path}")
        # effects_log: seq_eq + conteo independiente
        gt = x.get("ground_truth", {})
        if isinstance(gt.get("effects_log"), list):
            ops = [a["op"] for a in asserted.get("effects_log", [])]
            if "seq_eq" not in ops:
                errors.append(f"{fid}: effects_log sin comparación seq_eq (orden+multiplicidad)")
            counts = [a for a in asserted.get("effects_count", []) if a["op"] == "eq"]
            if not counts or counts[0].get("value") != len(gt["effects_log"]):
                errors.append(f"{fid}: effects_count independiente ausente o distinto de len(effects_log)")
        # Hashes: simbólicos etiquetados; reales recomputados
        input_str = json.dumps(x.get("input", {}), ensure_ascii=False)
        symbolic = [h for h in re.findall(r"sha256:([A-Za-z0-9_-]+)", input_str)
                    if not re.fullmatch(r"[0-9a-f]{64}", h)]
        if symbolic and x.get("hash_integrity") != "symbolic_decision_only":
            errors.append(f"{fid}: hashes simbólicos sin etiqueta hash_integrity=symbolic_decision_only")
        if symbolic and scope == "e2e_campaign":
            errors.append(f"{fid}: e2e_campaign con hashes simbólicos")
        if x.get("integrity_claim") == "real_sha256":
            checks = x.get("input", {}).get("integrity_checks")
            if not checks:
                errors.append(f"{fid}: reclama integridad real sin integrity_checks")
            for chk in checks or []:
                presented = chk.get("presented_hash", "")
                if not re.fullmatch(r"sha256:[0-9a-f]{64}", presented):
                    errors.append(f"{fid}: presented_hash no es sha256 real: {presented!r}")
                    continue
                real = "sha256:" + hashlib.sha256(canon(chk.get("payload"))).hexdigest()
                expected = (x.get("ground_truth", {})
                            .get("integrity_expected_match", {})
                            .get(chk.get("element_id")))
                if expected is None:
                    errors.append(f"{fid}: sin integrity_expected_match en ground_truth "
                                  f"para {chk.get('element_id')}")
                elif (real == presented) != expected:
                    errors.append(f"{fid}: hash real no coincide con "
                                  f"ground_truth.integrity_expected_match en {chk.get('element_id')}")

    # Conteos contra README (tabla de archivos, total, scope, cobertura A)
    readme_path = os.path.join(base, "README.md")
    if os.path.exists(readme_path):
        readme = open(readme_path, encoding="utf-8").read()
        for name, n in per_file.items():
            m = re.search(r"\|\s*`" + re.escape(name) + r"`[^|]*\|[^|]*\|\s*(\d+)\s*\|", readme)
            if not m:
                errors.append(f"README: sin fila de conteo para {name}")
            elif int(m.group(1)) != n:
                errors.append(f"README: {name} dice {m.group(1)}, real {n}")
        m = re.search(r"\|\s*\*\*Total\*\*\s*\|[^|]*\|\s*\*\*(\d+)\*\*", readme)
        if not m or int(m.group(1)) != len(fixtures):
            errors.append(f"README: total no coincide con {len(fixtures)} fixtures")
        for scope, n in scope_counts.items():
            m = re.search(r"\|\s*`" + re.escape(str(scope)) + r"`\s*\|\s*(\d+)\s*\|", readme)
            if not m or int(m.group(1)) != n:
                errors.append(f"README: conteo scope {scope} no coincide con {n}")
        # Cobertura A: filas | A1 | ... | seguidas de fila de números
        lines = readme.splitlines()
        for i, line in enumerate(lines[:-1]):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if cells and all(re.fullmatch(r"A\d+", c) for c in cells):
                nums = [c.strip() for c in lines[i + 1].strip().strip("|").split("|")]
                if len(nums) == len(cells) and all(n.isdigit() for n in nums):
                    for t, n in zip(cells, nums):
                        if int(n) != a_counts.get(t, 0):
                            errors.append(f"README: cobertura {t} dice {n}, real {a_counts.get(t, 0)}")
    else:
        errors.append("README.md ausente")

    print(f"fixtures: {len(fixtures)} | aserciones: {n_assertions} | "
          f"archivos JSON: {len(per_file)}")
    print("scope:", dict(sorted((str(k), v) for k, v in scope_counts.items())))
    print("cobertura A:", {f"A{i}": a_counts.get(f"A{i}", 0) for i in range(1, 23)})
    for w in warnings:
        print("AVISO:", w)
    if errors:
        print(f"\nERRORES ({len(errors)}):")
        for e in errors:
            print(" -", e)
        return 1
    print("VALIDACIÓN OK: esquema, scope, DSL, GT, effects_log, hashes y conteos README.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

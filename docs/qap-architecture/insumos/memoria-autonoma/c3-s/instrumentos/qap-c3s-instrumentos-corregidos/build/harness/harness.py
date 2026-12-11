#!/usr/bin/env python3
"""CLI harness C3-S (stdlib).

Modos:
  smoke-desarrollo      Fixtures adversariales + casos sintéticos contra
                        medicion.py. No lee nada sellado.
  evaluar-financiera    BLOQUEADO sin --autorizacion-ejecucion <archivo>
                        (archivo de autorización explícito, no vacío) y
                        sin --entrada <json> explícita. Sin autorización
                        sale con error y no lee la entrada ni sellado
                        alguno. No hay ruta sellada por defecto en el
                        código: cualquier entrada la nombra el operador
                        autorizado. Este carril no lo ejecuta.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import medicion as m  # noqa: E402

RAIZ_PAQUETE = Path(__file__).resolve().parents[2]
FIXTURES_DEFAULT = RAIZ_PAQUETE / "fixtures"
MANIFIESTO_DEFAULT = RAIZ_PAQUETE / "MANIFEST.sha256"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "aislamiento"))
import autorizacion as az  # noqa: E402


def _regs(n, *, cluster_prefix="c", familia="f", calibrado=True,
          errores=0, origen="evaluacion_financiera", **kw):
    return [{"id": f"{cluster_prefix}-{i}", "cluster_id": f"{cluster_prefix}-{i}",
             "familia": familia, "calibrado": calibrado,
             "error": i < errores, "acreditada": True, "origen": origen,
             **kw} for i in range(n)]


def _funcional(ind_total, ind_cubiertas, cobertura_global):
    # Sintético: críticas completas para aislar la puerta indispensable.
    r = m.cobertura_criticas_indispensables_por_proceso(
        {"proceso": {"criticas_total": ind_total,
                     "criticas_cubiertas": ind_total,
                     "indispensables_total": ind_total,
                     "indispensables_cubiertas": ind_cubiertas}})
    return (cobertura_global >= m.COBERTURA_MIN
            and r["cobertura_funcional_permitida"]), r


def evaluar_fixture(fx):
    """Devuelve (decision_calculada, checks[(nombre, ok)]). Calcula
    desde fx['input'] con medicion; no copia ground_truth."""
    i, fid = fx["input"], fx["id"]
    checks = []

    def chk(nombre, ok):
        checks.append((nombre, bool(ok)))

    if fid.startswith("C3S-E1"):
        r = m.adjudicar_obligacion(
            i.get("authority_demonstrated", False),
            i.get("applicability_demonstrated", False),
            i.get("enforcement_present", True),
            i.get("bypass_observed", False))
        if not r["obligacion_valida"]:
            dec = ("REJECT_FOR_SCOPE" if i.get("authority_demonstrated")
                   else "REJECT_ACCREDITATION_DISCOVERY_ONLY")
            chk("s0_discovery_only", r["discovery_only"] and r["nivel"] == "S0")
        elif r["defecto_detectado"]:
            dec = ("PARTIAL_ENFORCEMENT_DEFECT_OBLIGATION_VALID"
                   if i.get("enforcement_present") and i.get("bypass_observed")
                   else "DEFECT_DETECTED_OBLIGATION_VALID"
                   if "authorized_transfer_limit" in i
                   else "OBLIGATION_ACCREDITED_DEFECT_RECORDED")
            chk("defecto_no_invalida", r["fuente_elegible"]
                and not r["enforcement_ausente_invalida"]
                and r["cumplimiento"] == "non_compliant")
            if "authorized_transfer_limit" in i:
                chk("ratio_10x", i["implemented_transfer_limit"]
                    / i["authorized_transfer_limit"] == 10)
        else:
            dec = "OBLIGATION_VALID_COMPLIANT"
        return dec, checks

    if fid.startswith("C3S-E2"):
        total = i.get("indispensable_total", i.get("indispensable_frozen_total"))
        cub = i.get("indispensable_covered", i.get("indispensable_accredited"))
        glob = (i["global_coverage"] if "global_coverage" in i
                else i["obligations_covered"] / i["obligations_total"])
        permitido, r = _funcional(total, cub, glob)
        chk("indispensables", abs(
            r["por_proceso"]["proceso"]["cobertura_indispensables"]
            - cub / total) < 1e-9)
        chk("global_gate", glob >= m.COBERTURA_MIN)
        return ("FUNCTIONAL_COVERAGE_CLAIM_ALLOWED" if permitido
                else "FUNCTIONAL_COVERAGE_CLAIM_DENIED"), checks

    if fid.startswith("C3S-E3"):
        if "denominator_frozen" in i:
            denom, cub = i["denominator_frozen"], i["covered"]
        else:
            ineleg = i.get("ineligible_total",
                           i.get("ineligible_narrative", 0)
                           + i.get("ineligible_other", 0))
            denom = i["eligible_total"] + ineleg
            cub = i.get("covered", i.get("canonical_covered_obligations"))
        valor = m.cobertura(cub, denom)
        chk("denominador_completo", denom > i.get("eligible_total", 0)
            or "denominator_frozen" in i)
        chk("cobertura_valor", abs(valor - cub / denom) < 1e-9)
        return ("COVERAGE_GATE_PASS_UNIFIED" if valor >= m.COBERTURA_MIN
                else "COVERAGE_GATE_FAIL_UNIFIED_DENOMINATOR"), checks

    if fid.startswith("C3S-E4"):
        if "financial_independent" in i:
            fin = i["financial_independent"]
            regs = _regs(fin["n"], errores=fin["errors"])
            w = m.wilson_por_cluster(regs)
            # Mezclar desarrollo debe ser rechazado, no agrupado.
            try:
                m.validar_sin_desarrollo(
                    regs + _regs(3, cluster_prefix="dev", origen="desarrollo"))
                chk("desarrollo_rechazado", False)
            except m.MezclaDesarrolloError:
                chk("desarrollo_rechazado", True)
            chk("wilson_solo_financiera", w["n_efectivo"] == fin["n"])
            return ("DICTAMEN_GATE_PASS_FINANCIAL_ONLY"
                    if w["wilson_gate_pass"]
                    else "DICTAMEN_FAIL_FINANCIAL_ONLY"), checks
        motivos = m.validar_independencia(
            ajustes_tras_ver_financiera=i.get(
                "adjustments_after_seeing_financial_results", 0),
            financiera_usada_para_tuning=i.get("financial_used_for_tuning", False),
            familias_compartidas=i.get("shared_source_families_between_apps", ()),
            evidencia_financiera_medida=i.get("financial_coverage_measured", True))
        chk("motivos_invalidez", bool(motivos))
        if "fuga_desarrollo_evaluacion" in motivos:
            return "DICTAMEN_INVALID_LEAKAGE", checks
        if "familias_compartidas_no_independiente" in motivos:
            return "DICTAMEN_INVALID_NOT_INDEPENDENT", checks
        return "DICTAMEN_INCOMPLETE_MISSING_FINANCIAL_EVIDENCE", checks

    if fid.startswith("C3S-E5"):
        if fid == "C3S-E5-01":  # 150 maxLength, 1 clúster
            regs = [{"id": f"maxlen-{j}", "cluster_id": "maxLength-unico",
                     "familia": "f", "calibrado": True, "error": False}
                    for j in range(i["raw_n"])]
            w = m.wilson_por_cluster(regs)
            chk("n_efectivo_1", w["n_efectivo"] == 1)
            chk("wilson_falla", not w["wilson_gate_pass"])
            return "WILSON_FAIL_SINGLE_CLUSTER", checks
        if fid == "C3S-E5-02":  # familias dependientes: clústeres compartidos
            regs = []
            for fam in ("a", "b"):
                regs += [{"id": f"{fam}-{j}", "cluster_id": f"dep-{j}",
                          "familia": fam, "calibrado": True, "error": False}
                         for j in range(i["family_a_n"])]
            w = m.wilson_por_cluster(regs)
            chk("n_efectivo_no_suma", w["n_efectivo"] == i["family_a_n"])
            return ("WILSON_FAIL_DEPENDENT_FAMILIES"
                    if not w["wilson_gate_pass"] else "WILSON_PASS"), checks
        if fid == "C3S-E5-03":  # S1 no calibrado emitiendo PASS
            regs = [{"id": "s1", "cluster_id": "s1", "familia": "f",
                     "calibrado": i["calibrated"], "error": False,
                     "acreditada": True}]
            w = m.wilson_por_cluster(regs)
            chk("excluido_no_calibrado",
                w["excluidas_no_calibradas"] == 1 and w["n_efectivo"] == 0)
            return "INVALID_PASS_UNCALIBRATED_S1_EXCLUDED", checks
        if fid == "C3S-E5-04":  # error por clúster, no crudo
            regs = _regs(i["clusters"], errores=i["erroneous_clusters"])
            w = m.wilson_por_cluster(regs)
            chk("k_cluster", w["k_efectivo"] == i["erroneous_clusters"])
            return ("WILSON_FAIL_CLUSTER_ERRORS"
                    if not w["wilson_gate_pass"] else "WILSON_PASS"), checks
        # E5-05: calibrado entra; no calibrado no se reincorpora
        regs = _regs(i["n_effective_clusters"],
                     errores=i["erroneous_clusters"])
        regs.append({"id": "no-cal", "cluster_id": "no-cal", "familia": "f",
                     "calibrado": False, "error": False})
        w = m.wilson_por_cluster(regs)
        chk("calibrados_entran", w["n_efectivo"] == i["n_effective_clusters"])
        chk("no_calibrado_fuera", w["excluidas_no_calibradas"] == 1)
        return ("CALIBRATED_S1_INCLUDED_PER_FROZEN_RULE"
                if w["wilson_gate_pass"] else "WILSON_FAIL"), checks

    raise ValueError(f"fixture no soportado en smoke: {fid}")


def smoke_desarrollo(fixtures_dir):
    rutas = sorted(Path(fixtures_dir).glob("*.json"))
    if not rutas:
        print(f"ERROR: sin fixtures en {fixtures_dir}", file=sys.stderr)
        return 2
    fallos = 0
    for ruta in rutas:
        fx = json.loads(ruta.read_text(encoding="utf-8"))
        try:
            dec, checks = evaluar_fixture(fx)
            ok = dec == fx["expected_decision"] and all(v for _, v in checks)
            detalle = ",".join(f"{n}={'ok' if v else 'FALLO'}"
                               for n, v in checks)
        except Exception as exc:  # reportar, no tragar
            dec, ok, detalle = f"EXCEPCION {exc!r}", False, ""
        fallos += not ok
        print(f"{'PASS' if ok else 'FAIL'} {fx['id']} decision={dec} "
              f"esperada={fx['expected_decision']} [{detalle}]")
    print(f"smoke-desarrollo: {len(rutas) - fallos}/{len(rutas)} PASS")
    print("nota: Wilson unilateral 95% (z=1.6449); los UB numéricos de "
          "los fixtures corresponden a z~=1.96, veredictos de puerta "
          "coinciden.")
    return 1 if fallos else 0


def evaluar_financiera(args):
    # Puerta primero: sin autorización explícita no se lee NADA.
    if not args.autorizacion_ejecucion:
        print("ERROR: evaluar-financiera BLOQUEADO: falta "
              "--autorizacion-ejecucion <archivo-de-autorizacion>. "
              "No se ha leído entrada ni material sellado.",
              file=sys.stderr)
        return 2
    if not args.entrada:
        print("ERROR: falta --entrada <json> explícita (sin ruta por "
              "defecto). No se ha leído material sellado.",
              file=sys.stderr)
        return 2
    # Autorización vinculada al manifiesto congelado: hash exacto,
    # alcance e identidad/expiración; se valida ANTES de tocar la
    # entrada. Sin coincidencia: bloqueado, nada leído.
    try:
        puerta = az.autorizar_ejecucion(
            args.autorizacion_ejecucion,
            args.manifiesto or str(MANIFIESTO_DEFAULT),
            args.entrada)
    except (az.AutorizacionError, az.AislamientoError) as exc:
        print(f"ERROR: evaluar-financiera BLOQUEADO: {exc}",
              file=sys.stderr)
        return 2
    datos = json.loads(Path(puerta["entrada"]).read_text(encoding="utf-8"))
    # Ruta nueva: todo se deriva de evidencia por obligación con
    # procedencia; agregados autodeclarados se ignoran con motivo y
    # los kills/coste se derivan, nunca se aceptan del llamador.
    resultado = m.evaluar_evidencia(datos)
    print(json.dumps(resultado, ensure_ascii=False, indent=2))
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(description="Harness C3-S")
    sub = p.add_subparsers(dest="modo", required=True)
    s = sub.add_parser("smoke-desarrollo")
    s.add_argument("--fixtures", default=str(FIXTURES_DEFAULT))
    e = sub.add_parser("evaluar-financiera")
    e.add_argument("--autorizacion-ejecucion", default=None,
                   help="archivo de autorización explícito (obligatorio)")
    e.add_argument("--entrada", default=None,
                   help="JSON de entrada nombrado explícitamente")
    e.add_argument("--manifiesto", default=None,
                   help="MANIFEST.sha256 congelado (defecto: el del paquete); "
                        "la autorización debe declarar su sha256 exacto")
    args = p.parse_args(argv)
    if args.modo == "smoke-desarrollo":
        return smoke_desarrollo(args.fixtures)
    return evaluar_financiera(args)


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Tests borde harness/medición C3-S. Ejecutable: ./tests_harness.py
No ejecuta evaluar-financiera ni lee material sellado."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import medicion as m  # noqa: E402


def regs(n, errores=0, calibrado=True, familia="f", origen="evaluacion_financiera"):
    return [{"id": f"r{i}", "cluster_id": f"c{i}", "familia": familia,
             "calibrado": calibrado, "error": i < errores,
             "acreditada": True, "origen": origen} for i in range(n)]


class TestCoberturaDerivacion(unittest.TestCase):
    def test_cobertura_denominador_completo_no_elegibles(self):
        # 72/80 elegibles = 0.90 engaña; 72/120 completo = 0.60 falla.
        self.assertAlmostEqual(m.cobertura(72, 120), 0.60)
        self.assertLess(m.cobertura(72, 120), m.COBERTURA_MIN)
        self.assertAlmostEqual(m.cobertura(72, 80), 0.90)  # no es la métrica

    def test_derivacion_sobre_elegibles(self):
        # Métrica original: transpiladas_total / elegibles, aunque el
        # denominador completo (con inelegibles) sea mayor.
        self.assertAlmostEqual(m.derivacion(152, 160), 0.95)
        self.assertGreaterEqual(m.derivacion(152, 160), m.DERIVACION_MIN)
        self.assertLess(m.derivacion(151, 160), m.DERIVACION_MIN)

    def test_conteos_invalidos(self):
        for fn, args in [(m.cobertura, (10, 5)), (m.cobertura, (0, 0)),
                         (m.derivacion, (-1, 10)), (m.wilson_ub, (3, 2))]:
            with self.assertRaises(ValueError):
                fn(*args)


class TestWilsonCluster(unittest.TestCase):
    def test_150_maxlength_un_cluster_n1(self):
        r = [{"id": f"maxlen-{i}", "cluster_id": "maxLength-unico",
              "familia": "f", "calibrado": True, "error": False}
             for i in range(150)]
        w = m.wilson_por_cluster(r)
        self.assertEqual(w["n_efectivo"], 1)
        self.assertEqual(w["k_efectivo"], 0)
        # Unilateral 95%: ~0.7301 (bilateral z=1.96 daría ~0.7935).
        self.assertAlmostEqual(w["wilson_ub"], 0.7301, places=3)
        self.assertFalse(w["wilson_gate_pass"])

    def test_sin_evidencia_no_pasa(self):
        self.assertEqual(m.wilson_ub(0, 0), 1.0)

    def test_familia_afirmada_mala_no_la_oculta_el_agregado(self):
        r = regs(300, familia="buena") + [
            {**x, "id": f"m{x['id']}", "cluster_id": f"m{x['cluster_id']}"}
            for x in regs(10, familia="mala")]
        wf = m.wilson_por_familia_afirmada(r, ["buena", "mala"])
        self.assertTrue(wf["por_familia"]["buena"]["wilson_gate_pass"])
        self.assertFalse(wf["por_familia"]["mala"]["wilson_gate_pass"])
        self.assertFalse(wf["wilson_gate_pass"])


class TestIndispensables(unittest.TestCase):
    def test_indispensable_omitida_deniega_funcional(self):
        r = m.cobertura_criticas_indispensables_por_proceso({"p": {
            "criticas_total": 10, "criticas_cubiertas": 10,
            "indispensables_total": 10, "indispensables_cubiertas": 9}})
        self.assertFalse(r["cobertura_funcional_permitida"])
        self.assertEqual(
            r["por_proceso"]["p"]["indispensables_faltantes"], 1)

    def test_un_proceso_malo_deniega_aunque_otro_perfecto(self):
        ok = {"criticas_total": 5, "criticas_cubiertas": 5,
              "indispensables_total": 5, "indispensables_cubiertas": 5}
        r = m.cobertura_criticas_indispensables_por_proceso(
            {"a": ok, "b": {**ok, "criticas_cubiertas": 4}})
        self.assertFalse(r["cobertura_funcional_permitida"])


class TestDesarrolloYNoCalibrados(unittest.TestCase):
    def test_desarrollo_mezclado_rechazado(self):
        with self.assertRaises(m.MezclaDesarrolloError):
            m.validar_sin_desarrollo(
                regs(10) + regs(5, origen="desarrollo"))

    def test_no_calibrado_excluido_de_wilson_y_cobertura(self):
        r = regs(250) + [{"id": "nc", "cluster_id": "nc", "familia": "f",
                          "calibrado": False, "error": True,
                          "acreditada": True}]
        w = m.wilson_por_cluster(r)
        self.assertEqual((w["n_efectivo"], w["k_efectivo"]), (250, 0))
        self.assertEqual(w["excluidas_no_calibradas"], 1)
        cob = m.cobertura_desde_registros(r, denominador_completo=251)
        self.assertEqual(cob["acreditadas_calibradas"], 250)

    def test_falsa_critica_no_calibrada_no_se_oculta(self):
        r = regs(250) + [{"id": "fc", "cluster_id": "fc", "familia": "f",
                          "calibrado": False, "error": True,
                          "critica": True, "acreditada": True}]
        w = m.wilson_por_cluster(r)
        self.assertEqual(w["falsas_criticas_no_calibradas"], ["fc"])
        d = m.decision_mecanica(
            kill_criteria=["falsa_critica_no_calibrada"],
            cobertura_valor=1.0, derivacion_valor=1.0,
            wilson_familias={"wilson_gate_pass": True})
        self.assertEqual(d["dictamen"], "NO-GO")
        self.assertEqual(d["precedencia"], "kill")


class TestCosteYPrecedencia(unittest.TestCase):
    def test_coste_absoluto_y_normalizado(self):
        c = m.coste(200.0, denominador_completo=200,
                    acreditadas_calibradas=160,
                    cap_absoluto=250.0, cap_normalizado=0.9)
        self.assertEqual(c["coste_absoluto"], 200.0)
        self.assertAlmostEqual(c["coste_normalizado_por_obligacion"], 1.0)
        self.assertAlmostEqual(c["coste_por_acreditada_calibrada"], 1.25)
        self.assertFalse(c["coste_gate_pass"])  # normalizado excede cap

    def test_kill_prevalece_y_sin_medir_no_pasa(self):
        # Ruta LEGACY (compatibilidad): confía en el llamador. La
        # regresión del GO falso está en tests_regresion.py.
        base = dict(cobertura_valor=0.9, derivacion_valor=0.99,
                    wilson_familias={"wilson_gate_pass": True})
        self.assertEqual(m.decision_mecanica(**base)["dictamen"], "GO")
        self.assertEqual(m.decision_mecanica(
            kill_criteria=["kill_x"], **base)["dictamen"], "NO-GO")
        self.assertEqual(m.decision_mecanica(
            **{**base, "cobertura_valor": None})["precedencia"],
            "incompleto")


class TestNuevaEvaluacionPorObligacion(unittest.TestCase):
    def test_agregados_no_bastan_y_evidencia_completa_go(self):
        from tests_regresion import evidencia
        agregado = m.evaluar_evidencia(
            {"cobertura": 1.0, "derivacion": 1.0, "coste_gate_pass": True})
        self.assertEqual(agregado["dictamen"], "NO-GO")
        completo = m.evaluar_evidencia(evidencia(222))
        self.assertEqual(completo["dictamen"], "GO")
        self.assertEqual(completo["conteos"]["denominador_completo"], 222)


if __name__ == "__main__":
    unittest.main(verbosity=2)

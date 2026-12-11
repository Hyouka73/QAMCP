#!/usr/bin/env python3
"""Regresión falso GO C3-S + nueva evaluación por obligación.

Ejecutable: ./tests_regresion.py  (solo datos sintéticos; no ejecuta
C3-S ni lee material sellado/financiero.)
"""
import copy
import hashlib
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import medicion as m  # noqa: E402

ORIGEN = "evaluacion_financiera"


def h(texto):
    return hashlib.sha256(texto.encode()).hexdigest()


def evidencia(n=222, *, inelegibles=0, errores=(), critica_error=True,
              coste=True, familia="familia_unica"):
    """n unidades independientes elegibles (+ inelegibles enumeradas)."""
    denominador, registros = [], []
    for i in range(n):
        oid = f"obl-{i}"
        critica = i in errores and critica_error
        denominador.append({
            "id": oid, "elegible": True, "familia": familia,
            "cluster_id": f"cluster-{i}", "proceso": "proceso",
            "critica": critica, "indispensable": critica})
        registros.append({
            "id": oid, "cluster_id": f"cluster-{i}", "familia": familia,
            "nivel": "S2", "calibrado": True, "error": i in errores,
            "critica": critica, "indispensable": critica,
            "proceso": "proceso", "origen": ORIGEN, "acreditada": True,
            "transpilada": True, "completa": True, "concluyente": True,
            "procedencia": {
                "hash_fuente": h(f"fuente-{i}"),
                "hash_transpilador": h("transpilador"),
                "hash_evaluador": h("evaluador"), "origen": ORIGEN,
                "fuente_id": f"fuente-{i}",
                "autoridad_id": f"autoridad-{i}",
                "patron_id": f"patron-{i}",
                "componente_id": f"componente-{i}",
                "ancestro_id": f"ancestro-{i}"}})
    for j in range(inelegibles):
        denominador.append({
            "id": f"inelegible-{j}", "elegible": False, "familia": "narrativa",
            "cluster_id": f"cluster-inelegible-{j}", "proceso": "proceso",
            "critica": False, "indispensable": False})
    ev = {"denominador": denominador, "registros": registros,
          "familias_afirmadas": [familia]}
    if coste:
        def item(iid, **kw):
            return {"id": iid, **kw, "procedencia": {
                "hash": h(f"coste-{iid}"), "origen": ORIGEN}}
        ev["coste_evidencia"] = {
            "medido": True, "cap_absoluto": 1000.0, "cap_normalizado": 10.0,
            "artefactos": [item("artefacto-1", importe=100.0)],
            "horas": [item("horas-1", horas=2.0, tarifa=50.0)],
            "decisiones": [item("decision-1", importe=25.0)]}
    return ev


class TestFalsoGO222(unittest.TestCase):
    def test_legacy_go_nueva_ruta_no_go_kill(self):
        ev = evidencia(222, errores={0}, coste=False)
        # Ruta legacy: kills omitidos + coste_gate_pass=None => GO falso,
        # aunque hay 1 falsa acreditación crítica S2 y coste no medido.
        legacy = m.decision_mecanica(
            kill_criteria=(), cobertura_valor=1.0, derivacion_valor=1.0,
            wilson_familias={"wilson_gate_pass": True},
            coste_gate_pass=None)
        self.assertEqual(legacy["dictamen"], "GO")

        r = m.evaluar_evidencia(ev)
        w = r["wilson"]["por_familia"]["familia_unica"]
        # Wilson 1/222 pasa la puerta; el kill prevalece sobre él.
        self.assertEqual((w["k_efectivo"], w["n_efectivo"]), (1, 222))
        self.assertAlmostEqual(w["wilson_ub"], 0.01993536955095284, places=12)
        self.assertLessEqual(w["wilson_ub"], m.WILSON_UB_MAX)
        self.assertTrue(r["wilson"]["wilson_gate_pass"])
        self.assertEqual(r["dictamen"], "NO-GO")
        self.assertEqual(r["precedencia"], "kill")
        self.assertIn("falsa_acreditacion_s2", r["kill_criteria"])
        self.assertIn("falsa_critica", r["kill_criteria"])
        self.assertFalse(r["coste"]["medido"])
        self.assertIn("coste_no_medido_ausente", r["motivos_invalidez"])
        self.assertEqual(r["conteos"]["denominador_completo"], 222)
        self.assertAlmostEqual(r["cobertura"]["valor"], 221 / 222)
        self.assertAlmostEqual(r["derivacion"]["valor"], 1.0)

    def test_sin_error_ni_coste_nunca_go(self):
        r = m.evaluar_evidencia(evidencia(222, coste=False))
        self.assertEqual(r["dictamen"], "NO-GO")
        self.assertEqual(r["precedencia"], "inconcluso")
        self.assertTrue(r["inconcluso"])
        self.assertEqual(r["kill_criteria"], [])

    def test_evidencia_completa_con_coste_medido_go(self):
        r = m.evaluar_evidencia(evidencia(222))
        self.assertEqual(r["dictamen"], "GO", r)
        self.assertEqual(r["coste"]["coste_absoluto"], 225.0)
        self.assertAlmostEqual(
            r["coste"]["coste_normalizado_por_obligacion"], 225.0 / 222)


class TestAgregadosYDenominador(unittest.TestCase):
    def test_agregados_autodeclarados_no_bastan(self):
        r = m.evaluar_evidencia({
            "cobertura": 1.0, "derivacion": 1.0, "wilson_ub": 0.0,
            "acreditadas_calibradas": 222, "denominador_completo": 222,
            "elegibles": 222, "transpiladas_total": 222,
            "coste_gate_pass": True, "kill_criteria": []})
        self.assertEqual(r["dictamen"], "NO-GO")
        self.assertIn("procedencia_invalida", r["kill_criteria"])
        self.assertTrue(any("cobertura" in x
                            for x in r["agregados_ignorados"]))

    def test_cobertura_denominador_completo_derivacion_elegibles(self):
        # 222 acreditadas / 322 completo = .689 falla cobertura;
        # derivación 222/222 elegibles = 1.0 (inelegibles no entran).
        r = m.evaluar_evidencia(evidencia(222, inelegibles=100))
        self.assertAlmostEqual(r["cobertura"]["valor"], 222 / 322)
        self.assertAlmostEqual(r["derivacion"]["valor"], 1.0)
        self.assertEqual(r["dictamen"], "NO-GO")
        self.assertEqual(r["precedencia"], "puerta_fallida")

    def test_cobertura_menor_050_es_kill(self):
        r = m.evaluar_evidencia(evidencia(222, inelegibles=300))
        self.assertLess(r["cobertura"]["valor"], 0.50)
        self.assertIn("cobertura_menor_0_50", r["kill_criteria"])
        self.assertEqual(r["precedencia"], "kill")


class TestProcedenciaYKills(unittest.TestCase):
    def test_hash_ausente_y_familia_inconsistente(self):
        ev = evidencia(222)
        del ev["registros"][0]["procedencia"]["hash_evaluador"]
        ev["registros"][1]["familia"] = "otra"
        r = m.evaluar_evidencia(ev)
        self.assertIn("procedencia_invalida", r["kill_criteria"])
        self.assertEqual(r["dictamen"], "NO-GO")

    def test_id_duplicado_y_fuera_de_denominador(self):
        ev = evidencia(222)
        ev["registros"].append(copy.deepcopy(ev["registros"][0]))
        extra = copy.deepcopy(ev["registros"][1])
        extra["id"] = "no-enumerada"
        ev["registros"].append(extra)
        r = m.evaluar_evidencia(ev)
        self.assertIn("procedencia_invalida", r["kill_criteria"])

    def test_mezcla_desarrollo_kill(self):
        ev = evidencia(222)
        ev["registros"][0]["origen"] = "desarrollo"
        r = m.evaluar_evidencia(ev)
        self.assertIn("mezcla_desarrollo", r["kill_criteria"])

    def test_s1_no_calibrado_concluyente_y_fragmento_kill(self):
        ev = evidencia(222)
        ev["registros"][0].update(nivel="S1", calibrado=False)
        ev["registros"][1].update(completa=False, fragmento=True)
        r = m.evaluar_evidencia(ev)
        self.assertIn("s1_no_calibrado_concluyente", r["kill_criteria"])
        self.assertIn("fragmento_excedido", r["kill_criteria"])

    def test_coste_autodeclarado_sin_items_no_medido(self):
        ev = evidencia(222, coste=False)
        ev["coste_evidencia"] = {"medido": True, "coste_total": 1.0,
                                 "cap_absoluto": 10.0,
                                 "cap_normalizado": 10.0}
        r = m.evaluar_evidencia(ev)
        self.assertFalse(r["coste"]["medido"])
        self.assertEqual(r["dictamen"], "NO-GO")


class TestDependenciasYFamilias(unittest.TestCase):
    def test_dependencia_entre_familias_no_suma_n(self):
        # Dos familias de 100 compartiendo clúster/fuente/autoridad/etc:
        # agregado n=100 (no 200): Wilson 0/100>.02, 0/200 pasaría y grupo dependiente en puerta.
        ev_a = evidencia(100, familia="a")
        ev_b = evidencia(100, familia="b")
        for reg in ev_b["registros"]:
            reg["id"] = "b-" + reg["id"]
        for den in ev_b["denominador"]:
            den["id"] = "b-" + den["id"]
        ev = {"denominador": ev_a["denominador"] + ev_b["denominador"],
              "registros": ev_a["registros"] + ev_b["registros"],
              "familias_afirmadas": ["a", "b"],
              "coste_evidencia": ev_a["coste_evidencia"]}
        r = m.evaluar_evidencia(ev)
        agg = r["wilson"]["agregado_dependencias_colapsadas"]
        self.assertEqual(agg["n_efectivo"], 100)
        self.assertTrue(r["wilson"]["dependencias_entre_familias"])
        self.assertIn("a+b", r["wilson"]["por_grupo_dependiente"])
        self.assertEqual(
            r["wilson"]["por_grupo_dependiente"]["a+b"]["n_efectivo"], 100)
        self.assertFalse(r["wilson"]["wilson_gate_pass"])
        self.assertIn("wilson_ub_mayor_0_02", r["kill_criteria"])

    def test_familia_mala_no_la_oculta_agregado(self):
        ev_a = evidencia(300, familia="buena")
        ev_b = evidencia(10, familia="mala")
        for reg in ev_b["registros"]:
            reg["id"] = "m-" + reg["id"]
            reg["cluster_id"] = "m-" + reg["cluster_id"]
            reg["procedencia"]["fuente_id"] = "m-" + reg["procedencia"]["fuente_id"]
            reg["procedencia"]["hash_fuente"] = h("m-fuente-" + reg["id"])
            for campo in ("autoridad_id", "patron_id", "componente_id",
                          "ancestro_id"):
                reg["procedencia"][campo] = "m-" + reg["procedencia"][campo]
        for den in ev_b["denominador"]:
            den["id"] = "m-" + den["id"]
            den["cluster_id"] = "m-" + den["cluster_id"]
        ev = {"denominador": ev_a["denominador"] + ev_b["denominador"],
              "registros": ev_a["registros"] + ev_b["registros"],
              "familias_afirmadas": ["buena", "mala"],
              "coste_evidencia": ev_a["coste_evidencia"]}
        r = m.evaluar_evidencia(ev)
        self.assertTrue(r["wilson"]["agregado_dependencias_colapsadas"]
                        ["wilson_gate_pass"])
        self.assertFalse(r["wilson"]["por_familia"]["mala"]
                         ["wilson_gate_pass"])
        self.assertEqual(r["dictamen"], "NO-GO")


if __name__ == "__main__":
    unittest.main(verbosity=2)

#!/usr/bin/env python3
"""Validador instrumentos C3-S corregidos. NO ejecuta C3-S, NO desella,
NO lee material sellado (el paquete no lo contiene)."""
import hashlib, json, os, pathlib, subprocess, sys, tempfile
ROOT = pathlib.Path(__file__).resolve().parent
ENV = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
def run(cmd):
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, env=ENV)
    print("$", " ".join(cmd), "exit", r.returncode)
    tail = (r.stdout + r.stderr)[-1500:]
    print(tail)
    return r.returncode == 0
ok = True
# sin sellado en el arbol
sellados = [str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if any(c.lower() in ("sealed", "sellado", "sellada")
                   for c in p.relative_to(ROOT).parts)]
print("rutas selladas en paquete:", sellados); ok &= not sellados
# manifiesto
man = ROOT / "MANIFEST.sha256"; bad = []; n = 0
for line in man.read_text().splitlines():
    if not line.strip(): continue
    n += 1; h, rel = line.split("  ", 1); p = ROOT / rel
    if not p.exists() or hashlib.sha256(p.read_bytes()).hexdigest() != h:
        bad.append(rel)
print(f"manifest: {n} entradas, mismatches: {bad}"); ok &= not bad and n > 0
# contrato seccion 5 corregida
contrato = (ROOT / "contrato-c3s-definitivo.md").read_text(encoding="utf-8")
sec5 = contrato.split("## 5.", 1)[1] if "## 5." in contrato else ""
ok5 = "derivación ≥0.95" in sec5 and "elegibles" in sec5.split("derivación ≥0.95")[1][:120]
print("contrato §5 derivacion sobre elegibles:", ok5); ok &= ok5
# fixtures + harness + regresion falso GO + motor + aislamiento
ok &= run([sys.executable, "validate_fixtures.py", "fixtures"])
ok &= run([sys.executable, "build/harness/harness.py", "smoke-desarrollo"])
ok &= run([sys.executable, "build/harness/tests_harness.py"])
ok &= run([sys.executable, "build/harness/tests_regresion.py"])
ok &= run([sys.executable, "build/motor/tests_motor.py"])
ok &= run([sys.executable, "build/aislamiento/tests_aislamiento.py"])
r = subprocess.run([sys.executable, "build/motor/smoke_motor.py"], cwd=ROOT,
                   capture_output=True, text=True, env=ENV)
print("smoke_motor exit", r.returncode)
try:
    d = json.loads(r.stdout)
    print("smoke_motor derivadas", d["derivacion_elegibles"]["derivadas"],
          "sondas", d["sondas"]["clasificacion"],
          "mutaciones", d["mutaciones"]["detectadas"], "/", d["mutaciones"]["n"])
    ok &= r.returncode == 0 and d["derivacion_elegibles"]["derivadas"] == 288
except Exception as exc:
    print("smoke_motor salida no JSON:", exc); ok = False
# evaluar-financiera bloqueada: sin autorizacion y con hash que no coincide
r = subprocess.run([sys.executable, "build/harness/harness.py",
                    "evaluar-financiera"], cwd=ROOT, capture_output=True,
                   text=True, env=ENV)
print("evaluar-financiera sin autorizacion exit:", r.returncode)
ok &= r.returncode != 0
with tempfile.TemporaryDirectory() as td:
    auth = pathlib.Path(td) / "auth.json"
    auth.write_text(json.dumps({
        "manifest_sha256": "0" * 64, "alcance": "evaluar-financiera",
        "identidad": "validador-sintetico",
        "expiracion": "2999-01-01T00:00:00+00:00"}), encoding="utf-8")
    r = subprocess.run([sys.executable, "build/harness/harness.py",
                        "evaluar-financiera",
                        "--autorizacion-ejecucion", str(auth),
                        "--entrada", str(pathlib.Path(td) / "sealed" / "no.json")],
                       cwd=ROOT, capture_output=True, text=True, env=ENV)
    print("evaluar-financiera auth mismatch exit:", r.returncode,
          (r.stdout + r.stderr)[-300:])
    ok &= r.returncode != 0 and "no coincide" in (r.stdout + r.stderr)
print("VALIDADOR", "PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)

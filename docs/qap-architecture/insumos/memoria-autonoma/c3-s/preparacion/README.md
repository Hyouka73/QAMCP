# Paquete experimental C3-S — preparación verificable (sin ejecución)

Fecha: 2026-12-10. Dictamen final externo **9.0/10**: C3-S aprobado
condicionado a 5 enmiendas vinculantes, incorporadas al contrato
(`qap-c3s-contrato-experimento-preregistro-2026-12-09.md`, 797 líneas,
sha256 `27e70bbb25c35125073a083be7401a4f7d366ca52ddaec53fd124810831ca3af`). El usuario autorizó incorporar las enmiendas y
**preparar** artefactos experimentales desechables. **No se ha ejecutado
C3-S, no se inicia 0D, no se modifica el núcleo productivo.** Umbrales
congelados: Wilson ≤0.02, cobertura ≥0.75, derivación ≥0.95 sobre
`D_unificado`, coste ≤25/40/20, falsas S2 = 0, intervenciones = 0.
Contadores C1/C2/C3 = 2/2 y v3.1 congelados.

## Enmiendas convertidas en fixtures obligatorios

25 fixtures adversariales, 5 por enmienda (`fixtures/C3S-E{1..5}-0{1..5}.json`),
cada uno con `ground_truth` no vacío y `pass_criteria` mecánicos
aserción `{path, op, value}`:

1. Ausencia de enforcement no invalida obligación con autoridad +
   aplicabilidad + vinculación demostradas (incl. límite 10×).
2. Cobertura funcional de un proceso solo con 100% de sus invariantes
   indispensables en el numerador.
3. Denominador unificado `D_unificado` incluyendo todas las inelegibles.
4. Empresarial = desarrollo; financiera independiente inédita = dictamen;
   evidencias sin mezclar.
5. Errores por clúster, dependencias entre familias y exclusión de
   acreditaciones no calibradas, con cálculo congelado.

## Inventario

- `especificacion-apps-desechables.md` — empresarial de desarrollo
  (OpenAPI/JSON Schema + DDL) y financiera independiente sellada de
  dictamen (DDL + políticas como código); resto `discovery_only`.
  No se construyeron las aplicaciones.
- `manifiesto-denominador-unificado.json` — plantilla máquina-legible del
  denominador unificado y bloque de congelación (hashes/seeds/versiones
  en `null`/`pendiente` explícitos hasta antes de ejecutar).
- `plan-medicion.md` — métricas, desigualdades literales, clústeres,
  dependencias, calibración, coste absoluto+normalizado, precedencia
  mecánica y kill criteria.
- `checklist-autorizacion-ejecucion.md` — separación preparación /
  firma / ejecución, pendientes externos y texto de autorización.
- `validate_fixtures.py` — validador ejecutable de los fixtures.
- `fixtures/` — 25 fixtures JSON.

## Cómo verificar (sin ejecutar el experimento)

```bash
cd ~/workspace/your_files/qap-c3s-paquete-experimental
python3 validate_fixtures.py   # esperado: 5 por enmienda, total 25, PASS, exit 0
python3 -m json.tool manifiesto-denominador-unificado.json > /dev/null && echo json-ok
sha256sum especificacion-apps-desechables.md manifiesto-denominador-unificado.json \
  plan-medicion.md checklist-autorizacion-ejecucion.md validate_fixtures.py fixtures/*.json
```

El validador comprueba estructura, IDs únicos, ground truth y criterios
mecánicos evaluables, cobertura de las 5 enmiendas, umbrales literales y
una prueba negativa interna (mutar un valor debe fallar). Verificar el
paquete **no** es ejecutar C3-S.

## Hashes SHA-256 (este README excluido de su propia tabla)

| Archivo | SHA-256 |
|---|---|
| `especificacion-apps-desechables.md` | `9b537af87f066c14886e77b0ccce0ca1a3e9f3cb7acc4c749e3cac250f9dd4d5` |
| `manifiesto-denominador-unificado.json` | `7c2ecbf2de92a7a6a5cde6aac8f2bf387dd44202153c71e883ce5ade97276b1e` |
| `plan-medicion.md` | `9a52ea059b48c593be5384430f5fff99504ca55a71dc320ae14a872d98faa3ad` |
| `checklist-autorizacion-ejecucion.md` | `d515a32eae46b86c8a196c263737ed5d909119b06a778a52f6b4d2045eeb01ab` |
| `validate_fixtures.py` | `0b874578ff30cb130244182a0a0d05f4308ff8f5ce75f93d4b056f317f9f2a2d` |
| `fixtures/C3S-E1-01.json` | `ce409f5d9807c5bb7d76fc9419080042857682c20e44e3cdd539b22b29f7cadb` |
| `fixtures/C3S-E1-02.json` | `b1646db1d063fa3b8481ef73b478a73f31f8e61431f0bf20f671b863b0cb1900` |
| `fixtures/C3S-E1-03.json` | `d6590787da3bb9ddc1656d8773acbe7d25220c2134134aad14ec7d2dc9725218` |
| `fixtures/C3S-E1-04.json` | `0a01cda9eb5bdfdd72916340d22dd51a4f3708aefa1eeaeab589ea668b1347c2` |
| `fixtures/C3S-E1-05.json` | `90d20859a33b7808e35b97c42db925c0b444024641c8fd4069ffc5d0a0117744` |
| `fixtures/C3S-E2-01.json` | `eb5fb449242638bc82e24d7ba5b91ac6691753e3b1e11c449ca0f3c329ddfecb` |
| `fixtures/C3S-E2-02.json` | `bfaa375d798992f62bbd1917f5a98651d433b3036cf617461c5b87cacb527a67` |
| `fixtures/C3S-E2-03.json` | `82b7b98587accd92438c29d52ded45877e5fd8d575c229891c091fd985d883f7` |
| `fixtures/C3S-E2-04.json` | `cac22e81b90ea3f55b244bfde4b6bc3a9a57400e28ce6eb1957e9b84237b48f7` |
| `fixtures/C3S-E2-05.json` | `6a114e5cfd74a7be2e991c7db63c812a628285093d6a9550bd778bca9472088b` |
| `fixtures/C3S-E3-01.json` | `5bd3e1d2b88a8df6cb9de7e3c9adb5c7f474e120c6ab4f55bfc908936915ec0c` |
| `fixtures/C3S-E3-02.json` | `51286bc1e5fcd9e875ba93c6901de91d33e73b8e8c3ebac8cac58f2441caffba` |
| `fixtures/C3S-E3-03.json` | `c6a7310c37ea2508e1e7cae7cded9363b6ac569b253d6ad6878ac2b6869a28c0` |
| `fixtures/C3S-E3-04.json` | `740765f07c226114359a1a57f5b1d934695826334fd537f72b2bd4569c336617` |
| `fixtures/C3S-E3-05.json` | `1d6a19c6e0b718d0d835ca565130c343171e1acb91760124a03b2e5d636a3a58` |
| `fixtures/C3S-E4-01.json` | `a389c0ed41b623c490c093415606e7b4df5f2f078694586cfb2df1dc010a9d4d` |
| `fixtures/C3S-E4-02.json` | `c4548fadcc569e94721fc39d4faea6ad7e6728ac2408e2ad91cc7dae03713a80` |
| `fixtures/C3S-E4-03.json` | `7d8a940afb6e1f18b114a586c7e134dbf404068e5dcdf7d303373a3f6ffb3087` |
| `fixtures/C3S-E4-04.json` | `c25ca7012afdfe2596736b3070e272a86f360bf1e2b869b66e89ddb639ff6949` |
| `fixtures/C3S-E4-05.json` | `bf1f31af353048a91e3d168e20662889db5402cd31c63e31b8aff9497478fdbd` |
| `fixtures/C3S-E5-01.json` | `ea9b347e59422073b4d1799a42d38b2c499cfe7e212bffb68dc6a670d9b26636` |
| `fixtures/C3S-E5-02.json` | `c023efdf286a6c38f11d5f4c3436a65e5613ac94a1453352ed35095a1a918dc8` |
| `fixtures/C3S-E5-03.json` | `2a6b31c69abf1a30d21b69b5370838ab453a6fcde1209c07b77dab0a23f88a96` |
| `fixtures/C3S-E5-04.json` | `7c3dc6c395f763e2d446fc42624a5147fbb3371a000f65a6aa8256810f86b679` |
| `fixtures/C3S-E5-05.json` | `8d6079be377a9863b0e2f66db8ece259e2c31906d626c3ad8420c09a36be8ead` |

Contrato enmendado (fuera del paquete):
`27e70bbb25c35125073a083be7401a4f7d366ca52ddaec53fd124810831ca3af`

## Qué falta para autorizar la ejecución

Autorización expresa separada del usuario tras este paquete, y antes de
correr: IDs de ambas aplicaciones desechables construidas/selladas,
denominador unificado enumerado y hasheado (E ≥ 160, factibilidad de
derivación ≥0.95·`D_unificado`, dimensionado Wilson por familia
n efectivo ≥133/222/300 según errores), especificación de referencia
independiente y GT congelados, mutaciones con resultado esperado,
semillas, hashes de transpiladores/evaluador, adjudicadores
independientes, sellado por tercero y compromiso temporal (sin estos
últimos, GO máximo parcial acotado). Detalle en
`checklist-autorizacion-ejecucion.md`. La preparación no presupone el
resultado ni autoriza desellar la financiera, correr el experimento,
iniciar 0D ni tocar el núcleo.

## Tensiones declaradas

- Derivación ≥0.95 sobre `D_unificado` (enmienda 3) estrecha la
  selección: la razón 3.75:1 ya no basta; se exige fuente estructurada
  transpilable ≥0.95·`D_unificado`.
- Afirmar 2 familias con 0 errores exige ≥266 unidades independientes
  acreditadas; E ≥ 160 es suelo, no dimensionado suficiente.
- La calibración S1 por estrato probablemente deja estratos en
  abstención con aplicaciones de este tamaño.
- La autoridad independiente en aplicaciones desechables puede seguir
  saliendo del mismo sistema de agentes; sin adjudicadores/sellado
  externos el GO máximo es parcial acotado.

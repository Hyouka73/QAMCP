import { describe, expect, it } from 'vitest';

import { redactModuleVariableValue, redactSensitiveTexts } from '../utils/index.js';

const HIDDEN = '[REDACTED]';

describe('redactSensitiveTexts', () => {
  it.each([
    'Entrar con password: Ficticio9x7', 'contraseña: Ficticio9x7', '/pedidos?token=Ficticio9x7', 'Authorization: Bearer Ficticio9x7',
    'http://qa:Ficticio9x7@127.0.0.1/', 'usa ghp_FicticioFicticioFicticio9x7',
    // Como se escribe en un documento.
    '**Contraseña**: Ficticio', '**Contraseña:** Ficticio', '**Contraseña:**\nFicticio', '- **PIN:** `4821`', '(password: Ficticio)', 'user/password: Ficticio',
    'NIP: 4821', 'NIP 48 21', 'código de acceso: 889912', 'usa --password Ficticio', '--password="Ficticio ficticio"', '<password>Ficticio</password>', '(password Ficticio9x7</password>',
    'contrasen\u0303a: Ficticio', '| Contraseña | Ficticio9x7 |',
    // Contado con palabras.
    'La contraseña es girasol', 'La clave del administrador: Ficticio! para entrar', 'usuario ventas y contraseña girasol', 'Conejo2024! es la contraseña', 'password is sunflower',
    // Una clave de catálogo no tapa un secreto que se le parece.
    'Clave del banco: girasol', 'clave_banco: girasol', 'pswd: girasol', 'Acceso de pruebas ana/girasol', 'Teclea girasol cuando pida la contraseña',
    // Claves de API ficticias.
    'usa sk-ant-ficticio9x7', 'usa sk-proj-ficticio9x7', 'usa AIzaFicticioFicticioFicticio9x7',
    // El valor sigue en otras líneas.
    'password: |\n  Ficticio\n  ficticio', 'tokens:\n- Ficticio\n- ficticio', 'password: "Ficticio\nficticio"', 'password: Ficticio \\\n  ficticio',
  ])('oculta la frase entera: %s', (text) => {
    expect(redactSensitiveTexts({ a: [{ b: text }] })).toEqual({ a: [{ b: HIDDEN }] });
  });

  it('conserva las demás frases y líneas', () => {
    expect(redactSensitiveTexts('Administrar pedidos. La contraseña es girasol. Se revisa cada mes.\nNIP: 4821\n\nFin'))
      .toBe('Administrar pedidos. [REDACTED] Se revisa cada mes.\n[REDACTED]\n\nFin');
    expect(redactSensitiveTexts('Clave\n-----BEGIN PRIVATE KEY-----\nFicticio\nficticio\n-----END PRIVATE KEY-----\nFin')).toBe('Clave\n[REDACTED]\nFin');
  });

  it.each([
    'Clave del producto: SKU-4431', 'Código postal: 64000', 'Token: obligatorio', 'Pin: opcional', 'Inicio de sesión: pantalla /login',
    'La contraseña debe tener entre 8 y 64 caracteres', 'El NIP caduca a los 90 días', 'Contraseña (obligatoria): mínimo 8 caracteres', 'La contraseña es obligatoria.',
    'Contraseña incorrecta: muestra un aviso', 'La contraseña se guarda cifrada con SHA-256', 'Palabra clave no soportada: format', 'Contraseña:\nUsuario:',
    // Textos de QAP y selectores.
    'Define los módulos con qap_session_plan: pedidos', 'exit code: 1', "code: 'ENOENT'", 'PASS=3, FAIL=0', 'Con auth.required: true se requiere un rol',
    'credential_saved', 'API_KEY', 'cuenta-5a373e', 'gap:catalog-key:ui:unknown_applicability', "Sesión 'session_8f6b9b96' cerrada exitosamente.", 'ASSERTION_INVALID: cell debe ser una referencia A1 válida',
    'contiene un objeto con más de 2000 claves', 'Las credenciales fueron rechazadas o el formulario permaneció en login.', '/pedidos?page=2', 'Modulo <img src=x onerror="window.__xss=1">', 'mod-"><svg onload=window.__xss=1>', '#row-12 .btn',
    // Lo que la persona lee al aprobar un caso.
    'dbdcc1dd-19f6-4188-9afc-1478773db082@v3: Panel de pedidos', 'Referencias: drev-cb08bbd17ae2@1',
    'Ámbito: {"action":"approve_batch","module_key":"pedidos","role":"default","cases":[{"case_id":"447f9a11-4cb4-43e9-ba1d-6a04161509b6","version":2,"requirement_id":"REQ-PEDIDOS-b56af1","confirmation_digest":"c27af9c2883dded9cbbc9ca34512a2415b29d1bc53e6eaa7aa06e7885a94a8e9"}]}',
    // Claves de catálogo de un negocio y plazos.
    'Clave de banco: 012', 'Clave de concepto: 57', 'clave_banco: 012', 'Sesión: 15 minutos', 'Ticket: 4431', 'Firma: electrónica', 'Contraseña: incorrecta',
    'input[type="password"]:visible', '[data-key="pedidos"]', 'n\u0303u',
  ])('no oculta un texto corriente: %s', (text) => {
    expect(redactSensitiveTexts(text)).toBe(text);
  });

  it('conserva los números y los datos cuyo nombre recuerda a un secreto', () => {
    const value = { objective: 'Validar el inicio de sesión y el cambio de contraseña', session: { id: 'session_1' }, key: 'pedidos',
      confirmation_token: 'abc123', total: 3, ok: true, nothing: null, missing: undefined };
    expect(redactSensitiveTexts(value)).toEqual(value);
  });

  it.each(['variables', 'sharedVariables', 'shared_variables'])('trata %s por nombre y por contenido, y oculta el valor entero', (holder) => {
    expect(redactSensitiveTexts({ [holder]: { password: 'Ficticio9x7', nota: 'Uno. token=Ficticio9x7', pagina: 2 } }))
      .toEqual({ [holder]: { password: HIDDEN, nota: HIDDEN, pagina: 2 } });
    expect(redactModuleVariableValue('nota', 'Uno. key: obligatorio')).toBe(HIDDEN);
  });

  it('no modifica el original y corta una estructura cíclica', () => {
    const value: { text: string; self?: unknown } = { text: 'password: Ficticio9x7' };
    value.self = value;
    expect(JSON.stringify(redactSensitiveTexts(value))).not.toContain('Ficticio');
    expect(value.text).toBe('password: Ficticio9x7');
  });

  /** Se compara el coste al multiplicar la entrada por 8: lineal crece unas 8 veces, y cuadrático, unas 64. */
  it.each(['-----BEGIN PRIVATE KEY-----', 'clave: 8 ', 'token:\n', 'a=', 'clave es de ', '<a>b</', '. '])('una entrada hostil no bloquea el proceso: %j', (piece) => {
    const cpuMs = (length: number): number => {
      const before = process.cpuUsage();
      redactSensitiveTexts(piece.repeat(Math.ceil(length / piece.length)));
      const { user, system } = process.cpuUsage(before);
      return (user + system) / 1_000;
    };
    const small = Math.min(...[1, 2, 3].map(() => cpuMs(50_000)));
    expect(cpuMs(400_000)).toBeLessThan(Math.max(1_500, small * 24));
  }, 60_000);
});

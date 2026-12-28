import { describe, expect, it } from 'vitest';

import { redactSensitiveTexts } from '../utils/index.js';

const HIDDEN = '[REDACTED]';

describe('redactSensitiveTexts', () => {
  it.each([
    'Entrar con password: Ficticio9x7', 'contraseña: Ficticio9x7', '/pedidos?token=Ficticio9x7', 'Authorization: Bearer Ficticio9x7',
    'http://qa:Ficticio9x7@127.0.0.1/', 'usa ghp_FicticioFicticioFicticio9x7',
  ])('oculta el texto entero: %s', (text) => {
    expect(redactSensitiveTexts({ a: [{ b: text }] })).toEqual({ a: [{ b: HIDDEN }] });
  });

  it('conserva los textos corrientes, los números y los datos cuyo nombre recuerda a un secreto', () => {
    const value = { objective: 'Validar el inicio de sesión y el cambio de contraseña', session: { id: 'session_1' }, key: 'pedidos',
      confirmation_token: 'abc123', total: 3, ok: true, nothing: null, missing: undefined };
    expect(redactSensitiveTexts(value)).toEqual(value);
  });

  it.each(['variables', 'sharedVariables', 'shared_variables'])('trata %s por nombre y por contenido', (holder) => {
    expect(redactSensitiveTexts({ [holder]: { password: 'Ficticio9x7', nota: 'token=Ficticio9x7', pagina: 2 } }))
      .toEqual({ [holder]: { password: HIDDEN, nota: HIDDEN, pagina: 2 } });
  });

  it('no modifica el original y corta una estructura cíclica', () => {
    const value: { text: string; self?: unknown } = { text: 'password: Ficticio9x7' };
    value.self = value;
    expect(JSON.stringify(redactSensitiveTexts(value))).not.toContain('Ficticio');
    expect(value.text).toBe('password: Ficticio9x7');
  });
});

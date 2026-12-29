import { describe, expect, it, vi } from 'vitest';

import { ClientElicitationTestAuthorizer } from '../client-elicitation-authorizers.js';

describe('permiso para ejecutar pruebas, en el chat', () => {
  const request = { projectRoot: '/carpeta', projectName: 'p', origin: 'http://127.0.0.1:1', moduleName: 'creditos', caseCount: 1, profileLabel: 'qa-1' };
  const ask = (answer: unknown, form: object | undefined = {}, fallback?: { requestAuthorization: ReturnType<typeof vi.fn> }) => {
    const elicitInput = vi.fn<(params: { message: string }) => Promise<unknown>>(async () => answer);
    const server = { getClientCapabilities: () => ({ elicitation: { form } }), elicitInput };
    return { elicitInput, authorizer: new ClientElicitationTestAuthorizer(() => server as never, fallback as never) };
  };

  it('pregunta con el sistema y la carpeta, y aprueba solo eso', async () => {
    const { authorizer, elicitInput } = ask({ action: 'accept', content: { authorize: true } });
    expect(await authorizer.requestAuthorization(request)).toEqual({ decision: 'approved', allowedOrigins: [request.origin], authorizedProfiles: ['qa-1'] });
    expect(elicitInput.mock.calls[0][0].message).toContain('Sistema: http://127.0.0.1:1\nCarpeta: /carpeta\nSección: creditos\nAcceso: qa-1');
  });

  it.each([[{ action: 'accept', content: { authorize: false } }, 'rejected'], [{ action: 'decline' }, 'rejected'], [{ action: 'cancel' }, 'cancelled'],
    [{ action: 'accept', content: {} }, 'unavailable'], [{ action: 'accept', content: { authorize: 'true' } }, 'unavailable']])('%j no es un sí', async (answer, decision) => {
    expect(await ask(answer).authorizer.requestAuthorization(request)).toMatchObject({ decision });
  });

  it('sin preguntas en el chat conserva la autorización que ya había, o queda bloqueado', async () => {
    const elicitation = { getClientCapabilities: () => ({}) };
    const fallback = { requestAuthorization: vi.fn(async () => ({ decision: 'rejected' as const })) };
    expect(new ClientElicitationTestAuthorizer(() => elicitation as never).isAvailable()).toBe(false);
    const kept = new ClientElicitationTestAuthorizer(() => elicitation as never, fallback);
    expect(kept.isAvailable()).toBe(true);
    expect(await kept.requestAuthorization(request)).toEqual({ decision: 'rejected' });
    expect(fallback.requestAuthorization).toHaveBeenCalledTimes(1);
    // A no in the chat is final; a question that nobody answered is not a yes either.
    await ask({ action: 'decline' }, {}, fallback).authorizer.requestAuthorization(request);
    expect(fallback.requestAuthorization).toHaveBeenCalledTimes(1);
    expect(await ask({ action: 'accept', content: {} }, {}, fallback).authorizer.requestAuthorization(request)).toEqual({ decision: 'rejected' });
  });
});

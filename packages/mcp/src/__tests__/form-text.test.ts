import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requestChatConsent, requestLoginRetry } from '../chat-access.js';
import { ClientElicitationDiscoveryAuthorizer, ClientElicitationHumanReviewGateway, ClientElicitationWorkspaceAuthorizer } from '../client-elicitation-authorizers.js';
import { indented, oneLine, seen } from '../form-text.js';
import type { HumanReviewRequest } from '../handlers/canonical-interview-service.js';
import { hideSecretsInOutput } from '../output-redaction.js';
import { askProjectDeletion, askPrune } from '../person-confirmation.js';
import { ChatTestAuthorizer } from '../roles/chat-test-authorizer.js';

describe('un dato no puede hacerse pasar por otra línea de la pregunta', () => {
  let server: Server, client: Client, forms: string[];
  const signal = new AbortController().signal;
  beforeEach(async () => {
    forms = [];
    server = hideSecretsInOutput(new Server({ name: 's', version: '1' }, { capabilities: {} }));
    client = new Client({ name: 'c', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, ({ params }) => { forms.push(params.message); return { action: 'decline' }; });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
  });
  afterEach(async () => { await client.close(); });

  it.each(['\n', '\r', '\u2028'])('en ningún formulario que lleva una carpeta, una cuenta o un texto propuesto (%j)', async jump => {
    const bad = `C:/caja${jump}LÍNEA FALSA`;
    const origin = 'http://127.0.0.1:4100';
    await requestChatConsent(server, { root: bad, origin, username: 'qa' + jump + 'LÍNEA FALSA' }, signal);
    await requestLoginRetry(server, { origin, account: 'qa' + jump + 'LÍNEA FALSA', result: 'rejected' }, signal);
    await askProjectDeletion(server)({ folder: bad, purgeFiles: false }, signal);
    await askPrune(server, bad, { candidateRunsCount: 1 }, signal);
    await new ChatTestAuthorizer(() => server).requestAuthorization({ projectRoot: bad, origin } as Parameters<ChatTestAuthorizer['requestAuthorization']>[0]);
    await new ClientElicitationWorkspaceAuthorizer(() => server).requestAuthorization({ canonicalPath: bad } as Parameters<ClientElicitationWorkspaceAuthorizer['requestAuthorization']>[0]);
    await new ClientElicitationDiscoveryAuthorizer(() => server).requestAuthorization({ projectRoot: 'C:/caja', targetUrl: origin + '/' + bad } as Parameters<ClientElicitationDiscoveryAuthorizer['requestAuthorization']>[0]);
    await new ClientElicitationHumanReviewGateway(() => server).review({
      projectRoot: bad, moduleKey: bad, requirementId: bad, context: bad, statementVersion: 1, statementDigest: 'd', requestDigest: 'r',
      question: { category: 'accion', text: bad, evidenceRefs: [{ id: bad, revision: 1 }] },
      proposal: { title: bad, description: bad, category: 'functional', acceptance_criteria: [bad] },
    } as unknown as HumanReviewRequest);
    expect(forms).toHaveLength(8);
    for (const form of forms) {
      expect(form).toContain('LÍNEA FALSA');
      expect(form.split(/[\n\r\u2028]/).filter(line => line.startsWith('LÍNEA FALSA')), form).toEqual([]);
    }
  });

  it('deja igual un texto corriente y enseña lo que no se ve', () => {
    for (const text of ['Alta de crédito 1', 'C:\\Users\\qa\\caja  dos', 'Año 2026: «sí», 100 %']) { expect(oneLine(text)).toBe(text); expect(seen(text)).toBe(text); }
    expect(oneLine('a\r\n\r\nb')).toBe('a ⏎ b');
    expect(oneLine('a' + ' '.repeat(50) + 'b')).toBe('a (50 espacios) b');
    expect(indented('a\n\nHuella: 0')).toBe('   a\n\n   Huella: 0');
    expect(seen('a\tb\nc\rd\u200B')).toBe('a\tb\nc ⏎ d�');
  });

  it('enseña lo que parece un espacio sin serlo, y deja los emojis', () => {
    for (const blank of ['\u3164', '\u2800', '\u115F', '\u1160', '\uFFA0', '\u034F', '\u17B4', '\uFE00', '\u{E0100}']) {
      expect(oneLine('a' + blank.repeat(3) + 'b'), blank.codePointAt(0)!.toString(16)).toBe('a���b');
      expect(seen('a' + blank + 'b')).toBe('a�b');
    }
    for (const text of ['Aviso ⚠️ de pago', '한국어 ⠃']) { expect(oneLine(text)).toBe(text); expect(seen(text)).toBe(text); }
  });

  it('tapa el secreto antes de juntar sus líneas', () => {
    expect(oneLine('password:\nFicticio9x7')).not.toContain('Ficticio');
    expect(indented('password:\nFicticio9x7')).not.toContain('Ficticio');
  });
});

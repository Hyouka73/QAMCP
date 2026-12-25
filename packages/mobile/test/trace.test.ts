import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  compileTrace,
  parsePlan,
  runSteps,
  serializePlan,
  type ExplorationTrace,
  type MobileStep,
  type MobileVerdict,
  type TraceEvent,
} from '../src/index.js';

import { DEVICE, dump, DUMP_ARGV, errorCode, exited, fixture, runnerWith, ScriptedAdb, unwrap, type FixtureName } from './helpers.js';

const R = 'com.example.shop:id/';
const WAIT = { timeoutMs: 1_000, intervalMs: 500 };
const input = (...args: string[]): string[] => ['-s', DEVICE, 'shell', 'input', ...args];
const trace = (...events: TraceEvent[]): ExplorationTrace => ({ schemaVersion: 1, events });
const compile = (...events: TraceEvent[]): readonly MobileStep[] => unwrap(compileTrace(trace(...events), { wait: WAIT })).steps;
const tapAt = (name: FixtureName, x: number, y: number): TraceEvent => ({ kind: 'tap', hierarchyXml: fixture(name), target: { x, y } });

function tapStep(event: TraceEvent): Extract<MobileStep, { kind: 'tap' }> {
  const step = compile(event)[1];
  if (step?.kind !== 'tap') throw new Error('se esperaba un tap');
  return step;
}

const LOGIN_TRACE = trace(
  { kind: 'type', hierarchyXml: fixture('login'), text: 'ana@example.com' },
  tapAt('login', 100, 910),
  { kind: 'swipe', hierarchyXml: fixture('orders'), from: { x: 500, y: 900 }, to: { x: 500, y: 300 }, durationMs: 400 },
  { kind: 'back', hierarchyXml: fixture('orders') },
);

/** Pantalla mínima con nodos hermanos bajo una raíz de 1000x1000. */
function custom(...nodes: string[]): string {
  const root = '<node class="Root" enabled="true" bounds="[0,0][1000,1000]">';
  return `<hierarchy rotation="0">${root}${nodes.join('')}</node></hierarchy>`;
}

describe('compileTrace: elección del selector', () => {
  it.each<[string, TraceEvent, object, string]>([
    ['resource-id', tapAt('login', 100, 910), { resourceId: `${R}login` }, 'resource-id'],
    ['content-desc', tapAt('login', 50, 100), { contentDesc: 'Volver' }, 'content-desc'],
    ['text', tapAt('login', 100, 1310), { text: 'Crear cuenta' }, 'text'],
    ['texto único dentro de una fila', tapAt('orders', 100, 640), { text: 'Factura' }, 'text'],
    ['class + instance', tapAt('orders', 900, 500), { className: 'android.widget.Button', instance: 1 }, 'class+instance'],
    ['nodePath', { kind: 'tap', hierarchyXml: fixture('login'), target: { nodePath: '/0/0/0' } }, { contentDesc: 'Volver' }, 'content-desc'],
    ['WebView', tapAt('webview-landscape', 1100, 250), { text: 'Buscar' }, 'text'],
  ])('%s', (_name, event, selector, strategy) => {
    const [wait, tap] = compile(event);
    expect(wait).toEqual({
      id: 'step-0001', sourceEvent: 0, kind: 'waitFor', selector, ...WAIT, stability: { fragile: false, strategy },
    });
    expect(tap).toEqual({
      id: 'step-0002', sourceEvent: 0, kind: 'tap', target: { selector }, stability: { fragile: false, strategy },
    });
  });

  it('class + atributo cuando el id se repite en otra clase', () => {
    const hierarchyXml = custom(
      '<node class="A" resource-id="x" enabled="true" clickable="true" bounds="[0,0][100,100]"/>',
      '<node class="B" resource-id="x" enabled="true" clickable="true" bounds="[0,100][100,200]"/>',
    );
    expect(tapStep({ kind: 'tap', hierarchyXml, target: { x: 5, y: 105 } })).toMatchObject({
      target: { selector: { className: 'B', resourceId: 'x' } },
      stability: { fragile: false, strategy: 'class+attribute' },
    });
  });

  it('asciende al contenedor pulsable solo si su centro activa el mismo elemento', () => {
    const card = (inner: string): string =>
      custom(
        `<node class="Card" resource-id="card" enabled="true" clickable="true" bounds="[0,0][400,400]">
          <node class="Icon" enabled="true" bounds="[0,0][50,50]"/><node class="Icon" enabled="true" bounds="[60,0][90,50]"/>${inner}</node>`,
      );
    const tap = (inner: string): TraceEvent => ({ kind: 'tap', hierarchyXml: card(inner), target: { x: 70, y: 10 } });
    expect(tapStep(tap('')).target).toEqual({ selector: { resourceId: 'card' } });
    const nested = '<node class="Btn" enabled="true" clickable="true" bounds="[150,150][250,250]"/>';
    expect(tapStep(tap(nested)).target).toEqual({ selector: { className: 'Icon', instance: 1 } });
  });

  it.each<[string, TraceEvent, string]>([
    ['fuera de todo nodo', tapAt('login', 5_000, 10), 'no_node_at_point'],
    ['superficie que cubre la pantalla', tapAt('login', 500, 2_000), 'target_covers_viewport'],
    ['nodo deshabilitado', tapAt('login', 100, 1_110), 'no_equivalent_selector'],
    [
      'centro tapado por otra capa',
      {
        kind: 'tap',
        hierarchyXml: custom(
          '<node class="A" resource-id="a" enabled="true" clickable="true" bounds="[0,0][300,300]"/>',
          '<node class="B" resource-id="b" enabled="true" clickable="true" bounds="[100,100][200,200]"/>',
        ),
        target: { x: 10, y: 10 },
      },
      'no_equivalent_selector',
    ],
  ])('coordenadas frágiles: %s', (_name, event, reason) => {
    const step = tapStep(event);
    expect(step.target).toEqual(event.kind === 'tap' ? event.target : undefined);
    expect(step.stability).toEqual({ fragile: true, strategy: 'coordinates', reason });
  });

  it('todas las acciones llevan un waitFor previo', () => {
    const steps = unwrap(compileTrace(LOGIN_TRACE, { wait: WAIT })).steps;
    expect(steps.map((step) => [step.kind, step.sourceEvent])).toEqual([
      ['waitFor', 0], ['type', 0], ['waitFor', 1], ['tap', 1], ['waitFor', 2], ['swipe', 2], ['waitFor', 3], ['back', 3],
    ]);
    expect(steps[1]).toMatchObject({ focus: { resourceId: `${R}email` }, stability: { fragile: false } });
    expect(steps[4]).toMatchObject({ selector: { resourceId: `${R}list` } });
    expect(steps[5]?.stability).toEqual({ fragile: true, strategy: 'coordinates', reason: 'gesture_uses_raw_coordinates' });
  });

  it('teclear sin foco conocido queda marcado como frágil', () => {
    expect(compile({ kind: 'type', hierarchyXml: fixture('orders'), text: 'a' })[1]).toEqual({
      id: 'step-0002', sourceEvent: 0, kind: 'type', text: 'a',
      stability: { fragile: true, strategy: 'focus-assumed', reason: 'no_focused_node' },
    });
  });

  describe('nodo con foco más profundo', () => {
    const node = (id: string, focused: boolean, inner = ''): string =>
      `<node class="V" resource-id="${id}" focused="${focused}" enabled="true" bounds="[0,0][100,100]">${inner}</node>`;
    const typeInto = (...nodes: string[]): MobileStep | undefined => compile({ kind: 'type', hierarchyXml: custom(...nodes), text: 'a' })[1];
    const assumed = { stability: { fragile: true, strategy: 'focus-assumed', reason: 'no_focused_node' } };

    it.each([
      ['único', [node('a', true), node('b', false)], 'a'],
      ['anidado', [node('a', true, node('b', true))], 'b'],
      ['anidado con un nivel intermedio sin foco', [node('a', true, node('b', false, node('c', true)))], 'c'],
      ['tres niveles con foco', [node('a', true, node('b', true, node('c', true, node('d', false))))], 'c'],
    ])('%s', (_name, nodes, id) => {
      expect(typeInto(...nodes)).toMatchObject({ focus: { resourceId: id }, stability: { fragile: false } });
    });

    it.each([
      ['ninguno', [node('a', false)]],
      ['dos hermanos', [node('a', true), node('b', true)]],
      ['dos hermanos bajo un padre con foco', [node('p', true, node('a', true) + node('b', true))]],
      ['ramas de distinta profundidad', [node('a', true), node('p', true, node('b', true))]],
    ])('sin foco inequívoco: %s', (_name, nodes) => {
      const step = typeInto(...nodes);
      expect(step).toMatchObject(assumed);
      expect(step).not.toHaveProperty('focus');
    });

    it('no confunde rutas con prefijo común (/0/1 y /0/10)', () => {
      const nodes = Array.from({ length: 11 }, (_, i) => node(`n${i}`, i === 1 || i === 10));
      expect(typeInto(...nodes)).toMatchObject(assumed);
    });

    it('un volcado con decenas de miles de nodos con foco se resuelve en una pasada', () => {
      const many = '<node class="V" focused="true"/>'.repeat(49_998);
      expect(typeInto(node('p', true, many))).toMatchObject(assumed);
    }, 30_000);
  });

  it('no usa el texto de una contraseña como selector', () => {
    const hierarchyXml = custom('<node class="Edit" text="••••" password="true" enabled="true" clickable="true" bounds="[0,0][100,100]"/>');
    expect(tapStep({ kind: 'tap', hierarchyXml, target: { x: 5, y: 5 } }).target).toEqual({
      selector: { className: 'Edit', instance: 0 },
    });
  });
});

describe('compileTrace: determinismo y errores', () => {
  it('dos compilaciones son idénticas byte a byte y el sha256 es verificable', () => {
    const first = unwrap(compileTrace(LOGIN_TRACE));
    const reordered = JSON.parse(JSON.stringify(LOGIN_TRACE)) as ExplorationTrace;
    const serialized = serializePlan(first);
    expect(serializePlan(unwrap(compileTrace(reordered)))).toBe(serialized);
    const canonical = serialized.replace(`"sha256":"${first.sha256}",`, '');
    expect(createHash('sha256').update(canonical).digest('hex')).toBe(first.sha256);
    expect(unwrap(parsePlan(serialized))).toEqual(first);
  });

  it('parsePlan detecta manipulación y pasos inválidos', () => {
    const serialized = serializePlan(unwrap(compileTrace(LOGIN_TRACE)));
    expect(errorCode(parsePlan(serialized.replace('ana@example.com', 'eva@example.com')))).toBe('plan_hash_mismatch');
    expect(errorCode(parsePlan(serialized.replace('ana@example.com', 'a\\nreboot')))).toBe('plan_invalid');
    expect(errorCode(parsePlan('{'))).toBe('plan_invalid');
    expect(errorCode(parsePlan('{"schemaVersion":2,"steps":[],"sha256":""}'))).toBe('plan_invalid');
  });

  it.each([33, 20_000])('parsePlan rechaza un plan con %i niveles más en un paso', (levels) => {
    const step = `{"id":"a","sourceEvent":0,"stability":{"fragile":false},"kind":"back","z":${'['.repeat(levels)}${']'.repeat(levels)}}`;
    expect(errorCode(parsePlan(`{"schemaVersion":1,"sha256":"x","steps":[${step}]}`))).toBe('plan_invalid');
  });

  it.each<[string, unknown, string, string]>([
    ['sin eventos', { schemaVersion: 1, events: [] }, 'trace_invalid', 'La traza no contiene eventos.'],
    ['otra versión', { schemaVersion: 2, events: [] }, 'trace_invalid', 'La traza no cumple el formato {schemaVersion: 1, events}.'],
    ['evento desconocido', { schemaVersion: 1, events: [{ kind: 'fly', hierarchyXml: fixture('login') }] }, 'trace_invalid', 'Evento 0: Tipo de evento desconocido.'],
    ['nodePath inexistente', trace({ kind: 'tap', hierarchyXml: fixture('login'), target: { nodePath: '/9' } }), 'trace_invalid', 'Evento 0: nodePath no existe en el volcado del evento.'],
    ['nodo sin área', trace({ kind: 'tap', hierarchyXml: fixture('orders'), target: { nodePath: '/0/1' } }), 'trace_target_untappable', 'Evento 0: El nodo no tiene un área pulsable.'],
    ['volcado vacío', trace({ kind: 'back', hierarchyXml: '<hierarchy rotation="0"/>' }), 'trace_no_anchor', 'Evento 0: El volcado no contiene ningún nodo que sirva para esperar la pantalla.'],
    ['XML con DOCTYPE', trace({ kind: 'back', hierarchyXml: '<!DOCTYPE x>' }), 'xml_forbidden_declaration', 'Evento 0: No se admiten declaraciones DOCTYPE ni ENTITY.'],
    ['texto no tecleable', trace({ kind: 'back', hierarchyXml: fixture('login') }, { kind: 'type', hierarchyXml: fixture('login'), text: 'a\nb' }), 'text_unrepresentable', 'Evento 1: `input text` solo admite ASCII imprimible.'],
  ])('%s', (_name, value, code, message) => {
    expect(compileTrace(value as ExplorationTrace)).toMatchObject({ ok: false, error: { code, message } });
  });
});

describe('runSteps', () => {
  const steps = compile(...LOGIN_TRACE.events);
  const verdicts = (report: { steps: readonly { verdict: MobileVerdict }[] }): MobileVerdict[] => report.steps.map((step) => step.verdict);

  it('viaje completo: traza, plan serializado y reproducción con argv exacto', async () => {
    const plan = unwrap(parsePlan(serializePlan(unwrap(compileTrace(LOGIN_TRACE, { wait: WAIT })))));
    const adb = new ScriptedAdb(
      dump('login'), dump('login'), exited(), // waitFor, foco, type
      dump('login'), dump('login'), exited(), // waitFor, tap
      dump('login'), dump('orders'), exited(), // waitFor con un reintento, swipe
      dump('orders'), exited(), // waitFor, back
    );
    const report = await runSteps(runnerWith(adb), plan.steps);
    expect(report.verdict).toBe('PASS');
    expect(report.steps.map((step) => (step.verdict === 'PASS' ? step.evidence : step.reason))).toEqual([
      'Nodo /0/0/2 presente tras 1 sondeo(s).',
      'Texto de 15 caracteres inyectado.',
      'Nodo /0/0/4 presente tras 1 sondeo(s).',
      'Tap inyectado en (540, 970) sobre el nodo /0/0/4.',
      'Nodo /0/0 presente tras 2 sondeo(s).',
      'Swipe inyectado de (500, 900) a (500, 300).',
      'Nodo /0/0 presente tras 1 sondeo(s).',
      'Tecla BACK inyectada.',
    ]);
    expect(adb.calls).toEqual([
      DUMP_ARGV, DUMP_ARGV, input('text', "'ana@example.com'"),
      DUMP_ARGV, DUMP_ARGV, input('tap', '540', '970'),
      DUMP_ARGV, DUMP_ARGV, input('swipe', '500', '900', '500', '300', '400'),
      DUMP_ARGV, input('keyevent', '4'),
    ]);
    adb.expectDrained();
  });

  it('FAIL si la pantalla esperada no aparece; el resto no se ejecuta', async () => {
    const adb = new ScriptedAdb(dump('orders'), dump('orders'), dump('orders'));
    const report = await runSteps(runnerWith(adb), steps.slice(0, 3));
    expect(report).toEqual({
      verdict: 'FAIL',
      reason: 'step-0001: El selector no apareció en 1000 ms.',
      steps: [
        { stepId: 'step-0001', kind: 'waitFor', verdict: 'FAIL', code: 'wait_timeout', reason: 'El selector no apareció en 1000 ms.' },
        { stepId: 'step-0002', kind: 'type', verdict: 'INDETERMINATE', code: 'not_executed', reason: 'No ejecutado: la reproducción se detuvo en step-0001.' },
        { stepId: 'step-0003', kind: 'waitFor', verdict: 'INDETERMINATE', code: 'not_executed', reason: 'No ejecutado: la reproducción se detuvo en step-0001.' },
      ],
    });
  });

  it('FAIL si el campo perdió el foco: no teclea', async () => {
    const unfocused = exited(fixture('login').replace('focused="true"', 'focused="false"'));
    const adb = new ScriptedAdb(unfocused, unfocused);
    const report = await runSteps(runnerWith(adb), steps.slice(0, 2));
    expect(report).toMatchObject({ verdict: 'FAIL', reason: 'step-0002: El campo esperado no tiene el foco.' });
    expect(adb.calls).toEqual([DUMP_ARGV, DUMP_ARGV]);
  });

  it('INDETERMINATE si el selector se volvió ambiguo', async () => {
    const [, tap] = compile(tapAt('orders', 100, 640));
    if (!tap) throw new Error('sin tap');
    const ambiguous = exited(fixture('orders').replaceAll('"Pedido"', '"Factura"'));
    const report = await runSteps(runnerWith(new ScriptedAdb(ambiguous)), [tap]);
    expect(report).toMatchObject({
      verdict: 'INDETERMINATE',
      reason: 'step-0002: El selector coincide con 3 nodos y no declara instance.',
      steps: [{ code: 'ambiguous_selector' }],
    });
  });

  it('ERROR ante un fallo técnico de adb', async () => {
    const adb = new ScriptedAdb(dump('login'), dump('login'), exited('', 'error: device offline', 1));
    const report = await runSteps(runnerWith(adb), steps.slice(0, 3));
    expect(verdicts(report)).toEqual(['PASS', 'ERROR', 'INDETERMINATE']);
    expect(report).toMatchObject({ verdict: 'ERROR', reason: 'step-0002: El dispositivo está offline.' });
  });

  it('un plan vacío nunca es PASS', async () => {
    expect(await runSteps(runnerWith(new ScriptedAdb()), [])).toEqual({
      verdict: 'INDETERMINATE',
      reason: 'El plan no contiene pasos: no hay nada que acreditar.',
      steps: [],
    });
  });

  it('un paso manipulado o un puerto que lanza son ERROR, no excepciones', async () => {
    const adb = new ScriptedAdb();
    const [, , , tap] = steps;
    const hostile = JSON.parse(JSON.stringify({ ...tap, target: { x: '1; reboot', y: 1 } })) as MobileStep;
    expect(await runSteps(runnerWith(adb), [hostile])).toMatchObject({
      verdict: 'ERROR',
      steps: [{ code: 'invalid_step', reason: 'target.x debe ser un entero entre 0 y 32767.' }],
    });
    expect(adb.calls).toEqual([]);
    const broken = runnerWith(adb);
    broken.back = () => Promise.reject(new Error('boom'));
    const back = steps.at(-1);
    if (!back) throw new Error('sin back');
    expect(await runSteps(broken, [back])).toMatchObject({ verdict: 'ERROR', steps: [{ code: 'unexpected_exception' }] });
  });
});

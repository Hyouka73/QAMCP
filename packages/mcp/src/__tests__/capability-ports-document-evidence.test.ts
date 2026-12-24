import type { DocumentVerdict } from '@qap/document-validator';
import { serializeEvidence, toQapVerdicts, validateDocument } from '@qap/document-validator';
import { describe, expect, it } from 'vitest';

import { checkEvidence } from '../ports/document-evidence.js';

const bytes = Buffer.from('id,total\n1,10\n1\n');
const evidence = validateDocument(bytes, {
  kind: 'csv', name: 'a.csv',
  assertions: [
    { id: 'pass', type: 'sheet.cell', cell: 'A2', equals: '1' },
    { id: 'fail', type: 'sheet.cell', cell: 'A2', equals: '2' },
    { id: 'indeterminate', type: 'sheet.noFormulaErrors', range: 'X90:X91' },
    { id: 'error', type: 'sheet.cell', cell: 'no-es-celda', equals: '1' },
  ],
});
const verdicts = [evidence, ...evidence.assertions].map((source) => toQapVerdicts(source));
const expected = { name: 'a.csv', sizeBytes: bytes.length, assertions: 4 };

type Path = readonly (string | number)[];
/** Copia de `source` con el valor de `path` sustituido, o borrado si `value` es `undefined`. */
function alter(source: unknown, [key, ...rest]: Path, value: unknown): unknown {
  const copy = structuredClone(source) as Record<string | number, unknown>;
  if (!Object.hasOwn(copy, key)) throw new Error(`no existe ${key}`);
  if (rest.length > 0) copy[key] = alter(copy[key], rest, value);
  else if (value === undefined) delete copy[key];
  else copy[key] = value;
  return copy;
}
const check = (first: unknown, second: unknown, wanted = expected) =>
  checkEvidence({ evidence: Buffer.from(JSON.stringify(first)), verdicts: Buffer.from(JSON.stringify(second)) }, wanted);

const judged: [Path, unknown][] = [
  [['verdict'], 'OK'], [['verdict'], undefined], [['code'], 'minusculas'], [['code'], null], [['code'], 5], [['reason'], null], [['reason'], 5],
];

describe('validación de la respuesta del hijo', () => {
  it('acepta la respuesta íntegra y conserva sus bytes', () => {
    expect(evidence.assertions.map(({ verdict }) => verdict)).toEqual(['PASS', 'FAIL', 'INDETERMINATE', 'ERROR'] satisfies DocumentVerdict[]);
    expect(evidence.issues.length).toBeGreaterThan(0);
    const json = serializeEvidence(evidence);
    const checked = checkEvidence({ evidence: Buffer.from(json), verdicts: Buffer.from(JSON.stringify(verdicts)) }, expected);
    expect(checked).toEqual({ json, evidence, verdict: verdicts[0], assertionVerdicts: verdicts.slice(1) });
  });

  it.each<[Path, unknown]>([
    [['schemaVersion'], 2], [['engine'], undefined], [['document'], undefined], [['counts'], undefined], [['issues', 0, 'code'], ['X']], [['document', 'name'], null],
    [['engine'], null], [['engine', 'name'], 1], [['engine', 'version'], undefined],
    [['document'], null], [['document', 'kind'], 'docx'], [['document', 'name'], 5], [['document', 'name'], 'b.csv'],
    [['document', 'sha256'], null], [['document', 'sha256'], 'abc'], [['document', 'sha256'], [evidence.document.sha256]], [['document', 'sizeBytes'], 1],
    ...judged,
    [['verdict'], 'PASS'], [['counts'], null],
    ...['PASS', 'FAIL', 'INDETERMINATE', 'ERROR'].map((verdict): [Path, unknown] => [['counts', verdict], 2]),
    [['issues'], {}], [['issues', 0], null], [['issues', 0, 'code'], 'x y'], [['issues', 0, 'severity'], 'fatal'], [['issues', 0, 'reason'], 1],
    [['assertions'], {}], [['assertions', 0], null], [['assertions', 0, 'id'], 5], [['assertions', 0, 'type'], null],
    [['assertions', 0, 'code'], 'CODIGO'], [['assertions', 0, 'reason'], 'motivo'],
    ...['expected', 'actual', 'location'].map((key): [Path, unknown] => [['assertions', 1, key], undefined]),
    ...judged.map(([path, value]): [Path, unknown] => [['assertions', 1, ...path], value]),
  ])('rechaza la evidencia con %j = %j', (path, value) => {
    expect(check(alter(evidence, path, value), verdicts)).toBeNull();
  });

  it.each<[Path, unknown]>([
    [[0], null], [[0, 'step'], null], [[0, 'epistemic'], null], [[0, 'step', 'status'], 'PASS'], [[0, 'step', 'message'], undefined],
    [[0, 'epistemic', 'verdict'], 'pass'], [[1, 'step', 'status'], 'FAIL'], [[1, 'epistemic', 'verdict'], 'indeterminate'],
    [[3, 'step', 'status'], 'PASS'], [[3, 'epistemic', 'indeterminacy_reason'], undefined], [[4, 'step', 'status'], 'not_run'],
  ])('rechaza los veredictos de QAP con %j = %j', (path, value) => {
    expect(check(evidence, alter(verdicts, path, value))).toBeNull();
  });

  it('rechaza un PASS con mensaje, listas de otra longitud y lo que no es JSON o UTF-8', () => {
    expect(check(evidence, verdicts)).not.toBeNull();
    expect(check(evidence, alter(verdicts, [1, 'step'], { status: 'PASS', message: 'x' }))).toBeNull();
    expect(check(evidence, verdicts.slice(0, -1))).toBeNull();
    expect(check(evidence, [...verdicts, verdicts[1]])).toBeNull();
    expect(check(evidence, { length: 5 })).toBeNull();
    expect(check(evidence, null)).toBeNull();
    expect(check([], verdicts)).toBeNull();
    const good = { evidence: Buffer.from(JSON.stringify(evidence)), verdicts: Buffer.from(JSON.stringify(verdicts)) };
    expect(checkEvidence({ ...good, evidence: Buffer.from('{') }, expected)).toBeNull();
    expect(checkEvidence({ ...good, verdicts: Buffer.from('[') }, expected)).toBeNull();
    const broken = Buffer.from(good.evidence);
    broken[broken.indexOf('"id":"fail"') + 6] = 0xff; // dentro de una cadena: solo lo delata la decodificación estricta
    expect(checkEvidence({ ...good, evidence: broken }, expected)).toBeNull();
  });

  it('de un nombre que el validador recorta solo se exige que sea texto', () => {
    const long = { ...expected, name: 'n'.repeat(3_000) };
    expect(check(alter(evidence, ['document', 'name'], 'recortado'), verdicts, long)).not.toBeNull();
    expect(check(alter(evidence, ['document', 'name'], 5), verdicts, long)).toBeNull();
  });

  it('rechaza lo que no es un objeto y la marca de orden de bytes', () => {
    for (const value of [null, 5, 'texto', []]) expect(check(value, verdicts), JSON.stringify(value)).toBeNull();
    const parts = { evidence: Buffer.from(serializeEvidence(evidence)), verdicts: Buffer.from(JSON.stringify(verdicts)) };
    expect(checkEvidence(parts, expected)).not.toBeNull();
    // Descartarla en silencio haría que el JSON entregado no fuera el recibido.
    expect(checkEvidence({ ...parts, evidence: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), parts.evidence]) }, expected)).toBeNull();
  });

  it('acepta las tres clases de documento y las dos gravedades', () => {
    for (const kind of ['pdf', 'xlsx', 'csv', null]) expect(check(alter(evidence, ['document', 'kind'], kind), verdicts), String(kind)).not.toBeNull();
    for (const severity of ['error', 'indeterminate']) expect(check(alter(evidence, ['issues', 0, 'severity'], severity), verdicts), severity).not.toBeNull();
  });

  it('un agregado más favorable que sus aserciones no pasa', () => {
    const [passed, failed, undecided, broken] = evidence.assertions;
    const attempt = (assertions: (typeof passed)[], aggregate: typeof passed) => {
      const counts = { PASS: 0, FAIL: 0, INDETERMINATE: 0, ERROR: 0 };
      for (const { verdict } of assertions) counts[verdict] += 1;
      const { verdict, code, reason } = aggregate;
      return check({ ...evidence, verdict, code, reason, counts, assertions }, [aggregate, ...assertions].map((source) => toQapVerdicts(source)), { ...expected, assertions: assertions.length });
    };
    expect(attempt([passed, undecided], undecided)).not.toBeNull();
    expect(attempt([passed, undecided], passed)).toBeNull();
    expect(attempt([passed, broken], broken)).not.toBeNull();
    expect(attempt([undecided, broken], undecided)).toBeNull();
    expect(attempt([passed, broken], passed)).toBeNull();
    expect(attempt([failed, passed], passed)).toBeNull();
  });

  it('exige el nombre exacto hasta 2048 caracteres, y no más allá', () => {
    expect(check(evidence, verdicts, { ...expected, name: 'x'.repeat(2_048) })).toBeNull();
    expect(check(evidence, verdicts, { ...expected, name: 'x'.repeat(2_049) })).not.toBeNull();
  });

  it('un veredicto desconocido no pasa aunque los recuentos y el resto de campos cuadren', () => {
    const forged = alter(alter(evidence, ['assertions', 3, 'verdict'], 'OK'), ['counts', 'ERROR'], 0);
    expect(check(forged, alter(verdicts, [4], { step: { message: 'x' }, epistemic: {} }))).toBeNull();
  });

  it('una aserción que falta solo se admite si todo el documento es ERROR', () => {
    const passing = validateDocument(bytes, { kind: 'csv', name: 'a.csv', assertions: [{ type: 'sheet.cell', cell: 'A2', equals: '1' }] });
    const mapped = [passing, ...passing.assertions].map((source) => toQapVerdicts(source));
    expect(check(passing, mapped, { ...expected, assertions: 1 })).toMatchObject({ evidence: { verdict: 'PASS' } });
    expect(check(passing, mapped, { ...expected, assertions: 2 })).toBeNull();
    const unreadable = validateDocument(bytes, { kind: 'pdf', name: 'a.csv', assertions: [] });
    expect(check(unreadable, [toQapVerdicts(unreadable)], { ...expected, assertions: 3 })).toMatchObject({ evidence: { verdict: 'ERROR' } });
  });

  it('sin aserciones no hay PASS', () => {
    const empty = validateDocument(bytes, { kind: 'csv', name: 'a.csv', assertions: [] });
    const forged = { ...empty, verdict: 'PASS', code: null, reason: null };
    const none = { ...expected, assertions: 0 };
    expect(check(empty, [toQapVerdicts(empty)], none)).not.toBeNull();
    expect(check(forged, [{ step: { status: 'PASS' }, epistemic: { verdict: 'pass' } }], none)).toBeNull();
  });
});

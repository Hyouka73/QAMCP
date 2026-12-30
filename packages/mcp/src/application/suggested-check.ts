/** The name of a state is short, and its opposite usually holds it whole: «activo» is in «no activo». */
const STATE = new RegExp('^(?:no |sin |en |al |por |pre)?(?:' + [
  '(?:in)?activ[oa]', '(?:des)?habilitad[oa]', 'vigente', 'vencid[oa]', 'pendiente', '(?:pre)?aprobad[oa]', '(?:pre)?autorizad[oa]', 'rechazad[oa]', 'cancelad[oa]', '(?:im|no )?pagad[oa]', 'liquidad[oa]',
  '(?:des)?bloquead[oa]', 'abiert[oa]', 'cerrad[oa]', 'suspendid[oa]', 'dispersad[oa]', 'desembolsad[oa]', 'castigad[oa]', 'reversad[oa]', 'conciliad[oa]', 'validad[oa]', 'verificad[oa]', 'firmad[oa]', 'enviad[oa]',
  'terminad[oa]', 'finalizad[oa]', 'completad[oa]', 'procesad[oa]', 'aplicad[oa]', 'registrad[oa]', 'corriente', 'día', 'atrasad[oa]', 'mora', 'proceso', 'revisión', 'asignad[oa]', 'reestructurad[oa]', 'renovad[oa]',
].join('|') + ')$', 'iu');

/** How to check a result when nobody said it: a state in its own element has to be all that the element shows. */
export function suggestedCheck(expected: string, selector?: string | null): 'contains' | 'equals' {
  return selector?.trim() && !/^(?:html|body|main|#root|#app)$/i.test(selector.trim()) && STATE.test(expected.normalize('NFC').trim()) ? 'equals' : 'contains';
}

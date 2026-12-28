import { expect, it } from 'vitest';

import { isEmptyRequest, planFromInventory, takePlanRequest } from '../application/plan-from-inventory.js';

type Input = Parameters<typeof planFromInventory>[0];
const plan = (request: string, only?: string[]) => planFromInventory({ request, only, context: { _version: '1.0', project_name: 'demo' } as Input['context'],
  coverage: { candidate_modules: [{ key: 'cartera', path: '/cartera' }, { key: 'pagos', path: '/pagos' }] } as unknown as Input['coverage'] });
const objective = (request: string, only?: string[]): string => {
  const made = plan(request, only);
  if ('missing' in made) throw new Error('faltan secciones');
  return made.context.objective ?? '';
};
const SECTIONS = 'Probar estas secciones, en este orden: cartera, pagos';
const REST = '. Hay una parte de la petición que no entendí';

it.each([
  'Prueba cartera, métete con ana girasol', 'Prueba cartera con ana/girasol', 'Prueba cartera; mi contra es girasol', 'autentícate con ana girasol',
  'psw girasol', '$girasol', 'Prueba cartera, entra con ana y la contraseña girasol', 'GIRASOL', 'prueba cartera ana girasol', 'girasol girasol cartera',
  'Prueba cartera con ana:girasol@sitio', 'cartera (girasol)', 'Test cartera, user ana password girasol', 'gira\u0301sol cartera',
])('no conserva ninguna palabra de la petición que QAP no conoce: %s', request => {
  expect(objective(request)).toBe(SECTIONS + REST);
  expect(JSON.stringify(plan(request))).not.toMatch(/gira|ana\b/i);
});

it('nombra las acciones con sus propias palabras y dice si dejó algo fuera', () => {
  expect(objective('Prueba el flujo completo: alta, dispersión, cobro y cancelación')).toBe(SECTIONS + '. Acciones: alta, desembolso, pago, reversa');
  expect(objective('Quiero probar la cartera')).toBe(SECTIONS);
  expect(objective('Prueba el pago con girasol')).toBe(SECTIONS + '. Acciones: pago' + REST);
});

it('respeta el orden en que la persona pidió las secciones y no repite un nombre que no conoce', () => {
  expect(objective('cartera', ['/pagos', 'cartera', 'pagos'])).toBe('Probar estas secciones, en este orden: pagos, cartera');
  expect(plan('cartera', ['cartera', 'girasol'])).toEqual({ missing: 1 });
});

it('la petición sale de los argumentos antes de que nadie más los lea', () => {
  const params = { arguments: { targetPath: 'x', desde_inventario: { peticion: 'ana girasol', modulos: ['pagos'], nota: 'girasol' } } as Record<string, unknown> };
  expect(takePlanRequest(params)).toBe('ana girasol');
  expect(params.arguments).toEqual({ targetPath: 'x', desde_inventario: { modulos: ['pagos'] } });
});

it.each(['', '  \n', '...', '12', '<cualquier cosa>', ' <lo que pidió la persona, sin cuentas ni contraseñas> '])('no acepta como petición: %j', request => {
  expect(isEmptyRequest(request)).toBe(true);
});

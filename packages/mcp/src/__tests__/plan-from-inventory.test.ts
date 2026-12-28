import { expect, it } from 'vitest';

import { isEmptyRequest, planFromInventory } from '../application/plan-from-inventory.js';

type Input = Parameters<typeof planFromInventory>[0];
const objective = (request: string, only?: string[]): string => {
  const plan = planFromInventory({ request, only, context: { _version: '1.0', project_name: 'demo' },
    coverage: { candidate_modules: [{ key: 'pedidos', path: '/pedidos' }, { key: 'pagos', path: '/pagos' }] } as unknown as Input['coverage'] });
  if ('missing' in plan) throw new Error('faltan secciones');
  return plan.context.objective ?? '';
};
const SECTIONS = 'Probar estas secciones, en el orden pedido: ';

it.each([
  'Prueba pedidos, entra con ana y la contraseña girasol', 'Prueba pedidos. clave: Hola', 'Prueba los pedidos con el usuario ana, girasol',
  'Prueba los pedidos con ana/girasol7', 'entra como ana girasol y prueba los pedidos', 'Prueba los pedidos con ana y Girasol!2', 'Test the orders, user ana password sunflower',
  'Prueba pedidos, NIP 4821', 'Prueba los pedidos con ana 482190', 'Prueba los pedidos, correo ana@example.test girasol', 'Accede con ana y girasol y prueba pedidos',
  'Prueba pedidos, la contrasen\u0303a es girasol', 'Prueba pedidos, iniciando sesión con ana girasol', 'dos cuentas: ana girasol y luis margarita, prueba pedidos',
])('no guarda las palabras de una petición que habla de un acceso: %s', request => {
  expect(objective(request)).toBe(SECTIONS + 'pedidos, pagos');
});

it.each(['Quiero probar los pedidos y sus pagos', 'Prueba el flujo completo de un pedido, desde el alta hasta el pago',
  'Revisa que los 3 pagos del pedido se puedan consultar'])('conserva una petición corriente: %s', request => {
  expect(objective(request)).toBe(request);
});

it('respeta el orden en que la persona pidió las secciones', () => {
  expect(objective('Prueba con la cuenta de ana', ['/pagos', 'pedidos', 'pagos'])).toBe(SECTIONS + 'pagos, pedidos');
});

it.each(['', '  \n', '...', '12', '<cualquier cosa>', ' <lo que pidió la persona, sin cuentas ni contraseñas> '])('no acepta como petición: %j', request => {
  expect(isEmptyRequest(request)).toBe(true);
});

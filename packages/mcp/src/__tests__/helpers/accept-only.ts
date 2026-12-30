import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';

/** Las preguntas que una prueba puede nombrar. Nunca la del navegador instalado: abrirlo cuenta en Windows como contraseña fallida. */
export const QUESTIONS = {
  entrar: /^¿Permites que QAP entre en este sistema\?/,
  reenviar: /¿Vuelvo a enviar la contraseña\?/,
  explorar: /^Autorizar (?:navegación HTTP GET de solo lectura|la operación)/,
  reglas: /^¿Qué tiene que mostrar cada pantalla/,
  revisar: /^Proyecto: /,
  consultas: /^Estas peticiones parecen consultas\./,
} as const;

interface Form { readonly message: string; readonly requestedSchema?: unknown }

/** Hace de persona: marca todo, o elige la primera respuesta, en las preguntas que la prueba nombra y rechaza cualquier otra. */
export function acceptOnly(...named: Array<keyof typeof QUESTIONS>): (form: Form) => ElicitResult {
  return ({ message, requestedSchema }) => {
    if (!named.some(name => QUESTIONS[name].test(message))) return { action: 'decline' };
    const { properties = {} } = (requestedSchema ?? {}) as { properties?: Record<string, { enum?: string[] }> };
    return { action: 'accept', content: Object.fromEntries(Object.entries(properties).map(([name, field]) => [name, field.enum?.[0] ?? true])) };
  };
}

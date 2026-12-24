export type CapabilityName = 'utcp' | 'mobile_automation' | 'document_validation';

/** La capacidad no se puede usar en este host. Es un resultado, no una excepción: nunca tumba el arranque. */
export interface CapabilityUnavailable {
  readonly code: 'capability_unavailable';
  readonly capability: CapabilityName;
  readonly reason: 'not_configured' | 'invalid_configuration';
  readonly message: string;
}

export interface PortFailure<Code extends string> {
  readonly code: Code;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
}

export interface PortSuccess<T> {
  readonly ok: true;
  readonly value: T;
}

export interface PortRejection<Code extends string = never> {
  readonly ok: false;
  readonly failure: PortFailure<Code> | CapabilityUnavailable;
}

export type PortResult<T, Code extends string = never> = PortSuccess<T> | PortRejection<Code>;

/** Estado con el que se compone un adaptador: listo para usarse o no disponible. */
export type CapabilityState<T> = PortSuccess<T> | { readonly ok: false; readonly failure: CapabilityUnavailable };

export function succeed<T>(value: T): PortSuccess<T> {
  return { ok: true, value };
}

export function reject<Code extends string>(
  code: Code,
  message: string,
  details?: PortFailure<Code>['details'],
): { readonly ok: false; readonly failure: PortFailure<Code> } {
  return { ok: false, failure: { code, message, ...(details ? { details } : {}) } };
}

export function unavailable(
  capability: CapabilityName,
  reason: CapabilityUnavailable['reason'],
  message: string,
): { readonly ok: false; readonly failure: CapabilityUnavailable } {
  return { ok: false, failure: { code: 'capability_unavailable', capability, reason, message } };
}

/** Código de un error del sistema, apto para `details`. */
export function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'UNKNOWN';
}

import { fail, ok, type MobileResult } from './result.js';

export const MAX_COORDINATE = 32_767;
export const MAX_SWIPE_DURATION_MS = 60_000;
export const MAX_WAIT_TIMEOUT_MS = 600_000;
export const MIN_WAIT_INTERVAL_MS = 10;
export const MAX_WAIT_INTERVAL_MS = 60_000;
export const MAX_DEVICE_ID_LENGTH = 128;

// Seriales, emulator-5554, host:puerto, usb:1-2.3 y nombres mDNS (adb-XXX._adb-tls-connect._tcp).
// El primer carácter alfanumérico impide que adb lo interprete como opción.
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateDeviceId(value: unknown): MobileResult<string> {
  if (typeof value !== 'string' || value.length > MAX_DEVICE_ID_LENGTH || !DEVICE_ID_RE.test(value) || value.endsWith('\n')) {
    return fail('invalid_device_id', 'deviceId no cumple la allowlist de identificadores de adb.');
  }
  return ok(value);
}

export function validateInteger(name: string, value: unknown, min: number, max: number): MobileResult<number> {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return fail('invalid_argument', `${name} debe ser un entero entre ${min} y ${max}.`, { argument: name });
  }
  return ok(value);
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export function validatePoint(name: string, value: unknown): MobileResult<Point> {
  if (!isRecord(value)) return fail('invalid_argument', `${name} debe ser un punto {x, y}.`, { argument: name });
  const x = validateInteger(`${name}.x`, value.x, 0, MAX_COORDINATE);
  if (!x.ok) return x;
  const y = validateInteger(`${name}.y`, value.y, 0, MAX_COORDINATE);
  if (!y.ok) return y;
  return ok({ x: x.value, y: y.value });
}

export interface WaitOptions {
  /** Plazo total. 0 equivale a un único sondeo. */
  readonly timeoutMs: number;
  readonly intervalMs: number;
}

export function validateWaitOptions(value: unknown): MobileResult<WaitOptions> {
  if (!isRecord(value)) return fail('invalid_argument', 'waitFor exige {timeoutMs, intervalMs}.', { argument: 'options' });
  const timeoutMs = validateInteger('timeoutMs', value.timeoutMs, 0, MAX_WAIT_TIMEOUT_MS);
  if (!timeoutMs.ok) return timeoutMs;
  const intervalMs = validateInteger('intervalMs', value.intervalMs, MIN_WAIT_INTERVAL_MS, MAX_WAIT_INTERVAL_MS);
  if (!intervalMs.ok) return intervalMs;
  return ok({ timeoutMs: timeoutMs.value, intervalMs: intervalMs.value });
}

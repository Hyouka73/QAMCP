import { fail, ok, type MobileResult } from '../result.js';

const KNOWN_STATES = [
  'device',
  'offline',
  'unauthorized',
  'authorizing',
  'connecting',
  'recovery',
  'sideload',
  'bootloader',
  'rescue',
  'host',
] as const;

export type MobileDeviceState = (typeof KNOWN_STATES)[number] | 'no permissions' | 'unknown';

export interface MobileDevice {
  readonly id: string;
  readonly state: MobileDeviceState;
  /** Estado literal cuando `state` es `unknown`. */
  readonly rawState?: string;
  readonly model?: string;
  readonly product?: string;
  readonly device?: string;
  readonly usb?: string;
  readonly transportId?: string;
}

const HEADER = 'List of devices attached';
const LINE_RE = /^(\S+|\(no serial number\))\s+(no permissions|\S+)(.*)$/;

export function parseAdbDevices(output: string): MobileResult<MobileDevice[]> {
  const lines = output.split(/\r?\n/);
  const header = lines.findIndex((line) => line.trim() === HEADER);
  // Sin cabecera no se puede distinguir «no hay dispositivos» de una salida ajena.
  if (header === -1) return fail('devices_output_unrecognized', 'La salida de `adb devices -l` no contiene la cabecera esperada.');

  const devices: MobileDevice[] = [];
  for (const raw of lines.slice(header + 1)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('*')) continue;
    const match = LINE_RE.exec(line);
    if (!match) return fail('devices_output_unrecognized', 'Línea de dispositivo no reconocida en `adb devices -l`.');
    const [, id = '', state = '', rest = ''] = match;
    const props = new Map<string, string>();
    for (const [, key = '', value = ''] of rest.matchAll(/(?:^|\s)(usb|product|model|device|transport_id):(\S+)/g)) {
      props.set(key, value);
    }
    const known = state === 'no permissions' ? state : KNOWN_STATES.find((candidate) => candidate === state);
    devices.push({
      id,
      state: known ?? 'unknown',
      ...(known ? {} : { rawState: state }),
      ...optional('model', props.get('model')),
      ...optional('product', props.get('product')),
      ...optional('device', props.get('device')),
      ...optional('usb', props.get('usb')),
      ...optional('transportId', props.get('transport_id')),
    });
  }
  return ok(devices);
}

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  if (value !== undefined) result[key] = value;
  return result;
}

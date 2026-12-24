/** Códigos de fallo estables: forman parte del contrato del puerto. */
export type MobileErrorCode =
  // adb y dispositivo
  | 'adb_not_found'
  | 'adb_spawn_failed'
  | 'adb_timeout'
  | 'adb_killed'
  | 'adb_output_limit'
  | 'adb_server_unavailable'
  | 'adb_command_failed'
  | 'devices_output_unrecognized'
  | 'device_not_selected'
  | 'device_not_found'
  | 'device_offline'
  | 'device_unauthorized'
  | 'device_no_permissions'
  | 'input_rejected'
  // validación de entrada
  | 'invalid_config'
  | 'invalid_device_id'
  | 'invalid_argument'
  | 'invalid_text'
  | 'text_unrepresentable'
  // jerarquía
  | 'hierarchy_not_idle'
  | 'hierarchy_null_root'
  | 'hierarchy_dump_failed'
  | 'xml_malformed'
  | 'xml_truncated'
  | 'xml_forbidden_declaration'
  | 'xml_invalid_attribute'
  | 'xml_too_large'
  | 'xml_too_deep'
  | 'xml_too_many_nodes'
  // selectores y nodos
  | 'invalid_selector'
  | 'selector_regex_timeout'
  | 'not_found'
  | 'ambiguous_selector'
  | 'node_disabled'
  | 'node_no_bounds'
  | 'node_off_screen'
  | 'node_not_focused'
  | 'wait_timeout'
  // artefactos
  | 'screenshot_not_png'
  | 'artifact_sink_missing'
  | 'artifact_invalid_name'
  | 'artifact_exists'
  | 'artifact_write_failed'
  // trazas y pasos
  | 'trace_invalid'
  | 'trace_no_anchor'
  | 'trace_target_untappable'
  | 'plan_invalid'
  | 'plan_hash_mismatch'
  | 'invalid_step'
  | 'unexpected_exception';

export type MobileErrorDetails = Readonly<Record<string, string | number | boolean>>;

export interface MobileError {
  readonly code: MobileErrorCode;
  readonly message: string;
  readonly details?: MobileErrorDetails;
}

export interface MobileOk<T> {
  readonly ok: true;
  readonly value: T;
}

export interface MobileFailure {
  readonly ok: false;
  readonly error: MobileError;
}

export type MobileResult<T> = MobileOk<T> | MobileFailure;

export function ok<T>(value: T): MobileOk<T> {
  return { ok: true, value };
}

export function fail(code: MobileErrorCode, message: string, details?: MobileErrorDetails): MobileFailure {
  return { ok: false, error: details ? { code, message, details } : { code, message } };
}

/** Códigos estables de los errores lanzados al descubrir, registrar o configurar (nunca al ejecutar). */
export type UtcpErrorCode =
  | 'canonical_unsupported_value'
  | 'schema_invalid'
  | 'schema_unsupported_keyword'
  | 'contract_invalid'
  | 'contract_unknown_field'
  | 'contract_url_template_invalid'
  | 'contract_param_unmapped'
  | 'contract_header_forbidden'
  | 'contract_embedded_secret'
  | 'contract_unsupported_content_type'
  | 'contract_body_not_allowed'
  | 'contract_duplicate_id'
  | 'manual_invalid'
  | 'manual_unknown_field'
  | 'manual_ambiguous_field'
  | 'manual_unsupported_protocol'
  | 'manual_auth_unsupported'
  | 'manual_variable_unsupported'
  | 'openapi_invalid'
  | 'openapi_unsupported_version'
  | 'openapi_ref_invalid'
  | 'openapi_ref_cycle'
  | 'openapi_too_complex'
  | 'openapi_server_missing'
  | 'openapi_parameter_unsupported'
  | 'openapi_parameter_conflict'
  | 'cli_definition_invalid'
  | 'policy_invalid';

export class UtcpError extends Error {
  public readonly code: UtcpErrorCode;
  /** Ubicación dentro de la entrada (p. ej. `#/properties/id`), si se conoce. */
  public readonly location: string | null;

  constructor(code: UtcpErrorCode, message: string, location: string | null = null) {
    super(message);
    this.name = 'UtcpError';
    this.code = code;
    this.location = location;
  }
}

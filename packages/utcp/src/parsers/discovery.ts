import { normalizeContract, type UtcpContract } from '../contracts.js';
import { UtcpError } from '../errors.js';
import { isRestrictive } from '../schema-validator.js';

export interface RejectedContract {
  /** Herramienta u operación de origen. */
  readonly source: string;
  readonly error: UtcpError;
}

export type OutputNotValidatedReason =
  /** El origen no declara la salida. */
  | 'not_declared'
  /** Las respuestas satisfactorias difieren entre sí o admiten otros formatos: no hay un esquema único. */
  | 'ambiguous'
  /** El esquema declarado está fuera del subconjunto que se sabe validar. */
  | 'unsupported_schema'
  /** El esquema declarado se conserva, pero cualquier valor lo cumple. */
  | 'unrestricted_schema'
  /** HEAD no devuelve cuerpo. */
  | 'no_body';

/** Aviso sobre un contrato admitido: su resultado será `ok` sin haber comprobado el contenido de la salida. */
export interface DiscoveryNotice {
  readonly code: 'output_not_validated';
  readonly contractId: string;
  readonly source: string;
  readonly reason: OutputNotValidatedReason;
  readonly message: string;
}

/** Los elementos no admitidos se enumeran en `rejected`; nunca se omiten en silencio. */
export interface DiscoveryResult {
  readonly contracts: readonly UtcpContract[];
  readonly rejected: readonly RejectedContract[];
  /** Un aviso por cada contrato cuya salida no se validará. */
  readonly notices: readonly DiscoveryNotice[];
}

/** Motivo por el que un contrato queda sin esquema de salida, si el parser lo conoce. */
export interface OutputGap {
  readonly reason: OutputNotValidatedReason;
  readonly message: string;
}

const NOT_DECLARED: OutputGap = { reason: 'not_declared', message: 'El origen no declara la salida: no se validará' };
const UNRESTRICTED: OutputGap = { reason: 'unrestricted_schema', message: 'La salida se declara con un esquema sin restricciones: no se validará' };

export interface DiscoveryOptions {
  /** Prefijo de `contractId`, para separar contratos homónimos de orígenes distintos. */
  readonly namespace?: string;
}

export class DiscoveryCollector {
  private readonly contracts = new Map<string, UtcpContract>();
  private readonly rejected: RejectedContract[] = [];
  private readonly notices: DiscoveryNotice[] = [];

  /** Un elemento inválido no impide descubrir los demás. */
  public add(source: string, build: (explainGap: (gap: OutputGap) => void) => unknown): void {
    let gap = NOT_DECLARED;
    try {
      const contract = normalizeContract(build((known) => {
        gap = known;
      }));
      if (this.contracts.has(contract.contractId)) {
        throw new UtcpError('contract_duplicate_id', `contractId duplicado: ${contract.contractId}`);
      }
      this.contracts.set(contract.contractId, contract);
      if (isRestrictive(contract.outputs)) return;
      this.notices.push({ code: 'output_not_validated', contractId: contract.contractId, source, ...(contract.outputs === null ? gap : UNRESTRICTED) });
    } catch (error) {
      if (!(error instanceof UtcpError)) throw error;
      this.rejected.push({ source, error });
    }
  }

  public result(): DiscoveryResult {
    return { contracts: [...this.contracts.values()], rejected: this.rejected, notices: this.notices };
  }
}

export function qualifiedId(name: string, options: DiscoveryOptions): string {
  return options.namespace ? `${options.namespace}.${name}` : name;
}

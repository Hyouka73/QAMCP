import { hashContract, normalizeContract, type UtcpContract } from './contracts.js';

export interface ContractRevision {
  readonly contractId: string;
  /** Empieza en 1 y crece de uno en uno. */
  readonly revision: number;
  readonly sha256: string;
  readonly previousSha256: string | null;
  readonly contract: UtcpContract;
}

export type ContractLookup =
  | { readonly ok: true; readonly record: ContractRevision }
  | { readonly ok: false; readonly code: 'contract_not_found' | 'contract_drift'; readonly current: ContractRevision | null };

/** Registro en memoria. La persistencia corresponde a quien lo integre. */
export class ContractRegistry {
  private readonly revisions = new Map<string, ContractRevision[]>();

  /**
   * Idempotente respecto de la revisión vigente. Volver a un contenido antiguo crea una revisión
   * nueva, de modo que el historial enlazado refleja también las reversiones.
   */
  public register(input: unknown): ContractRevision {
    const contract = normalizeContract(input);
    const sha256 = hashContract(contract);
    const history = this.revisions.get(contract.contractId) ?? [];
    const current = history.at(-1);
    if (current?.sha256 === sha256) return current;
    const created: ContractRevision = Object.freeze({
      contractId: contract.contractId,
      revision: history.length + 1,
      sha256,
      previousSha256: current?.sha256 ?? null,
      contract,
    });
    this.revisions.set(contract.contractId, [...history, created]);
    return created;
  }

  public current(contractId: string): ContractRevision | null {
    return this.revisions.get(contractId)?.at(-1) ?? null;
  }

  public history(contractId: string): readonly ContractRevision[] {
    return [...(this.revisions.get(contractId) ?? [])];
  }

  public list(): readonly ContractRevision[] {
    return [...this.revisions.values()].flatMap((history) => history.slice(-1));
  }

  /** Detección de deriva: solo entrega el contrato si el hash esperado es el vigente. */
  public resolve(contractId: string, expectedSha256: string): ContractLookup {
    const current = this.current(contractId);
    if (!current) return { ok: false, code: 'contract_not_found', current: null };
    if (current.sha256 !== expectedSha256) return { ok: false, code: 'contract_drift', current };
    return { ok: true, record: current };
  }
}

import type { PermissionScope } from '../roles/permission-store.js';

import type { QueryOffer } from './review.js';

/** Lo que se enseña de un envío. Envíos que solo cambian en sus filtros se enseñan una vez, con cuántos son. */
export type QueryFace = Omit<QueryOffer, 'fingerprint'> & { readonly variants: number };

/**
 * Una propuesta no autoriza nada y no lleva huellas: esas solo están en la memoria de quien exploró hasta que la persona
 * acepta. Una vez aceptada, ese mismo proceso las guarda aquí; sin huellas, no deja pasar nada.
 */
export interface QueryGrant extends PermissionScope, QueryFace {
  readonly queryId: string;
  readonly accepted: boolean;
  readonly fingerprints: readonly string[];
  readonly since: number;
  readonly expiresAt: number;
  readonly sent: number;
  /** Desde cuándo hay un envío sin respuesta. */
  readonly openSince: number | null;
}

export const QUERY_MS = 7 * 24 * 60 * 60_000;
/** Lo que espera una propuesta. */
export const PROPOSAL_MS = 8 * 60 * 60_000;
/** Pasado este tiempo, un envío sin respuesta ya no la va a tener: el programa que lo hizo se cerró. */
export const LOST_MS = 120_000;
export const MAX_PROPOSALS = 20;
export const MAX_VARIANTS = 10;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const texts = (value: unknown): boolean => Array.isArray(value) && value.every(item => typeof item === 'string');
export const isQueryGrant = (value: unknown): value is QueryGrant => record(value) &&
  typeof value.projectId === 'string' && typeof value.origin === 'string' && (value.account === null || typeof value.account === 'string') &&
  typeof value.queryId === 'string' && typeof value.accepted === 'boolean' && typeof value.address === 'string' && texts(value.fields) && texts(value.graphql) && texts(value.dates) &&
  Array.isArray(value.operations) && value.operations.every(item => record(item) && typeof item.field === 'string' && typeof item.value === 'string') &&
  record(value.sizes) && Object.values(value.sizes).every(item => Number.isSafeInteger(item)) && texts(value.fingerprints) && (value.fingerprints as string[]).every(item => /^[a-f\d]{64}$/.test(item)) &&
  [value.variants, value.since, value.expiresAt, value.sent].every(item => Number.isFinite(item)) && (value.openSince === null || Number.isFinite(value.openSince)) &&
  (value.accepted || (value.fingerprints as string[]).length === 0);

export const faceOf = ({ address, fields, operations, graphql, dates, sizes }: QueryOffer | QueryFace): string => JSON.stringify([address, fields, operations, graphql, dates, Object.entries(sizes).sort()]);

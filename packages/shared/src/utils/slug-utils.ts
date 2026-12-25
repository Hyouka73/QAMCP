/**
 * Utilidad canónica para normalización de identificadores y slugs en QAP (C3).
 * Aplica transliteración de diacríticos mediante normalización NFD y eliminación
 * de marcas diacríticas (acentos, tildes), preservando caracteres alfanuméricos ASCII.
 *
 * Determinista, pura y agnóstica:
 * "Asignación de ejecutivo de campo por carga" -> "asignacion_de_ejecutivo_de_campo_por_carga"
 * "modulo_test" -> "modulo_test"
 * "admin" -> "admin"
 */
export function normalizeSlug(str: string): string {
  if (!str) return '';
  const slug = str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '_');
  // Lo mismo que `.replace(/^_+|_+$/g, '')`, que es cuadrático con muchos guiones bajos en medio.
  let start = 0;
  let end = slug.length;
  while (start < end && slug[start] === '_') start += 1;
  while (end > start && slug[end - 1] === '_') end -= 1;
  return slug.slice(start, end);
}

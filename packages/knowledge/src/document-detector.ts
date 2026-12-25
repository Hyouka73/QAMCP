import { existsSync, readdirSync, statSync, readFileSync, realpathSync, openSync, readSync, closeSync } from 'node:fs';
import { resolve, relative, join, extname, basename } from 'node:path';

import { ProcessingBudget, sanitizeDomString, type ProcessingOptions } from '@qap/engine';
import type { ProjectScan, ScanDocumento, ScanSubproyecto, ScanServicio } from '@qap/shared';

export type DocumentCategory =
  | 'documento_funcional'
  | 'documento_tecnico'
  | 'readme_instalacion'
  | 'bitacora_qa'
  | 'placeholder'
  | 'qa_artifact'
  | 'archivo_vacio';

export interface FactoresPuntajeDocumento {
  nombreScore: number;
  ubicacionScore: number;
  categoriaScore?: number;
  categoria?: DocumentCategory;
  es_exacto: boolean;
  tiene_penalizacion: boolean;
  bonificacion: string | null;
  penalizacion: string | null;
  coincidencia_nombre: string;
  ubicacion: string;
}

export interface DocumentoCandidato {
  path: string;
  nombre: string;
  es_ingerible: boolean;
  tamano_bytes: number;
  ranking?: number;
  factores?: FactoresPuntajeDocumento;
  categoria?: DocumentCategory;
  advertencia?: string;
}

export interface PackageJsonInfo {
  name?: string;
  description?: string;
}

export interface HallazgosProyecto {
  documentos: DocumentoCandidato[];
  package_json?: PackageJsonInfo;
  subproyectos?: ScanSubproyecto[];
  servicios?: ScanServicio[];
  preliminar?: {
    docPath: string;
    objetivo?: string;
    roles?: string[];
  };
  docAnalizado?: string;
}

const IGNORED_DIRS = new Set(['node_modules', '.git', '.qa', 'dist', 'build', 'coverage']);
const INGESTIBLE_EXTENSIONS = new Set(['.md', '.markdown', '.txt']);
const EXCLUDED_FILE_PATTERNS = [/changelog/i, /license/i, /contributing/i, /code_of_conduct/i];
const MAX_FILE_SIZE_BYTES = 512 * 1024; // 512 KB
const MAX_CANDIDATES = 10;
/** Archivos de configuración (package.json, vite.config, compose): uno mayor se trata como ilegible. */
const MAX_CONFIG_BYTES = 8 * 1024 * 1024;
const STAGE = 'detección de documentos y servicios';
const MAX_DEPTH = 3;

const PENALTY_TOKENS = new Set(['diff', 'old', 'backup', 'bak', 'copy', 'draft', 'tmp', 'temp']);
const EXACT_SPEC_NAMES = new Set(['prd', 'requisitos', 'requirements', 'spec']);

/**
 * Verifica si el nombre base del archivo contiene algún token de penalización (C2).
 * Se evalúa como token (delimitado por caracteres no alfanuméricos) para evitar
 * falsos positivos con palabras como 'difficult', 'different', 'backend', etc.
 */
export function hasPenaltyToken(fileName: string): boolean {
  const base = fileName.replace(/\.[^/.]+$/, '').toLowerCase();
  const tokens = base.split(/[^a-z0-9]+/);
  return tokens.some((t) => PENALTY_TOKENS.has(t));
}

/**
 * Verifica si el nombre del archivo coincide exactamente con un nombre canónico de especificación (C2).
 */
export function isExactSpecName(fileName: string): boolean {
  const base = fileName.replace(/\.[^/.]+$/, '').toLowerCase();
  return EXACT_SPEC_NAMES.has(base);
}

/**
 * Calcula el orden de prioridad del nombre del archivo según palabras clave canónicas (C2 / P4.5-S1):
 * - Bonificación para nombres exactos de especificación (prd, requisitos, requirements, spec).
 * - Penalización para nombres con tokens diff, old, backup, bak, copy, draft, tmp, temp.
 * - Desempate estable por puntuación numérica.
 */
export function getNombreScore(cleanBase: string): number {
  const lower = cleanBase.toLowerCase();
  const penalized = hasPenaltyToken(cleanBase);
  const exact = isExactSpecName(cleanBase);

  // Bonificación para nombres exactos de especificación (C2)
  if (exact) {
    return 0;
  }

  // Penalización para nombres con tokens diff, old, backup, bak, copy, draft, tmp, temp (C2)
  if (penalized) {
    if (lower.includes('prd') || lower.includes('spec') || lower.includes('requisit') || lower.includes('requirements')) {
      return 6;
    }
    return 8;
  }

  if (lower.includes('prd')) return 1;
  if (lower.includes('spec')) return 2;
  if (lower.includes('requisit') || lower.includes('requirements')) return 3;
  if (lower.includes('alcance')) return 4;
  if (lower.includes('funcional')) return 5;
  if (lower.includes('readme')) return 5;
  return 7;
}

/**
 * Calcula el orden de prioridad de ubicación del archivo (E1a / P4.3):
 * raíz (0) > docs (1) > subproyecto (2)
 */
export function getUbicacionScore(relPosix: string): number {
  if (!relPosix.includes('/')) return 0; // raíz
  if (relPosix.toLowerCase().startsWith('docs/') || relPosix.toLowerCase().includes('/docs/')) return 1; // docs/**
  return 2; // subproyecto
}

/**
 * Obtiene el detalle de los factores de puntuación de un documento (C2).
 */
export function getFactoresPuntaje(
  docNombre: string,
  docPath?: string,
  categoria?: DocumentCategory,
  categoriaScore?: number
): FactoresPuntajeDocumento {
  const clean = sanitizeDomString(docNombre, 200);
  const lower = clean.toLowerCase();
  const penalized = hasPenaltyToken(clean);
  const exact = isExactSpecName(clean);
  const nScore = getNombreScore(clean);
  const rel = docPath || docNombre;
  const uScore = getUbicacionScore(rel);

  let coincidencia = 'otros (7)';
  if (exact) coincidencia = `exacto (${nScore})`;
  else if (penalized) coincidencia = `penalizado (${nScore})`;
  else if (lower.includes('prd')) coincidencia = 'prd (1)';
  else if (lower.includes('spec')) coincidencia = 'spec (2)';
  else if (lower.includes('requisit') || lower.includes('requirements')) coincidencia = 'requisitos (3)';
  else if (lower.includes('alcance')) coincidencia = 'alcance (4)';
  else if (lower.includes('funcional')) coincidencia = 'funcional (5)';
  else if (lower.includes('readme')) coincidencia = 'readme (5)';

  return {
    nombreScore: nScore,
    ubicacionScore: uScore,
    categoriaScore,
    categoria,
    es_exacto: exact,
    tiene_penalizacion: penalized,
    bonificacion: exact ? 'nombre exacto de especificacion (score 0)' : null,
    penalizacion: penalized ? 'token de descarte/penalizacion detectado' : null,
    coincidencia_nombre: coincidencia,
    ubicacion: uScore === 0 ? 'raíz (0)' : uScore === 1 ? 'docs (1)' : 'subproyecto (2)',
  };
}

/**
 * Obtiene la puntuación base de una categoría según la taxonomía canónica de 6 clases (F8).
 */
export function getCategoriaScore(categoria: DocumentCategory): number {
  switch (categoria) {
    case 'documento_funcional':
      return 0;
    case 'documento_tecnico':
      return 2;
    case 'readme_instalacion':
      return 4;
    case 'bitacora_qa':
      return 14; // Penalización +10 sobre un documento estándar
    case 'placeholder':
    case 'archivo_vacio':
      return 100; // Descalificado
    case 'qa_artifact':
      return 200; // Excluido
    default:
      return 6;
  }
}

/**
 * Realiza una lectura acotada de a lo sumo `maxBytes` (por defecto 4096 bytes) de un archivo para content sniffing (F8).
 */
export function sniffFileContent(filePath: string, maxBytes = 4096): string {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString('utf-8', 0, bytesRead);
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* empty */
      }
    }
  }
}

export interface ClasificacionDocumento {
  categoria: DocumentCategory;
  es_ingerible: boolean;
  categoriaScore: number;
  advertencia?: string;
}

/**
 * Evalúa si el texto de un archivo representa un placeholder, plantilla vacía o stub con menos de 30 caracteres sustantivos (F8).
 */
export function isPlaceholderContent(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return true;
  }

  // Eliminar comentarios HTML (unilínea y multilínea)
  const withoutComments = trimmed.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!withoutComments) {
    return true;
  }

  // Dividir en líneas no vacías
  const lines = withoutComments.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    return true;
  }

  // Si todas las líneas son encabezados (# ...), TODO o TBD
  const allLinesMatchPlaceholder = lines.every((line) =>
    /^#+\s*.*$/.test(line) ||
    /^(TODO|TBD)(\b|:|\s|$)/i.test(line)
  );

  if (allLinesMatchPlaceholder) {
    return true;
  }

  // Caracteres sustantivos: sin espacios ni signos de marcado
  const substantive = withoutComments.replace(/\s+/g, '').replace(/[#*\-_~>|`]/g, '');
  if (substantive.length < 30) {
    return true;
  }

  return false;
}

/**
 * Clasifica un documento en una de las 6 categorías canónicas con content sniffing acotado (F8).
 */
export function clasificarDocumento(
  fileName: string,
  posixRel: string,
  tamanoBytes: number,
  snippet = ''
): ClasificacionDocumento {
  const lowerName = fileName.toLowerCase();
  const lowerRel = posixRel.toLowerCase();

  // 6. Artefactos de QA o pruebas anteriores (excluidos)
  if (
    lowerRel.includes('.qa/') ||
    lowerRel.includes('coverage/') ||
    /^test-results/i.test(lowerName) ||
    /^report-.*\.json$/i.test(lowerName)
  ) {
    return {
      categoria: 'qa_artifact',
      es_ingerible: false,
      categoriaScore: 200,
      advertencia: 'Artefacto de QA o reporte de pruebas anteriores; no puede utilizarse como fuente de verdad.',
    };
  }

  // 5. Archivo vacío (0 bytes) (F7)
  if (tamanoBytes === 0) {
    return {
      categoria: 'placeholder',
      es_ingerible: false,
      categoriaScore: 100,
      advertencia: 'Archivo vacío (0 bytes); no puede utilizarse como fuente de verdad.',
    };
  }

  // 5. Placeholder / contenido stub (< 30 caracteres sustantivos o solo encabezados/TODO) (F8)
  if (isPlaceholderContent(snippet)) {
    return {
      categoria: 'placeholder',
      es_ingerible: false,
      categoriaScore: 100,
      advertencia: 'Contenido insuficiente o plantilla vacía (< 30 caracteres sustantivos); no puede utilizarse como fuente de verdad.',
    };
  }

  // 4. Bitácoras de QA / auditorías / post-mortem (penalizada: +10 penalty)
  const isQaFilename =
    /^(qa[-_]|auditoria[-_]|verificacion[-_]|bitacora[-_]|test-report[-_]|audit[-_]|postmortem[-_])/i.test(lowerName) ||
    /\b(qa|auditoria|verificacion|bitacora|test[-_]report|postmortem)\b/i.test(lowerName.replace(/\.[^/.]+$/, ''));

  const isQaContent = /(\bauditor[ií]a\b|\bverificaci[oó]n\b|fix\s+motor|post-mortem|test\s+report|qa\s+report|incidencias\s+encontradas|matriz\s+de\s+pruebas|evidencia\s+de\s+pruebas)/i.test(
    snippet
  );

  if (isQaFilename || isQaContent) {
    return {
      categoria: 'bitacora_qa',
      es_ingerible: true,
      categoriaScore: 14,
    };
  }

  // 3. README o runbook de instalación explícito por nombre de archivo
  const isInstallFilename = /(iniciar|setup|install|quickstart|runbook)/i.test(lowerName);
  if (isInstallFilename) {
    return {
      categoria: 'readme_instalacion',
      es_ingerible: true,
      categoriaScore: 4,
    };
  }

  // 1. Documentación funcional del producto (prioridad máxima: score 0)
  const functionalRegex = /(\bobjetivo\b|\bprop[oó]sito\b|\balcance\b|reglas\s+de\s+negocio|\bm[oó]dulos\b|casos\s+de\s+uso|\broles\b|\bflujos\b|backlog\s+maestro|especificaci[oó]n\s+funcional|\brequisitos\b(?!\s+previos)|\brequirements\b(?!\s+prerequisites)|historias?\s+de\s+usuario)/i;
  const isExactSpec = isExactSpecName(fileName);

  if (isExactSpec || functionalRegex.test(snippet) || /backlog/i.test(lowerName)) {
    return {
      categoria: 'documento_funcional',
      es_ingerible: true,
      categoriaScore: 0,
    };
  }

  // 2. Documentación técnica (prioridad secundaria: score 2)
  const technicalRegex = /(\barquitectura\b|\bddl\b|\bschema\b|base\s+de\s+datos|\bmigraciones\b|\bmicroservicio\b|api\s+spec|\bendpoints\b|\bpipeline\b|docker-compose|\btecnolog[ií]a\b)/i;
  if (technicalRegex.test(snippet) || /(arquitectura|architecture|schema|database|endpoints)/i.test(lowerName)) {
    return {
      categoria: 'documento_tecnico',
      es_ingerible: true,
      categoriaScore: 2,
    };
  }

  // 3. README de instalación (prioridad terciaria: score 4)
  const installRegex = /(\binstalaci[oó]n\b|requisitos\s+previos|\bquickstart\b|inicio\s+r[aá]pido|pnpm\s+install|npm\s+run|npm\s+install|yarn\s+install|\benv\.example\b|getting\s+started|\bsetup\b|\bdespliegue\b)/i;
  if (installRegex.test(snippet)) {
    return {
      categoria: 'readme_instalacion',
      es_ingerible: true,
      categoriaScore: 4,
    };
  }

  // Si contiene readme en su nombre, clasificar como readme_instalacion
  if (lowerName.includes('readme')) {
    return {
      categoria: 'readme_instalacion',
      es_ingerible: true,
      categoriaScore: 4,
    };
  }

  // Fallback para documentos sustantivos
  return {
    categoria: 'documento_funcional',
    es_ingerible: true,
    categoriaScore: 0,
  };
}

/** Contenido de un archivo de configuración, o nada si no existe, no se puede leer o es demasiado grande. */
function readConfigFile(path: string, budget: ProcessingBudget): string | undefined {
  budget.addItems(1, STAGE);
  let content: string;
  try {
    if (statSync(path).size > MAX_CONFIG_BYTES) return undefined;
    content = readFileSync(path, 'utf-8');
  } catch {
    return undefined;
  }
  budget.addCharacters(content.length, STAGE);
  return content;
}

/**
 * Detecta candidatos a documentos de especificación en el workspace del usuario (E1a / P4.3).
 *
 * Criterios canónicos:
 * - Candidatos: .md, .markdown y .txt en la raíz, en docs/** y READMEs de subproyectos.
 * - Profundidad <= 3.
 * - Excluyendo: node_modules, .git, .qa, dist, build, coverage, CHANGELOG, LICENSE, CONTRIBUTING, CODE_OF_CONDUCT.
 * - Ranking determinista: por nombre (prd, spec, requisit, alcance, funcional, readme, diff)
 *   y por ubicación (raíz > docs > subproyecto).
 * - Máximo 10, ordenados deterministamente.
 * - Sin contenido; rutas relativas POSIX; nombres sanitizados; realpath dentro del workspace.
 */
export function detectarDocumentosProyecto(
  workspaceRoot: string,
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): HallazgosProyecto {
  const resolvedRoot = resolve(workspaceRoot);
  if (!existsSync(resolvedRoot)) {
    return { documentos: [], subproyectos: [], servicios: [] };
  }

  let realWorkspaceRoot: string;
  try {
    realWorkspaceRoot = realpathSync(resolvedRoot);
  } catch {
    realWorkspaceRoot = resolvedRoot;
  }
  const normRealWorkspace = realWorkspaceRoot.replace(/\\/g, '/').toLowerCase();

  const candidatosRaw: Array<
    DocumentoCandidato & {
      nombreScore: number;
      ubicacionScore: number;
      categoriaScore: number;
    }
  > = [];

  function esArchivoExcluido(fileName: string): boolean {
    return EXCLUDED_FILE_PATTERNS.some((pattern) => pattern.test(fileName));
  }

  function explorar(dirActual: string, depth: number) {
    if (depth > MAX_DEPTH) {
      return;
    }

    let entries: string[];
    try {
      entries = readdirSync(dirActual);
    } catch {
      return;
    }

    // Ordenar alfabéticamente para determinismo
    entries.sort();

    for (const entry of entries) {
      budget.addItems(1, STAGE);
      const fullPath = join(dirActual, entry);
      let realPath: string;
      try {
        realPath = realpathSync(fullPath);
      } catch {
        continue;
      }

      // Descartar symlinks que escapan del workspace
      const normReal = realPath.replace(/\\/g, '/').toLowerCase();
      if (!normReal.startsWith(normRealWorkspace)) {
        continue;
      }

      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        if (!IGNORED_DIRS.has(entry) && !entry.startsWith('.')) {
          explorar(fullPath, depth + 1);
        }
      } else if (st.isFile()) {
        const ext = extname(entry).toLowerCase();
        const isYamlJsonApi =
          (entry.toLowerCase().startsWith('openapi.') || entry.toLowerCase().startsWith('swagger.')) &&
          (ext === '.yaml' || ext === '.yml' || ext === '.json');

        if (!INGESTIBLE_EXTENSIONS.has(ext) && !isYamlJsonApi) {
          continue;
        }

        if (esArchivoExcluido(entry)) {
          continue;
        }

        const relPath = relative(resolvedRoot, fullPath);
        const posixRel = relPath.replace(/\\/g, '/');
        const ubicacion = getUbicacionScore(posixRel);

        // Validar alcance: raíz, docs/** o README de subproyecto
        const isRoot = ubicacion === 0;
        const isDocs = ubicacion === 1;
        const isSubReadme = ubicacion === 2 && /^readme(\..+)?$/i.test(entry);

        if (!isRoot && !isDocs && !isSubReadme) {
          continue;
        }

        // Descartar artefactos de QA o pruebas anteriores
        if (
          posixRel.includes('.qa/') ||
          posixRel.includes('coverage/') ||
          /^test-results/i.test(entry) ||
          /^report-.*\.json$/i.test(entry)
        ) {
          continue;
        }

        const cleanNombre = sanitizeDomString(entry, 200);

        // Feature F7: 0-Byte Sanity Check
        if (st.size === 0) {
          candidatosRaw.push({
            path: posixRel,
            nombre: cleanNombre,
            es_ingerible: false,
            tamano_bytes: 0,
            nombreScore: 99,
            ubicacionScore: ubicacion,
            categoriaScore: 100,
            categoria: 'placeholder',
            advertencia: 'Archivo vacío (0 bytes); no puede utilizarse como fuente de verdad.',
          });
          continue;
        }

        // Feature F8: Bounded Content Sniffing (first 4096 bytes)
        const snippet = sniffFileContent(fullPath, 4096);
        const clasificacion = clasificarDocumento(cleanNombre, posixRel, st.size, snippet);

        if (clasificacion.categoria === 'qa_artifact') {
          continue;
        }

        const esExcedidoTamano = st.size > MAX_FILE_SIZE_BYTES;
        const esIngerible =
          INGESTIBLE_EXTENSIONS.has(ext) &&
          !esExcedidoTamano &&
          clasificacion.es_ingerible;

        let advertencia = clasificacion.advertencia;
        if (!advertencia && esExcedidoTamano) {
          advertencia = 'El archivo excede el tamaño máximo permitido (512 KB); no puede ingerirse como fuente de verdad.';
        }

        const nombreScore = clasificacion.categoria === 'placeholder' ? 99 : getNombreScore(cleanNombre);

        candidatosRaw.push({
          path: posixRel,
          nombre: cleanNombre,
          es_ingerible: esIngerible,
          tamano_bytes: st.size,
          nombreScore,
          ubicacionScore: ubicacion,
          categoriaScore: clasificacion.categoriaScore,
          categoria: clasificacion.categoria,
          advertencia,
        });
      }
    }
  }

  explorar(resolvedRoot, 0);

  // Ordenamiento determinista (F8):
  // 1. es_ingerible (true antes que false)
  // 2. finalScore = categoriaScore + nombreScore + ubicacionScore (menor a mayor)
  // 3. nombreScore (menor a mayor)
  // 4. ubicacionScore (raíz=0 > docs=1 > subproyecto=2)
  // 5. ruta POSIX alfabética
  candidatosRaw.sort((a, b) => {
    if (a.es_ingerible !== b.es_ingerible) {
      return a.es_ingerible ? -1 : 1;
    }
    const finalScoreA = a.categoriaScore + a.nombreScore + a.ubicacionScore;
    const finalScoreB = b.categoriaScore + b.nombreScore + b.ubicacionScore;
    if (finalScoreA !== finalScoreB) return finalScoreA - finalScoreB;
    if (a.nombreScore !== b.nombreScore) return a.nombreScore - b.nombreScore;
    if (a.ubicacionScore !== b.ubicacionScore) return a.ubicacionScore - b.ubicacionScore;
    return a.path.localeCompare(b.path);
  });

  const finalDocumentos: DocumentoCandidato[] = candidatosRaw.slice(0, MAX_CANDIDATES).map((c, idx) => ({
    path: c.path,
    nombre: c.nombre,
    es_ingerible: c.es_ingerible,
    tamano_bytes: c.tamano_bytes,
    ranking: idx,
    categoria: c.categoria,
    advertencia: c.advertencia,
    factores: {
      ...getFactoresPuntaje(c.nombre, c.path, c.categoria, c.categoriaScore),
      categoria: c.categoria,
      categoriaScore: c.categoriaScore,
    },
  }));

  // Detectar package.json raíz si existe
  let packageJsonInfo: PackageJsonInfo | undefined;
  const rawPkg = readConfigFile(join(resolvedRoot, 'package.json'), budget);
  if (rawPkg !== undefined) {
    try {
      const parsed = JSON.parse(rawPkg) as Record<string, unknown>;
      const name = typeof parsed.name === 'string' ? sanitizeDomString(parsed.name, 80) : undefined;
      const description = typeof parsed.description === 'string' ? sanitizeDomString(parsed.description, 200) : undefined;

      if (name || description) {
        packageJsonInfo = { name, description };
      }
    } catch {
      // Ignorar errores de lectura o parsing de package.json
    }
  }

  // Detectar subproyectos y servicios con evidencia
  const subproyectos = detectarSubproyectos(resolvedRoot, { budget });
  const servicios = detectarServiciosConEvidencia(resolvedRoot, subproyectos, { budget });

  return {
    documentos: finalDocumentos,
    package_json: packageJsonInfo,
    subproyectos,
    servicios,
  };
}

/**
 * Detecta subproyectos en carpetas con package.json identificando nombre y framework (E1d / P4.3).
 */
export function detectarSubproyectos(
  workspaceRoot: string,
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): ScanSubproyecto[] {
  const resolvedRoot = resolve(workspaceRoot);
  const subproyectos: ScanSubproyecto[] = [];

  let realWorkspaceRoot: string;
  try {
    realWorkspaceRoot = realpathSync(resolvedRoot);
  } catch {
    realWorkspaceRoot = resolvedRoot;
  }
  const normRealWorkspace = realWorkspaceRoot.replace(/\\/g, '/').toLowerCase();

  function buscar(dirActual: string, depth: number) {
    if (depth > MAX_DEPTH) return;

    let entries: string[];
    try {
      entries = readdirSync(dirActual);
    } catch {
      return;
    }

    entries.sort();

    for (const entry of entries) {
      budget.addItems(1, STAGE);
      if (IGNORED_DIRS.has(entry) || entry.startsWith('.')) continue;

      const fullPath = join(dirActual, entry);
      let realPath: string;
      try {
        realPath = realpathSync(fullPath);
      } catch {
        continue;
      }
      if (!realPath.replace(/\\/g, '/').toLowerCase().startsWith(normRealWorkspace)) continue;

      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        const pkgFile = join(fullPath, 'package.json');
        if (existsSync(pkgFile)) {
          const relDir = relative(resolvedRoot, fullPath).replace(/\\/g, '/');
          let pkgName = entry;
          let framework = 'node';
          const rawPkg = readConfigFile(pkgFile, budget);

          try {
            const parsed = JSON.parse(rawPkg ?? '') as Record<string, unknown>;
            if (typeof parsed.name === 'string' && parsed.name.trim()) {
              pkgName = sanitizeDomString(parsed.name.trim(), 80);
            }
            const deps = {
              ...((parsed.dependencies as Record<string, string>) || {}),
              ...((parsed.devDependencies as Record<string, string>) || {}),
            };

            if ('vite' in deps) framework = 'vite';
            else if ('next' in deps) framework = 'next';
            else if ('@nestjs/core' in deps) framework = 'nestjs';
            else if ('express' in deps) framework = 'express';
            else if ('fastify' in deps) framework = 'fastify';
            else if ('react' in deps || 'react-dom' in deps) framework = 'react';
            else if ('vue' in deps) framework = 'vue';
            else if ('@angular/core' in deps) framework = 'angular';
            else if ('svelte' in deps) framework = 'svelte';
            else if ('astro' in deps) framework = 'astro';
          } catch {
            // Ignorar errores
          }

          subproyectos.push({
            path: relDir,
            name: pkgName,
            framework,
          });
        }

        buscar(fullPath, depth + 1);
      }
    }
  }

  buscar(resolvedRoot, 1);
  return subproyectos;
}

/**
 * Detecta URLs y servicios con evidencia concreta en el workspace (E1c / P4.3).
 * Inspecciona: package.json (scripts dev), vite.config (port), .env.example, docker-compose.
 * Sin evidencia, NO devuelve puerto ni servicio por defecto.
 */
export function detectarServiciosConEvidencia(
  workspaceRoot: string,
  subproyectos: ScanSubproyecto[] = [],
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): ScanServicio[] {
  const resolvedRoot = resolve(workspaceRoot);
  const servicios: ScanServicio[] = [];
  const visitedUrls = new Set<string>();

  function registrar(url: string, label: string, evidencia: string) {
    if (!visitedUrls.has(url)) {
      visitedUrls.add(url);
      servicios.push({ url, label, evidencia });
    }
  }

  // 1. vite.config en raíz o en subproyectos
  const viteCandidates = [
    'vite.config.ts',
    'vite.config.js',
    'vite.config.mjs',
    ...subproyectos.flatMap((s) => [
      `${s.path}/vite.config.ts`,
      `${s.path}/vite.config.js`,
      `${s.path}/vite.config.mjs`,
    ]),
  ];

  for (const vc of viteCandidates) {
    const content = readConfigFile(join(resolvedRoot, vc), budget);
    if (content !== undefined) {
      try {
        const portMatch = content.match(/port:\s*(\d+)/);
        const port = portMatch ? portMatch[1] : '5173';
        const label = vc.includes('/') ? `Frontend Vite (${vc.split('/')[0]})` : 'Frontend Vite';
        const evidencia = portMatch ? `${vc} (server.port)` : `${vc} (puerto por defecto Vite)`;
        registrar(`http://localhost:${port}`, label, evidencia);
      } catch {
        // Ignorar
      }
    }
  }

  // 2. package.json scripts (raíz y subproyectos)
  const pkgPaths = ['package.json', ...subproyectos.map((s) => `${s.path}/package.json`)];
  for (const pp of pkgPaths) {
    const rawPkg = readConfigFile(join(resolvedRoot, pp), budget);
    if (rawPkg !== undefined) {
      try {
        const parsed = JSON.parse(rawPkg) as Record<string, unknown>;
        const scripts = (parsed.scripts as Record<string, string>) || {};
        const devScript = scripts.dev || scripts.start;
        if (devScript) {
          const portMatch = devScript.match(/(?:--port|-p|\bPORT=)\s*(\d+)/i);
          if (portMatch) {
            const port = portMatch[1];
            const pkgName = typeof parsed.name === 'string' ? parsed.name : pp;
            registrar(`http://localhost:${port}`, `Servicio ${pkgName}`, `${pp} (scripts: ${devScript})`);
          } else if (/\bnext\s+dev\b/i.test(devScript)) {
            registrar('http://localhost:3000', 'Next.js Frontend', `${pp} (scripts.dev: next dev)`);
          } else if (/\bvite\b/i.test(devScript) && !servicios.some((s) => s.url.includes('5173'))) {
            registrar('http://localhost:5173', 'Frontend Vite', `${pp} (scripts.dev: vite)`);
          }
        }
      } catch {
        // Ignorar
      }
    }
  }

  // 3. .env.example (NUNCA lee .env, .env.local ni .env.*.local)
  const envCandidates = ['.env.example', ...subproyectos.map((s) => `${s.path}/.env.example`)];
  for (const ec of envCandidates) {
    const content = readConfigFile(join(resolvedRoot, ec), budget);
    if (content !== undefined) {
      try {
        const portMatch = content.match(/^(?:PORT|VITE_PORT|APP_PORT)=(\d+)/m);
        if (portMatch) {
          const key = portMatch[0].split('=')[0];
          const port = portMatch[1];
          registrar(`http://localhost:${port}`, 'Servicio configurado en ENV', `${ec} (${key})`);
        }
        const urlMatch = content.match(/^(?:APP_URL|BASE_URL|API_URL)=(https?:\/\/[^\s]+)/m);
        if (urlMatch) {
          const key = urlMatch[0].split('=')[0];
          let cleanUrl = urlMatch[1].trim();
          try {
            const parsedUrl = new URL(cleanUrl);
            parsedUrl.username = '';
            parsedUrl.password = '';
            cleanUrl = parsedUrl.toString().replace(/\/$/, '');
          } catch {
            // Ignorar error de parsing
          }
          registrar(cleanUrl, 'URL configurada en ENV', `${ec} (${key})`);
        }
      } catch {
        // Ignorar
      }
    }
  }

  // 4. docker-compose*.yml y compose.y*ml
  const composeCandidates: string[] = [];
  const searchDirs = ['', ...subproyectos.map((s) => s.path)];
  for (const d of searchDirs) {
    budget.checkTime(STAGE);
    const dirAbs = d ? join(resolvedRoot, d) : resolvedRoot;
    if (existsSync(dirAbs)) {
      try {
        const files = readdirSync(dirAbs);
        for (const f of files) {
          if (/^(?:docker-compose.*\.ya?ml|compose\.ya?ml)$/i.test(f)) {
            composeCandidates.push(d ? `${d}/${f}` : f);
          }
        }
      } catch {
        // Ignorar
      }
    }
  }

  for (const cc of composeCandidates) {
    const content = readConfigFile(join(resolvedRoot, cc), budget);
    if (content !== undefined) {
      try {
        const portMatch = content.match(/-\s*["']?(\d+):(\d+)["']?/);
        if (portMatch) {
          const hostPort = portMatch[1];
          registrar(`http://localhost:${hostPort}`, 'Servicio Docker Compose', `${cc} (ports: ${hostPort}:${portMatch[2]})`);
        }
      } catch {
        // Ignorar
      }
    }
  }

  return servicios;
}

/**
 * Resuelve un nombre libre del usuario contra los candidatos detectados y, si no,
 * contra el filesystem dentro del workspace (E1b / P4.3).
 *
 * Características:
 * - Soporta nombres exactos ("PRD_diff.md"), libres ("el prd", "PRD diff") y sin extensión ("PRD_diff").
 * - Devuelve DocumentoCandidato o null si no existe.
 * - Desecha symlinks o referencias fuera del workspace (realpath).
 * - NUNCA lanza excepciones.
 */
export function resolverDocumento(
  workspaceRoot: string,
  texto: string,
  options: ProcessingOptions = {}
): DocumentoCandidato | null {
  try {
    if (!texto || typeof texto !== 'string' || !texto.trim()) {
      return null;
    }

    const resolvedRoot = resolve(workspaceRoot);
    if (!existsSync(resolvedRoot)) {
      return null;
    }

    let realWorkspaceRoot: string;
    try {
      realWorkspaceRoot = realpathSync(resolvedRoot);
    } catch {
      realWorkspaceRoot = resolvedRoot;
    }
    const normRealWorkspace = realWorkspaceRoot.replace(/\\/g, '/').toLowerCase();

    // Limpieza del texto de entrada
    const rawClean = texto.trim().replace(/^["'`]|["'`]$/g, '').trim();
    // Eliminar artículos y conectores comunes en español recursivamente
    let cleanNoArticle = rawClean;
    const stripWords = ['el', 'la', 'mi', 'un', 'una', 'archivo', 'documento'];
    let changed = true;
    while (changed) {
      changed = false;
      for (const w of stripWords) {
        const regex = new RegExp(`^${w}\\s+`, 'i');
        if (regex.test(cleanNoArticle)) {
          cleanNoArticle = cleanNoArticle.replace(regex, '').trim();
          changed = true;
        }
      }
    }

    // 1. Buscar en los candidatos detectados por ranking
    const hallazgos = detectarDocumentosProyecto(resolvedRoot, options);
    const candidatos = hallazgos.documentos;

    const trials = [rawClean.toLowerCase(), cleanNoArticle.toLowerCase()];

    for (const t of trials) {
      if (!t) continue;

      // Coincidencia exacta de ruta relativa
      const matchPath = candidatos.find((c) => c.path.toLowerCase() === t);
      if (matchPath) return matchPath;

      // Coincidencia exacta de nombre de archivo
      const matchNombre = candidatos.find((c) => c.nombre.toLowerCase() === t);
      if (matchNombre) return matchNombre;

      // Coincidencia de nombre sin extensión
      const matchSinExt = candidatos.find(
        (c) => c.nombre.replace(/\.[^.]+$/, '').toLowerCase() === t
      );
      if (matchSinExt) return matchSinExt;
    }

    // Coincidencia difusa de palabras clave de alto rango ("prd", "spec", etc.)
    if (/^prd([_\s-]|$)/i.test(cleanNoArticle) || cleanNoArticle.toLowerCase() === 'prd') {
      const topPrd = candidatos.find((c) => c.nombre.toLowerCase().includes('prd'));
      if (topPrd) return topPrd;
    }

    // 2. Si no está en candidatos, buscar directamente en el filesystem dentro del workspace
    const pathTrials = [
      rawClean,
      cleanNoArticle,
      `${cleanNoArticle}.md`,
      `${cleanNoArticle}.markdown`,
      `${cleanNoArticle}.txt`,
      `${rawClean}.md`,
      `${rawClean}.markdown`,
      `${rawClean}.txt`,
    ];

    for (const pt of pathTrials) {
      const fullPath = resolve(resolvedRoot, pt);
      if (!existsSync(fullPath)) continue;

      let realDocPath: string;
      try {
        realDocPath = realpathSync(fullPath);
      } catch {
        continue;
      }

      // Validar que no escape del workspace
      const normDoc = realDocPath.replace(/\\/g, '/').toLowerCase();
      if (!normDoc.startsWith(normRealWorkspace)) {
        return null;
      }

      let st;
      try {
        st = statSync(realDocPath);
      } catch {
        continue;
      }

      if (st.isFile()) {
        const ext = extname(realDocPath).toLowerCase();
        const cleanNombre = sanitizeDomString(basename(realDocPath), 200);
        const posixRel = relative(realWorkspaceRoot, realDocPath).replace(/\\/g, '/');

        if (st.size === 0) {
          return {
            path: posixRel,
            nombre: cleanNombre,
            es_ingerible: false,
            tamano_bytes: 0,
            categoria: 'placeholder',
            advertencia: 'Archivo vacío (0 bytes); no puede utilizarse como fuente de verdad.',
          };
        }

        const snippet = sniffFileContent(realDocPath, 4096);
        const clasificacion = clasificarDocumento(cleanNombre, posixRel, st.size, snippet);

        const esExcedidoTamano = st.size > MAX_FILE_SIZE_BYTES;
        const esIngerible =
          INGESTIBLE_EXTENSIONS.has(ext) &&
          !esExcedidoTamano &&
          clasificacion.es_ingerible;

        let advertencia = clasificacion.advertencia;
        if (!advertencia && esExcedidoTamano) {
          advertencia = 'El archivo excede el tamaño máximo permitido (512 KB); no puede ingerirse como fuente de verdad.';
        }

        return {
          path: posixRel,
          nombre: cleanNombre,
          es_ingerible: esIngerible,
          tamano_bytes: st.size,
          categoria: clasificacion.categoria,
          advertencia,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Genera el payload canónico para .qa/project/scan.json (E1e / P4.3).
 */
export function generarScan(workspaceRoot: string, options: ProcessingOptions = {}): ProjectScan {
  const resolvedRoot = resolve(workspaceRoot);
  const hallazgos = detectarDocumentosProyecto(resolvedRoot, options);

  const docsScan: ScanDocumento[] = hallazgos.documentos.map((d, idx) => ({
    path: d.path,
    nombre: d.nombre,
    es_ingerible: d.es_ingerible,
    tamano_bytes: d.tamano_bytes,
    ranking: idx,
  }));

  const scan: ProjectScan = {
    _version: '1',
    scanned_at: new Date().toISOString(),
    workspace_root: resolvedRoot.replace(/\\/g, '/'),
    documentos: docsScan,
    subproyectos: hallazgos.subproyectos || [],
    servicios: hallazgos.servicios || [],
    package_json: hallazgos.package_json,
  };

  return scan;
}

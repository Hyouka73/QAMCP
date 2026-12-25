import { ProcessingLimitError } from '@qap/engine';
import { detectarDocumentosProyecto, detectarServiciosConEvidencia, generarScan } from '@qap/knowledge';

/**
 * Answer for a tool that exceeded the limits of what QAP does with the project data after reading it. The message of the
 * error is a fixed text of QAP and never quotes the project. Some tools save data in several steps before that work.
 */
export const processingLimitFailure = (error: ProcessingLimitError) => ({
  status: 'error' as const,
  code: 'processing_limit_exceeded' as const,
  message: `${error.message} Lo que la herramienta hubiera guardado antes está completo; consulta qap_status antes de repetirla.`,
});

/** The result of `run`, or `fallback` and a warning if it exceeds the limits. For work the tool can do without. */
export function unlessLimited<T>(run: () => T, fallback: T, warnings: string[], skipped: string): T {
  try { return run(); } catch (error) {
    if (!(error instanceof ProcessingLimitError)) throw error;
    warnings.push(`${skipped} ${error.message}`);
    return fallback;
  }
}

const NOT_SEARCHED = 'No se han buscado todos los documentos y servicios del proyecto.';

/** What QAP finds by itself in the project is a suggestion: a project too large to examine must not stop the tool. */
export const findServices = (rootDir: string, warnings: string[]): ReturnType<typeof detectarServiciosConEvidencia> =>
  unlessLimited(() => detectarServiciosConEvidencia(rootDir), [], warnings, NOT_SEARCHED);

export const findDocuments = (rootDir: string, warnings: string[]): ReturnType<typeof detectarDocumentosProyecto> =>
  unlessLimited(() => detectarDocumentosProyecto(rootDir), { documentos: [], subproyectos: [], servicios: [] }, warnings, NOT_SEARCHED);

export const scanProject = (rootDir: string, warnings: string[]): ReturnType<typeof generarScan> =>
  unlessLimited(() => generarScan(rootDir), {
    _version: '1', scanned_at: new Date().toISOString(), workspace_root: rootDir.replaceAll('\\', '/'),
    documentos: [], subproyectos: [], servicios: [],
  }, warnings, NOT_SEARCHED);

/**
 * Entrada del PROCESO HIJO que evalúa un documento hostil. No la importa nadie: la lanza
 * `document-isolation.ts`. No es un servidor MCP, no abre red, no lee archivos de datos ni credenciales:
 * recibe los bytes por stdin y devuelve la evidencia por stdout.
 *
 * El hilo principal solo vigila; la evaluación va en un hilo de trabajo. Así, aunque una llamada nativa no se
 * pueda interrumpir, el proceso detecta que el padre ha desaparecido (stdin cerrado) o que venció su plazo y
 * se mata entero.
 *
 * Protocolo (enteros de 32 bits, big-endian), una sola petición por proceso:
 *   stdin:  plazoMs, longitud de la petición, longitud del documento | petición JSON | documento.
 *           stdin sigue abierto mientras el padre espera; cerrarlo es la orden de morir.
 *   stdout: longitud de la evidencia, longitud de los veredictos | evidencia canónica | veredictos JSON.
 *
 * Sin importaciones relativas: en desarrollo Node lo ejecuta directamente desde el `.ts`.
 */
import process from 'node:process';
import { finished } from 'node:stream';
import { parentPort, Worker, type MessagePort } from 'node:worker_threads';

import type { DocumentValidationRequest } from '@qap/document-validator';

/** El padre los interpreta en `document-isolation.ts`. */
const EXIT_EVALUATOR_UNAVAILABLE = 70;
const EXIT_OUT_OF_MEMORY = 71;

const HEADER_BYTES = 12;

interface EvaluationJob {
  readonly request: string;
  readonly document: Uint8Array;
}

type EvaluationReply = { readonly evidence: Uint8Array; readonly verdicts: Uint8Array } | 'unavailable';

if (parentPort === null) supervise();
else await evaluate(parentPort);

/** Muerte sin limpieza: `process.exit` esperaría al hilo de trabajo, que puede estar en una llamada nativa. */
function die(): void {
  process.kill(process.pid, 'SIGKILL');
}

function supervise(): void {
  const worker = new Worker(new URL(import.meta.url));
  worker.on('error', (error: unknown) => {
    process.exit((error as NodeJS.ErrnoException).code === 'ERR_WORKER_OUT_OF_MEMORY' ? EXIT_OUT_OF_MEMORY : 1);
  });
  worker.on('message', (reply: EvaluationReply) => {
    if (reply === 'unavailable') process.exit(EXIT_EVALUATOR_UNAVAILABLE);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(reply.evidence.byteLength, 0);
    header.writeUInt32BE(reply.verdicts.byteLength, 4);
    process.stdout.write(header);
    process.stdout.write(reply.evidence);
    // Salir antes de vaciar stdout truncaría la respuesta. Sin prueba: en Windows escribir en una tubería es síncrono.
    process.stdout.write(reply.verdicts, () => process.exit(0));
  });

  let header = Buffer.alloc(0);
  let body: Buffer | null = null;
  let requestBytes = 0;
  let received = 0;
  process.stdin.on('data', (chunk: Buffer) => {
    let rest = chunk;
    if (body === null) {
      header = Buffer.concat([header, chunk]);
      if (header.length < HEADER_BYTES) return;
      // Respaldo del plazo del padre, por si su bucle de eventos está detenido.
      setTimeout(die, header.readUInt32BE(0));
      requestBytes = header.readUInt32BE(4);
      body = Buffer.allocUnsafeSlow(requestBytes + header.readUInt32BE(8));
      rest = header.subarray(HEADER_BYTES);
    }
    if (received + rest.length > body.length) die();
    rest.copy(body, received);
    received += rest.length;
    if (received < body.length) return;
    const request = body.toString('utf8', 0, requestBytes);
    const job: EvaluationJob = { request, document: body.subarray(requestBytes) };
    worker.postMessage(job, [body.buffer]);
  });
  finished(process.stdin, die); // cerrado por el padre, por su muerte o por un error
}

async function evaluate(port: MessagePort): Promise<void> {
  const received = new Promise<EvaluationJob>((resolve) => port.once('message', resolve));
  const library = await import('@qap/document-validator').catch(() => null);
  if (library === null) {
    port.postMessage('unavailable' satisfies EvaluationReply);
    return;
  }
  const { request, document } = await received;
  const evidence = library.validateDocument(document, JSON.parse(request) as DocumentValidationRequest);
  const encoder = new TextEncoder();
  const reply: EvaluationReply = {
    evidence: encoder.encode(library.serializeEvidence(evidence)),
    verdicts: encoder.encode(JSON.stringify([evidence, ...evidence.assertions].map((source) => library.toQapVerdicts(source)))),
  };
  port.postMessage(reply);
}

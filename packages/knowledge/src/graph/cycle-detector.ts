import { ProcessingBudget, type ProcessingOptions } from '@qap/engine';

import type { CapabilityDefinition } from '../types.js';

const STAGE = 'grafo de dependencias';

export const NodeColor = {
  WHITE: 0, // No visitado
  GRAY: 1,  // En pila de recursión (rama activa)
  BLACK: 2, // Completado
} as const;

export type NodeColor = (typeof NodeColor)[keyof typeof NodeColor];

export interface MissingReference {
  fromCapabilityId: string;
  targetCapabilityId: string;
  moduleId: string;
}

export interface DependencyGraphResult {
  adjacencyList: Map<string, string[]>;
  knownCapabilityIds: Set<string>;
  missingReferences: MissingReference[];
}

export interface CycleValidationResult {
  valid: boolean;
  cycles: string[][];
  formattedCycles: string[];
  missingReferences: MissingReference[];
  errors: string[];
}

/**
 * Construye la lista de adyacencia de dependencias entre capacidades
 * e identifica referencias rotas hacia capacidades inexistentes.
 */
export function buildDependencyGraph(
  capabilities: CapabilityDefinition[],
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): DependencyGraphResult {
  const knownCapabilityIds = new Set<string>();
  const adjacencyList = new Map<string, string[]>();
  const missingReferences: MissingReference[] = [];

  for (const cap of capabilities) {
    knownCapabilityIds.add(cap.id);
    if (!adjacencyList.has(cap.id)) {
      adjacencyList.set(cap.id, []);
    }
  }

  for (const cap of capabilities) {
    budget.addItems(1, STAGE);
    const dependencies = new Set<string>();

    if (cap.prerequisiteGroups) {
      for (const group of cap.prerequisiteGroups) {
        if (group.requirements) {
          for (const req of group.requirements) {
            budget.addItems(1, STAGE);
            if (!knownCapabilityIds.has(req.capabilityId)) {
              missingReferences.push({
                fromCapabilityId: cap.id,
                targetCapabilityId: req.capabilityId,
                moduleId: cap.moduleId,
              });
            } else {
              dependencies.add(req.capabilityId);
            }
          }
        }
      }
    }

    adjacencyList.set(cap.id, Array.from(dependencies));
  }

  return {
    adjacencyList,
    knownCapabilityIds,
    missingReferences,
  };
}

/**
 * Ejecuta el algoritmo de detección de ciclos por DFS de 3 colores.
 * Reporta la ruta visual exacta de cada ciclo detectado (ej. `A → B → C → A`).
 * Es iterativo: la profundidad de una cadena no depende de la pila de llamadas.
 */
export function detectCycles(
  adjacencyList: Map<string, string[]>,
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): { cycles: string[][]; formattedCycles: string[] } {
  const colors = new Map<string, NodeColor>();
  for (const id of adjacencyList.keys()) {
    colors.set(id, NodeColor.WHITE);
  }

  const cycles: string[][] = [];
  const formattedCycles: string[] = [];
  const currentPath: string[] = [];
  const positionInPath = new Map<string, number>();
  const visitedCycleSignatures = new Set<string>();

  /** Vecinos que faltan por recorrer de cada nodo de la rama activa; en paralelo con `currentPath`. */
  const pending: Array<Iterator<string>> = [];
  const enter = (node: string): void => {
    budget.addItems(1, STAGE);
    colors.set(node, NodeColor.GRAY);
    positionInPath.set(node, currentPath.length);
    currentPath.push(node);
    pending.push((adjacencyList.get(node) || [])[Symbol.iterator]());
  };
  const leave = (node: string): void => {
    colors.set(node, NodeColor.BLACK);
    positionInPath.delete(node);
    currentPath.pop();
    pending.pop();
  };

  for (const root of adjacencyList.keys()) {
    if (colors.get(root) !== NodeColor.WHITE) continue;
    enter(root);

    for (let neighbors = pending.at(-1); neighbors; neighbors = pending.at(-1)) {
      const next = neighbors.next();
      if (next.done) {
        leave(currentPath[currentPath.length - 1]);
        continue;
      }

      budget.addItems(1, STAGE);
      const neighbor = next.value;
      const cycleStartIndex = positionInPath.get(neighbor);
      if (cycleStartIndex !== undefined) {
        // Ciclo detectado: neighbor ya está en la rama activa. La suma de las longitudes de los ciclos puede ser cuadrática.
        budget.addItems(currentPath.length - cycleStartIndex, STAGE);
        const cyclePath = currentPath.slice(cycleStartIndex).concat(neighbor);
        const signature = cyclePath.join('->');
        budget.addCharacters(2 * signature.length, STAGE);

        if (!visitedCycleSignatures.has(signature)) {
          visitedCycleSignatures.add(signature);
          cycles.push(cyclePath);
          formattedCycles.push(cyclePath.join(' → '));
        }
      } else if ((colors.get(neighbor) ?? NodeColor.WHITE) === NodeColor.WHITE) {
        enter(neighbor);
      }
    }
  }

  return { cycles, formattedCycles };
}

/**
 * Valida de forma integral el grafo de dependencias de capacidades:
 * - Detecta referencias a capacidades inexistentes.
 * - Detecta ciclos directos e indirectos en build-time con DFS 3-color.
 *
 * @returns Resultado estructurado con booleano valid y listado de errores descriptivos.
 */
export function validateDependencyGraph(
  capabilities: CapabilityDefinition[],
  { budget = new ProcessingBudget() }: ProcessingOptions = {}
): CycleValidationResult {
  const { adjacencyList, missingReferences } = buildDependencyGraph(capabilities, { budget });
  const { cycles, formattedCycles } = detectCycles(adjacencyList, { budget });

  const errors: string[] = [];

  for (const missing of missingReferences) {
    errors.push(
      `Referencia rota en capacidad '${missing.fromCapabilityId}' (módulo '${missing.moduleId}'): la capacidad prerrequisito '${missing.targetCapabilityId}' no existe en las definiciones.`
    );
  }

  for (const formattedCycle of formattedCycles) {
    errors.push(`Ciclo de dependencias detectado: ${formattedCycle}`);
  }

  return {
    valid: errors.length === 0,
    cycles,
    formattedCycles,
    missingReferences,
    errors,
  };
}

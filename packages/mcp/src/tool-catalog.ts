import type { Tool } from '@modelcontextprotocol/sdk/types.js';

import { QAP_CORE_DIRECTIVES } from './guidance.js';

const UX_DIRECTIVE = 'DIRECTIVA DE UX ESTRICTA: Guía al usuario paso a paso interactivo. Si tu entorno dispone de herramienta para hacer preguntas interactivas con opciones (como ask_question), ÚSALA OBLIGATORIAMENTE para cada decisión. Si no, formula la pregunta directa con sus opciones. PROHIBIDO mostrar listas de pasos futuros (1, 2, 3...), tutoriales o pedir comandos de terminal.';

const TARGET_PATH_PROP = {
  type: 'string',
  description: 'Ruta absoluta del workspace del proyecto objetivo. Requerida cuando el host no anuncia una única raíz o al iniciar/cambiar de proyecto explícitamente.',
};

export const TOOLS: Tool[] = [
  {
    name: 'qap_status',
    description: `PUNTO DE ENTRADA OBLIGATORIO: Invoca esta herramienta INMEDIATAMENTE cuando el usuario quiera probar su app, testear un proyecto o empezar con QAP. Analiza el repo y el preflight del navegador (Playwright), y devuelve exactamente la pregunta y opciones que debes presentar con ask_question. Si falta navegador, ejecuta la instalación como paso de trabajo autónomo. QAP observa la app con su propio navegador mediante qap_discover; no uses navegadores ni herramientas de otros servidores MCP ni del IDE para explorarla (no se persistiría conocimiento en .qa).\n\n${QAP_CORE_DIRECTIVES}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
      },
    },
  },
  {
    name: 'qap_init',
    description: `Inicializa la arquitectura canónica .qa/ y configuraciones base en el proyecto actual, verificando el preflight del navegador y escaneando rutas en repo-map.json. Si falta navegador, díselo a la persona e instálalo con el comando de preflight.comando_instalacion. QAP observa la app con su propio navegador mediante qap_discover; no uses navegadores ni herramientas de otros servidores MCP ni del IDE para explorarla (no se persistiría conocimiento en .qa). ${UX_DIRECTIVE}\n\n${QAP_CORE_DIRECTIVES}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        projectName: {
          type: 'string',
          description: 'Nombre del proyecto (por defecto: nombre de la carpeta actual)',
        },
        environments: {
          type: 'array',
          items: { type: 'string' },
          description: 'Lista de entornos soportados (por defecto: ["local"])',
        },
        baseUrl: {
          type: 'string',
          description: 'URL base del entorno local (si no se proporciona ni se detecta en el proyecto, queda sin definir)',
        },
      },
    },
  },
  {
    name: 'qap_project',
    description: `Gestiona identidad y ciclo de vida explícito multiproyecto por ID o targetPath: crear, listar raíces autorizadas, seleccionar/cambiar de proyecto activamente sin reiniciar el MCP, reanudar campaña, importar .qa versionado, consultar/revocar permisos y ejecutar borrado seguro en dos pasos con vista previa y recuperación. Nunca concede permisos por argumentos MCP ni ejecuta resets generales destructivos. Consulta el contexto y los selectores de un módulo, y actualiza o restaura módulos con vista previa y token de confirmación. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        action: {
          type: 'string',
          enum: [
            'create',
            'list',
            'select',
            'resume',
            'delete_preview',
            'delete_confirm',
            'recover',
            'import_qa',
            'verify_import',
            'permissions',
            'revoke_permission',
            'candidates',
            'review_candidate',
            'promote_candidates',
            'discrepancies',
            'resolve_discrepancy',
            'discovery_dossier',
            'continuity',
            'module_context',
            'search_selectors',
            'module_update_preview',
            'module_update_apply',
            'module_backups',
            'module_rollback',
          ],
          description: 'Operación explícita sobre el servicio duradero de proyectos y autoridad',
        },
        section: { type: 'string', enum: ['history', 'module', 'observation', 'inference', 'requirement'],
          description: 'Con action=continuity consulta una página. Omite section para recuperar intención, caso, ejecución y próximo trabajo.' },
        cursor: { type: 'string', maxLength: 2048 },
        limit: { type: 'integer', minimum: 1, maximum: 10 },
        proposal: { type: 'string', enum: ['review_scope', 'review_evidence'], description: 'Propuesta sin autoridad. Requiere expected_revision.' },
        expected_revision: { type: 'integer', minimum: 1 },
        project_id: { type: 'string', description: 'Identificador estable del proyecto' },
        name: { type: 'string', description: 'Nombre legible del proyecto (para action="create")' },
        canonical_root: { type: 'string', description: 'Ruta raíz física autorizada del proyecto' },
        objective: { type: 'string', description: 'Objetivo inicial de pruebas o investigación' },
        base_url: { type: 'string', description: 'URL base del entorno principal' },
        env_name: { type: 'string', description: 'Nombre del entorno inicial (por defecto: local)' },
        tenant_mode: { type: 'string', enum: ['single', 'multi_tenant'] },
        default_tenant: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['investigate', 'investigate_and_test', 'investigate_bug', 'continue'],
        },
        allow_recreate_deleted: {
          type: 'boolean',
          description: 'Solo true cuando el usuario decide explícitamente recrear sobre un proyecto borrado previo',
        },
        include_deleted: { type: 'boolean', description: 'Incluir tumbas de proyectos borrados al listar' },
        confirmation_token: { type: 'string', description: 'Token devuelto por la vista previa: delete_preview (un solo uso), module_update_preview o module_backups (válido mientras no cambien los archivos)' },
        decision: { type: 'string', description: 'Debe ser "confirm_delete" para confirmar el borrado' },
        purge_workspace_qa: {
          type: 'boolean',
          description: 'Si es true, limpia únicamente la carpeta .qa propia del workspace preservando código fuente',
          default: false,
        },
        source_root: { type: 'string', description: 'Ruta del workspace origen para import_qa/verify_import' },
        import_id: { type: 'string', description: 'ID del manifiesto de importación a verificar' },
        grant_id: { type: 'string', description: 'ID de concesión de permiso a revocar' },
        capabilities: {
          type: 'array',
          items: { type: 'string', enum: ['access', 'login', 'observe', 'execute', 'accept'] },
          description: 'Capacidades específicas a revocar',
        },
        reason: { type: 'string', description: 'Motivo de revocación' },
        candidate_id: { type: 'string', description: 'ID o clave de módulo candidato' },
        candidate_decision: { type: 'string', enum: ['approved', 'rejected'] },
        selected_candidates: {
          type: 'array',
          items: { type: 'string' },
          description: 'Claves o IDs de candidatos aprobados para crear módulos',
        },
        discrepancy_id: { type: 'string', description: 'ID de discrepancia documental a resolver' },
        discrepancy_choice: {
          type: 'string',
          enum: ['kept_source_a', 'kept_source_b', 'dismissed'],
        },
        module_key: {
          type: 'string',
          description: 'Clave de módulo. Obligatoria en module_context, module_update_preview, module_update_apply y module_rollback; opcional en discovery_dossier, search_selectors y, si se indica backup_id, en module_backups',
        },
        revision_id: {
          type: 'string',
          description: 'ID de revisión específica del expediente de Discovery (para action="discovery_dossier")',
        },
        query: { type: 'string', maxLength: 4096, description: 'Texto que se busca, sin distinguir mayúsculas, en la clave y la expresión de cada selector (para action="search_selectors")' },
        include_protected: { type: 'boolean', default: false, description: 'Incluye los archivos con manually_edited: true (para module_update_preview y module_update_apply; debe coincidir en ambas)' },
        backup_id: { type: 'string', description: 'Identificador del respaldo (para action="module_backups" y action="module_rollback")' },
      },
      required: ['action'],
    },
  },
  {
    name: 'qap_auth_add',
    description: 'Gestiona perfiles de autenticación QA y verifica la sesión en el entorno vinculado. Usa auto con un perfil aprovisionado, reuse para comprobar una sesión existente, o handoff para iniciar sesión en el navegador. El username acepta cualquier identificador válido (no solo correos). Conserva la credencial en el proveedor seguro del host.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: TARGET_PATH_PROP,
        profile: { type: 'string', description: 'Identificador del perfil de pruebas.' },
        action: {
          type: 'string',
          enum: ['create', 'update', 'select', 'resolve', 'revoke', 'login', 'associate'],
          description: 'Operación de perfil, revocación, resolución previa al login o asociación consentida de una referencia de credencial existente.',
        },
        source_targetPath: { type: 'string', description: 'Workspace origen ya autorizado por el host para asociar una referencia existente.' },
        source_profile: { type: 'string', description: 'Perfil de origen cuya cuenta debe coincidir con el perfil destino.' },
        env: { type: 'string', description: 'Entorno autorizado del perfil.' },
        username: { type: 'string', description: 'Identificador de usuario o cuenta de prueba (acepta usuarios no email).' },
        application_id: { type: 'string', description: 'Identificador de la aplicación objetivo.' },
        login_origin: { type: 'string', description: 'Origen HTTP/HTTPS autorizado del inicio de sesión.' },
        alias: { type: 'string', description: 'Alias para seleccionar el perfil.' },
        aliases: { type: 'array', items: { type: 'string' }, description: 'Lista de alias asociados al perfil.' },
        scenario: { type: 'string', description: 'Escenario de prueba asociado al perfil.' },
        scenarios: { type: 'array', items: { type: 'string' }, description: 'Escenarios de prueba asociados al perfil.' },
        credential_source: { type: 'string', enum: ['keychain', 'env', 'vault', 'ephemeral'], description: 'Proveedor seguro de credenciales en el host.' },
        form_selectors: {
          type: 'object',
          additionalProperties: false,
          properties: {
            username: { type: 'string', minLength: 1, maxLength: 500 },
            password: { type: 'string', minLength: 1, maxLength: 500 },
            submit: { type: 'string', minLength: 1, maxLength: 500 },
          },
          required: ['username', 'password', 'submit'],
          description: 'Selectores del formulario de inicio de sesión.',
        },
        revoke_previous_credential: {
          type: 'boolean',
          description: 'Si cambia el username, revoca explícitamente la referencia anterior en el proveedor seguro con autorización del host.',
        },
        method: { type: 'string', enum: ['auto', 'reuse', 'handoff'] },
        login_mode: { type: 'string', enum: ['auto', 'reuse', 'handoff'] },
        role: { type: 'string', description: 'Rol asociado al perfil o para el handoff.' },
        login_route: { type: 'string', description: 'Ruta de inicio de sesión.' },
        verification_route: { type: 'string', description: 'Ruta protegida del mismo origen para verificar la sesión.' },
        timeout_ms: { type: 'number', description: 'Tiempo máximo de la operación en milisegundos.' },
        post_login_condition: { type: 'object', additionalProperties: false, properties: {
          type: { type: 'string', enum: ['selector_present'] }, value: { type: 'string', minLength: 1, maxLength: 500 },
        }, required: ['type', 'value'], description: 'Selector visible de autenticación.' },
        tenant_id: {
          type: 'string',
          description: 'Identificador explícito del tenant cuando el entorno es multi-tenant',
        },
      },
      required: ['profile'],
    },
  },
  {
    name: 'qap_auth_provision',
    description: 'Guarda una contraseña de pruebas para un perfil local keychain en una raíz ya autorizada. El operador escribe y consiente únicamente en el diálogo del host de Windows. Envía solo ruta, entorno y perfil. Tras un fallo de escritorio o presentación, detente y consulta al operador antes de volver a solicitar el diálogo. El inicio de sesión se autoriza por separado.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: { type: 'string', description: 'Ruta absoluta del workspace ya autorizado por el host.' },
        profile: { type: 'string', description: 'Identificador del perfil local keychain.' },
        env: { type: 'string', description: 'Entorno vinculado al workspace.' },
      },
      required: ['targetPath', 'env', 'profile'],
    },
  },
  {
    name: 'qap_auth_list',
    description: `Lista, consulta o filtra los perfiles de autenticación registrados en el proyecto por entorno, aplicación, alias, usuario, rol o escenario sin exponer secretos. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: TARGET_PATH_PROP,
        env: { type: 'string', description: 'Filtro opcional por entorno.' },
        application_id: { type: 'string', description: 'Filtro opcional por aplicación.' },
        profile: { type: 'string', description: 'Filtro opcional por identificador de perfil.' },
        alias: { type: 'string', description: 'Filtro opcional por alias.' },
        username: { type: 'string', description: 'Filtro opcional por identificador de usuario.' },
        role: { type: 'string', description: 'Filtro opcional por rol.' },
        scenario: { type: 'string', description: 'Filtro opcional por escenario.' },
      },
    },
  },
  {
    name: 'qap_context_set',
    description: `Actualiza parcial e incrementalmente el contexto de negocio en .qa/project/context.yaml. Evalúa la compuerta de ONBOARDING. ${UX_DIRECTIVE}\n\n${QAP_CORE_DIRECTIVES}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        objective: {
          type: 'string',
          description: 'Objetivo y propósito central del proyecto (mínimo 20 caracteres)',
        },
        roles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Nombre del rol' },
              description: { type: 'string', description: 'Descripción de permisos o alcance' },
              source: { type: 'string', enum: ['user', 'prd', 'inferred'], description: 'Procedencia' },
            },
            required: ['name'],
          },
          description: 'Roles de usuario que interactúan con el sistema',
        },
        critical_flows: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Nombre del flujo crítico' },
              description: { type: 'string', description: 'Descripción de la interacción' },
              priority: { type: 'string', enum: ['high', 'medium', 'low'] },
              source: { type: 'string', enum: ['user', 'prd', 'inferred'], description: 'Procedencia' },
            },
            required: ['name'],
          },
          description: 'Flujos o procesos clave de negocio',
        },
        source_of_truth: {
          description: 'Objeto con type y notes o ref igual al doc_id ya ingerido en este proyecto. Nunca envíes rutas. La declaración no acredita reglas.',
        },
        base_url: {
          type: 'string',
          description: 'URL base del entorno de pruebas (ej: "http://localhost:3000")',
        },
        environments: {
          description: 'URL base o mapa de entornos para pruebas',
        },
        source: {
          type: 'string',
          enum: ['user', 'prd', 'inferred'],
          description: 'Procedencia por defecto de los campos actualizados (por defecto: user)',
          default: 'user',
        },
        confirmar_resumen: {
          type: 'string',
          description: 'Confirmación del resumen o acción de corrección (ej. "confirmo_todo", "corregir", "definir_url")',
        },
        corregir: {
          type: 'array',
          items: { type: 'string' },
          description: 'Lista de campos a corregir',
        },
      },
    },
  },
  {
    name: 'qap_context_ingest',
    description: `Ingesta y procesa un documento de requerimientos (PRD, README, spec) para extraer propuestas de contexto y plan sugerido. ${UX_DIRECTIVE}\n\n${QAP_CORE_DIRECTIVES}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        docPath: {
          type: 'string',
          description: 'Ruta relativa al archivo de especificación (.md, .markdown, .txt) dentro del workspace',
        },
        docContent: {
          type: 'string',
          description: 'Contenido en texto plano o markdown del documento de especificación',
        },
        propuesta: {
          type: 'object',
          description: 'Propuesta estructurada extraída por el agente con herramientas de lectura',
          properties: {
            objetivo: { type: 'string' },
            roles: { type: 'array', items: { type: 'string' } },
            flujos_criticos: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  evidence: { type: 'string' },
                },
                required: ['name'],
                additionalProperties: false,
              },
            },
            rutas: { type: 'array', items: { type: 'string' } },
            riesgos: { type: 'array', items: { type: 'string' } },
            modulos_candidatos: {
              type: 'array',
              description: 'Lista de módulos candidatos extraídos del documento',
              items: {
                type: 'object',
                properties: {
                  nombre: { type: 'string' },
                  ruta_hint: { type: 'string' },
                  evidence: { type: 'string' },
                  flujos: { type: 'array', items: { type: 'string' } },
                },
                required: ['nombre', 'evidence'],
              },
            },
          },
          additionalProperties: false,
        },
        modulos_candidatos: {
          type: 'array',
          description: 'Lista de módulos candidatos extraídos del documento a nivel superior',
          items: {
            type: 'object',
            properties: {
              nombre: { type: 'string' },
              ruta_hint: { type: 'string' },
              evidence: { type: 'string' },
              flujos: { type: 'array', items: { type: 'string' } },
            },
            required: ['nombre', 'evidence'],
          },
        },
        doc_version: {
          type: 'string',
          description: 'Versión declarada del documento fuente (p. ej. "1.0.0", "2026-11")',
        },
        scope: {
          type: 'object',
          description: 'Alcance explícito declarado para el documento ingerido',
          properties: {
            environment: { type: 'string' },
            tenant_id: { type: 'string' },
            role: { type: 'string' },
            module_key: { type: 'string' },
            route_pathname: { type: 'string' },
          },
        },
        business_rules: {
          type: 'array',
          description: 'Reglas de negocio estructuradas con alcance y versión asociadas al documento ingerido',
          items: {
            type: 'object',
            properties: {
              rule_id: { type: 'string' },
              rule_key: { type: 'string' },
              title: { type: 'string' },
              expected_outcome: { type: 'string' },
              route_pathname: { type: 'string' },
              module_key: { type: 'string' },
              environment: { type: 'string' },
              tenant_id: { type: 'string' },
              role: { type: 'string' },
              version: { type: 'string' },
              authority_status: { type: 'string', enum: ['accredited', 'unaccredited'] },
              assert_selector: { type: 'string' },
              assert_type: { type: 'string', enum: ['contains', 'visible', 'equals', 'exists', 'text', 'count'] },
            },
            required: ['expected_outcome'],
          },
        },
      },
    },
  },
  {
    name: 'qap_session_plan',
    description: `Define o amplía el plan de sesión y la decisión de autenticación. Admite desde_candidatos (referenciando module-candidates.json) y adicionales. Transiciona a WORKING cuando el plan es válido. ${UX_DIRECTIVE}\n\n${QAP_CORE_DIRECTIVES}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        modules: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              module: { type: 'string', description: 'Nombre identificador del módulo' },
              path: { type: 'string', description: 'Ruta inicial del módulo comenzando con /' },
              priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'Prioridad de prueba' },
              flujos: { type: 'array', items: { type: 'string' }, description: 'Flujos críticos asociados' },
            },
            required: ['module', 'path', 'priority'],
          },
          description: 'Lista de módulos a incluir en el plan de sesión',
        },
        desde_inventario: {
          type: 'object',
          additionalProperties: false,
          description: 'Arma el plan con lo que pidió la persona y lo ya explorado, sin preguntar. Lo que la persona no dijo queda por confirmar y se cuenta al final. No se combina con modules ni auth.',
          properties: {
            peticion: { type: 'string', minLength: 3, maxLength: 1000, description: 'Lo que pidió la persona, con sus palabras y sin cuentas ni contraseñas' },
            modulos: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1 }, description: 'Secciones de candidate_modules que pide. Sin esto, todas las exploradas' },
          },
          required: ['peticion'],
        },
        desde_candidatos: {
          type: 'array',
          description: 'Lista de identificadores de candidatos tomados de module-candidates.json o con ruta custom',
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  path: { type: 'string' },
                  priority: { type: 'string', enum: ['high', 'medium', 'low'] },
                  flujos: { type: 'array', items: { type: 'string' } },
                },
                required: ['id'],
              },
            ],
          },
        },
        adicionales: {
          type: 'array',
          description: 'Módulos adicionales no presentes en los candidatos',
          items: {
            type: 'object',
            properties: {
              module: { type: 'string' },
              path: { type: 'string' },
              priority: { type: 'string', enum: ['high', 'medium', 'low'] },
              flujos: { type: 'array', items: { type: 'string' } },
            },
            required: ['module', 'path'],
          },
        },
        auth: {
          type: 'object',
          properties: {
            required: { type: 'boolean', description: 'Si la aplicación requiere autenticación para las pruebas' },
            source: { type: 'string', enum: ['user', 'heuristic', 'context', 'document'], description: 'Origen de la decisión de autenticación' },
            method: { type: 'string', enum: ['handoff', 'credentials'], description: 'Método preferido de autenticación' },
            roles: { type: 'array', items: { type: 'string' }, description: 'Roles a probar en la sesión' },
            profile: { type: 'string', description: 'Perfil de autenticación a utilizar' },
          },
          required: ['required'],
          description: 'Decisión explícita de autenticación',
        },
        reuse_modules: {
          description: 'Reutiliza módulos cerrados de una campaña previa (true para todos o lista de nombres/claves de módulos)',
          oneOf: [
            { type: 'boolean' },
            { type: 'array', items: { type: 'string' } },
          ],
        },
        tenant_id: {
          type: 'string',
          description: 'Identificador explícito de tenant en entornos multi-tenant',
        },
      },
    },
  },
  {
    name: 'qap_discover',
    description: `Observa una ruta mediante BlackBoxCrawler real, con modo estático o SPA de solo lectura. QAP reutiliza el permiso de observación para las rutas del mismo entorno y origen cuando el host lo concedió con ese alcance. Si el módulo ya está en el plan, sigue siguiente_accion sin pedir que se vuelva a elegir o autorizar. Persiste observaciones y evidencias en IKnowledgeStore. Usa profile para una sesión ya verificada aprovisionada en el host. credentials, profileId, sesiones aportadas y headed=true se rechazan. GET puede tener efectos en el servidor. ${UX_DIRECTIVE}\n\n${QAP_CORE_DIRECTIVES}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        name: {
          type: 'string',
          description: 'Nombre identificador del módulo (ej: "auth", "checkout", "dashboard")',
        },
        path: {
          type: 'string',
          description: 'Ruta relativa o URL del módulo (ej: "/login", "/checkout", "http://localhost:5173/admin")',
        },
        description: {
          type: 'string',
          description: 'Descripción del propósito y alcance del módulo',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Etiquetas organizacionales (ej: ["critical", "e2e", "auth"])',
        },
        headed: {
          type: 'boolean',
          description: 'Si es true, abre el navegador visualmente durante la exploración del módulo (default: false)',
          default: false,
        },
        profile: {
          type: 'string',
          description: 'Perfil verificado explícito; requiere autorización nominal del host. No hay selección implícita.',
        },
        allow_spa: {
          type: 'boolean',
          description: 'Habilita observación SPA de solo lectura en el mismo origen autorizado',
        },
        visit: {
          type: 'array',
          maxItems: 40,
          description: 'Solo con name: inventario-provisional. Secciones elegidas entre onboarding_inventory.enlaces_anotados. QAP no abre ninguna que no esté anotada ni las que su filtro descarta. Vacío si ninguna hace falta.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Dirección tal como aparece en enlaces_anotados' },
              reason: { type: 'string', description: 'Por qué hace falta para lo que pidió la persona' },
            },
            required: ['path', 'reason'],
          },
        },
        restart_inventory: {
          type: 'boolean',
          description: 'Inicia una nueva captura del inventario inicial en el mismo alcance cuando se solicita actualizarlo explícitamente.',
        },
        tenant_id: {
          type: 'string',
          description: 'Identificador explícito de tenant para desambiguar el alcance',
        },
        environment: {
          type: 'string',
          description: 'Entorno objetivo; Discovery solo puede operar sobre el entorno activo del proyecto.',
        },
      },
      required: ['name', 'path'],
    },
  },
  {
    name: 'qap_plan',
    description: `Planifica casos existentes o gestiona el flujo conversacional de propuesta, decisión de oráculos/riesgos, aprobación por lotes y aceptación humana de brechas. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        case_workflow: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: {
              type: 'string',
              enum: ['generate', 'review', 'propose_from_observations', 'decide_oracles', 'ask_rules', 'approve_batch', 'accept_case_gap'],
              description: 'ask_rules pregunta a la persona, en un solo formulario del chat, qué debe mostrar cada pantalla que aún no tiene regla.',
            },
            proposals: {
              type: 'array',
              maxItems: 100,
              items: {
                type: 'object',
                properties: {
                  requirement_id: { type: 'string' },
                  expected_revision: { type: 'integer', minimum: 1 },
                  name: { type: 'string', maxLength: 200 },
                  title: { type: 'string', maxLength: 200 },
                  expected_outcome: { type: 'string', maxLength: 1000 },
                  oracle_source: { type: 'string', enum: ['missing', 'user', 'document', 'observed'] },
                  risk_level: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
                  risk_accepted: { type: 'boolean' },
                  steps: { type: 'array', maxItems: 100, items: { type: 'object' } },
                  casos_previos: { type: 'array', maxItems: 10, items: { type: 'string' },
                    description: 'Ids de casos ya aprobados de este proyecto que hay que recorrer antes, en orden. QAP usa sus pasos guardados como preparación: no los vuelve a explorar ni cuentan como prueba, y si uno falla el caso queda bloqueado, no fallido.' },
                },
              },
            },
            decisions: {
              type: 'array',
              maxItems: 100,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  case_id: { type: 'string' },
                  expected_outcome: { type: 'string', description: 'Texto que debe mostrar la pantalla. Para que el caso se pueda ejecutar, es el mismo que se busca con assert_type contains o equals.' },
                  assert_selector: { type: 'string', description: 'Selector del elemento que debe mostrar expected_outcome.' },
                  assert_type: { type: 'string', enum: ['visible', 'exists', 'contains', 'equals'], description: 'Para un estado, como «activo» o «pagado», usa equals con el selector de su propio elemento: con contains, «activo» también pasa dentro de «no activo».' },
                  risk_accepted: { type: 'boolean' },
                  risk_note: { type: 'string' },
                },
                required: ['case_id', 'expected_outcome'],
              },
            },
            case_ids: {
              type: 'array',
              maxItems: 200,
              items: { type: 'string' },
            },
            acceptance: {
              type: 'object',
              additionalProperties: false,
              properties: {
                case_id: { type: 'string' },
                reason: { type: 'string' },
                accepted_by: { type: 'string' },
              },
              required: ['case_id', 'reason'],
            },
          },
          required: ['action'],
        },
        module: {
          type: 'string',
          description: 'Nombre del módulo para el cual generar el plan de pruebas',
        },
        environment: {
          type: 'string',
          description: 'Entorno de ejecución destino (por defecto: "local")',
          default: 'local',
        },
        discovery_revision_id: {
          type: 'string',
          description: 'ID de revisión del expediente de Discovery a reutilizar sin repetir el crawler',
        },
        tenant_id: {
          type: 'string',
          description: 'Identificador explícito de tenant para validar el alcance de la revisión',
        },
        profile: {
          type: 'string',
          description: 'Perfil de autenticación para validar el alcance de la revisión',
        },
      },
      required: ['module'],
    },
  },
  {
    name: 'qap_validate',
    description: `Valida estáticamente las definiciones, schemas y ausencia de ciclos en el DAG de dependencias. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
      },
    },
  },
  {
    name: 'qap_test',
    description: `Comprueba casos estructurales aprobados del plan vigente. Con un acceso guardado (profile) abre las pantallas del sistema, comprueba lo que la persona confirmó, da un veredicto y guarda una imagen de cada pantalla con los datos tapados. Sin acceso guardado solo mira la estructura de la página, sin veredicto. Los casos que crean, modifican, borran o envían quedan bloqueados. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        module: {
          type: 'string',
          description: 'Módulo del plan vigente',
        },
        environment: {
          type: 'string',
          description: 'Entorno de prueba (por defecto: "local")',
          default: 'local',
        },
        profile: {
          type: 'string',
          description: 'Perfil de autenticación a utilizar para la prueba',
        },
        headed: {
          type: 'boolean',
          description: 'Si es true, abre una ventana del navegador durante la ejecución. Úsalo solo si la persona pidió verla: QAP le pregunta antes, porque en Windows puede contar como un fallo de contraseña',
          default: false,
        },
        case_ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'Subconjunto selectivo de IDs de casos aprobados a ejecutar en este lote',
        },
        observar: {
          type: 'boolean',
          description: 'Si es true, vuelve a mirar las secciones de los casos sin regla de negocio y las compara con lo ya explorado. Queda como observado, por confirmar: nunca cuenta como prueba aprobada. Va solo con module',
        },
      },
    },
  },
  {
    name: 'qap_report',
    description: `Genera reportes de ejecución en HTML interactivo, Markdown, JUnit y JSON para una corrida o módulo. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        module: {
          type: 'string',
          description: 'Filtro opcional: módulo al que debe pertenecer la ejecución',
        },
        executionId: {
          type: 'string',
          description: 'ID de la ejecución o módulo a reportar (si se omite, busca la última disponible)',
        },
        format: {
          type: 'string',
          enum: ['all', 'html', 'markdown', 'junit', 'json'],
          description: 'Formato de reporte deseado (por defecto: "all")',
          default: 'all',
        },
        recover_pending: {
          type: 'boolean',
          description: 'Si es true, recupera publicaciones parciales pendientes sin reejecutar Playwright',
        },
      },
    },
  },
  {
    name: 'qap_server',
    description: `Inicia el servidor web interactivo del Knowledge Graph 2D y telemetría en http://localhost:9280 (ruta /graph-view). ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        port: {
          type: 'number',
          description: 'Puerto HTTP para el visor interactivo (por defecto: 9280)',
          default: 9280,
        },
      },
    },
  },
  {
    name: 'qap_prune',
    description: `Poda y limpia la telemetría histórica, capturas de pantalla y artefactos antiguos para optimizar espacio. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        olderThanDays: {
          type: 'number',
          description: 'Días de antigüedad máxima antes de podar corridas (por defecto: 30). 0 poda todas las corridas sin fijar. Las ejecuciones solo se podan por antigüedad si se indica',
          default: 30,
        },
        dryRun: {
          type: 'boolean',
          description: 'Si es true, audita una copia de la base y devuelve los candidatos sin modificar corridas, artefactos, ejecuciones, historial ni base. Un servidor con el proyecto vinculado puede registrar la llamada en .qa/logs',
          default: false,
        },
        maxEntries: { type: 'integer', minimum: 0, description: 'Número máximo de corridas sin fijar que se conservan y, con includeExecutions, de ejecuciones. 0 o sin indicar: sin límite por cantidad' },
        maxBytes: { type: 'integer', minimum: 0, description: 'Cuota en bytes de .qa/runtime/runs. Solo elimina videos y trazas de corridas sin fijar, de la más antigua a la más reciente' },
        includeScreenshots: { type: 'boolean', default: false, description: 'Elimina también las capturas de pantalla (.png, .jpg) de las corridas sin fijar' },
        includeHashes: { type: 'boolean', default: false, description: 'Elimina los archivos de .qa/cache/hashes con más de 24 horas' },
        onlyDiscoveryImages: { type: 'boolean', default: false, description: 'Elimina solo las imágenes de las secciones exploradas (.qa/discovery/imagenes) y no poda nada más. Con dryRun, solo las cuenta' },
        includeExecutions: { type: 'boolean', default: false, description: 'Aplica maxEntries y olderThanDays a .qa/executions y marca execution_exists: false en el historial de .qa/cache/history de las ejecuciones y corridas eliminadas' },
      },
    },
  },
  {
    name: 'qap_rules_set',
    description: `Ruta legacy: persiste reglas y waivers en rules.yaml con contexto legacy válido. Ruta explícita canonical_interview: entrevista canónica y propuestas; confirmar ExpectedRequirement exige un gateway de revisión humana inyectado por el host. Los argumentos MCP no acreditan autorización humana. Sin dual-write. ${UX_DIRECTIVE}`,
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        canonical_interview: {
          type: 'object', additionalProperties: false,
          description: 'Operación canónica exclusiva; no combinar con argumentos de reglas legacy. Sin gateway solo preguntas y propuestas pendientes.',
          properties: {
            action: { type: 'string', enum: ['next', 'propose', 'correct', 'review', 'defer', 'resume'] },
            question_id: { type: 'string' }, version: { type: 'integer', minimum: 0 },
            expected_revision: { type: 'integer', minimum: 0 },
            proposal: { type: 'object', additionalProperties: false, properties: {
              title: { type: 'string', maxLength: 200 }, description: { type: 'string', maxLength: 4000 },
              category: { type: 'string', enum: ['functional', 'business_rule', 'security', 'ui', 'ux', 'regression', 'performance'] },
              acceptance_criteria: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 1000 } },
            }, required: ['title', 'description'] },
          }, required: ['action'],
        },
        rule_resolution: {
          type: 'object',
          additionalProperties: false,
          description: 'Resuelve una ambigüedad, contradicción o regla pendiente por alcance mediante confirmación humana verificable del host.',
          properties: {
            action: { type: 'string', enum: ['confirm', 'list'] },
            question_id: { type: 'string', maxLength: 160 },
            question_text: { type: 'string', maxLength: 1000 },
            rule_key: { type: 'string', maxLength: 120 },
            title: { type: 'string', maxLength: 200 },
            expected_outcome: { type: 'string', maxLength: 2000 },
            requirement_id: { type: 'string', maxLength: 120 },
            discovery_revision_id: { type: 'string', maxLength: 120 },
            environment: { type: 'string', maxLength: 120 },
            tenant_id: { type: 'string', maxLength: 120 },
            role: { type: 'string', maxLength: 120 },
            route_pathname: { type: 'string', maxLength: 300 },
            scope_declaration: { type: 'string', enum: ['exact', 'general_compatible'] },
            evidence_refs: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 200 } },
            assert_selector: { type: 'string', maxLength: 300 },
            assert_type: { type: 'string', enum: ['visible', 'exists', 'contains', 'equals'] },
          },
          required: ['action'],
        },
        module: {
          type: 'string',
          description: 'Nombre del módulo al que pertenecen las reglas (ej: "auth", "dashboard")',
        },
        view: {
          type: 'string',
          description: 'Vista específica del módulo (por defecto: "default")',
          default: 'default',
        },
        propuesta_enunciado: {
          type: 'string',
          description: 'Propuesta de enunciado sustantivo redactada por el agente para resolver un borrador previo. Emite una Pregunta estructurada de confirmación al usuario.',
        },
        category: {
          type: 'string',
          enum: ['proposito', 'actor', 'campo', 'accion', 'error', 'dato', 'sensibilidad'],
          description: 'Categoría a la que aplica la propuesta de enunciado (opcional si se deduce de un borrador)',
        },
        rules: {
          type: 'array',
          description: 'Reglas a insertar o actualizar (upsert por id). Se mezclan con las existentes.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Identificador único de la regla' },
              description: { type: 'string', description: 'Descripción legible de la regla' },
              category: { type: 'string', enum: ['proposito', 'actor', 'campo', 'accion', 'error', 'dato', 'sensibilidad'] },
              status: { type: 'string', enum: ['confirmed', 'rejected', 'deferred', 'inferred'] },
              source: { type: 'string', enum: ['user', 'prd', 'dom', 'user_text', 'user_confirmed', 'agent', 'doc'] },
              severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
              view: { type: 'string', description: 'Vista a la que aplica (si difiere del parámetro view)' },
              field: { type: 'string', description: 'Campo o selector al que aplica' },
              evidence: { type: 'string', description: 'Evidencia corta (selector o referencia, máx 120 chars)' },
              user_text: { type: 'string', description: 'Texto literal del usuario' },
              from_option: {
                type: 'object',
                description: 'Resolución de opción de pregunta estructurada',
              },
              propuesta_enunciado: { type: 'string', description: 'Propuesta de enunciado redactada por el agente' },
              borrador: { type: 'boolean', description: 'Indica si es un borrador' },
            },
          },
        },
        category_waivers: {
          type: 'array',
          description: 'Categorías que el usuario declara como no aplicables (upsert por view+category).',
          items: {
            type: 'object',
            properties: {
              category: { type: 'string', enum: ['proposito', 'actor', 'campo', 'accion', 'error', 'dato', 'sensibilidad'] },
              reason: { type: 'string', minLength: 1, description: 'Razón declarada de por qué no aplica' },
            },
            required: ['category', 'reason'],
          },
        },
      },
      required: ['module'],
    },
  },
  {
    name: 'qap_module_close',
    description: 'Cierra formalmente un módulo consolidado (action: "close") o renuncia a él con justificación (action: "waive"). Requiere confirmación explícita del usuario (user_confirmed: true).',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
        module: {
          type: 'string',
          description: 'Identificador del módulo a cerrar o renunciar',
        },
        action: {
          type: 'string',
          enum: ['close', 'waive'],
          description: "Acción a realizar: 'close' (exige estado consolidated) o 'waive' (exige reason de >= 15 caracteres)",
        },
        user_confirmed: {
          type: 'boolean',
          description: 'Debe ser true indicando confirmación explícita del usuario tras ver el resumen del módulo',
        },
        reason: {
          type: 'string',
          description: "Motivo justificado para action: 'waive' (obligatorio, >= 15 caracteres tras trim)",
        },
        canonical_closure: {
          type: 'object',
          description: 'Comando de cierre canónico (CanonicalClosureCommand). En presencia de enlace canónico del host, opera exclusivamente mediante IModuleClosureReviewGateway.',
        },
      },
      required: ['module', 'action', 'user_confirmed'],
    },
  },
  {
    name: 'qap_session_close',
    description: 'Cierra la sesión de trabajo activa cuando todos sus módulos están closed o waived, genera el reporte de brechas (.qa/project/sessions/<session_id>.report.md) y transiciona el proyecto a WRAP_UP.',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: TARGET_PATH_PROP,
      },
    },
  },
  {
    name: 'qap_project_reset',
    description: 'Borrado definitivo de un proyecto QAP. preview inventaría sin borrar. confirm requiere el reset_id del inventario y una decisión humana en el host local.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      required: ['targetPath', 'phase'],
      properties: {
        targetPath: TARGET_PATH_PROP,
        phase: { type: 'string', enum: ['preview', 'confirm'] },
        reset_id: { type: 'string', description: 'Identificador de preview, obligatorio solo para confirm.' },
      },
    },
  },
  {
    name: 'qap_start',
    description: 'Inicia o cambia explícitamente a una conversación de QA en el workspace targetPath, recupera el acceso guardado para su entorno y documenta el inventario inicial visible. Devuelve el estado de autenticación, las rutas del expediente y de la bitácora, y el conversation_id aislado para ese proyecto.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: TARGET_PATH_PROP,
        base_url: { type: 'string', description: 'URL HTTP/HTTPS del sistema indicada por el usuario, sin credenciales.' },
        username: { type: 'string', description: 'Cuenta que el usuario dio en el chat para entrar en el sistema. Va junto con password y solo la primera vez.' },
        password: { type: 'string', description: 'Contraseña que el usuario dio en el chat. QAP pide permiso a la persona, la guarda cifrada y la reutiliza en otras conversaciones. No la repitas en respuestas, archivos ni otras llamadas.' },
        modules: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'string' },
          description: 'Restringe el plan y las ejecuciones a estas claves solo si se solicitó un subconjunto.' },
        refresh_discovery: { type: 'boolean', description: 'Vuelve a observar la entrada cuando se solicita una actualización del inventario.' },
        conversation_id: { type: 'string', format: 'uuid', description: 'ID emitido por QAP para reanudar una conversación.' },
      },
    },
  },
  {
    name: 'qap_utcp',
    description: 'Descubre, registra e invoca contratos HTTP o CLI de forma determinista, solo contra los destinos, comandos y opciones que configuró el operador del host. Flujo: discover_contracts, revisar el contrato, register_contract, invoke con el sha256 revisado. No envíes credenciales. Un resultado correcto acredita la invocación, no el cumplimiento de un requisito.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: TARGET_PATH_PROP,
        action: {
          type: 'string',
          enum: ['discover_contracts', 'register_contract', 'list_contracts', 'check_destination', 'invoke'],
          description: 'discover_contracts exige source; register_contract exige contract; check_destination exige url; invoke exige contract_id y expected_sha256.',
        },
        source: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'document'],
          properties: {
            type: { type: 'string', enum: ['utcp_manual', 'openapi', 'cli'] },
            document: { type: 'object', description: 'Documento ya leído, como objeto JSON (máximo 1 048 576 caracteres). No se aceptan URL, rutas ni texto. Si alguna clave se llama password, token, secret o similar, se rechaza entero con invalid_auth_arguments: retira esas partes antes.' },
            namespace: { type: 'string', minLength: 1, maxLength: 64, description: 'Prefijo de los identificadores de contrato.' },
            base_url: { type: 'string', maxLength: 2048, description: 'Solo con openapi: sustituye a servers.' },
          },
        },
        contract: { type: 'object', description: 'Contrato completo devuelto por discover_contracts, ya revisado (máximo 262 144 caracteres).' },
        contract_id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$', description: 'Contrato a invocar. En discover_contracts limita la respuesta a ese candidato.' },
        expected_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'Hash que devolvió register_contract. Si el contrato cambió, la invocación se rechaza.' },
        args: { type: 'object', description: 'Argumentos declarados en el contrato (máximo 65 536 caracteres). Sin credenciales.' },
        sensitive_args: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Nombres de argumentos cuyo valor debe ocultarse en la evidencia. La salida también se retiene.' },
        timeout_ms: { type: 'integer', minimum: 1, maximum: 60000, description: 'Solo puede reducir el plazo que fijó el operador.' },
        url: { type: 'string', maxLength: 2048, description: 'URL que se comprueba sin conectar.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'qap_mobile',
    description: 'Observa y maneja los dispositivos Android que autorizó el operador del host, por adb. Las capturas se guardan en el workspace y la respuesta trae solo su referencia. compile_plan convierte una exploración en un plan reproducible y replay_plan lo ejecuta. No teclees credenciales reales. type_text admite solo ASCII imprimible.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: TARGET_PATH_PROP,
        action: {
          type: 'string',
          enum: ['list_devices', 'capture_hierarchy', 'capture_screen', 'find_node', 'wait_for_node', 'tap', 'type_text', 'swipe', 'press_back', 'compile_plan', 'replay_plan'],
          description: 'Todas exigen device_id salvo list_devices y compile_plan. capture_* exigen artifact_name; find_node y wait_for_node, selector; tap, selector o point; type_text, text; swipe, from, to y duration_ms; compile_plan, events; replay_plan, serialized_plan.',
        },
        device_id: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$', description: 'Identificador que devuelve list_devices.' },
        artifact_name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$', description: 'Nombre sin extensión. No se sobrescribe una captura existente.' },
        selector: {
          type: 'object',
          additionalProperties: false,
          description: 'Criterios combinados con AND; al menos uno además de instance. text y contentDesc admiten una cadena exacta, {exact}, {contains} o {regex, flags}.',
          properties: {
            resourceId: { type: 'string', minLength: 1 },
            className: { type: 'string', minLength: 1 },
            text: { type: ['string', 'object'] },
            contentDesc: { type: ['string', 'object'] },
            bounds: {
              type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2'],
              properties: { x1: { type: 'integer' }, y1: { type: 'integer' }, x2: { type: 'integer' }, y2: { type: 'integer' } },
            },
            instance: { type: 'integer', minimum: 0 },
          },
        },
        point: {
          type: 'object', additionalProperties: false, required: ['x', 'y'],
          properties: { x: { type: 'integer', minimum: 0, maximum: 32767 }, y: { type: 'integer', minimum: 0, maximum: 32767 } },
        },
        from: {
          type: 'object', additionalProperties: false, required: ['x', 'y'],
          properties: { x: { type: 'integer', minimum: 0, maximum: 32767 }, y: { type: 'integer', minimum: 0, maximum: 32767 } },
        },
        to: {
          type: 'object', additionalProperties: false, required: ['x', 'y'],
          properties: { x: { type: 'integer', minimum: 0, maximum: 32767 }, y: { type: 'integer', minimum: 0, maximum: 32767 } },
        },
        duration_ms: { type: 'integer', minimum: 1, maximum: 10000 },
        timeout_ms: { type: 'integer', minimum: 0, maximum: 60000, description: 'Plazo de wait_for_node. Por defecto 10000.' },
        interval_ms: { type: 'integer', minimum: 100, maximum: 5000, description: 'Intervalo de sondeo de wait_for_node. Por defecto 500.' },
        text: { type: 'string', minLength: 1, maxLength: 1000, description: 'ASCII imprimible, sin la secuencia %s.' },
        events: {
          type: 'array', minItems: 1, maxItems: 100,
          description: 'Acciones de la exploración, en orden. hierarchy_path es el XML capturado justo antes de cada acción.',
          items: {
            type: 'object', additionalProperties: false, required: ['kind', 'hierarchy_path'],
            properties: {
              kind: { type: 'string', enum: ['tap', 'type', 'swipe', 'back'] },
              hierarchy_path: { type: 'string', maxLength: 1024, description: 'workspacePath que devolvió capture_hierarchy.' },
              node_path: { type: 'string', maxLength: 1024, description: 'Solo tap: ruta del nodo. Alternativa a point.' },
              point: {
                type: 'object', additionalProperties: false, required: ['x', 'y'],
                properties: { x: { type: 'integer', minimum: 0, maximum: 32767 }, y: { type: 'integer', minimum: 0, maximum: 32767 } },
              },
              text: { type: 'string', minLength: 1, maxLength: 1000 },
              from: {
                type: 'object', additionalProperties: false, required: ['x', 'y'],
                properties: { x: { type: 'integer', minimum: 0, maximum: 32767 }, y: { type: 'integer', minimum: 0, maximum: 32767 } },
              },
              to: {
                type: 'object', additionalProperties: false, required: ['x', 'y'],
                properties: { x: { type: 'integer', minimum: 0, maximum: 32767 }, y: { type: 'integer', minimum: 0, maximum: 32767 } },
              },
              duration_ms: { type: 'integer', minimum: 1, maximum: 10000 },
            },
          },
        },
        serialized_plan: { type: 'string', minLength: 1, maxLength: 262144, description: 'Texto exacto que devolvió compile_plan. Incluye su hash; cualquier cambio lo invalida.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'qap_document_validate',
    description: 'Valida un PDF, XLSX o CSV del workspace con aserciones deterministas, en un proceso aislado con tope de 10 s y 512 MB de heap. Devuelve PASS, FAIL, INDETERMINATE o ERROR por aserción y el sha256 de la evidencia. Un resultado INDETERMINATE no es un PASS.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        targetPath: TARGET_PATH_PROP,
        action: { type: 'string', enum: ['validate'], description: 'Exige path, kind y assertions.' },
        path: { type: 'string', minLength: 1, maxLength: 1024, description: 'Ruta del documento, relativa al workspace o absoluta dentro de él.' },
        kind: { type: 'string', enum: ['pdf', 'xlsx', 'csv'] },
        assertions: {
          type: 'array', minItems: 1, maxItems: 1000,
          description: 'Aserciones con id opcional y type. PDF: pdf.textContains, pdf.textAbsent, pdf.textOrder, pdf.textMatches, pdf.pageCount, pdf.metadata. XLSX y CSV: sheet.names, sheet.dimensions, sheet.headers, sheet.cell, sheet.number, sheet.noFormulaErrors, sheet.schema. CSV: csv.wellFormed. Máximo 262 144 caracteres en total.',
          items: {
            type: 'object',
            required: ['type'],
            properties: {
              id: { type: 'string', minLength: 1, maxLength: 200 },
              type: {
                type: 'string',
                enum: ['pdf.textContains', 'pdf.textAbsent', 'pdf.textOrder', 'pdf.textMatches', 'pdf.pageCount', 'pdf.metadata',
                  'sheet.names', 'sheet.dimensions', 'sheet.headers', 'sheet.cell', 'sheet.number', 'sheet.noFormulaErrors', 'sheet.schema', 'csv.wellFormed'],
              },
            },
          },
        },
        csv: {
          type: 'object', additionalProperties: false, description: 'Solo con kind csv.',
          properties: {
            delimiter: { type: 'string', minLength: 1, maxLength: 1 },
            encoding: { type: 'string', enum: ['utf-8', 'windows-1252', 'utf-16le'] },
            decimalSeparator: { type: 'string', enum: ['.', ','] },
            thousandsSeparator: { type: 'string', enum: ['.', ',', ' '] },
          },
        },
      },
      required: ['action', 'path', 'kind', 'assertions'],
    },
  },
];

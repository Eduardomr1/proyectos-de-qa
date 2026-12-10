/**
 * Auditor de Especificaciones OpenAPI 3.x y Detector de Drift de Contratos (11.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para validar especificaciones OpenAPI 3.0/3.1
 * en JSON, resolver referencias `$ref` locales con protección contra ciclos, auditar
 * higiene contractual y seguridad de endpoints, detectar cambios rupturistas (breaking
 * changes) entre versiones y emitir compuertas CI con reporte Markdown.
 */

export const REGLAS_OPENAPI = Object.freeze({
  'mutacion-sin-seguridad': Object.freeze({
    id: 'mutacion-sin-seguridad',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Operación mutante (POST, PUT, PATCH, DELETE) sin esquema de seguridad declarado ni global ni localmente.',
    sugerencia: 'Definir `security` en la operación o a nivel raíz del documento OpenAPI (o marcar explícitamente endpoints públicos documentados).',
  }),
  'parametro-sin-esquema': Object.freeze({
    id: 'parametro-sin-esquema',
    severidad: 'alta',
    penalizacion: 15,
    descripcion: 'Parámetro de ruta, query o cabecera sin definición `schema` ni `content`.',
    sugerencia: 'Agregar un `schema` tipado (por ejemplo `{ "type": "string" }`) en cada parámetro de la operación.',
  }),
  'sin-respuestas-error': Object.freeze({
    id: 'sin-respuestas-error',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Operación sin respuestas de error documentadas (códigos 4xx/5xx o `default`).',
    sugerencia: 'Documentar al menos las respuestas 400/401/404/422 o 5xx para habilitar pruebas de contrato negativas.',
  }),
  'operation-id-duplicado': Object.freeze({
    id: 'operation-id-duplicado',
    severidad: 'media',
    penalizacion: 12,
    descripcion: '`operationId` repetido en múltiples operaciones de la especificación.',
    sugerencia: 'Asignar un `operationId` único por cada par ruta + método HTTP.',
  }),
  'esquema-sin-restricciones': Object.freeze({
    id: 'esquema-sin-restricciones',
    severidad: 'media',
    penalizacion: 8,
    descripcion: 'Esquema de entrada o salida subespecificado (objeto sin `properties`/`additionalProperties`, o string de entrada sin `maxLength`/`pattern`/`format`/`enum`).',
    sugerencia: 'Especificar `properties`, `required`, `maxLength`, `enum` o `additionalProperties: false` para acotar la superficie de entrada.',
  }),
  'operacion-sin-id': Object.freeze({
    id: 'operacion-sin-id',
    severidad: 'baja',
    penalizacion: 4,
    descripcion: 'Operación sin `operationId`, dificultando trazabilidad en clientes generados y suites de contrato.',
    sugerencia: 'Definir un `operationId` descriptivo en camelCase (ej. `crearTarea`).',
  }),
  'endpoint-sin-documentacion': Object.freeze({
    id: 'endpoint-sin-documentacion',
    severidad: 'baja',
    penalizacion: 3,
    descripcion: 'Operación sin `summary`/`description` o sin `example`/`examples` en su cuerpo de petición.',
    sugerencia: 'Añadir `summary` y ejemplos representativos para acelerar pruebas exploratorias y generación de fixtures.',
  }),
});

export const METODOS_HTTP_OPENAPI = Object.freeze([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'trace',
]);

export const METODOS_MUTANTES_OPENAPI = new Set(['post', 'put', 'patch', 'delete']);

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

/**
 * Decodifica un segmento JSON Pointer (RFC 6901) para resolver `#/components/schemas/...`.
 */
function decodificarSegmentoPointer(segmento) {
  return segmento.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Resuelve una referencia `$ref` local (`#/...`) dentro del documento OpenAPI raíz,
 * devolviendo `null` si no existe o si es externa.
 */
export function resolverReferenciaLocal(ref, raiz) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    return null;
  }
  const segmentos = ref.slice(2).split('/').map(decodificarSegmentoPointer);
  let actual = raiz;
  for (const segmento of segmentos) {
    if (!esObjetoPlano(actual) && !Array.isArray(actual)) {
      return null;
    }
    if (!Object.hasOwn(actual, segmento)) {
      return null;
    }
    actual = actual[segmento];
  }
  return actual;
}

/**
 * Resuelve recursivamente un esquema OpenAPI siguiendo `$ref` locales con detección
 * de ciclos para evitar recursión infinita.
 */
export function resolverEsquemaOpenApi(esquema, raiz, visitados = new Set()) {
  if (!esObjetoPlano(esquema)) return esquema;
  if (typeof esquema.$ref !== 'string') return esquema;

  const ref = esquema.$ref;
  if (visitados.has(ref)) {
    return { ...esquema, _cicloDetectado: true };
  }

  const destino = resolverReferenciaLocal(ref, raiz);
  if (!esObjetoPlano(destino)) {
    return esquema;
  }

  const siguientesVisitados = new Set(visitados);
  siguientesVisitados.add(ref);
  const resuelto = resolverEsquemaOpenApi(destino, raiz, siguientesVisitados);

  if (Object.keys(esquema).length === 1) {
    return resuelto;
  }
  return { ...resuelto, ...esquema, $ref: undefined };
}

/**
 * Parsea y normaliza una especificación OpenAPI 3.x (JSON en string o objeto plano).
 */
export function parsearEspecificacionOpenApi(entrada) {
  let doc = entrada;
  if (typeof entrada === 'string') {
    const limpio = entrada.trim();
    if (limpio === '') {
      throw new TypeError('La especificación OpenAPI está vacía.');
    }
    try {
      doc = JSON.parse(limpio);
    } catch (error) {
      throw new TypeError(`JSON inválido en especificación OpenAPI: ${error.message}`);
    }
  }

  if (!esObjetoPlano(doc)) {
    throw new TypeError('La especificación OpenAPI debe ser un objeto JSON.');
  }

  const version = typeof doc.openapi === 'string' ? doc.openapi.trim() : '';
  if (!version.startsWith('3.')) {
    throw new TypeError(
      `Versión OpenAPI no soportada ("${version || 'ausente'}"): se requiere OpenAPI 3.x.`,
    );
  }

  if (!esObjetoPlano(doc.paths)) {
    throw new TypeError('La especificación OpenAPI debe incluir un objeto `paths`.');
  }

  const seguridadGlobal = Array.isArray(doc.security) ? doc.security : [];
  const operaciones = [];

  for (const [ruta, pathItemRaw] of Object.entries(doc.paths)) {
    const pathItem = resolverEsquemaOpenApi(pathItemRaw, doc);
    if (!esObjetoPlano(pathItem)) continue;

    const paramsPath = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const metodo of METODOS_HTTP_OPENAPI) {
      const opRaw = pathItem[metodo];
      if (!esObjetoPlano(opRaw)) continue;

      const paramsOp = Array.isArray(opRaw.parameters) ? opRaw.parameters : [];
      const parametros = [...paramsPath, ...paramsOp].map((p) => resolverEsquemaOpenApi(p, doc));

      operaciones.push({
        ruta,
        metodo: metodo.toUpperCase(),
        metodoLower: metodo,
        operationId: typeof opRaw.operationId === 'string' ? opRaw.operationId.trim() : '',
        summary: typeof opRaw.summary === 'string' ? opRaw.summary.trim() : '',
        description: typeof opRaw.description === 'string' ? opRaw.description.trim() : '',
        security: Array.isArray(opRaw.security) ? opRaw.security : null,
        tieneSeguridadEfectiva: Array.isArray(opRaw.security)
          ? opRaw.security.length > 0
          : seguridadGlobal.length > 0,
        parametros,
        requestBody: esObjetoPlano(opRaw.requestBody)
          ? resolverEsquemaOpenApi(opRaw.requestBody, doc)
          : null,
        responses: esObjetoPlano(opRaw.responses) ? opRaw.responses : {},
      });
    }
  }

  return {
    openapi: version,
    titulo: esObjetoPlano(doc.info) && typeof doc.info.title === 'string' ? doc.info.title : 'API',
    versionApi:
      esObjetoPlano(doc.info) && typeof doc.info.version === 'string' ? doc.info.version : '0.0.0',
    seguridadGlobal,
    operaciones,
    documento: doc,
  };
}

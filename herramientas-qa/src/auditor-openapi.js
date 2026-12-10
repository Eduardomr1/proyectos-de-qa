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

const ORDEN_SEVERIDAD = Object.freeze({ alta: 0, media: 1, baja: 2 });

function crearHallazgo(reglaId, ubicacion, detalle) {
  const regla = REGLAS_OPENAPI[reglaId];
  return {
    regla: regla.id,
    severidad: regla.severidad,
    penalizacion: regla.penalizacion,
    ubicacion,
    detalle,
    sugerencia: regla.sugerencia,
  };
}

function extraerContenidoJson(contenedor, raiz) {
  if (!esObjetoPlano(contenedor) || !esObjetoPlano(contenedor.content)) {
    return null;
  }
  const media =
    contenedor.content['application/json'] ??
    Object.entries(contenedor.content).find(([tipo]) => tipo.includes('json'))?.[1];
  if (!esObjetoPlano(media)) return null;
  return {
    media,
    esquema: esObjetoPlano(media.schema) ? resolverEsquemaOpenApi(media.schema, raiz) : null,
  };
}

function inspeccionarRestriccionesEsquema(esquema, raiz, rutaEsquema, esEntrada, visitados = new Set()) {
  if (!esObjetoPlano(esquema) || esquema._cicloDetectado) return [];
  if (visitados.has(esquema)) return [];

  const siguientes = new Set(visitados);
  siguientes.add(esquema);

  const resuelto = resolverEsquemaOpenApi(esquema, raiz);
  if (!esObjetoPlano(resuelto) || resuelto._cicloDetectado) return [];

  const problemas = [];
  const combinados = [
    ...(Array.isArray(resuelto.allOf) ? resuelto.allOf : []),
    ...(Array.isArray(resuelto.oneOf) ? resuelto.oneOf : []),
    ...(Array.isArray(resuelto.anyOf) ? resuelto.anyOf : []),
  ];

  if (combinados.length > 0) {
    combinados.forEach((sub, idx) => {
      problemas.push(
        ...inspeccionarRestriccionesEsquema(sub, raiz, `${rutaEsquema}[${idx}]`, esEntrada, siguientes),
      );
    });
    return problemas;
  }

  if (resuelto.type === 'object' || esObjetoPlano(resuelto.properties)) {
    const props = esObjetoPlano(resuelto.properties) ? Object.entries(resuelto.properties) : [];
    const tieneProps = props.length > 0;
    const tieneAdditional =
      resuelto.additionalProperties === false || esObjetoPlano(resuelto.additionalProperties);

    if (!tieneProps && !tieneAdditional) {
      problemas.push(`Objeto sin \`properties\` ni \`additionalProperties\` acotado en ${rutaEsquema}.`);
    }

    for (const [nombreProp, subEsquema] of props) {
      problemas.push(
        ...inspeccionarRestriccionesEsquema(
          subEsquema,
          raiz,
          `${rutaEsquema}.${nombreProp}`,
          esEntrada,
          siguientes,
        ),
      );
    }
  } else if (resuelto.type === 'array' && esObjetoPlano(resuelto.items)) {
    problemas.push(
      ...inspeccionarRestriccionesEsquema(
        resuelto.items,
        raiz,
        `${rutaEsquema}[]`,
        esEntrada,
        siguientes,
      ),
    );
  } else if (esEntrada && resuelto.type === 'string') {
    const acotado =
      Number.isFinite(resuelto.maxLength) ||
      Array.isArray(resuelto.enum) ||
      typeof resuelto.pattern === 'string' ||
      typeof resuelto.format === 'string' ||
      resuelto.const !== undefined;
    if (!acotado) {
      problemas.push(
        `Campo string de entrada sin \`maxLength\`, \`enum\`, \`pattern\` o \`format\` en ${rutaEsquema}.`,
      );
    }
  }

  return problemas;
}

/**
 * Audita una especificación OpenAPI 3.x en busca de brechas de seguridad,
 * contratos incompletos, esquemas sin restricciones y deuda documental.
 */
export function auditarEspecificacionOpenApi(entrada, opciones = {}) {
  const spec =
    esObjetoPlano(entrada) && Array.isArray(entrada.operaciones) && esObjetoPlano(entrada.documento)
      ? entrada
      : parsearEspecificacionOpenApi(entrada);

  const rutasPublicas = new Set(opciones.rutasPublicasPermitidas ?? []);
  const hallazgos = [];
  const operationIdsVistos = new Map();

  for (const op of spec.operaciones) {
    const ubicacion = `${op.metodo} ${op.ruta}`;

    if (!op.operationId) {
      hallazgos.push(
        crearHallazgo(
          'operacion-sin-id',
          ubicacion,
          `La operación ${ubicacion} no define \`operationId\`.`,
        ),
      );
    } else if (operationIdsVistos.has(op.operationId)) {
      hallazgos.push(
        crearHallazgo(
          'operation-id-duplicado',
          ubicacion,
          `El \`operationId\` "${op.operationId}" ya fue usado en ${operationIdsVistos.get(op.operationId)}.`,
        ),
      );
    } else {
      operationIdsVistos.set(op.operationId, ubicacion);
    }

    if (
      METODOS_MUTANTES_OPENAPI.has(op.metodoLower) &&
      !op.tieneSeguridadEfectiva &&
      !rutasPublicas.has(op.ruta) &&
      !rutasPublicas.has(ubicacion)
    ) {
      hallazgos.push(
        crearHallazgo(
          'mutacion-sin-seguridad',
          ubicacion,
          `La operación mutante ${ubicacion} no declara esquema de seguridad.`,
        ),
      );
    }

    for (const param of op.parametros) {
      if (!esObjetoPlano(param)) continue;
      const tieneEsquema = esObjetoPlano(param.schema) || esObjetoPlano(param.content);
      if (!tieneEsquema) {
        const nombreParam = typeof param.name === 'string' ? param.name : '(sin nombre)';
        hallazgos.push(
          crearHallazgo(
            'parametro-sin-esquema',
            ubicacion,
            `El parámetro "${nombreParam}" en ${ubicacion} carece de \`schema\` o \`content\`.`,
          ),
        );
      }
    }

    const codigosRespuesta = Object.keys(op.responses);
    const tieneErrorDocumentado = codigosRespuesta.some(
      (codigo) => /^[45]\d\d$/.test(codigo) || /^[45]XX$/i.test(codigo) || codigo === 'default',
    );
    if (!tieneErrorDocumentado) {
      hallazgos.push(
        crearHallazgo(
          'sin-respuestas-error',
          ubicacion,
          `La operación ${ubicacion} no documenta respuestas de error (4xx/5xx/default).`,
        ),
      );
    }

    const cuerpoJson = extraerContenidoJson(op.requestBody, spec.documento);
    if (cuerpoJson?.esquema) {
      const problemasEntrada = inspeccionarRestriccionesEsquema(
        cuerpoJson.esquema,
        spec.documento,
        'requestBody',
        true,
      );
      if (problemasEntrada.length > 0) {
        hallazgos.push(
          crearHallazgo(
            'esquema-sin-restricciones',
            ubicacion,
            problemasEntrada.join(' '),
          ),
        );
      }
    }

    const tieneEjemploBody =
      !cuerpoJson ||
      cuerpoJson.media.example !== undefined ||
      esObjetoPlano(cuerpoJson.media.examples) ||
      cuerpoJson.esquema?.example !== undefined;

    if ((!op.summary && !op.description) || !tieneEjemploBody) {
      const razones = [];
      if (!op.summary && !op.description) razones.push('sin summary/description');
      if (!tieneEjemploBody) razones.push('requestBody sin example/examples');
      hallazgos.push(
        crearHallazgo(
          'endpoint-sin-documentacion',
          ubicacion,
          `La operación ${ubicacion} está incompleta (${razones.join(', ')}).`,
        ),
      );
    }
  }

  hallazgos.sort(
    (a, b) =>
      ORDEN_SEVERIDAD[a.severidad] - ORDEN_SEVERIDAD[b.severidad] ||
      a.ubicacion.localeCompare(b.ubicacion) ||
      a.regla.localeCompare(b.regla),
  );

  const conteoPorSeveridad = { alta: 0, media: 0, baja: 0 };
  let penalizacionTotal = 0;
  for (const h of hallazgos) {
    conteoPorSeveridad[h.severidad] += 1;
    penalizacionTotal += h.penalizacion;
  }

  return {
    openapi: spec.openapi,
    titulo: spec.titulo,
    versionApi: spec.versionApi,
    totalEndpoints: spec.operaciones.length,
    totalHallazgos: hallazgos.length,
    conteoPorSeveridad,
    puntajeCalidad: Math.max(0, 100 - penalizacionTotal),
    hallazgos,
  };
}

function compararEsquemasContrato(esquemaBase, raizBase, esquemaActual, raizActual, contexto, modo, rupturistas, visitados = new Set()) {
  const base = resolverEsquemaOpenApi(esquemaBase, raizBase);
  const actual = resolverEsquemaOpenApi(esquemaActual, raizActual);
  if (!esObjetoPlano(base) || !esObjetoPlano(actual)) return;
  if (base._cicloDetectado || actual._cicloDetectado) return;

  const claveVisita = `${contexto}|${modo}`;
  if (visitados.has(claveVisita)) return;
  const siguientes = new Set(visitados);
  siguientes.add(claveVisita);

  if (typeof base.type === 'string' && typeof actual.type === 'string' && base.type !== actual.type) {
    rupturistas.push({
      tipo: 'tipo-cambiado',
      ubicacion: contexto,
      detalle: `El tipo cambió de "${base.type}" a "${actual.type}".`,
    });
    return;
  }

  if (Array.isArray(base.enum) && Array.isArray(actual.enum)) {
    const actualSet = new Set(actual.enum.map((v) => JSON.stringify(v)));
    const eliminados = base.enum.filter((v) => !actualSet.has(JSON.stringify(v)));
    if (eliminados.length > 0) {
      rupturistas.push({
        tipo: 'enum-restringido',
        ubicacion: contexto,
        detalle: `Se eliminaron valores enum existentes: ${eliminados.join(', ')}.`,
      });
    }
  }

  const propsBase = esObjetoPlano(base.properties) ? base.properties : {};
  const propsActual = esObjetoPlano(actual.properties) ? actual.properties : {};

  if (modo === 'request') {
    const reqBase = new Set(Array.isArray(base.required) ? base.required : []);
    const reqActual = Array.isArray(actual.required) ? actual.required : [];
    for (const campo of reqActual) {
      if (!reqBase.has(campo)) {
        rupturistas.push({
          tipo: 'nuevo-campo-requerido-request',
          ubicacion: `${contexto}.${campo}`,
          detalle: `El campo "${campo}" pasó a ser obligatorio en el payload de entrada.`,
        });
      }
    }
  }

  if (modo === 'response') {
    for (const prop of Object.keys(propsBase)) {
      if (!Object.hasOwn(propsActual, prop)) {
        rupturistas.push({
          tipo: 'propiedad-respuesta-eliminada',
          ubicacion: `${contexto}.${prop}`,
          detalle: `La propiedad de respuesta "${prop}" fue eliminada.`,
        });
      }
    }
  }

  for (const [prop, subBase] of Object.entries(propsBase)) {
    if (Object.hasOwn(propsActual, prop)) {
      compararEsquemasContrato(
        subBase,
        raizBase,
        propsActual[prop],
        raizActual,
        `${contexto}.${prop}`,
        modo,
        rupturistas,
        siguientes,
      );
    }
  }

  if (base.type === 'array' && actual.type === 'array' && base.items && actual.items) {
    compararEsquemasContrato(
      base.items,
      raizBase,
      actual.items,
      raizActual,
      `${contexto}[]`,
      modo,
      rupturistas,
      siguientes,
    );
  }
}

/**
 * Compara una especificación OpenAPI base contra una versión candidata para
 * detectar cambios rupturistas (breaking changes) y evoluciones compatibles.
 */
export function compararEspecificacionesOpenApi(baseEntrada, actualEntrada) {
  const base =
    esObjetoPlano(baseEntrada) && Array.isArray(baseEntrada.operaciones)
      ? baseEntrada
      : parsearEspecificacionOpenApi(baseEntrada);
  const actual =
    esObjetoPlano(actualEntrada) && Array.isArray(actualEntrada.operaciones)
      ? actualEntrada
      : parsearEspecificacionOpenApi(actualEntrada);

  const mapaBase = new Map(base.operaciones.map((op) => [`${op.metodo} ${op.ruta}`, op]));
  const mapaActual = new Map(actual.operaciones.map((op) => [`${op.metodo} ${op.ruta}`, op]));

  const cambiosRupturistas = [];
  const cambiosNoRupturistas = [];

  for (const [clave, opBase] of mapaBase.entries()) {
    const opActual = mapaActual.get(clave);
    if (!opActual) {
      cambiosRupturistas.push({
        tipo: 'endpoint-eliminado',
        ubicacion: clave,
        detalle: `La operación ${clave} existía en la versión base y fue eliminada.`,
      });
      continue;
    }

    const paramsBase = new Map(
      opBase.parametros
        .filter((p) => esObjetoPlano(p) && typeof p.name === 'string')
        .map((p) => [`${p.in ?? 'query'}:${p.name}`, p]),
    );
    for (const paramActual of opActual.parametros) {
      if (!esObjetoPlano(paramActual) || typeof paramActual.name !== 'string') continue;
      const claveParam = `${paramActual.in ?? 'query'}:${paramActual.name}`;
      const paramBase = paramsBase.get(claveParam);
      if (paramActual.required === true && (!paramBase || paramBase.required !== true)) {
        cambiosRupturistas.push({
          tipo: 'nuevo-parametro-requerido',
          ubicacion: `${clave} (${claveParam})`,
          detalle: `El parámetro "${paramActual.name}" (${paramActual.in ?? 'query'}) ahora es obligatorio.`,
        });
      }
    }

    if (opActual.requestBody?.required === true && opBase.requestBody?.required !== true) {
      cambiosRupturistas.push({
        tipo: 'request-body-ahora-requerido',
        ubicacion: clave,
        detalle: `El requestBody en ${clave} pasó a ser obligatorio.`,
      });
    }

    const reqJsonBase = extraerContenidoJson(opBase.requestBody, base.documento);
    const reqJsonActual = extraerContenidoJson(opActual.requestBody, actual.documento);
    if (reqJsonBase?.esquema && reqJsonActual?.esquema) {
      compararEsquemasContrato(
        reqJsonBase.esquema,
        base.documento,
        reqJsonActual.esquema,
        actual.documento,
        `${clave} -> requestBody`,
        'request',
        cambiosRupturistas,
      );
    }

    for (const [codigo, respBaseRaw] of Object.entries(opBase.responses)) {
      if (!/^2\d\d$/.test(codigo)) continue;
      if (!Object.hasOwn(opActual.responses, codigo)) {
        cambiosRupturistas.push({
          tipo: 'respuesta-exitosa-eliminada',
          ubicacion: `${clave} (${codigo})`,
          detalle: `La respuesta exitosa ${codigo} de ${clave} fue eliminada.`,
        });
        continue;
      }

      const respBase = resolverEsquemaOpenApi(respBaseRaw, base.documento);
      const respActual = resolverEsquemaOpenApi(opActual.responses[codigo], actual.documento);
      const respJsonBase = extraerContenidoJson(respBase, base.documento);
      const respJsonActual = extraerContenidoJson(respActual, actual.documento);
      if (respJsonBase?.esquema && respJsonActual?.esquema) {
        compararEsquemasContrato(
          respJsonBase.esquema,
          base.documento,
          respJsonActual.esquema,
          actual.documento,
          `${clave} -> response[${codigo}]`,
          'response',
          cambiosRupturistas,
        );
      }
    }
  }

  for (const clave of mapaActual.keys()) {
    if (!mapaBase.has(clave)) {
      cambiosNoRupturistas.push({
        tipo: 'endpoint-agregado',
        ubicacion: clave,
        detalle: `Nueva operación añadida: ${clave}.`,
      });
    }
  }

  return {
    versionBase: base.versionApi,
    versionActual: actual.versionApi,
    compatible: cambiosRupturistas.length === 0,
    totalCambiosRupturistas: cambiosRupturistas.length,
    totalCambiosNoRupturistas: cambiosNoRupturistas.length,
    cambiosRupturistas,
    cambiosNoRupturistas,
  };
}

/**
 * Evalúa la compuerta de calidad CI para una especificación OpenAPI 3.x,
 * combinando puntaje de calidad, severidad de hallazgos y detección opcional
 * de cambios rupturistas contra una especificación base.
 */
export function evaluarCompuertaOpenApi(especificacion, opciones = {}) {
  const {
    base = undefined,
    minPuntaje = 80,
    maxAltas = 0,
    maxMedias = Infinity,
    maxRupturistas = 0,
    rutasPublicasPermitidas = [],
  } = opciones;

  const auditoria = auditarEspecificacionOpenApi(especificacion, { rutasPublicasPermitidas });
  const comparacion = base !== undefined ? compararEspecificacionesOpenApi(base, especificacion) : null;

  const razonesRechazo = [];
  if (auditoria.puntajeCalidad < minPuntaje) {
    razonesRechazo.push(
      `Puntaje de calidad OpenAPI (${auditoria.puntajeCalidad}/100) inferior al mínimo (${minPuntaje}).`,
    );
  }
  if (auditoria.conteoPorSeveridad.alta > maxAltas) {
    razonesRechazo.push(
      `Hallazgos de severidad alta (${auditoria.conteoPorSeveridad.alta}) superan el máximo (${maxAltas}).`,
    );
  }
  if (auditoria.conteoPorSeveridad.media > maxMedias) {
    razonesRechazo.push(
      `Hallazgos de severidad media (${auditoria.conteoPorSeveridad.media}) superan el máximo (${maxMedias}).`,
    );
  }
  if (comparacion && comparacion.totalCambiosRupturistas > maxRupturistas) {
    razonesRechazo.push(
      `Cambios rupturistas detectados (${comparacion.totalCambiosRupturistas}) superan el máximo (${maxRupturistas}).`,
    );
  }

  return {
    aprobada: razonesRechazo.length === 0,
    razonesRechazo,
    umbrales: { minPuntaje, maxAltas, maxMedias, maxRupturistas },
    auditoria,
    ...(comparacion ? { comparacion } : {}),
  };
}

/**
 * Formatea la evaluación de compuerta OpenAPI (o auditoría directa) en Markdown
 * legible para comentarios de Pull Request.
 */
export function formatearReporteOpenApiMarkdown(evaluacion) {
  const esCompuerta = esObjetoPlano(evaluacion) && esObjetoPlano(evaluacion.auditoria);
  const auditoria = esCompuerta ? evaluacion.auditoria : evaluacion;
  const comparacion = esCompuerta ? evaluacion.comparacion : null;

  const estado = esCompuerta
    ? evaluacion.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : auditoria.conteoPorSeveridad.alta === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const lineas = [
    `## Auditoría OpenAPI (${auditoria.titulo} v${auditoria.versionApi}) — ${estado}`,
    '',
    `- **OpenAPI:** \`${auditoria.openapi}\``,
    `- **Endpoints analizados:** ${auditoria.totalEndpoints}`,
    `- **Puntaje de calidad:** **${auditoria.puntajeCalidad}/100**`,
    `- **Hallazgos:** ${auditoria.totalHallazgos} (Alta: ${auditoria.conteoPorSeveridad.alta} · Media: ${auditoria.conteoPorSeveridad.media} · Baja: ${auditoria.conteoPorSeveridad.baja})`,
  ];

  if (comparacion) {
    lineas.push(
      `- **Compatibilidad vs base (v${comparacion.versionBase}):** ${comparacion.compatible ? 'Compatible' : `${comparacion.totalCambiosRupturistas} cambio(s) rupturista(s)`} · Nuevos endpoints: ${comparacion.totalCambiosNoRupturistas}`,
    );
  }

  if (esCompuerta && evaluacion.razonesRechazo.length > 0) {
    lineas.push('', '### Razones de rechazo', '');
    for (const razon of evaluacion.razonesRechazo) {
      lineas.push(`- ${razon}`);
    }
  }

  if (auditoria.hallazgos.length > 0) {
    lineas.push(
      '',
      '### Hallazgos de especificación',
      '',
      '| Severidad | Regla | Ubicación | Detalle |',
      '| :---: | :--- | :--- | :--- |',
    );
    for (const h of auditoria.hallazgos) {
      lineas.push(
        `| **${h.severidad.toUpperCase()}** | \`${h.regla}\` | \`${h.ubicacion}\` | ${h.detalle.replace(/\|/g, '\\|')} |`,
      );
    }
  }

  if (comparacion && comparacion.cambiosRupturistas.length > 0) {
    lineas.push(
      '',
      '### Cambios rupturistas (Breaking Changes)',
      '',
      '| Tipo | Ubicación | Detalle |',
      '| :--- | :--- | :--- |',
    );
    for (const c of comparacion.cambiosRupturistas) {
      lineas.push(`| \`${c.tipo}\` | \`${c.ubicacion}\` | ${c.detalle.replace(/\|/g, '\\|')} |`);
    }
  }

  return lineas.join('\n');
}




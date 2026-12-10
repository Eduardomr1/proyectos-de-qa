import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  REGLAS_OPENAPI,
  resolverReferenciaLocal,
  resolverEsquemaOpenApi,
  parsearEspecificacionOpenApi,
  auditarEspecificacionOpenApi,
  compararEspecificacionesOpenApi,
  evaluarCompuertaOpenApi,
  formatearReporteOpenApiMarkdown,
} from '../src/index.js';

function crearSpecSaludable() {
  return {
    openapi: '3.0.3',
    info: { title: 'Gestor Tareas API', version: '1.2.0' },
    security: [{ bearerAuth: [] }],
    components: {
      schemas: {
        CrearTareaInput: {
          type: 'object',
          required: ['titulo'],
          additionalProperties: false,
          properties: {
            titulo: { type: 'string', maxLength: 120 },
            prioridad: { type: 'string', enum: ['baja', 'media', 'alta'] },
          },
        },
        TareaResponse: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            titulo: { type: 'string' },
            completada: { type: 'boolean' },
          },
        },
      },
    },
    paths: {
      '/tasks': {
        get: {
          operationId: 'listarTareas',
          summary: 'Lista las tareas paginadas',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              required: false,
              schema: { type: 'integer', minimum: 1, maximum: 100 },
            },
          ],
          responses: {
            200: {
              description: 'Lista paginada',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      items: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/TareaResponse' },
                      },
                    },
                  },
                },
              },
            },
            400: { description: 'Parámetros inválidos' },
          },
        },
        post: {
          operationId: 'crearTarea',
          summary: 'Crea una nueva tarea',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CrearTareaInput' },
                example: { titulo: 'Revisar contrato OpenAPI', prioridad: 'alta' },
              },
            },
          },
          responses: {
            201: {
              description: 'Tarea creada',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/TareaResponse' },
                },
              },
            },
            422: { description: 'Error de validación' },
          },
        },
      },
    },
  };
}

describe('auditor-openapi · Parser y resolución de $ref locales', () => {
  it('resuelve referencias $ref locales y detiene ciclos sin desbordar pila', () => {
    const doc = {
      openapi: '3.1.0',
      info: { title: 'Ciclo', version: '1.0.0' },
      components: {
        schemas: {
          Nodo: {
            type: 'object',
            properties: {
              siguiente: { $ref: '#/components/schemas/Nodo' },
            },
          },
        },
      },
      paths: {},
    };

    const resuelto = resolverReferenciaLocal('#/components/schemas/Nodo', doc);
    assert.equal(resuelto.type, 'object');
    assert.equal(resolverReferenciaLocal('#/no/existe', doc), null);
    assert.equal(resolverReferenciaLocal('https://externo.example/schema.json', doc), null);

    const nodoCiclico = resolverEsquemaOpenApi({ $ref: '#/components/schemas/Nodo' }, doc);
    assert.equal(nodoCiclico.type, 'object');
    const anidado = resolverEsquemaOpenApi(nodoCiclico.properties.siguiente, doc, new Set(['#/components/schemas/Nodo']));
    assert.equal(anidado._cicloDetectado, true);
  });

  it('rechaza entradas vacías, JSON inválido, versiones no-3.x o ausencia de paths', () => {
    assert.throws(() => parsearEspecificacionOpenApi(''), TypeError);
    assert.throws(() => parsearEspecificacionOpenApi('{invalido'), TypeError);
    assert.throws(() => parsearEspecificacionOpenApi({ swagger: '2.0', paths: {} }), TypeError);
    assert.throws(() => parsearEspecificacionOpenApi({ openapi: '3.0.0' }), TypeError);
  });
});

describe('auditor-openapi · Auditoría de seguridad, completitud y calidad', () => {
  it('otorga puntaje 100/100 a una especificación OpenAPI 3.x bien especificada', () => {
    const reporte = auditarEspecificacionOpenApi(JSON.stringify(crearSpecSaludable()));
    assert.equal(reporte.totalEndpoints, 2);
    assert.equal(reporte.totalHallazgos, 0);
    assert.equal(reporte.puntajeCalidad, 100);
    assert.deepEqual(reporte.conteoPorSeveridad, { alta: 0, media: 0, baja: 0 });
  });

  it('detecta mutaciones sin seguridad, parámetros sin schema, operationId duplicado y esquemas laxos', () => {
    const specDeficiente = {
      openapi: '3.0.1',
      info: { title: 'API Frágil', version: '0.1.0' },
      paths: {
        '/users': {
          post: {
            operationId: 'dupOp',
            parameters: [{ name: 'tenant', in: 'header' }],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      nombre: { type: 'string' },
                      metadata: { type: 'object' },
                    },
                  },
                },
              },
            },
            responses: { 200: { description: 'OK' } },
          },
        },
        '/orders': {
          delete: {
            operationId: 'dupOp',
            summary: 'Elimina orden',
            responses: { 204: { description: 'Eliminada' }, 404: { description: 'No encontrada' } },
          },
          get: {
            responses: { 200: { description: 'OK' }, 500: { description: 'Error' } },
          },
        },
      },
    };

    const reporte = auditarEspecificacionOpenApi(specDeficiente);
    const reglas = new Set(reporte.hallazgos.map((h) => h.regla));

    assert.ok(reglas.has(REGLAS_OPENAPI['mutacion-sin-seguridad'].id));
    assert.ok(reglas.has(REGLAS_OPENAPI['parametro-sin-esquema'].id));
    assert.ok(reglas.has(REGLAS_OPENAPI['sin-respuestas-error'].id));
    assert.ok(reglas.has(REGLAS_OPENAPI['operation-id-duplicado'].id));
    assert.ok(reglas.has(REGLAS_OPENAPI['esquema-sin-restricciones'].id));
    assert.ok(reglas.has(REGLAS_OPENAPI['operacion-sin-id'].id));
    assert.ok(reglas.has(REGLAS_OPENAPI['endpoint-sin-documentacion'].id));
    assert.ok(reporte.conteoPorSeveridad.alta >= 3);
    assert.ok(reporte.puntajeCalidad < 50);
  });

  it('respeta rutasPublicasPermitidas para endpoints públicos como /auth/login', () => {
    const spec = {
      openapi: '3.0.3',
      info: { title: 'Auth API', version: '1.0.0' },
      paths: {
        '/auth/login': {
          post: {
            operationId: 'loginUsuario',
            summary: 'Autentica credenciales',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { email: { type: 'string', format: 'email' } },
                  },
                  example: { email: 'qa@ejemplo.com' },
                },
              },
            },
            responses: { 200: { description: 'OK' }, 401: { description: 'No autorizado' } },
          },
        },
      },
    };

    const sinExcepcion = auditarEspecificacionOpenApi(spec);
    assert.equal(sinExcepcion.conteoPorSeveridad.alta, 1);

    const conExcepcion = auditarEspecificacionOpenApi(spec, {
      rutasPublicasPermitidas: ['/auth/login'],
    });
    assert.equal(conExcepcion.conteoPorSeveridad.alta, 0);
    assert.equal(conExcepcion.puntajeCalidad, 100);
  });
});

describe('auditor-openapi · Detector de drift, compuerta CI y Markdown', () => {
  it('detecta cambios rupturistas (endpoint eliminado, campo requerido nuevo, tipo cambiado, enum restringido y propiedad eliminada)', () => {
    const base = crearSpecSaludable();
    const candidata = crearSpecSaludable();

    // 1. Nuevo campo obligatorio en requestBody + enum restringido
    candidata.components.schemas.CrearTareaInput.required.push('descripcion');
    candidata.components.schemas.CrearTareaInput.properties.descripcion = {
      type: 'string',
      maxLength: 200,
    };
    candidata.components.schemas.CrearTareaInput.properties.prioridad.enum = ['baja', 'media'];

    // 2. Propiedad eliminada + cambio de tipo en respuesta
    delete candidata.components.schemas.TareaResponse.properties.completada;
    candidata.components.schemas.TareaResponse.properties.id.type = 'integer';

    // 3. Nuevo parámetro requerido en GET /tasks
    candidata.paths['/tasks'].get.parameters.push({
      name: 'workspaceId',
      in: 'query',
      required: true,
      schema: { type: 'string' },
    });

    // 4. Endpoint nuevo compatible
    candidata.paths['/health'] = {
      get: {
        operationId: 'healthCheck',
        summary: 'Estado del servicio',
        responses: { 200: { description: 'OK' }, 503: { description: 'Caído' } },
      },
    };

    const diff = compararEspecificacionesOpenApi(base, candidata);
    assert.equal(diff.compatible, false);
    assert.equal(diff.totalCambiosNoRupturistas, 1);

    const tipos = new Set(diff.cambiosRupturistas.map((c) => c.tipo));
    assert.ok(tipos.has('nuevo-campo-requerido-request'));
    assert.ok(tipos.has('enum-restringido'));
    assert.ok(tipos.has('propiedad-respuesta-eliminada'));
    assert.ok(tipos.has('tipo-cambiado'));
    assert.ok(tipos.has('nuevo-parametro-requerido'));
  });

  it('evalúa compuerta CI y genera reporte Markdown legible para Pull Requests', () => {
    const base = crearSpecSaludable();
    const okGate = evaluarCompuertaOpenApi(base, { base, minPuntaje: 95 });
    assert.equal(okGate.aprobada, true);
    assert.equal(okGate.razonesRechazo.length, 0);

    const mdOk = formatearReporteOpenApiMarkdown(okGate);
    assert.match(mdOk, /Auditoría OpenAPI \(Gestor Tareas API v1\.2\.0\) — APROBADA/);
    assert.match(mdOk, /\*\*100\/100\*\*/);

    const rota = crearSpecSaludable();
    delete rota.paths['/tasks'].post;

    const failGate = evaluarCompuertaOpenApi(rota, { base, maxRupturistas: 0 });
    assert.equal(failGate.aprobada, false);
    assert.ok(failGate.razonesRechazo.some((r) => r.includes('Cambios rupturistas')));

    const mdFail = formatearReporteOpenApiMarkdown(failGate);
    assert.match(mdFail, /RECHAZADA/);
    assert.match(mdFail, /endpoint-eliminado/);
  });
});

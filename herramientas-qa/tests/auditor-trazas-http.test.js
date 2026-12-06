import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  REGLAS_TRAZAS_HTTP,
  parsearTrazaHttp,
  auditarTrazasHttp,
  evaluarCompuertaTrazasHttp,
  formatearReporteTrazasHttpMarkdown,
} from '../src/index.js';

function crearEntradaHar({
  url = 'https://app.ejemplo.com/api/tasks',
  method = 'GET',
  status = 200,
  mimeType = 'application/json',
  size = 512,
  transferSize = 256,
  time = 120,
  wait = 45,
  startedDateTime = '2026-12-05T18:00:00.000Z',
  headers = [
    { name: 'Content-Type', value: mimeType },
    { name: 'Content-Encoding', value: 'gzip' },
  ],
  requestHeaders = [],
  postData,
  redirectURL = '',
  resourceType,
  _error,
} = {}) {
  return {
    startedDateTime,
    time,
    ...(resourceType ? { _resourceType: resourceType } : {}),
    ...(_error ? { _error } : {}),
    request: {
      method,
      url,
      headers: requestHeaders,
      ...(postData ? { postData } : {}),
    },
    response: {
      status,
      statusText: status === 200 ? 'OK' : '',
      headers,
      redirectURL,
      _transferSize: transferSize,
      content: {
        size,
        mimeType,
      },
    },
    timings: {
      blocked: 5,
      dns: 5,
      connect: 10,
      send: 5,
      wait,
      receive: Math.max(0, time - wait - 25),
    },
  };
}

describe('auditor-trazas-http · Parser HAR 1.2 y Normalización', () => {
  it('parsea objeto HAR 1.2, JSON string y arreglo plano de entradas', () => {
    const har = {
      log: {
        version: '1.2',
        entries: [
          crearEntradaHar({
            url: 'https://app.ejemplo.com/',
            mimeType: 'text/html',
            resourceType: 'document',
            time: 180,
            wait: 60,
          }),
          crearEntradaHar({
            url: 'https://app.ejemplo.com/app.js',
            mimeType: 'application/javascript',
            headers: [
              { name: 'Content-Type', value: 'application/javascript' },
              { name: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
              { name: 'Content-Encoding', value: 'br' },
            ],
            time: 90,
            wait: 20,
          }),
        ],
      },
    };

    const desdeObjeto = parsearTrazaHttp(har);
    const desdeJson = parsearTrazaHttp(JSON.stringify(har));
    const desdeArreglo = parsearTrazaHttp(har.log.entries);

    assert.equal(desdeObjeto.length, 2);
    assert.equal(desdeJson.length, 2);
    assert.equal(desdeArreglo.length, 2);
    assert.equal(desdeObjeto[0].tipoRecurso, 'document');
    assert.equal(desdeObjeto[1].tipoRecurso, 'script');
    assert.equal(desdeObjeto[1].esquema, 'https');
  });

  it('rechaza entradas vacias, JSON corrupto y estructuras HAR no reconocidas', () => {
    assert.throws(() => parsearTrazaHttp('   '), /vacía/);
    assert.throws(() => parsearTrazaHttp('{invalido'), SyntaxError);
    assert.throws(() => parsearTrazaHttp({ foo: 'bar' }), TypeError);
    assert.throws(() => parsearTrazaHttp({ log: { entries: [] } }), /no contiene entradas/);
    assert.throws(() => parsearTrazaHttp([{ request: {} }]), /URL válida/);
  });

  it('expone catalogo inmutable de reglas de trazas HTTP', () => {
    assert.ok(Object.isFrozen(REGLAS_TRAZAS_HTTP));
    assert.equal(REGLAS_TRAZAS_HTTP['peticion-fallida-http'].severidad, 'alta');
    assert.equal(REGLAS_TRAZAS_HTTP['peticion-duplicada-n-mas-1'].severidad, 'media');
  });
});

describe('auditor-trazas-http · Detección de Antipatrones E2E y Métricas', () => {
  it('calcula percentiles P50-P99, ahorro por compresion y desglose saludable sin hallazgos', () => {
    const trazaLimpia = {
      log: {
        version: '1.2',
        entries: [
          crearEntradaHar({
            url: 'https://app.ejemplo.com/',
            mimeType: 'text/html',
            size: 12000,
            transferSize: 3000,
            time: 100,
            wait: 40,
            startedDateTime: '2026-12-05T18:00:00.000Z',
          }),
          crearEntradaHar({
            url: 'https://app.ejemplo.com/assets/main.js',
            mimeType: 'application/javascript',
            size: 40000,
            transferSize: 10000,
            time: 150,
            wait: 50,
            startedDateTime: '2026-12-05T18:00:00.100Z',
            headers: [
              { name: 'Content-Type', value: 'application/javascript' },
              { name: 'Content-Encoding', value: 'br' },
              { name: 'Cache-Control', value: 'public, max-age=86400' },
            ],
          }),
          crearEntradaHar({
            url: 'https://app.ejemplo.com/api/tasks',
            mimeType: 'application/json',
            size: 4000,
            transferSize: 1000,
            time: 200,
            wait: 70,
            startedDateTime: '2026-12-05T18:00:00.300Z',
          }),
          crearEntradaHar({
            url: 'https://app.ejemplo.com/api/profile',
            mimeType: 'application/json',
            size: 2000,
            transferSize: 500,
            time: 250,
            wait: 80,
            startedDateTime: '2026-12-05T18:00:00.600Z',
          }),
        ],
      },
    };

    const reporte = auditarTrazasHttp(trazaLimpia);
    assert.equal(reporte.totalPeticiones, 4);
    assert.equal(reporte.metricas.exitosas, 4);
    assert.equal(reporte.metricas.fallidas, 0);
    assert.equal(reporte.metricas.duplicadas, 0);
    assert.equal(reporte.metricas.latenciaMs.p50, 175);
    assert.equal(reporte.metricas.latenciaMs.p95, 242.5);
    assert.equal(reporte.metricas.ahorroCompresionPorc, 75);
    assert.equal(reporte.metricas.duracionVentanaMs, 850);
    assert.equal(reporte.puntajeSaludRed, 100);
    assert.equal(reporte.resumenHallazgos.total, 0);
    assert.equal(reporte.cuellosDeBotella[0].url, 'https://app.ejemplo.com/api/profile');
  });

  it('detecta errores HTTP 4xx/5xx/status 0, secretos en URL, contenido mixto y TTFB lento', () => {
    const traza = [
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/orders?api_key=secreto123&page=1',
        status: 500,
        time: 2300,
        wait: 1200,
      }),
      crearEntradaHar({
        url: 'http://cdn.inseguro.com/widget.js',
        mimeType: 'application/javascript',
        status: 200,
        headers: [
          { name: 'Content-Type', value: 'application/javascript' },
          { name: 'Cache-Control', value: 'max-age=3600' },
        ],
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/abort',
        status: 0,
        _error: 'net::ERR_ABORTED',
        time: 50,
        wait: 0,
      }),
      // Localhost HTTP debe ignorarse por defecto en contenido mixto
      crearEntradaHar({
        url: 'http://localhost:3000/health',
        status: 200,
        time: 20,
        wait: 10,
      }),
    ];

    const reporte = auditarTrazasHttp(traza);
    const reglas = reporte.hallazgos.map((h) => h.regla);

    assert.equal(reporte.metricas.fallidas, 2);
    assert.equal(reporte.metricas.errores5xx, 1);
    assert.equal(reporte.metricas.erroresRed, 1);
    assert.ok(reglas.includes('peticion-fallida-http'));
    assert.ok(reglas.includes('secreto-en-query-url'));
    assert.ok(reglas.includes('contenido-mixto-http'));
    assert.ok(reglas.includes('latencia-ttfb-lenta'));
    assert.equal(reporte.hallazgos.filter((h) => h.regla === 'contenido-mixto-http').length, 1);
  });

  it('detecta llamadas duplicadas N+1 dentro de la ventana y respeta llamadas separadas fuera de ventana', () => {
    const traza = [
      // Mismo endpoint llamado 3 veces en 400ms (N+1)
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/users/42',
        startedDateTime: '2026-12-05T18:00:00.000Z',
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/users/42',
        startedDateTime: '2026-12-05T18:00:00.150Z',
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/users/42',
        startedDateTime: '2026-12-05T18:00:00.350Z',
      }),
      // Polling separado por 10s (fuera de ventana 2000ms) -> no es N+1
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/status',
        startedDateTime: '2026-12-05T18:00:00.000Z',
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/status',
        startedDateTime: '2026-12-05T18:00:10.000Z',
      }),
      // POST con distinto payload -> no debe marcarse duplicado
      crearEntradaHar({
        url: 'https://app.ejemplo.com/graphql',
        method: 'POST',
        postData: { text: '{"query":"{ me { id } }"}' },
        startedDateTime: '2026-12-05T18:00:01.000Z',
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/graphql',
        method: 'POST',
        postData: { text: '{"query":"{ tasks { id } }"}' },
        startedDateTime: '2026-12-05T18:00:01.100Z',
      }),
    ];

    const reporte = auditarTrazasHttp(traza, { ventanaDuplicadosMs: 2000 });
    assert.equal(reporte.metricas.duplicadas, 2);
    const dups = reporte.hallazgos.filter((h) => h.regla === 'peticion-duplicada-n-mas-1');
    assert.equal(dups.length, 1);
    assert.equal(dups[0].repeticiones, 3);
  });

  it('detecta payloads sin compresion, activos estaticos sin cache y cadenas de redireccion', () => {
    const traza = [
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/catalogo',
        mimeType: 'application/json',
        size: 32768,
        transferSize: 32768,
        headers: [{ name: 'Content-Type', value: 'application/json' }],
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/styles/app.css',
        mimeType: 'text/css',
        size: 1024,
        transferSize: 512,
        headers: [
          { name: 'Content-Type', value: 'text/css' },
          { name: 'Content-Encoding', value: 'gzip' },
          { name: 'Cache-Control', value: 'no-store' },
        ],
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/old',
        status: 301,
        redirectURL: 'https://app.ejemplo.com/v2',
        headers: [{ name: 'Location', value: 'https://app.ejemplo.com/v2' }],
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/v2',
        status: 302,
        redirectURL: 'https://app.ejemplo.com/final',
        headers: [{ name: 'Location', value: 'https://app.ejemplo.com/final' }],
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/final',
        status: 200,
        mimeType: 'text/html',
      }),
    ];

    const reporte = auditarTrazasHttp(traza);
    const reglas = reporte.hallazgos.map((h) => h.regla);
    assert.ok(reglas.includes('respuesta-sin-compresion'));
    assert.ok(reglas.includes('recurso-estatico-sin-cache'));
    assert.ok(reglas.includes('cadena-redireccion-http'));
    assert.equal(reporte.metricas.redirecciones, 2);
  });
});

describe('auditor-trazas-http · Compuerta CI y Reporte Markdown', () => {
  it('aprueba y rechaza compuerta segun umbrales y genera Markdown legible', () => {
    const trazaConProblemas = [
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/fail?token=abc',
        status: 503,
        time: 2100,
        wait: 1100,
      }),
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/fail?token=abc',
        status: 503,
        time: 1900,
        wait: 950,
      }),
    ];

    const rechazada = evaluarCompuertaTrazasHttp(trazaConProblemas, {
      maxErroresHttp: 0,
      maxDuplicadas: 0,
      maxP95Ms: 1500,
      maxTtfbP95Ms: 800,
      minPuntaje: 80,
    });

    assert.equal(rechazada.aprobada, false);
    assert.ok(rechazada.violaciones.length >= 4);

    const mdRechazada = formatearReporteTrazasHttpMarkdown(rechazada);
    assert.match(mdRechazada, /Auditoría de Trazas HTTP \(HAR\) — \*\*RECHAZADA\*\*/);
    assert.match(mdRechazada, /Violaciones de Compuerta/);
    assert.match(mdRechazada, /Principales Cuellos de Botella/);
    assert.match(mdRechazada, /secreto-en-query-url/);

    const trazaSana = [
      crearEntradaHar({
        url: 'https://app.ejemplo.com/api/ok',
        status: 200,
        time: 120,
        wait: 40,
      }),
    ];
    const aprobada = evaluarCompuertaTrazasHttp(trazaSana);
    assert.equal(aprobada.aprobada, true);
    assert.equal(aprobada.violaciones.length, 0);
    const mdAprobada = formatearReporteTrazasHttpMarkdown(aprobada);
    assert.match(mdAprobada, /APROBADA/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calcularPercentil } from '../src/analizador-estabilidad.js';
import {
  parsearMuestrasRendimiento,
  calcularApdex,
  analizarRendimiento,
  evaluarPresupuestoRendimiento,
  compararRendimientoContraLineaBase,
  formatearReporteRendimientoMarkdown,
} from '../src/evaluador-rendimiento.js';

describe('evaluador-rendimiento · Parsing de muestras JSON, columnares y CSV k6', () => {
  it('normaliza arreglos numericos, objetos de muestra y formatos columnares latenciasMs/statusHttp/timestampMs', () => {
    const desdeNumeros = parsearMuestrasRendimiento([100, 250, 400]);
    assert.equal(desdeNumeros.length, 3);
    assert.deepEqual(desdeNumeros[0], {
      latenciaMs: 100,
      statusHttp: 200,
      timestampMs: null,
      exitosa: true,
      endpoint: null,
    });

    const desdeColumnar = parsearMuestrasRendimiento({
      latenciasMs: [120, 340, 85],
      statusHttp: [200, 503, 201],
      timestampMs: [1000, 1500, 2000],
      endpoints: ['/api/tasks', '/api/tasks', '/api/health'],
    });
    assert.equal(desdeColumnar.length, 3);
    assert.equal(desdeColumnar[1].statusHttp, 503);
    assert.equal(desdeColumnar[1].exitosa, false);
    assert.equal(desdeColumnar[2].endpoint, '/api/health');
  });

  it('parsea flujos NDJSON de k6 filtrando http_req_duration y detectando errores por status o tags', () => {
    const ndjsonK6 = [
      JSON.stringify({
        type: 'Metric',
        metric: 'http_req_duration',
        data: { name: 'http_req_duration', type: 'trend' },
      }),
      JSON.stringify({
        type: 'Point',
        metric: 'http_req_duration',
        data: {
          time: '2026-11-22T10:00:00.000Z',
          value: 84.567,
          tags: { status: '200', expected_response: 'true', url: '/tasks' },
        },
      }),
      JSON.stringify({
        type: 'Point',
        metric: 'http_reqs',
        data: { time: '2026-11-22T10:00:00.100Z', value: 1, tags: { status: '200' } },
      }),
      JSON.stringify({
        type: 'Point',
        metric: 'http_req_duration',
        data: {
          time: '2026-11-22T10:00:01.000Z',
          value: 195.2,
          tags: { status: '502', expected_response: 'false', url: '/tasks' },
        },
      }),
    ].join('\n');

    const muestras = parsearMuestrasRendimiento(ndjsonK6);
    assert.equal(muestras.length, 2);
    assert.equal(muestras[0].latenciaMs, 84.57);
    assert.equal(muestras[0].exitosa, true);
    assert.equal(muestras[1].statusHttp, 502);
    assert.equal(muestras[1].exitosa, false);
    assert.equal(muestras[1].timestampMs - muestras[0].timestampMs, 1000);
  });

  it('parsea CSV generico con BOM y CSV estilo k6 convirtiendo timestamps Unix en segundos', () => {
    const csvGenerico = '\uFEFFlatenciaMs,statusHttp,timestampMs,endpoint\n110,200,0,"/api/a,b"\n240,500,500,/api/c\n';
    const gen = parsearMuestrasRendimiento(csvGenerico);
    assert.equal(gen.length, 2);
    assert.equal(gen[0].endpoint, '/api/a,b');
    assert.equal(gen[1].exitosa, false);

    const csvK6 = [
      'metric_name,timestamp,metric_value,expected_response,error,status,url',
      'http_reqs,1700000000,1,,,200,/health',
      'http_req_duration,1700000000,42.5,true,,200,/health',
      'http_req_duration,1700000002,180.0,false,timeout,,/orders',
    ].join('\n');
    const k6 = parsearMuestrasRendimiento(csvK6);
    assert.equal(k6.length, 2);
    assert.equal(k6[0].timestampMs, 1700000000000);
    assert.equal(k6[1].timestampMs, 1700000002000);
    assert.equal(k6[1].statusHttp, 0);
    assert.equal(k6[1].exitosa, false);
  });

  it('rechaza entradas malformadas con errores tipados y preserva RangeError en JSON con latencia invalida', () => {
    assert.throws(() => parsearMuestrasRendimiento(null), TypeError);
    assert.throws(
      () => parsearMuestrasRendimiento({ latenciasMs: [100, 200], statusHttp: [200] }),
      RangeError
    );
    assert.throws(() => parsearMuestrasRendimiento('{"latenciasMs": [10, -1]}'), RangeError);
    assert.throws(() => parsearMuestrasRendimiento('colA,colB\n1,2'), /columna de latencia/);
    assert.throws(() => parsearMuestrasRendimiento('{json roto'), SyntaxError);
  });
});

describe('evaluador-rendimiento · Percentiles, Dispersion, RPS y Apdex [T, 4T]', () => {
  it('calcula percentiles P50-P99 consistentes con calcularPercentil, desviacion estandar y CV', () => {
    const latenciasMs = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    const timestampMs = [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000];
    const metricas = analizarRendimiento({ latenciasMs, timestampMs }, { umbralSatisfaccionMs: 500 });

    assert.equal(metricas.totalMuestras, 10);
    assert.equal(metricas.latenciaMs.p50, calcularPercentil(latenciasMs, 50));
    assert.equal(metricas.latenciaMs.p90, calcularPercentil(latenciasMs, 90));
    assert.equal(metricas.latenciaMs.p95, calcularPercentil(latenciasMs, 95));
    assert.equal(metricas.latenciaMs.p99, calcularPercentil(latenciasMs, 99));
    assert.equal(metricas.latenciaMs.minimo, 100);
    assert.equal(metricas.latenciaMs.maximo, 1000);
    assert.equal(metricas.latenciaMs.promedio, 550);
    assert.equal(metricas.latenciaMs.desviacionEstandar, 287.23);
    assert.equal(metricas.latenciaMs.coeficienteVariacion, 0.5222);
    assert.equal(metricas.latenciaMs.coeficienteVariacionPorc, 52.22);
    assert.equal(metricas.rps, 10);
    assert.equal(metricas.fuenteDuracion, 'timestamps');
  });

  it('calcula RPS usando duracion explicita o latencia acumulada cuando faltan timestamps', () => {
    const conExplicita = analizarRendimiento(
      { latenciasMs: [50, 50, 50, 50], duracionTotalMs: 2000 }
    );
    assert.equal(conExplicita.fuenteDuracion, 'explicita');
    assert.equal(conExplicita.rps, 2);

    const sinTimestamps = analizarRendimiento([250, 250, 250, 250]);
    assert.equal(sinTimestamps.fuenteDuracion, 'latencia-acumulada');
    assert.equal(sinTimestamps.duracionVentanaMs, 1000);
    assert.equal(sinTimestamps.rps, 4);

    const vacio = analizarRendimiento([]);
    assert.equal(vacio.totalMuestras, 0);
    assert.equal(vacio.rps, 0);
    assert.equal(vacio.apdex.clasificacion, 'sin-datos');
  });

  it('aplica estrictamente Apdex [T, 4T] clasificando peticiones fallidas rapidas como frustradas', () => {
    // T = 200 ms, 4T = 800 ms
    // #1: 150ms OK -> Satisfied
    // #2: 200ms OK (frontera T) -> Satisfied
    // #3: 500ms OK -> Tolerated
    // #4: 800ms OK (frontera 4T) -> Tolerated
    // #5: 801ms OK -> Frustrated
    // #6: 12ms HTTP 500 -> Frustrated aunque latencia <= T
    const apdex = calcularApdex(
      [
        { latenciaMs: 150, statusHttp: 200 },
        { latenciaMs: 200, statusHttp: 204 },
        { latenciaMs: 500, statusHttp: 200 },
        { latenciaMs: 800, statusHttp: 200 },
        { latenciaMs: 801, statusHttp: 200 },
        { latenciaMs: 12, statusHttp: 500 },
      ],
      200
    );

    assert.equal(apdex.umbralSatisfaccionMs, 200);
    assert.equal(apdex.umbralToleranciaMs, 800);
    assert.equal(apdex.satisfechas, 2);
    assert.equal(apdex.toleradas, 2);
    assert.equal(apdex.frustradas, 2);
    // (2 + 0.5 * 2) / 6 = 3 / 6 = 0.5
    assert.equal(apdex.puntaje, 0.5);
    assert.equal(apdex.clasificacion, 'pobre');
  });

  it('contabiliza errores por codigo y permite tolerar 4xx cuando incluir4xxComoError es false', () => {
    const muestras = [
      { latenciaMs: 90, statusHttp: 200 },
      { latenciaMs: 110, statusHttp: 404 },
      { latenciaMs: 120, statusHttp: 500 },
    ];
    const estricto = analizarRendimiento(muestras);
    assert.equal(estricto.fallidas, 2);
    assert.equal(estricto.tasaErroresPorc, 66.67);
    assert.deepEqual(estricto.erroresPorCodigo, { 404: 1, 500: 1 });

    const solo5xx = analizarRendimiento(muestras, { incluir4xxComoError: false });
    assert.equal(solo5xx.fallidas, 1);
    assert.equal(solo5xx.tasaErroresPorc, 33.33);
    assert.deepEqual(solo5xx.erroresPorCodigo, { 500: 1 });
  });
});

describe('evaluador-rendimiento · Compuerta SLA, Regresion contra Linea Base y Markdown', () => {
  it('aprueba la compuerta de presupuesto cuando P95, P99, errores, Apdex y RPS cumplen umbrales', () => {
    const muestras = {
      latenciasMs: [90, 110, 130, 150, 180, 210, 240, 260, 290, 320],
      timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
    };
    const gate = evaluarPresupuestoRendimiento(muestras, {
      maxP95Ms: 350,
      maxP99Ms: 400,
      maxTasaErroresPorc: 0,
      minApdex: 0.95,
      minRps: 10,
      umbralSatisfaccionMs: 350,
    });

    assert.equal(gate.aprobada, true);
    assert.deepEqual(gate.infracciones, []);
    assert.equal(gate.metricas.apdex.clasificacion, 'excelente');
  });

  it('rechaza la compuerta detallando cada infraccion de P95, P99, errores, Apdex y RPS', () => {
    const gate = evaluarPresupuestoRendimiento(
      {
        latenciasMs: [100, 600, 1200, 2500],
        statusHttp: [200, 200, 500, 200],
        timestampMs: [0, 500, 1000, 2000],
      },
      {
        maxP95Ms: 800,
        maxP99Ms: 1500,
        maxTasaErroresPorc: 5,
        minApdex: 0.85,
        minRps: 10,
        umbralSatisfaccionMs: 300,
      }
    );

    assert.equal(gate.aprobada, false);
    assert.equal(gate.infracciones.length, 5);
    assert.ok(gate.infracciones.some((msg) => msg.includes('P95')));
    assert.ok(gate.infracciones.some((msg) => msg.includes('P99')));
    assert.ok(gate.infracciones.some((msg) => msg.includes('Tasa de errores')));
    assert.ok(gate.infracciones.some((msg) => msg.includes('Apdex')));
    assert.ok(gate.infracciones.some((msg) => msg.includes('Throughput')));

    const gateVacio = evaluarPresupuestoRendimiento([]);
    assert.equal(gateVacio.aprobada, false);
    assert.match(gateVacio.infracciones[0], /No se encontraron muestras/);
  });

  it('detecta regresiones de P95/P99 y caidas de Apdex contra linea base respetando tolerancias', () => {
    const base = {
      latenciasMs: [100, 120, 140, 160, 180, 200, 210, 220, 240, 250],
      timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
    };

    // Caso 1: dentro de tolerancia (+5% latencias, sin caida Apdex)
    const estable = {
      latenciasMs: [100, 120, 140, 160, 180, 200, 215, 225, 245, 260],
      timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
    };
    const sinRegresion = compararRendimientoContraLineaBase(estable, base, {
      toleranciaP95Porc: 10,
      toleranciaP99Porc: 15,
      toleranciaApdex: 0.05,
      umbralSatisfaccionMs: 250,
    });
    assert.equal(sinRegresion.sinRegresion, true);
    assert.equal(sinRegresion.regresiones.length, 0);

    // Caso 2: regresion fuerte en P95, P99 y caida de Apdex (T=200ms)
    const degradado = {
      latenciasMs: [150, 220, 350, 480, 600, 750, 900, 1100, 1300, 1600],
      statusHttp: [200, 200, 200, 200, 200, 200, 200, 200, 500, 500],
      timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
    };
    const conRegresion = compararRendimientoContraLineaBase(degradado, base, {
      toleranciaP95Porc: 10,
      toleranciaP99Porc: 15,
      toleranciaApdex: 0.05,
      umbralSatisfaccionMs: 200,
    });
    assert.equal(conRegresion.sinRegresion, false);
    assert.equal(conRegresion.regresionP95, true);
    assert.equal(conRegresion.regresionP99, true);
    assert.equal(conRegresion.caidaApdex, true);
    assert.equal(conRegresion.regresiones.length, 3);
  });

  it('maneja exactitud de punto flotante en frontera de toleranciaApdex y formatea reporte Markdown', () => {
    const base = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100]; // Apdex = 1.0 (T=200)
    const actual = [100, 100, 100, 100, 100, 100, 100, 100, 100, 300]; // Apdex = 0.95 (delta -0.05)
    const frontera = compararRendimientoContraLineaBase(actual, base, {
      toleranciaP95Porc: 200,
      toleranciaP99Porc: 200,
      toleranciaApdex: 0.05,
      umbralSatisfaccionMs: 200,
    });
    assert.equal(frontera.caidaApdex, false);

    const evaluacion = evaluarPresupuestoRendimiento(
      { latenciasMs: [100, 800], statusHttp: [200, 500] },
      { maxP95Ms: 300, umbralSatisfaccionMs: 200 }
    );
    const md = formatearReporteRendimientoMarkdown({
      ...evaluacion,
      aprobada: false,
      comparativaBase: frontera,
    });

    assert.match(md, /Compuerta de Rendimiento QA: RECHAZADA/);
    assert.match(md, /Apdex Score \(T=200 ms\)/);
    assert.match(md, /Comparativa contra Línea Base/);
    assert.match(md, /Infracciones Detectadas/);

    const mdDirecto = formatearReporteRendimientoMarkdown(analizarRendimiento([80, 120, 150]));
    assert.match(mdDirecto, /^## Reporte de Rendimiento QA/m);
  });
});

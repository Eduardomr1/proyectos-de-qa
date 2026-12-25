import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUTA_CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function correrCli(argumentos) {
  try {
    const stdout = execFileSync(process.execPath, [RUTA_CLI, ...argumentos], {
      encoding: 'utf8',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

describe('cli · Integracion de linea de comandos herramientas-qa', () => {
  it('despliega menu de ayuda con --help y codigo de salida 0', () => {
    const res = correrCli(['--help']);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /herramientas-qa/);
    assert.match(res.stdout, /validar-contrato/);
    assert.match(res.stdout, /evaluar-rendimiento/);
    assert.match(res.stdout, /auditar-tests/);
    assert.match(res.stdout, /auditar-har/);
    assert.match(res.stdout, /auditar-openapi/);
    assert.match(res.stdout, /auditar-i18n/);
    assert.match(res.stdout, /auditar-privacidad/);
    assert.match(res.stdout, /auditar-resiliencia-red/);
  });

  it('exporta JSON valido para limites-texto, credenciales y vectores-owasp', () => {
    const limites = correrCli(['limites-texto', '--min', '1', '--max', '50']);
    assert.equal(limites.status, 0);
    const tabla = JSON.parse(limites.stdout);
    assert.ok(Array.isArray(tabla));
    assert.ok(tabla.some((c) => c.longitud === 51 && c.validoEsperado === false));

    const cred = correrCli(['credenciales', '--seed', 'ci-seed-77', '--email', 'mayusculas']);
    assert.equal(cred.status, 0);
    const datosCred = JSON.parse(cred.stdout);
    assert.equal(datosCred.email, datosCred.email.toUpperCase());

    const owasp = correrCli(['vectores-owasp', '--categoria', 'API2:2023-Auth']);
    assert.equal(owasp.status, 0);
    assert.equal(JSON.parse(owasp.stdout).length, 4);
  });

  it('retorna codigo 0 en contratos/reportes validos y codigo 1 cuando falla la compuerta', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-'));
    try {
      const archivoContratoOk = join(dirTemporal, 'salud-ok.json');
      writeFileSync(
        archivoContratoOk,
        JSON.stringify({
          status: 200,
          headers: { 'Content-Type': 'application/json' },
          tiempoMs: 18,
          cuerpo: { status: 'ok' },
        }),
        'utf8'
      );

      const okContrato = correrCli([
        'validar-contrato',
        '--contrato',
        'salud',
        '--archivo',
        archivoContratoOk,
      ]);
      assert.equal(okContrato.status, 0);
      assert.equal(JSON.parse(okContrato.stdout).valido, true);

      const archivoReporteFlaky = join(dirTemporal, 'playwright-flaky.json');
      writeFileSync(
        archivoReporteFlaky,
        JSON.stringify({
          suites: [
            {
              title: 'ui.spec.js',
              specs: [
                {
                  title: 'test intermitente',
                  tests: [
                    {
                      projectName: 'chromium',
                      status: 'flaky',
                      results: [
                        { status: 'failed', duration: 900 },
                        { status: 'passed', duration: 300 },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        'utf8'
      );

      const falloGate = correrCli(['analizar-reporte', '--archivo', archivoReporteFlaky]);
      assert.equal(falloGate.status, 1);
      const cuerpoGate = JSON.parse(falloGate.stdout);
      assert.equal(cuerpoGate.aprobada, false);
      assert.equal(cuerpoGate.metricas.intermitentes, 1);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('autodetecta reportes JUnit XML estables y aprueba la compuerta con codigo 0', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-junit-'));
    try {
      const archivoJunit = join(dirTemporal, 'resultados.xml');
      writeFileSync(
        archivoJunit,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<testsuite name="api-regression" tests="2" failures="0">',
          '  <testcase classname="auth.spec" name="login exitoso" time="0.045" />',
          '  <testcase classname="tasks.spec" name="lista paginada" time="0.062" />',
          '</testsuite>',
        ].join('\n'),
        'utf8'
      );

      const okGate = correrCli(['analizar-reporte', '--archivo', archivoJunit, '--max-flaky', '0']);
      assert.equal(okGate.status, 0);
      const veredicto = JSON.parse(okGate.stdout);
      assert.equal(veredicto.aprobada, true);
      assert.equal(veredicto.metricas.aprobados, 2);
      assert.equal(veredicto.metricas.intermitentes, 0);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('retorna codigo 1 y diagnostico en stderr ante comandos o argumentos invalidos', () => {
    const desconocido = correrCli(['comando-inexistente']);
    assert.equal(desconocido.status, 1);
    assert.match(desconocido.stderr, /Comando no reconocido/);

    const sinArgumentos = correrCli(['validar-contrato', '--contrato', 'salud']);
    assert.equal(sinArgumentos.status, 1);
    assert.match(sinArgumentos.stderr, /se requieren --contrato/);

    const contratoInvalido = correrCli([
      'validar-contrato',
      '--contrato',
      'inexistente',
      '--archivo',
      'dummy.json',
    ]);
    assert.equal(contratoInvalido.status, 1);
    assert.match(contratoInvalido.stderr, /contrato desconocido/);
  });

  it('ejecuta auditar-a11y y calcular-contraste con codigos de salida conformes', () => {
    // Contraste alto pasa con 0
    const contrasteOk = correrCli(['calcular-contraste', '--fg', '#000000', '--bg', '#FFFFFF']);
    assert.equal(contrasteOk.status, 0);
    assert.equal(JSON.parse(contrasteOk.stdout).ratio, 21);

    // Contraste bajo falla con 1
    const contrasteBajo = correrCli(['calcular-contraste', '--fg', '#999999', '--bg', '#FFFFFF']);
    assert.equal(contrasteBajo.status, 1);
    assert.equal(JSON.parse(contrasteBajo.stdout).pasaAa, false);

    // HTML accesible pasa con 0
    const a11yOk = correrCli([
      'auditar-a11y',
      '--html',
      '<button type="button" aria-label="Aceptar">OK</button>',
    ]);
    assert.equal(a11yOk.status, 0);
    assert.equal(JSON.parse(a11yOk.stdout).pasaCompuertaA11y, true);

    // HTML con imagen sin alt falla con 1
    const a11yFalla = correrCli(['auditar-a11y', '--html', '<img src="banner.png">']);
    assert.equal(a11yFalla.status, 1);
    assert.equal(JSON.parse(a11yFalla.stdout).pasaCompuertaA11y, false);
    assert.equal(JSON.parse(a11yFalla.stdout).criticasCount, 1);
  });

  it('ejecuta auditar-cobertura con LCOV, linea base y salida Markdown', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-lcov-'));
    try {
      const archivoBase = join(dirTemporal, 'base.info');
      const archivoActualOk = join(dirTemporal, 'actual-ok.info');
      const archivoRegresion = join(dirTemporal, 'regresion.info');

      writeFileSync(
        archivoBase,
        'SF:src/core.js\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,0\nend_of_record\n',
        'utf8'
      );
      writeFileSync(
        archivoActualOk,
        'SF:src/core.js\nDA:1,2\nDA:2,2\nDA:3,2\nDA:4,2\nDA:5,2\nend_of_record\n',
        'utf8'
      );
      writeFileSync(
        archivoRegresion,
        'SF:src/core.js\nDA:1,1\nDA:2,1\nDA:3,0\nDA:4,0\nDA:5,0\nend_of_record\n',
        'utf8'
      );

      const okRes = correrCli([
        'auditar-cobertura',
        '--archivo',
        archivoActualOk,
        '--base',
        archivoBase,
        '--min-lineas',
        '90',
      ]);
      assert.equal(okRes.status, 0);
      const parsedOk = JSON.parse(okRes.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.comparativaBase.sinRegresion, true);
      assert.equal(parsedOk.comparativaBase.mejoras[0].deltaPorc, 20);

      const failRes = correrCli([
        'auditar-cobertura',
        '--archivo',
        archivoRegresion,
        '--min-lineas',
        '80',
        '--markdown',
      ]);
      assert.equal(failRes.status, 1);
      assert.match(failRes.stdout, /Compuerta de Cobertura QA: RECHAZADA/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta matriz-pairwise (JSON, CSV, Markdown) y valida la salida con auditar-pares', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-pairwise-'));
    try {
      const modeloConRestricciones = {
        parametros: {
          navegador: ['chromium', 'firefox', 'safari'],
          so: ['linux', 'windows', 'macos'],
          tema: ['claro', 'oscuro'],
        },
        restricciones: [
          { navegador: 'safari', so: 'linux' },
          { navegador: 'safari', so: 'windows' },
        ],
      };
      const archivoModelo = join(dirTemporal, 'modelo.json');
      const archivoMatriz = join(dirTemporal, 'matriz.json');
      const archivoSuiteIncompleta = join(dirTemporal, 'suite-incompleta.json');
      const archivoCasosInvalidos = join(dirTemporal, 'casos-invalidos.json');

      writeFileSync(archivoModelo, JSON.stringify(modeloConRestricciones), 'utf8');
      writeFileSync(
        archivoSuiteIncompleta,
        JSON.stringify([
          { navegador: 'chromium', so: 'linux', tema: 'claro' },
          { navegador: 'safari', so: 'windows', tema: 'oscuro' },
        ]),
        'utf8'
      );
      writeFileSync(archivoCasosInvalidos, JSON.stringify({ invalido: true }), 'utf8');

      // 1. Generacion JSON desde archivo con semilla reproducible
      const genJson = correrCli([
        'matriz-pairwise',
        '--archivo',
        archivoModelo,
        '--semilla',
        'cli-seed-2026',
      ]);
      assert.equal(genJson.status, 0);
      const matriz = JSON.parse(genJson.stdout);
      assert.equal(matriz.estadisticas.coberturaParesPorc, 100);
      assert.equal(matriz.estadisticas.paresExcluidosPorRestriccion, 2);
      writeFileSync(archivoMatriz, genJson.stdout, 'utf8');

      // 2. Exportacion CSV y Markdown desde --modelo inline
      const inlineModelo = JSON.stringify({ metodo: ['GET', 'POST'], formato: ['json', 'xml'] });
      const genCsv = correrCli(['matriz-pairwise', '--modelo', inlineModelo, '--formato', 'csv']);
      assert.equal(genCsv.status, 0);
      assert.match(genCsv.stdout, /^metodo,formato\r?\n/);

      const genMd = correrCli([
        'matriz-pairwise',
        '--archivo',
        archivoModelo,
        '--formato',
        'markdown',
      ]);
      assert.equal(genMd.status, 0);
      assert.match(genMd.stdout, /Matriz de Pruebas Combinatorias/);

      // 3. Compuerta auditar-pares aprueba la matriz generada con codigo 0
      const gateOk = correrCli([
        'auditar-pares',
        '--modelo',
        archivoModelo,
        '--casos',
        archivoMatriz,
        '--sin-duplicados',
      ]);
      assert.equal(gateOk.status, 0);
      const parsedGateOk = JSON.parse(gateOk.stdout);
      assert.equal(parsedGateOk.aprobada, true);
      assert.equal(parsedGateOk.evaluacion.coberturaParesPorc, 100);

      // 4. Compuerta auditar-pares rechaza suite incompleta con violacion y emite Markdown
      const gateFail = correrCli([
        'auditar-pares',
        '--modelo',
        archivoModelo,
        '--casos',
        archivoSuiteIncompleta,
        '--min-cobertura',
        '100',
        '--markdown',
      ]);
      assert.equal(gateFail.status, 1);
      assert.match(gateFail.stdout, /Compuerta Combinatoria QA: RECHAZADA/);

      // 5. Diagnosticos en stderr ante argumentos o formatos invalidos
      assert.equal(correrCli(['matriz-pairwise']).status, 1);
      assert.equal(
        correrCli(['matriz-pairwise', '--archivo', archivoModelo, '--formato', 'yaml']).status,
        1
      );
      assert.equal(correrCli(['auditar-pares', '--modelo', archivoModelo]).status, 1);
      assert.equal(
        correrCli([
          'auditar-pares',
          '--modelo',
          archivoModelo,
          '--casos',
          archivoCasosInvalidos,
        ]).status,
        1
      );
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta evaluar-rendimiento con JSON, CSV estilo k6, linea base y salida Markdown', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-perf-'));
    try {
      const archivoBase = join(dirTemporal, 'base.json');
      const archivoActualOk = join(dirTemporal, 'actual-ok.json');
      const archivoRegresion = join(dirTemporal, 'regresion.json');
      const archivoCsvK6 = join(dirTemporal, 'k6-metrics.csv');

      writeFileSync(
        archivoBase,
        JSON.stringify({
          latenciasMs: [90, 100, 110, 120, 130, 140, 150, 160, 170, 180],
          statusHttp: [200, 200, 200, 200, 200, 200, 200, 200, 200, 200],
          timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
        }),
        'utf8'
      );

      writeFileSync(
        archivoActualOk,
        JSON.stringify({
          latenciasMs: [85, 95, 105, 115, 125, 135, 145, 155, 165, 175],
          timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
        }),
        'utf8'
      );

      // Cumple presupuesto amplio (P95 <= 300), pero regresa fuerte vs linea base (P95 175.5 -> 265.5)
      writeFileSync(
        archivoRegresion,
        JSON.stringify({
          latenciasMs: [120, 140, 160, 180, 200, 220, 240, 250, 260, 270],
          timestampMs: [0, 100, 200, 300, 400, 500, 600, 700, 800, 1000],
        }),
        'utf8'
      );

      writeFileSync(
        archivoCsvK6,
        [
          'metric_name,timestamp,metric_value,expected_response,status,url',
          'http_req_duration,1700000000,75,true,200,/api/tasks',
          'http_req_duration,1700000001,110,true,200,/api/tasks',
          'http_req_duration,1700000002,140,true,200,/api/tasks',
        ].join('\n'),
        'utf8'
      );

      // 1. JSON valido contra linea base aprueba con codigo 0
      const okJson = correrCli([
        'evaluar-rendimiento',
        '--archivo',
        archivoActualOk,
        '--p95-max',
        '250',
        '--apdex-t',
        '200',
        '--base',
        archivoBase,
      ]);
      assert.equal(okJson.status, 0);
      const resOk = JSON.parse(okJson.stdout);
      assert.equal(resOk.aprobada, true);
      assert.equal(resOk.comparativaBase.sinRegresion, true);
      assert.equal(resOk.metricas.apdex.puntaje, 1);

      // 2. CSV estilo k6 aprueba con codigo 0
      const okCsv = correrCli([
        'evaluar-rendimiento',
        '--archivo',
        archivoCsvK6,
        '--p95-max',
        '200',
        '--apdex-t',
        '150',
      ]);
      assert.equal(okCsv.status, 0);
      const resCsv = JSON.parse(okCsv.stdout);
      assert.equal(resCsv.aprobada, true);
      assert.equal(resCsv.metricas.totalMuestras, 3);

      // 3. Regresion contra linea base bloquea con codigo 1 y emite Markdown detallado
      const regFail = correrCli([
        'evaluar-rendimiento',
        '--archivo',
        archivoRegresion,
        '--p95-max',
        '300',
        '--apdex-t',
        '200',
        '--base',
        archivoBase,
        '--markdown',
      ]);
      assert.equal(regFail.status, 1);
      assert.match(regFail.stdout, /Compuerta de Rendimiento QA: RECHAZADA/);
      assert.match(regFail.stdout, /REGRESIÓN DETECTADA/);

      // 4. Incumplimiento de presupuesto directo falla con codigo 1
      const slaFail = correrCli([
        'evaluar-rendimiento',
        '--archivo',
        archivoRegresion,
        '--p95-max',
        '150',
        '--apdex-t',
        '150',
      ]);
      assert.equal(slaFail.status, 1);
      assert.equal(JSON.parse(slaFail.stdout).aprobada, false);

      // 5. Diagnosticos en stderr ante argumentos faltantes o no numericos
      const sinArchivo = correrCli(['evaluar-rendimiento']);
      assert.equal(sinArchivo.status, 1);
      assert.match(sinArchivo.stderr, /--archivo/);

      const flagInvalido = correrCli([
        'evaluar-rendimiento',
        '--archivo',
        archivoActualOk,
        '--p95-max',
        'invalido',
      ]);
      assert.equal(flagInvalido.status, 1);
      assert.match(flagInvalido.stderr, /Valor numérico inválido/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-tests con --archivo, --dir, --min-puntaje y salida Markdown', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-tests-cli-'));
    try {
      const subDir = join(dirTemporal, 'sub');
      mkdirSync(subDir, { recursive: true });

      const archivoLimpio = join(dirTemporal, 'limpio.test.js');
      const archivoDebil = join(subDir, 'debil.spec.ts');

      writeFileSync(
        archivoLimpio,
        `
          describe('Suite limpia CLI', () => {
            it('valida suma exacta', () => {
              assert.equal(sumar(10, 5), 15);
            });
          });
        `,
        'utf8'
      );

      writeFileSync(
        archivoDebil,
        `
          describe('Suite debil CLI', () => {
            it('sin aserciones', () => {
              const x = Math.random();
              console.log(x);
            });
            it('tautologia', () => {
              expect(true).toBe(true);
            });
            it.skip('omitida', () => {
              expect(sumar(1, 2)).toBe(3);
            });
          });
        `,
        'utf8'
      );

      // 1. Archivo individual limpio aprueba con codigo 0
      const okArchivo = correrCli([
        'auditar-tests',
        '--archivo',
        archivoLimpio,
        '--min-puntaje',
        '95',
      ]);
      assert.equal(okArchivo.status, 0);
      const resOk = JSON.parse(okArchivo.stdout);
      assert.equal(resOk.aprobada, true);
      assert.equal(resOk.puntajeResiliencia, 100);

      // 2. Directorio con antipatrones bloquea con codigo 1 y emite reporte Markdown
      const failDir = correrCli([
        'auditar-tests',
        '--dir',
        dirTemporal,
        '--min-puntaje',
        '90',
        '--markdown',
      ]);
      assert.equal(failDir.status, 1);
      assert.match(failDir.stdout, /Compuerta de Calidad de Tests QA: RECHAZADA/);
      assert.match(failDir.stdout, /prueba-sin-aserciones/);
      assert.match(failDir.stdout, /tautologia-trivial/);

      // 3. Umbrales personalizados permiten evaluar tolerancias explicitas
      const tolerante = correrCli([
        'auditar-tests',
        '--archivo',
        archivoDebil,
        '--min-puntaje',
        '10',
        '--max-criticas',
        '5',
        '--max-altas',
        '5',
        '--max-omitidas',
        '5',
        '--max-flaky',
        '5',
      ]);
      assert.equal(tolerante.status, 0);
      assert.equal(JSON.parse(tolerante.stdout).aprobada, true);

      // 4. Diagnosticos en stderr ante argumentos faltantes, excluyentes o no numericos
      const sinTarget = correrCli(['auditar-tests']);
      assert.equal(sinTarget.status, 1);
      assert.match(sinTarget.stderr, /--archivo .* o --dir/);

      const ambosTargets = correrCli([
        'auditar-tests',
        '--archivo',
        archivoLimpio,
        '--dir',
        dirTemporal,
      ]);
      assert.equal(ambosTargets.status, 1);
      assert.match(ambosTargets.stderr, /no ambos/);

      const puntajeInvalido = correrCli([
        'auditar-tests',
        '--archivo',
        archivoLimpio,
        '--min-puntaje',
        'abc',
      ]);
      assert.equal(puntajeInvalido.status, 1);
      assert.match(puntajeInvalido.stderr, /Valor numérico inválido/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-har con trazas HAR limpias, fallidas (N+1/5xx), Markdown y diagnosticos', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-har-'));
    try {
      const archivoHarOk = join(dirTemporal, 'sana.har');
      const archivoHarFalla = join(dirTemporal, 'degradada.har');

      writeFileSync(
        archivoHarOk,
        JSON.stringify({
          log: {
            version: '1.2',
            entries: [
              {
                startedDateTime: '2026-12-05T18:00:00.000Z',
                time: 95,
                request: { method: 'GET', url: 'https://app.ejemplo.com/api/tasks', headers: [] },
                response: {
                  status: 200,
                  headers: [
                    { name: 'Content-Type', value: 'application/json' },
                    { name: 'Content-Encoding', value: 'gzip' },
                  ],
                  _transferSize: 400,
                  content: { size: 1200, mimeType: 'application/json' },
                },
                timings: { wait: 35 },
              },
            ],
          },
        }),
        'utf8'
      );

      writeFileSync(
        archivoHarFalla,
        JSON.stringify({
          log: {
            version: '1.2',
            entries: [
              {
                startedDateTime: '2026-12-05T18:00:00.000Z',
                time: 1850,
                request: { method: 'GET', url: 'https://app.ejemplo.com/api/orders?token=secret', headers: [] },
                response: {
                  status: 500,
                  headers: [{ name: 'Content-Type', value: 'application/json' }],
                  _transferSize: 256,
                  content: { size: 256, mimeType: 'application/json' },
                },
                timings: { wait: 950 },
              },
              {
                startedDateTime: '2026-12-05T18:00:00.200Z',
                time: 1800,
                request: { method: 'GET', url: 'https://app.ejemplo.com/api/orders?token=secret', headers: [] },
                response: {
                  status: 500,
                  headers: [{ name: 'Content-Type', value: 'application/json' }],
                  _transferSize: 256,
                  content: { size: 256, mimeType: 'application/json' },
                },
                timings: { wait: 900 },
              },
            ],
          },
        }),
        'utf8'
      );

      const okRes = correrCli(['auditar-har', '--archivo', archivoHarOk, '--p95-max', '500']);
      assert.equal(okRes.status, 0);
      const parsedOk = JSON.parse(okRes.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.reporte.puntajeSaludRed, 100);

      const failRes = correrCli([
        'auditar-har',
        '--archivo',
        archivoHarFalla,
        '--max-errores',
        '0',
        '--markdown',
      ]);
      assert.equal(failRes.status, 1);
      assert.match(failRes.stdout, /Auditoría de Trazas HTTP \(HAR\) — \*\*RECHAZADA\*\*/);
      assert.match(failRes.stdout, /secreto-en-query-url/);

      const sinArchivo = correrCli(['auditar-har']);
      assert.equal(sinArchivo.status, 1);
      assert.match(sinArchivo.stderr, /--archivo/);

      const valorInvalido = correrCli(['auditar-har', '--archivo', archivoHarOk, '--p95-max', 'abc']);
      assert.equal(valorInvalido.status, 1);
      assert.match(valorInvalido.stderr, /Valor numérico inválido/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-openapi en JSON y Markdown y bloquea cambios rupturistas contra --base', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-openapi-'));
    try {
      const archivoBase = join(dirTemporal, 'openapi-base.json');
      const archivoBreaking = join(dirTemporal, 'openapi-breaking.json');

      const specBase = {
        openapi: '3.0.3',
        info: { title: 'Pedidos API', version: '1.0.0' },
        security: [{ bearerAuth: [] }],
        paths: {
          '/orders': {
            get: {
              operationId: 'listarOrdenes',
              summary: 'Lista ordenes',
              responses: { 200: { description: 'OK' }, 401: { description: 'No autorizado' } },
            },
            post: {
              operationId: 'crearOrden',
              summary: 'Crea orden',
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      required: ['sku'],
                      properties: { sku: { type: 'string', maxLength: 40 } },
                    },
                    example: { sku: 'SKU-100' },
                  },
                },
              },
              responses: { 201: { description: 'Creada' }, 400: { description: 'Invalida' } },
            },
          },
        },
      };

      const specBreaking = structuredClone(specBase);
      specBreaking.info.version = '1.1.0';
      delete specBreaking.paths['/orders'].post;

      writeFileSync(archivoBase, JSON.stringify(specBase), 'utf8');
      writeFileSync(archivoBreaking, JSON.stringify(specBreaking), 'utf8');

      const okRes = correrCli(['auditar-openapi', '--archivo', archivoBase, '--min-puntaje', '90']);
      assert.equal(okRes.status, 0);
      const parsedOk = JSON.parse(okRes.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.auditoria.puntajeCalidad, 100);

      const failRes = correrCli([
        'auditar-openapi',
        '--archivo',
        archivoBreaking,
        '--base',
        archivoBase,
        '--markdown',
      ]);
      assert.equal(failRes.status, 1);
      assert.match(failRes.stdout, /Auditoría OpenAPI \(Pedidos API v1\.1\.0\) — RECHAZADA/);
      assert.match(failRes.stdout, /endpoint-eliminado/);

      const sinArchivo = correrCli(['auditar-openapi']);
      assert.equal(sinArchivo.status, 1);
      assert.match(sinArchivo.stderr, /--archivo/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-i18n con --destino, --dir, salida Markdown y diagnosticos de CLI', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-i18n-'));
    try {
      const localesDir = join(dirTemporal, 'locales');
      mkdirSync(localesDir, { recursive: true });

      const archivoBase = join(localesDir, 'en.json');
      const archivoEsOk = join(localesDir, 'es.json');
      const archivoDeRoto = join(dirTemporal, 'de-roto.json');

      writeFileSync(
        archivoBase,
        JSON.stringify({
          auth: {
            title: 'Sign in',
            welcome: 'Hello {{name}}',
          },
          submitOrder: 'Submit order',
          items: '{count, plural, one {# item} other {# items}}',
        }),
        'utf8'
      );

      writeFileSync(
        archivoEsOk,
        JSON.stringify({
          auth: {
            title: 'Iniciar sesión',
            welcome: 'Hola {{name}}',
          },
          submitOrder: 'Enviar pedido',
          items: '{count, plural, one {# elemento} other {# elementos}}',
        }),
        'utf8'
      );

      writeFileSync(
        archivoDeRoto,
        JSON.stringify({
          auth: {
            welcome: 'Hallo {{nombre}}',
          },
          submitOrder: 'Bestellung verbindlich und endgültig jetzt absenden',
          items: '{count, plural, one {# Artikel}}',
        }),
        'utf8'
      );

      // 1. Auditoria single-locale limpia con --destino aprueba con codigo 0
      const okDestino = correrCli([
        'auditar-i18n',
        '--base',
        archivoBase,
        '--destino',
        archivoEsOk,
      ]);
      assert.equal(okDestino.status, 0);
      const parsedOk = JSON.parse(okDestino.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.reporte.puntajeI18n, 100);

      // 2. Auditoria multi-locale con --dir (locales/*.json excepto en.json) aprueba con codigo 0
      const okDir = correrCli([
        'auditar-i18n',
        '--base',
        archivoBase,
        '--dir',
        localesDir,
      ]);
      assert.equal(okDir.status, 0);
      const parsedDir = JSON.parse(okDir.stdout);
      assert.equal(parsedDir.aprobada, true);
      assert.deepEqual(parsedDir.reporte.localesDestino, ['es']);

      // 3. Catalogo roto falla con codigo 1 y emite reporte Markdown legible
      const failRes = correrCli([
        'auditar-i18n',
        '--base',
        archivoBase,
        '--destino',
        archivoDeRoto,
        '--locale-destino',
        'de',
        '--markdown',
      ]);
      assert.equal(failRes.status, 1);
      assert.match(failRes.stdout, /Auditoría i18n \(Catálogos, Placeholders e ICU\) — \*\*RECHAZADA\*\*/);
      assert.match(failRes.stdout, /clave-faltante/);
      assert.match(failRes.stdout, /placeholder-incompatible/);
      assert.match(failRes.stdout, /plural-icu-invalido/);
      assert.match(failRes.stdout, /expansion-visual-excesiva/);

      // 4. Diagnosticos en stderr ante argumentos faltantes, excluyentes o invalidos
      const sinBase = correrCli(['auditar-i18n', '--destino', archivoEsOk]);
      assert.equal(sinBase.status, 1);
      assert.match(sinBase.stderr, /--base/);

      const sinTarget = correrCli(['auditar-i18n', '--base', archivoBase]);
      assert.equal(sinTarget.status, 1);
      assert.match(sinTarget.stderr, /--destino .* o --dir/);

      const ambosTargets = correrCli([
        'auditar-i18n',
        '--base',
        archivoBase,
        '--destino',
        archivoEsOk,
        '--dir',
        localesDir,
      ]);
      assert.equal(ambosTargets.status, 1);
      assert.match(ambosTargets.stderr, /no ambos/);

      const ratioInvalido = correrCli([
        'auditar-i18n',
        '--base',
        archivoBase,
        '--destino',
        archivoEsOk,
        '--max-ratio-expansion',
        'abc',
      ]);
      assert.equal(ratioInvalido.status, 1);
      assert.match(ratioInvalido.stderr, /Valor numérico inválido/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-privacidad con --archivo, --dir, --redactar, salida Markdown y diagnosticos de CLI', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-priv-cli-'));
    try {
      const subDir = join(dirTemporal, 'src');
      const dirIgnorado = join(dirTemporal, 'ignorado');
      mkdirSync(subDir, { recursive: true });
      mkdirSync(dirIgnorado, { recursive: true });

      const archivoLimpio = join(subDir, 'saludable.js');
      const archivoConFuga = join(subDir, 'riesgo.js');
      const archivoIgnorado = join(dirIgnorado, 'privado.js');
      const claveAwsFalsa = ['AKIA', 'CLI000011112222A'].join('');

      writeFileSync(archivoLimpio, 'export const version = "1.0.0";\n', 'utf8');
      writeFileSync(
        archivoConFuga,
        [
          `export const aws = "${claveAwsFalsa}";`,
          'export const mail = "auditor.cli@empresa.mx";',
        ].join('\n'),
        'utf8'
      );
      writeFileSync(archivoIgnorado, `export const otro = "${claveAwsFalsa}";\n`, 'utf8');

      // 1. Archivo limpio aprueba con codigo 0
      const okArchivo = correrCli(['auditar-privacidad', '--archivo', archivoLimpio]);
      assert.equal(okArchivo.status, 0);
      const parsedOk = JSON.parse(okArchivo.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.reporte.puntajePrivacidad, 100);

      // 2. Directorio con fuga falla con codigo 1 y emite Markdown sin filtrar la clave cruda
      const failDir = correrCli([
        'auditar-privacidad',
        '--dir',
        dirTemporal,
        '--ignorar-dirs',
        'ignorado',
        '--markdown',
      ]);
      assert.equal(failDir.status, 1);
      assert.match(failDir.stdout, /Auditoría de Privacidad, PII y Secretos — \*\*RECHAZADA\*\*/);
      assert.match(failDir.stdout, /secreto-proveedor-nube/);
      assert.match(failDir.stdout, /pii-correo-electronico/);
      assert.ok(!failDir.stdout.includes(claveAwsFalsa));

      // 3. Modo --redactar sanitiza archivo en stdout con codigo 0
      const redRes = correrCli([
        'auditar-privacidad',
        '--archivo',
        archivoConFuga,
        '--redactar',
        '--estilo-redaccion',
        'etiqueta',
      ]);
      assert.equal(redRes.status, 0);
      assert.ok(!redRes.stdout.includes(claveAwsFalsa));
      assert.ok(!redRes.stdout.includes('auditor.cli@empresa.mx'));
      assert.match(redRes.stdout, /\[REDACTADO:secreto-proveedor-nube\]/);
      assert.match(redRes.stdout, /\[REDACTADO:pii-correo-electronico\]/);

      // 4. --ignorar-reglas y umbrales permisivos permiten aprobar cuando la fuga esta excluida
      const tolerante = correrCli([
        'auditar-privacidad',
        '--archivo',
        archivoConFuga,
        '--ignorar-reglas',
        'secreto-proveedor-nube,pii-correo-electronico',
      ]);
      assert.equal(tolerante.status, 0);
      assert.equal(JSON.parse(tolerante.stdout).aprobada, true);

      // 5. Diagnosticos en stderr ante banderas invalidas o faltantes
      const sinTarget = correrCli(['auditar-privacidad']);
      assert.equal(sinTarget.status, 1);
      assert.match(sinTarget.stderr, /--archivo .* o --dir/);

      const ambosTargets = correrCli([
        'auditar-privacidad',
        '--archivo',
        archivoLimpio,
        '--dir',
        dirTemporal,
      ]);
      assert.equal(ambosTargets.status, 1);
      assert.match(ambosTargets.stderr, /no ambos/);

      const redactarDir = correrCli([
        'auditar-privacidad',
        '--dir',
        dirTemporal,
        '--redactar',
      ]);
      assert.equal(redactarDir.status, 1);
      assert.match(redactarDir.stderr, /--redactar/);

      const estiloInvalido = correrCli([
        'auditar-privacidad',
        '--archivo',
        archivoLimpio,
        '--redactar',
        '--estilo-redaccion',
        'base64',
      ]);
      assert.equal(estiloInvalido.status, 1);
      assert.match(estiloInvalido.stderr, /estilo de redaccion invalido/);

      const puntajeInvalido = correrCli([
        'auditar-privacidad',
        '--archivo',
        archivoLimpio,
        '--min-puntaje',
        'abc',
      ]);
      assert.equal(puntajeInvalido.status, 1);
      assert.match(puntajeInvalido.stderr, /Valor numérico inválido/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta priorizar-regresion con presupuesto CI, diff, dependencias, salida Markdown y diagnosticos', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-reg-cli-'));
    try {
      const rutaInv = join(dirTemporal, 'inventario.json');
      const rutaCambios = join(dirTemporal, 'cambios.txt');
      const rutaDeps = join(dirTemporal, 'deps.json');

      writeFileSync(
        rutaInv,
        JSON.stringify([
          { nombre: 'smoke-ping', modulos: ['src/health.js'], duracionMs: 200, etiquetas: ['smoke'] },
          {
            nombre: 'auth-session',
            modulos: ['src/auth.js'],
            duracionMs: 800,
            fallosRecientes: 1,
            ejecucionesRecientes: 4,
          },
          { nombre: 'pagos-orden', modulos: ['src/pagos.js'], duracionMs: 1000 },
          { nombre: 'e2e-lento', modulos: ['src/reportes.js'], duracionMs: 10000 },
        ]),
        'utf8'
      );
      writeFileSync(rutaCambios, 'src/auth.js\n', 'utf8');
      writeFileSync(rutaDeps, JSON.stringify({ 'src/pagos.js': ['src/auth.js'] }), 'utf8');

      // 1. Presupuesto suficiente aprueba compuerta con codigo 0
      const okRes = correrCli([
        'priorizar-regresion',
        '--inventario',
        rutaInv,
        '--cambios',
        rutaCambios,
        '--dependencias',
        rutaDeps,
        '--presupuesto-ms',
        '2500',
        '--min-cobertura-riesgo',
        '70',
      ]);
      assert.equal(okRes.status, 0);
      const parsedOk = JSON.parse(okRes.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.resumen.coberturaImpactoPorc, 100);

      // 2. Presupuesto insuficiente bloquea con codigo 1 y emite Markdown
      const failRes = correrCli([
        'priorizar-regresion',
        '--inventario',
        rutaInv,
        '--cambios-lista',
        'src/auth.js',
        '--presupuesto-ms',
        '500',
        '--markdown',
      ]);
      assert.equal(failRes.status, 1);
      assert.match(failRes.stdout, /Compuerta BLOQUEADA · Priorizador de Regresion/);
      assert.match(failRes.stdout, /Violaciones de Compuerta/);

      // 3. Diagnosticos en stderr ante argumentos faltantes o invalidos
      const sinInv = correrCli(['priorizar-regresion']);
      assert.equal(sinInv.status, 1);
      assert.match(sinInv.stderr, /--inventario/);

      const estrategiaInvalida = correrCli([
        'priorizar-regresion',
        '--inventario',
        rutaInv,
        '--estrategia',
        'aleatoria',
      ]);
      assert.equal(estrategiaInvalida.status, 1);
      assert.match(estrategiaInvalida.stderr, /estrategia invalida/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-resiliencia-red con --archivo, --dir, --simular-backoff, salida Markdown y diagnosticos de CLI', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-red-cli-'));
    try {
      const subDir = join(dirTemporal, 'src');
      const dirIgnorado = join(dirTemporal, 'ignorado');
      mkdirSync(subDir, { recursive: true });
      mkdirSync(dirIgnorado, { recursive: true });

      const archivoSano = join(subDir, 'sano.js');
      const archivoFragil = join(subDir, 'fragil.js');
      const archivoIgnorado = join(dirIgnorado, 'legacy.js');

      writeFileSync(
        archivoSano,
        `
          const cb = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 10000 });
          export async function consultar(url) {
            try {
              return await cb.fire(() => fetch(url, { signal: AbortSignal.timeout(2500) }));
            } catch {
              return { degradado: true };
            }
          }
        `,
        'utf8'
      );
      writeFileSync(
        archivoFragil,
        `
          export async function enviar(payload) {
            while (true) {
              await fetch('https://api.local/orders', { method: 'POST', body: payload });
              await sleep(1000);
            }
          }
        `,
        'utf8'
      );
      writeFileSync(archivoIgnorado, "await fetch('https://legacy.local/ping');\n", 'utf8');

      // 1. Archivo sano aprueba con codigo 0
      const okArchivo = correrCli(['auditar-resiliencia-red', '--archivo', archivoSano]);
      assert.equal(okArchivo.status, 0);
      const parsedOk = JSON.parse(okArchivo.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.reporte.puntajeResilienciaRed, 100);

      // 2. Directorio con fallas bloquea con codigo 1 y emite Markdown + simulacion adjunta
      const failDir = correrCli([
        'auditar-resiliencia-red',
        '--dir',
        dirTemporal,
        '--ignorar-dirs',
        'ignorado',
        '--simular-backoff',
        '--semilla',
        'cli-red-2026',
        '--markdown',
      ]);
      assert.equal(failDir.status, 1);
      assert.match(failDir.stdout, /Auditoría de Resiliencia de Red .* — \*\*RECHAZADA\*\*/);
      assert.match(failDir.stdout, /cliente-sin-timeout/);
      assert.match(failDir.stdout, /reintentos-infinitos/);
      assert.match(failDir.stdout, /backoff-sin-jitter/);
      assert.match(failDir.stdout, /reintento-no-idempotente/);
      assert.match(failDir.stdout, /Simulación de Backoff y Jitter/);

      // 3. Simulacion standalone reproducible en JSON y Markdown
      const simJson = correrCli([
        'auditar-resiliencia-red',
        '--simular-backoff',
        '--intentos',
        '4',
        '--clientes',
        '25',
        '--semilla',
        'cli-sim-seed',
      ]);
      assert.equal(simJson.status, 0);
      const parsedSim = JSON.parse(simJson.stdout);
      assert.equal(parsedSim.parametros.intentos, 4);
      assert.equal(parsedSim.resultadosPorEstrategia.fixed.colisionPromedioPorc, 100);

      const simMd = correrCli([
        'auditar-resiliencia-red',
        '--simular-backoff',
        '--semilla',
        'cli-sim-seed',
        '--markdown',
      ]);
      assert.equal(simMd.status, 0);
      assert.match(simMd.stdout, /## Simulación Determinista de Backoff y Jitter/);

      // 4. --ignorar-reglas permite aprobar cuando las reglas detectadas se excluyen
      const tolerante = correrCli([
        'auditar-resiliencia-red',
        '--archivo',
        archivoFragil,
        '--ignorar-reglas',
        'cliente-sin-timeout,reintentos-infinitos,backoff-sin-jitter,reintento-no-idempotente,circuit-breaker-ausente,fallback-ausente',
      ]);
      assert.equal(tolerante.status, 0);
      assert.equal(JSON.parse(tolerante.stdout).aprobada, true);

      // 5. Diagnosticos en stderr ante argumentos faltantes, excluyentes o invalidos
      const sinTarget = correrCli(['auditar-resiliencia-red']);
      assert.equal(sinTarget.status, 1);
      assert.match(sinTarget.stderr, /--archivo .* --dir .* --simular-backoff/);

      const ambosTargets = correrCli([
        'auditar-resiliencia-red',
        '--archivo',
        archivoSano,
        '--dir',
        dirTemporal,
      ]);
      assert.equal(ambosTargets.status, 1);
      assert.match(ambosTargets.stderr, /no ambos/);

      const puntajeInvalido = correrCli([
        'auditar-resiliencia-red',
        '--archivo',
        archivoSano,
        '--min-puntaje',
        'abc',
      ]);
      assert.equal(puntajeInvalido.status, 1);
      assert.match(puntajeInvalido.stderr, /Valor numérico inválido/);

      const intentosInvalido = correrCli([
        'auditar-resiliencia-red',
        '--simular-backoff',
        '--intentos',
        '0',
      ]);
      assert.equal(intentosInvalido.status, 1);
      assert.match(intentosInvalido.stderr, /intentos debe ser un entero/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-migraciones con --archivo, --dir, --exigir-rollback, salida Markdown y diagnosticos de CLI', () => {
    const ayuda = correrCli(['--help']);
    assert.equal(ayuda.status, 0);
    assert.match(ayuda.stdout, /auditar-migraciones/);
    assert.match(ayuda.stdout, /--exigir-rollback/);

    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-mig-cli-'));
    try {
      const subDir = join(dirTemporal, 'sql');
      const dirIgnorado = join(dirTemporal, 'ignorado');
      mkdirSync(subDir, { recursive: true });
      mkdirSync(dirIgnorado, { recursive: true });

      const archivoSeguro = join(subDir, '001_segura.sql');
      const archivoSinDown = join(dirTemporal, '002_solo_up.sql');
      const archivoRiesgoso = join(subDir, '002_riesgosa.sql');
      const archivoIgnorado = join(dirIgnorado, '999_legacy.sql');

      writeFileSync(
        archivoSeguro,
        [
          '-- up',
          'CREATE TABLE IF NOT EXISTS facturas (id BIGINT PRIMARY KEY);',
          'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_facturas_id ON facturas (id);',
          '-- down',
          'DROP INDEX CONCURRENTLY IF EXISTS idx_facturas_id;',
          'DROP TABLE IF EXISTS facturas;',
        ].join('\n'),
        'utf8'
      );

      writeFileSync(
        archivoSinDown,
        'CREATE TABLE IF NOT EXISTS bitacora (id BIGINT PRIMARY KEY);\n',
        'utf8'
      );

      writeFileSync(
        archivoRiesgoso,
        [
          'DROP TABLE clientes_antiguos;',
          'CREATE INDEX idx_clientes_mail ON clientes (email);',
        ].join('\n'),
        'utf8'
      );

      writeFileSync(archivoIgnorado, 'TRUNCATE TABLE produccion;\n', 'utf8');

      // 1. Archivo seguro aprueba con codigo 0 y puntaje 100
      const okArchivo = correrCli(['auditar-migraciones', '--archivo', archivoSeguro]);
      assert.equal(okArchivo.status, 0);
      const parsedOk = JSON.parse(okArchivo.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.reporte.puntajeMigraciones, 100);

      // 2. --exigir-rollback vs --sin-exigir-rollback / --exigir-rollback false
      const failRollback = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSinDown,
        '--exigir-rollback',
      ]);
      assert.equal(failRollback.status, 1);
      const parsedFailRb = JSON.parse(failRollback.stdout);
      assert.equal(parsedFailRb.aprobada, false);
      assert.equal(parsedFailRb.reporte.conteoPorRegla.MIG003, 1);

      const okSinRollback = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSinDown,
        '--sin-exigir-rollback',
      ]);
      assert.equal(okSinRollback.status, 0);
      assert.equal(JSON.parse(okSinRollback.stdout).aprobada, true);

      const okRollbackFalse = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSinDown,
        '--exigir-rollback',
        'false',
      ]);
      assert.equal(okRollbackFalse.status, 0);
      assert.equal(JSON.parse(okRollbackFalse.stdout).aprobada, true);

      // 3. Directorio con hallazgos bloquea con codigo 1 y emite reporte Markdown
      const failDir = correrCli([
        'auditar-migraciones',
        '--dir',
        dirTemporal,
        '--ignorar-dirs',
        'ignorado',
        '--markdown',
      ]);
      assert.equal(failDir.status, 1);
      assert.match(failDir.stdout, /Auditoría de Migraciones SQL\/Esquema — \*\*RECHAZADA\*\*/);
      assert.match(failDir.stdout, /MIG001/);
      assert.match(failDir.stdout, /MIG002/);
      assert.match(failDir.stdout, /MIG003/);

      // 4. --ignorar-reglas permite aprobar cuando las reglas reportadas estan excluidas
      const tolerante = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoRiesgoso,
        '--ignorar-reglas',
        'MIG001,MIG002,MIG003,MIG005',
      ]);
      assert.equal(tolerante.status, 0);
      assert.equal(JSON.parse(tolerante.stdout).aprobada, true);

      // 5. Diagnosticos en stderr ante banderas faltantes, excluyentes o invalidas
      const sinTarget = correrCli(['auditar-migraciones']);
      assert.equal(sinTarget.status, 1);
      assert.match(sinTarget.stderr, /--archivo .* o --dir/);

      const ambosTargets = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSeguro,
        '--dir',
        dirTemporal,
      ]);
      assert.equal(ambosTargets.status, 1);
      assert.match(ambosTargets.stderr, /no ambos/);

      const formatoInvalido = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSeguro,
        '--formato',
        'xml',
      ]);
      assert.equal(formatoInvalido.status, 1);
      assert.match(formatoInvalido.stderr, /formato no soportado/i);

      const rollbackInvalido = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSeguro,
        '--exigir-rollback',
        'talvez',
      ]);
      assert.equal(rollbackInvalido.status, 1);
      assert.match(rollbackInvalido.stderr, /valor invalido para --exigir-rollback/i);

      const puntajeInvalido = correrCli([
        'auditar-migraciones',
        '--archivo',
        archivoSeguro,
        '--min-puntaje',
        'abc',
      ]);
      assert.equal(puntajeInvalido.status, 1);
      assert.match(puntajeInvalido.stderr, /Valor numérico inválido/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-integral en formatos JSON, Markdown y SARIF 2.1.0 con --salida y compuerta CI', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-integral-cli-'));
    try {
      mkdirSync(join(dirTemporal, 'src'), { recursive: true });
      mkdirSync(join(dirTemporal, 'tests'), { recursive: true });

      writeFileSync(
        join(dirTemporal, 'package.json'),
        JSON.stringify(
          {
            name: 'app-integral',
            version: '1.0.0',
            license: 'MIT',
            engines: { node: '>=22.0.0' },
          },
          null,
          2
        ),
        'utf8'
      );
      writeFileSync(join(dirTemporal, 'src', 'utils.js'), 'export const doble = (n) => n * 2;\n', 'utf8');
      writeFileSync(
        join(dirTemporal, 'tests', 'utils.test.js'),
        `
          import { describe, it } from 'node:test';
          import assert from 'node:assert/strict';
          describe('utils', () => {
            it('duplica un numero', () => {
              const doble = (n) => n * 2;
              assert.equal(doble(3), 6);
            });
          });
        `,
        'utf8'
      );

      // 1. Proyecto limpio aprueba compuerta con codigo 0 y exporta SARIF 2.1.0 a archivo
      const rutaSarif = join(dirTemporal, 'out', 'qa.sarif');
      const okSarif = correrCli([
        'auditar-integral',
        '--ruta',
        dirTemporal,
        '--compuerta',
        '--sarif',
        '--salida',
        rutaSarif,
      ]);
      assert.equal(okSarif.status, 0);
      const sarifParsed = JSON.parse(okSarif.stdout);
      assert.equal(sarifParsed.version, '2.1.0');
      assert.equal(sarifParsed.runs.length, 1);
      const sarifArchivo = JSON.parse(readFileSync(rutaSarif, 'utf8'));
      assert.equal(sarifArchivo.version, '2.1.0');

      // 2. Proyecto con secreto bloquea compuerta con codigo 1 y genera Markdown
      writeFileSync(
        join(dirTemporal, 'src', 'config.js'),
        "export const clave = 'ghp_123456789012345678901234567890123456';\n",
        'utf8'
      );
      const failMd = correrCli([
        'auditar-integral',
        '--ruta',
        dirTemporal,
        '--compuerta',
        '--markdown',
      ]);
      assert.equal(failMd.status, 1);
      assert.match(failMd.stdout, /Compuerta Integral QA: RECHAZADA/);

      // 3. Formato invalido devuelve codigo 1
      const badFormat = correrCli([
        'auditar-integral',
        '--ruta',
        dirTemporal,
        '--formato',
        'xml',
      ]);
      assert.equal(badFormat.status, 1);
      assert.match(badFormat.stderr, /formato no soportado/i);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('ejecuta auditar-ci sobre archivo y directorio en JSON y Markdown', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-cli-ci-'));
    try {
      const wfSeguro = join(dirTemporal, 'seguro.yml');
      const wfInseguro = join(dirTemporal, 'inseguro.yml');

      writeFileSync(
        wfSeguro,
        [
          'on:',
          '  pull_request:',
          '    branches: [main]',
          'permissions:',
          '  contents: read',
          'concurrency:',
          '  group: ci',
          '  cancel-in-progress: true',
          'jobs:',
          '  test:',
          '    runs-on: ubuntu-latest',
          '    timeout-minutes: 10',
          '    steps:',
          '      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11',
          '      - run: npm test',
        ].join('\n'),
        'utf8'
      );

      writeFileSync(
        wfInseguro,
        [
          'on: pull_request_target',
          'permissions: write-all',
          'jobs:',
          '  vuln:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: actions/checkout@v4',
          '      - run: echo "${{ github.event.issue.title }}"',
        ].join('\n'),
        'utf8'
      );

      const okRes = correrCli(['auditar-ci', '--archivo', wfSeguro]);
      assert.equal(okRes.status, 0);
      const parsedOk = JSON.parse(okRes.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.reporte.puntajeSeguridadCi, 100);

      const failRes = correrCli(['auditar-ci', '--dir', dirTemporal, '--markdown']);
      assert.equal(failRes.status, 1);
      assert.match(failRes.stdout, /Auditoría de Seguridad CI\/CD .* — RECHAZADA/);
      assert.match(failRes.stdout, /CI001/);

      const filtradoRes = correrCli([
        'auditar-ci',
        '--archivo',
        wfInseguro,
        '--ignorar-reglas',
        'CI001,CI002,CI004,CI005,CI006',
      ]);
      assert.equal(filtradoRes.status, 0);
      const parsedFiltrado = JSON.parse(filtradoRes.stdout);
      assert.equal(parsedFiltrado.aprobada, true);
      assert.equal(parsedFiltrado.reporte.totalHallazgos, 0);

      mkdirSync(join(dirTemporal, '.github', 'workflows'), { recursive: true });
      writeFileSync(
        join(dirTemporal, '.github', 'workflows', 'ci.yml'),
        readFileSync(wfInseguro, 'utf8'),
        'utf8'
      );
      const integralCiSarif = correrCli([
        'auditar-integral',
        '--ruta',
        dirTemporal,
        '--pilares',
        'configuracion-ci',
        '--prefijar-regla',
        '--sarif',
      ]);
      assert.equal(integralCiSarif.status, 0);
      const sarifCi = JSON.parse(integralCiSarif.stdout);
      assert.ok(sarifCi.runs[0].results.some((r) => r.ruleId === 'configuracion-ci/CI001'));

      const sinArgs = correrCli(['auditar-ci']);
      assert.equal(sinArgs.status, 1);
      assert.match(sinArgs.stderr, /--archivo/);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REGLAS_CALIDAD_TESTS,
  tokenizarCodigoTest,
  extraerBloquesPruebas,
  auditarCodigoTests,
  auditarArchivoTests,
  auditarDirectorioTests,
  evaluarCompuertaCalidadTests,
  formatearResumenCalidadTestsMarkdown,
} from '../src/index.js';

describe('auditor-calidad-tests · Tokenizador JS/TS y Extractor de Bloques', () => {
  it('ignora comentarios, literales de cadena, regex y plantillas sin falsos positivos', () => {
    const codigo = `
      // it.skip('comentario de linea', () => { Math.random(); });
      /*
        expect(true).toBe(true);
        Date.now();
      */
      describe('Parser resiliente', () => {
        it('valida patrones y plantillas sin confundir cadenas con codigo', () => {
          const texto = "it.skip('falso'); expect(true).toBe(true); Math.random();";
          const regex = /it\\.skip|Date\\.now/i;
          const plantilla = \`Ejemplo \${({ etiqueta: 'ok' }).etiqueta} con texto Math.random()\`;
          assert.equal(regex.test('it.skip'), true);
          assert.ok(texto.includes('expect'));
          assert.match(plantilla, /Ejemplo/);
        });
      });
    `;

    const tokens = tokenizarCodigoTest(codigo);
    const { suites, pruebas } = extraerBloquesPruebas(tokens);

    assert.equal(suites.length, 1);
    assert.equal(pruebas.length, 1);
    assert.equal(pruebas[0].alcance, 'Parser resiliente');

    const reporte = auditarCodigoTests(codigo, { rutaArchivo: 'resiliente.test.js' });
    assert.equal(reporte.puntajeResiliencia, 100);
    assert.equal(reporte.hallazgos.length, 0);
    assert.equal(reporte.clasificacion, 'EXCELENTE');
  });

  it('extrae bloques TypeScript con anotaciones de tipo, test.describe y modificadores each/todo', () => {
    const codigoTs = `
      test.describe('Suite Playwright TS', () => {
        test('flujo principal', async ({ page }: { page: Page }): Promise<void> => {
          const titulo: string = await page.title();
          expect(titulo).toBe('Gestor');
        });

        it.each([1, 2])('caso parametrizado %i', function (n: number): void {
          expect(n * 2).toBeGreaterThan(0);
        });

        test.todo('pendiente de implementar');
      });
    `;

    const reporte = auditarCodigoTests(codigoTs, { rutaArchivo: 'playwright.spec.ts' });
    assert.equal(reporte.totalSuites, 1);
    assert.equal(reporte.totalPruebas, 3);
    assert.equal(reporte.pruebasActivas, 2);
    assert.equal(reporte.pruebasOmitidas, 1);
    assert.equal(reporte.conteoPorRegla['prueba-omitida'], 1);
    assert.equal(reporte.conteoPorRegla['prueba-sin-aserciones'] ?? 0, 0);
  });
});

describe('auditor-calidad-tests · Deteccion de Antipatrones y Resiliencia', () => {
  it('detecta pruebas vacias sin aserciones y llamadas expect() sin matcher', () => {
    const codigo = `
      describe('Casos fragiles', () => {
        it('ejecuta logica pero nunca aserta', () => {
          const resultado = 2 + 2;
          console.log(resultado);
        });

        it('olvida encadenar matcher en expect', () => {
          const total = 10;
          expect(total);
        });
      });
    `;

    const reporte = auditarCodigoTests(codigo);
    assert.equal(reporte.conteoPorRegla['prueba-sin-aserciones'], 1);
    assert.equal(reporte.conteoPorRegla['asercion-incompleta'], 1);
    assert.equal(reporte.conteoPorSeveridad.critica, 2);
    assert.equal(reporte.asercionesEfectivas, 0);
    assert.ok(reporte.puntajeResiliencia <= 40);
    assert.equal(reporte.resilienciaMutacionEstimadaPorc, 0);
  });

  it('detecta tautologias triviales en expect y assert sin penalizar pruebas de determinismo', () => {
    const codigoTautologias = `
      describe('Tautologias', () => {
        it('compara literales y variables identicas', () => {
          const estado = calcularEstado();
          expect(true).toBe(true);
          expect(estado).toBe(estado);
          expect(true).not.toBe(false);
          expect(1).toBeTruthy();
          assert.ok(true);
          assert.equal(42, 42);
          assert.notEqual(true, false);
        });
      });
    `;

    const repTaut = auditarCodigoTests(codigoTautologias);
    assert.equal(repTaut.conteoPorRegla['tautologia-trivial'], 7);
    assert.equal(repTaut.asercionesEfectivas, 0);
    assert.ok(repTaut.puntajeResiliencia <= 40);
    assert.equal(repTaut.resilienciaMutacionEstimadaPorc, 0);

    const codigoDeterminista = `
      function verificarRespuesta(res) {
        assert.equal(res.status, 200);
      }

      describe('Determinismo e idempotencia', () => {
        it('permite comparar dos invocaciones de funcion pura y helpers locales', () => {
          assert.equal(generarSemilla('ci-1'), generarSemilla('ci-1'));
          assert.ok(Array.isArray(obtenerLista()));
          verificarRespuesta({ status: 200 });
        });
      });
    `;

    const repDet = auditarCodigoTests(codigoDeterminista);
    assert.equal(repDet.puntajeResiliencia, 100);
    assert.equal(repDet.hallazgos.length, 0);
  });

  it('detecta pruebas omitidas (.skip/xit/xtest/opciones), exclusivas (.only/fit) y titulos duplicados en el mismo alcance', () => {
    const codigo = `
      describe('Modulo Auth', () => {
        it('rechaza token expirado', () => {
          expect(validarToken('exp')).toBe(false);
        });

        it('rechaza token expirado', () => {
          expect(validarToken('exp2')).toBe(false);
        });

        it.skip('prueba omitida con dot skip', () => {
          expect(validarToken('ok')).toBe(true);
        });

        xit('prueba omitida con xit', () => {
          expect(1).toBe(1);
        });

        test('omitida por objeto de opciones', { skip: true }, () => {
          assert.equal(2, 2);
        });

        it.only('bloquea el resto en CI', () => {
          expect(validarToken('admin')).toBe(true);
        });
      });

      describe('Modulo Tareas', () => {
        it('rechaza token expirado', () => {
          expect(validarTarea()).toBe(false);
        });
      });
    `;

    const reporte = auditarCodigoTests(codigo);
    assert.equal(reporte.conteoPorRegla['titulo-duplicado'], 1);
    assert.equal(reporte.conteoPorRegla['prueba-omitida'], 3);
    assert.equal(reporte.conteoPorRegla['prueba-exclusiva-only'], 1);
    assert.equal(reporte.pruebasOmitidas, 3);
    assert.equal(reporte.pruebasExclusivas, 1);
  });

  it('detecta riesgos de flakiness con Math.random(), Date.now() y new Date() solo cuando carecen de mock', () => {
    const codigoFlaky = `
      describe('Flakiness', () => {
        it('depende de azar y reloj del sistema', () => {
          const id = Math.random();
          const ahora = Date.now();
          const fecha = new Date();
          const fija = new Date('2026-11-23T12:00:00Z');
          expect(id).toBeGreaterThanOrEqual(0);
          expect(ahora).toBeGreaterThan(0);
          expect(fecha.getFullYear()).toBe(fija.getFullYear());
        });
      });
    `;

    const repFlaky = auditarCodigoTests(codigoFlaky);
    assert.equal(repFlaky.conteoPorRegla['riesgo-flakiness-no-determinista'], 3);

    const codigoMockeado = `
      describe('Determinista con mocks', () => {
        it('controla reloj y entropia con fakes', () => {
          vi.useFakeTimers();
          vi.spyOn(Math, 'random').mockReturnValue(0.5);
          const id = Math.random();
          const ahora = Date.now();
          const fecha = new Date();
          expect(id).toBe(0.5);
          expect(ahora).toBeGreaterThan(0);
          expect(fecha).toBeInstanceOf(Date);
        });
      });
    `;

    const repMock = auditarCodigoTests(codigoMockeado);
    assert.equal(repMock.conteoPorRegla['riesgo-flakiness-no-determinista'] ?? 0, 0);
    assert.equal(repMock.puntajeResiliencia, 100);
  });

  it('penaliza archivos sin pruebas, soporta ignorarReglas y expone catalogo inmutable', () => {
    assert.equal(Object.isFrozen(REGLAS_CALIDAD_TESTS), true);

    const sinPruebas = auditarCodigoTests('export const helper = (a, b) => a + b;');
    assert.equal(sinPruebas.puntajeResiliencia, 0);
    assert.equal(sinPruebas.conteoPorRegla['archivo-sin-pruebas'], 1);

    const codigoOmitido = `
      describe('Omitida', () => {
        it.skip('temporal', () => { assert.equal(obtener(), 1); });
      });
    `;
    const ignorada = auditarCodigoTests(codigoOmitido, { ignorarReglas: ['prueba-omitida'] });
    assert.equal(ignorada.puntajeResiliencia, 100);
    assert.equal(ignorada.hallazgos.length, 0);
  });
});

describe('auditor-calidad-tests · Auditoria de Directorios, Compuerta CI y Markdown', () => {
  it('audita directorios recursivamente ignorando node_modules, evalua compuerta y formatea Markdown', () => {
    const dirTemp = mkdtempSync(join(tmpdir(), 'qa-auditor-tests-'));
    try {
      const subDir = join(dirTemp, 'modulo');
      const nodeModules = join(dirTemp, 'node_modules');
      mkdirSync(subDir, { recursive: true });
      mkdirSync(nodeModules, { recursive: true });

      const archivoLimpio = join(dirTemp, 'limpio.test.js');
      const archivoDebil = join(subDir, 'debil.spec.ts');
      const archivoAuxiliar = join(dirTemp, 'utilidades.js');
      const archivoIgnorado = join(nodeModules, 'tercero.test.js');

      writeFileSync(
        archivoLimpio,
        `
          describe('Limpio', () => {
            it('calcula suma correcta', () => {
              assert.equal(sumar(2, 3), 5);
            });
            it('valida resta correcta', () => {
              assert.equal(restar(5, 2), 3);
            });
          });
        `,
        'utf8'
      );

      writeFileSync(
        archivoDebil,
        `
          describe('Debil', () => {
            it('tautologia | pipe', () => {
              expect(true).toBe(true);
            });
            it.skip('omitida', () => {
              expect(sumar(1, 1)).toBe(2);
            });
          });
        `,
        'utf8'
      );

      writeFileSync(archivoAuxiliar, 'export const dummy = 1;', 'utf8');
      writeFileSync(archivoIgnorado, "it('vacia', () => {});", 'utf8');

      const repArchivo = auditarArchivoTests(archivoLimpio);
      assert.equal(repArchivo.puntajeResiliencia, 100);

      const repDir = auditarDirectorioTests(dirTemp);
      assert.equal(repDir.totalArchivos, 2);
      assert.equal(repDir.totalPruebas, 4);
      assert.equal(repDir.archivos[0].archivo, 'modulo/debil.spec.ts');

      const compuertaRechazada = evaluarCompuertaCalidadTests(repDir, {
        minPuntaje: 85,
        maxAltas: 0,
        maxOmitidas: 0,
      });
      assert.equal(compuertaRechazada.aprobada, false);
      assert.ok(compuertaRechazada.infracciones.length >= 2);

      const mdRechazada = formatearResumenCalidadTestsMarkdown(compuertaRechazada);
      assert.match(mdRechazada, /Compuerta de Calidad de Tests QA: RECHAZADA/);
      assert.match(mdRechazada, /tautologia \\\| pipe/);
      assert.match(mdRechazada, /### Infracciones de Compuerta/);

      const compuertaAprobada = evaluarCompuertaCalidadTests(repArchivo, { minPuntaje: 90 });
      assert.equal(compuertaAprobada.aprobada, true);
      const mdAprobada = formatearResumenCalidadTestsMarkdown(compuertaAprobada);
      assert.match(mdAprobada, /Compuerta de Calidad de Tests QA: APROBADA/);
    } finally {
      rmSync(dirTemp, { recursive: true, force: true });
    }
  });

  it('valida argumentos invalidos en las funciones publicas del auditor', () => {
    assert.throws(() => tokenizarCodigoTest(null), TypeError);
    assert.throws(() => auditarCodigoTests('it("a", () => {})', { ignorarReglas: 'no' }), TypeError);
    assert.throws(() => auditarArchivoTests(''), TypeError);
    assert.throws(() => auditarDirectorioTests('', {}), TypeError);
    assert.throws(() => evaluarCompuertaCalidadTests(123), TypeError);
    assert.throws(() => evaluarCompuertaCalidadTests('it("a", () => {})', { minPuntaje: 120 }), RangeError);
    assert.throws(() => formatearResumenCalidadTestsMarkdown(null), TypeError);
  });
});

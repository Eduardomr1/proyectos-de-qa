import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  agruparRangosLineas,
  parsearLcov,
  calcularResumenCobertura,
  evaluarCompuertaCobertura,
  compararCoberturaContraLineaBase,
  formatearResumenCoberturaMarkdown,
} from '../src/analizador-cobertura.js';

const SAMPLE_LCOV = `TN:unit-suite
SF:src\\auth\\session.js
FN:5,validarToken
FN:14,cerrarSesion
FNDA:4,validarToken
FNDA:0,cerrarSesion
DA:5,4
DA:6,4
DA:7,0
DA:14,0
DA:15,0
BRDA:6,0,0,3
BRDA:6,0,1,1
LF:5
LH:2
end_of_record
SF:src/utils/math.js
FN:1,sumar
FNDA:10,sumar
DA:1,10
DA:2,10
DA:3,10
end_of_record
`;

describe('analizador-cobertura · Parser LCOV y Agrupacion de Rangos', () => {
  it('agrupa lineas descubiertas consecutivas en rangos ordenados sin duplicados', () => {
    assert.deepEqual(agruparRangosLineas([15, 7, 8, 9, 14, 7]), ['7-9', '14-15']);
    assert.deepEqual(agruparRangosLineas([]), []);
  });

  it('parsea registros LCOV normalizando rutas Windows, funciones, ramas y rangos descubiertos', () => {
    const registros = parsearLcov(SAMPLE_LCOV);
    assert.equal(registros.length, 2);

    const auth = registros[0];
    assert.equal(auth.ruta, 'src/auth/session.js');
    assert.deepEqual(auth.lineas, { encontradas: 5, cubiertas: 2, porcentaje: 40 });
    assert.deepEqual(auth.funciones, { encontradas: 2, cubiertas: 1, porcentaje: 50 });
    assert.deepEqual(auth.ramas, { encontradas: 2, cubiertas: 2, porcentaje: 100 });
    assert.deepEqual(auth.lineasDescubiertas, [7, 14, 15]);
    assert.deepEqual(auth.rangosDescubiertos, ['7', '14-15']);
    assert.deepEqual(auth.funcionesSinCobertura, ['cerrarSesion']);

    const math = registros[1];
    assert.equal(math.ruta, 'src/utils/math.js');
    assert.equal(math.lineas.porcentaje, 100);
    assert.equal(math.ramas.porcentaje, 100);
  });

  it('soporta registros LCOV resumidos solo con LF/LH sin entradas DA', () => {
    const soloTotales = `SF:src/legacy.js\nLF:20\nLH:15\nFNF:4\nFNH:3\nBRF:8\nBRH:4\nend_of_record`;
    const [reg] = parsearLcov(soloTotales);
    assert.equal(reg.lineas.porcentaje, 75);
    assert.equal(reg.funciones.porcentaje, 75);
    assert.equal(reg.ramas.porcentaje, 50);
  });
});

describe('analizador-cobertura · Resumen Global, Compuertas y Regresiones', () => {
  it('calcula cobertura ponderada global y ordena archivos por riesgo descendente', () => {
    const archivos = parsearLcov(SAMPLE_LCOV);
    const resumen = calcularResumenCobertura(archivos);

    assert.equal(resumen.totalArchivos, 2);
    // 5 covered lines out of 8 total lines = 62.5%
    assert.equal(resumen.lineas.porcentaje, 62.5);
    assert.equal(resumen.archivosOrdenadosPorRiesgo[0].ruta, 'src/auth/session.js');
  });

  it('evalua compuerta global y reglas diferenciadas por ruta critica', () => {
    const archivos = parsearLcov(`
SF:src/utils/helper.js
DA:1,1
DA:2,1
DA:3,1
DA:4,1
DA:5,1
end_of_record
SF:src/auth/login.js
DA:1,1
DA:2,1
DA:3,1
DA:4,1
DA:5,0
end_of_record
`);
    // Global lines = 9/10 = 90%, pero src/auth/login.js tiene 80% (< 95% critico)
    const veredicto = evaluarCompuertaCobertura(archivos, {
      minLineasPorc: 85,
      reglasPorRuta: [{ patron: /auth/, minLineasPorc: 95 }],
    });

    assert.equal(veredicto.aprobada, false);
    assert.equal(veredicto.incumplimientosCriticos.length, 1);
    assert.equal(veredicto.incumplimientosCriticos[0].ruta, 'src/auth/login.js');
    assert.match(veredicto.infracciones[0], /Módulo crítico bajo umbral/);
  });

  it('detecta regresiones por archivo y globales contra linea base (ratchet gate)', () => {
    const base = parsearLcov(`
SF:src/pagos.js
DA:1,1
DA:2,1
DA:3,1
DA:4,1
end_of_record
`);
    const actualConCaida = parsearLcov(`
SF:src/pagos.js
DA:1,1
DA:2,1
DA:3,0
DA:4,0
end_of_record
SF:src/nuevo.js
DA:1,1
end_of_record
`);

    const diff = compararCoberturaContraLineaBase(actualConCaida, base, 0.5);
    assert.equal(diff.sinRegresion, false);
    assert.equal(diff.regresionesPorArchivo.length, 1);
    assert.equal(diff.regresionesPorArchivo[0].deltaPorc, -50);
    assert.equal(diff.archivosNuevos.length, 1);
    assert.equal(diff.archivosNuevos[0].ruta, 'src/nuevo.js');
  });

  it('formatea reporte Markdown legible para comentarios de Pull Request', () => {
    const archivos = parsearLcov(SAMPLE_LCOV);
    const evalRechazada = evaluarCompuertaCobertura(archivos, { minLineasPorc: 90 });
    const md = formatearResumenCoberturaMarkdown(evalRechazada);

    assert.match(md, /RECHAZADA/);
    assert.match(md, /62\.5%/);
    assert.match(md, /Infracciones Detectadas/);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REGLAS_CRITICIDAD_REGRESION,
  PESOS_RIESGO_POR_DEFECTO,
  normalizarInventarioPruebas,
  normalizarCambiosDiff,
  calcularPuntajeRiesgoPrueba,
  priorizarSuiteRegresion,
  evaluarCompuertaRegresion,
  priorizarDesdeArchivos,
  formatearReporteRegresionMarkdown,
} from '../src/index.js';

describe('priorizador-regresion · Normalizacion y reglas inmutables', () => {
  it('expone catalogo de criticidad y pesos por defecto congelados', () => {
    assert.equal(Object.isFrozen(REGLAS_CRITICIDAD_REGRESION), true);
    assert.equal(Object.isFrozen(PESOS_RIESGO_POR_DEFECTO), true);
    assert.ok(REGLAS_CRITICIDAD_REGRESION.length >= 5);
  });

  it('normaliza inventarios con arreglos, objetos envoltorio, etiquetas smoke y modulos inferidos', () => {
    const inventario = normalizarInventarioPruebas({
      pruebas: [
        {
          nombre: 'Login valido',
          archivo: 'tests\\auth.test.js',
          duracionMs: 400,
          etiquetas: ['smoke'],
          fallosRecientes: 2,
          ejecucionesRecientes: 10,
        },
        {
          id: 'ui-footer',
          duracionMs: 1200,
          modulos: ['./src/ui/footer.js'],
          criticidad: 'baja',
        },
      ],
    });

    assert.equal(inventario.length, 2);
    assert.equal(inventario[0].archivo, 'tests/auth.test.js');
    assert.deepEqual(inventario[0].modulos, ['auth']);
    assert.equal(inventario[0].obligatoria, true);
    assert.equal(inventario[0].tasaFallo, 0.2);
    assert.equal(inventario[1].modulos[0], 'src/ui/footer.js');
    assert.equal(inventario[1].criticidadExplicita.nivel, 'baja');
  });

  it('normaliza cambios diff desde texto plano git diff, comas y objetos con deduplicacion', () => {
    const desdeTexto = normalizarCambiosDiff('src/auth.js\n./src/pagos.js\nsrc/auth.js\n');
    assert.equal(desdeTexto.length, 2);
    assert.equal(desdeTexto[0].archivo, 'src/auth.js');
    assert.equal(desdeTexto[0].lineasCambiadas, 2);

    const desdeObjetos = normalizarCambiosDiff([
      { file: 'src\\core\\router.js', linesChanged: 15 },
      'src/core/router.js',
    ]);
    assert.equal(desdeObjetos.length, 1);
    assert.equal(desdeObjetos[0].archivo, 'src/core/router.js');
    assert.equal(desdeObjetos[0].lineasCambiadas, 16);
  });

  it('rechaza entradas invalidas con TypeError o RangeError', () => {
    assert.throws(() => normalizarInventarioPruebas('invalido'), TypeError);
    assert.throws(() => normalizarInventarioPruebas([{ duracionMs: -5, nombre: 'x' }]), RangeError);
    assert.throws(() => normalizarCambiosDiff(12345), TypeError);
  });
});

describe('priorizador-regresion · Calculo de riesgo e impacto transitivo', () => {
  it('asigna mayor puntaje a impacto directo + criticidad alta/critica + fallos recientes', () => {
    const [pAuth, pFooter] = normalizarInventarioPruebas([
      {
        nombre: 'Auth JWT',
        modulos: ['src/auth.js'],
        duracionMs: 500,
        fallosRecientes: 3,
        ejecucionesRecientes: 10,
        tasaFlaky: 0.2,
      },
      {
        nombre: 'Footer static',
        modulos: ['src/ui/footer.js'],
        duracionMs: 5000,
      },
    ]);

    const cambios = normalizarCambiosDiff(['src/auth.js']);
    const rAuth = calcularPuntajeRiesgoPrueba(pAuth, { cambios });
    const rFooter = calcularPuntajeRiesgoPrueba(pFooter, { cambios });

    assert.equal(rAuth.impactoDirecto, true);
    assert.equal(rAuth.nivelCriticidad, 'critica');
    assert.ok(rAuth.puntajeRiesgo >= 60);
    assert.ok(rAuth.razones.some((r) => r.startsWith('impacto-directo:')));
    assert.ok(rAuth.razones.includes('criticidad:critica'));

    assert.equal(rFooter.impactoDirecto, false);
    assert.equal(rFooter.nivelRiesgo, 'bajo');
    assert.ok(rAuth.puntajeRiesgo > rFooter.puntajeRiesgo);
    assert.ok(rAuth.densidadRiesgoPorSegundo > rFooter.densidadRiesgoPorSegundo);
  });
});

describe('priorizador-regresion · Estrategias, presupuesto CI y compuerta', () => {
  const suiteEjemplo = [
    {
      nombre: 'smoke-health',
      modulos: ['src/health.js'],
      duracionMs: 300,
      etiquetas: ['smoke'],
    },
    {
      nombre: 'auth-login',
      modulos: ['src/auth.js'],
      duracionMs: 1000,
      fallosRecientes: 2,
      ejecucionesRecientes: 5,
    },
    {
      nombre: 'pagos-checkout',
      modulos: ['src/pagos.js'],
      duracionMs: 1500,
    },
    {
      nombre: 'perfil-avatar',
      modulos: ['src/perfil.js'],
      duracionMs: 4000,
    },
    {
      nombre: 'reporte-export-lento',
      modulos: ['src/export.js'],
      duracionMs: 8000,
    },
  ];

  const dependenciasEjemplo = {
    'src/pagos.js': ['src/auth.js'],
    'src/auth.js': ['src/pagos.js'], // ciclo intencional para verificar proteccion
  };

  it('selecciona pruebas impactadas y obligatorias dentro del presupuesto CI (eficiencia)', () => {
    const plan = priorizarSuiteRegresion(suiteEjemplo, {
      cambios: ['src/auth.js'],
      dependencias: dependenciasEjemplo,
      presupuestoMs: 3000,
      estrategia: 'eficiencia',
    });

    assert.equal(plan.resumen.estrategiaUsada, 'eficiencia');
    assert.ok(plan.resumen.duracionSeleccionadaMs <= 3000);
    const nombres = plan.seleccionadas.map((p) => p.nombre);
    assert.equal(nombres[0], 'smoke-health');
    assert.ok(nombres.includes('auth-login'));
    assert.ok(nombres.includes('pagos-checkout')); // impacto transitivo por dependencia
    assert.equal(plan.resumen.coberturaImpactoPorc, 100);
    assert.ok(plan.resumen.ahorroTiempoMs > 0);
  });

  it('soporta estrategia optimo (mochila 0/1 DP) y estrategia riesgo', () => {
    const planOptimo = priorizarSuiteRegresion(suiteEjemplo, {
      cambios: ['src/auth.js'],
      dependencias: dependenciasEjemplo,
      presupuestoMs: 3000,
      estrategia: 'optimo',
    });
    assert.equal(planOptimo.resumen.estrategiaUsada, 'optimo');
    assert.ok(planOptimo.resumen.duracionSeleccionadaMs <= 3000);
    assert.ok(planOptimo.seleccionadas.some((p) => p.nombre === 'auth-login'));

    const planRiesgo = priorizarSuiteRegresion(suiteEjemplo, {
      cambios: ['src/auth.js'],
      dependencias: dependenciasEjemplo,
      presupuestoMs: 3000,
      estrategia: 'riesgo',
    });
    assert.equal(planRiesgo.resumen.estrategiaUsada, 'riesgo');
    assert.ok(planRiesgo.resumen.duracionSeleccionadaMs <= 3000);
  });

  it('evalua compuerta CI aprobada y bloqueada por impacto/riesgo/criticas diferidas', () => {
    const planSuficiente = priorizarSuiteRegresion(suiteEjemplo, {
      cambios: ['src/auth.js'],
      dependencias: dependenciasEjemplo,
      presupuestoMs: 3000,
    });
    const ok = evaluarCompuertaRegresion(planSuficiente, {
      minCoberturaRiesgoPorc: 50,
      minCoberturaImpactoPorc: 100,
    });
    assert.equal(ok.aprobada, true);
    assert.equal(ok.violaciones.length, 0);

    const planMuyCorto = priorizarSuiteRegresion(suiteEjemplo, {
      cambios: ['src/auth.js'],
      dependencias: dependenciasEjemplo,
      presupuestoMs: 500,
    });
    const bloqueada = evaluarCompuertaRegresion(planMuyCorto, {
      minCoberturaRiesgoPorc: 80,
      minCoberturaImpactoPorc: 100,
    });
    assert.equal(bloqueada.aprobada, false);
    assert.ok(bloqueada.violaciones.some((v) => v.includes('impactadas')));
    assert.ok(bloqueada.violaciones.some((v) => v.includes('riesgo')));
  });

  it('carga archivos desde disco y formatea reporte Markdown ejecutivo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'herramientas-qa-reg-'));
    try {
      const rutaInv = join(dir, 'inventario.json');
      const rutaCambios = join(dir, 'diff.txt');
      const rutaDeps = join(dir, 'deps.json');

      writeFileSync(rutaInv, JSON.stringify(suiteEjemplo), 'utf8');
      writeFileSync(rutaCambios, 'src/auth.js\n', 'utf8');
      writeFileSync(rutaDeps, JSON.stringify(dependenciasEjemplo), 'utf8');

      const plan = priorizarDesdeArchivos({
        rutaInventario: rutaInv,
        rutaCambios,
        rutaDependencias: rutaDeps,
        opciones: { presupuestoMs: 3000 },
      });
      const evalGate = evaluarCompuertaRegresion(plan, { minCoberturaRiesgoPorc: 50 });
      const md = formatearReporteRegresionMarkdown(evalGate);

      assert.match(md, /Compuerta APROBADA · Priorizador de Regresion/);
      assert.match(md, /Top Pruebas Priorizadas/);
      assert.match(md, /auth-login/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

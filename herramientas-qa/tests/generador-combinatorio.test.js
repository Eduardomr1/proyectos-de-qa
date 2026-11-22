import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizarModeloCombinatorio,
  validarRestriccionesCaso,
  generarMatrizPairwise,
  evaluarCoberturaPares,
  evaluarCompuertaCombinatoria,
  formatearMatrizCombinatoriaMarkdown,
  formatearMatrizCombinatoriaCsv,
} from '../src/index.js';

describe('generador-combinatorio · Normalización de modelos y validación de restricciones', () => {
  it('normaliza modelos desde objeto plano y arreglo de descriptores preservando tipado estricto', () => {
    const desdeObjeto = normalizarModeloCombinatorio({
      codigo: [1, '1', 1, true, 'true', null],
      canal: ['web', 'api', 'web'],
    });
    assert.deepEqual(desdeObjeto.ordenParametros, ['codigo', 'canal']);
    assert.deepEqual(desdeObjeto.parametros[0].valores, [1, '1', true, 'true', null]);
    assert.deepEqual(desdeObjeto.parametros[1].valores, ['web', 'api']);

    const desdeArreglo = normalizarModeloCombinatorio([
      { nombre: ' navegador ', valores: ['chromium', 'firefox'] },
      { nombre: 'tema', valores: ['claro', 'oscuro'] },
    ]);
    assert.deepEqual(desdeArreglo.ordenParametros, ['navegador', 'tema']);
  });

  it('rechaza modelos vacios, parametros duplicados o dominios invalidos', () => {
    assert.throws(() => normalizarModeloCombinatorio({}), RangeError);
    assert.throws(() => normalizarModeloCombinatorio(null), TypeError);
    assert.throws(() => normalizarModeloCombinatorio({ a: [] }), RangeError);
    assert.throws(
      () =>
        normalizarModeloCombinatorio([
          { nombre: 'so', valores: ['linux'] },
          { nombre: 'so', valores: ['macos'] },
        ]),
      RangeError
    );
  });

  it('evalua restricciones declarativas, descriptores con metadatos y predicados con tipado estricto', () => {
    const restricciones = [
      { navegador: 'safari', so: 'windows' },
      {
        id: 'plan-gratis-limite',
        descripcion: 'El plan gratis no soporta SSO',
        condiciones: { plan: 'gratis', sso: true },
      },
      (caso) => caso.reintentos === 0 && caso.timeoutMs > 30000,
    ];

    const valido = validarRestriccionesCaso(
      { navegador: 'safari', so: 'macos', plan: 'gratis', sso: 'true', reintentos: 0, timeoutMs: 5000 },
      restricciones
    );
    // sso: 'true' (string) no debe coincidir con sso: true (boolean)
    assert.equal(valido.valido, true);
    assert.equal(valido.violaciones.length, 0);

    const invalido = validarRestriccionesCaso(
      { navegador: 'safari', so: 'windows', plan: 'gratis', sso: true, reintentos: 0, timeoutMs: 45000 },
      restricciones
    );
    assert.equal(invalido.valido, false);
    assert.equal(invalido.violaciones.length, 3);
    assert.equal(invalido.violaciones[1].id, 'plan-gratis-limite');

    assert.throws(() => validarRestriccionesCaso({}, [{}]), RangeError);
  });
});

describe('generador-combinatorio · Algoritmo Pairwise (IPO) y cobertura 100% de pares', () => {
  it('compacta una matriz simetrica 3x3x3x3 (81 -> <=15 casos) cubriendo 100% de los 54 pares', () => {
    const modelo = {
      navegador: ['chromium', 'firefox', 'webkit'],
      so: ['linux', 'windows', 'macos'],
      red: ['wifi', '4g', 'offline'],
      idioma: ['es', 'en', 'pt'],
    };

    const resultado = generarMatrizPairwise(modelo);
    assert.equal(resultado.estadisticas.combinacionesCartesianas, 81);
    assert.equal(resultado.estadisticas.paresTotalesTeoricos, 54);
    assert.equal(resultado.estadisticas.paresValidos, 54);
    assert.equal(resultado.estadisticas.paresCubiertos, 54);
    assert.equal(resultado.estadisticas.coberturaParesPorc, 100);
    assert.equal(resultado.paresNoCubiertos.length, 0);
    assert.ok(resultado.casos.length >= 9 && resultado.casos.length <= 15);
    assert.ok(resultado.estadisticas.reduccionPorc >= 80);

    // Preserva orden original de claves en cada caso generado
    assert.deepEqual(Object.keys(resultado.casos[0]), ['navegador', 'so', 'red', 'idioma']);

    // Verificacion independiente con el auditor de pares
    const auditoria = evaluarCoberturaPares(modelo, resultado.casos);
    assert.equal(auditoria.coberturaParesPorc, 100);
    assert.equal(auditoria.paresFaltantes.length, 0);
    assert.equal(auditoria.casosDuplicados.length, 0);
  });

  it('reduce drasticamente una matriz QA asimetrica grande (324 combinaciones) al 100% 2-way', () => {
    const modelo = {
      viewport: ['desktop', 'mobile'],
      navegador: ['chromium', 'firefox', 'webkit'],
      so: ['linux', 'windows', 'macos'],
      autenticacion: ['jwt', 'oauth', 'api-key'],
      idioma: ['es', 'en', 'fr'],
      tema: ['claro', 'oscuro'],
    };

    const resultado = generarMatrizPairwise(modelo);
    assert.equal(resultado.estadisticas.combinacionesCartesianas, 324);
    assert.equal(resultado.estadisticas.coberturaParesPorc, 100);
    assert.ok(resultado.casos.length <= 22, `Se esperaban <=22 casos, recibidos: ${resultado.casos.length}`);
    assert.ok(resultado.estadisticas.reduccionPorc >= 93);

    const auditoria = evaluarCoberturaPares(modelo, resultado.casos);
    assert.equal(auditoria.coberturaParesPorc, 100);
    assert.equal(auditoria.casosFueraDeDominio.length, 0);
  });

  it('maneja casos limite de 1 parametro, 2 parametros y dominios de cardinalidad 1', () => {
    const uno = generarMatrizPairwise(
      { entorno: ['dev', 'staging', 'prod'] },
      { restricciones: [{ entorno: 'prod' }], casosSemilla: [{ entorno: 'staging' }] }
    );
    assert.deepEqual(uno.casos, [{ entorno: 'staging' }, { entorno: 'dev' }]);
    assert.equal(uno.estadisticas.coberturaParesPorc, 100);

    const dos = generarMatrizPairwise({
      metodo: ['GET', 'POST'],
      formato: ['json', 'xml', 'csv'],
    });
    assert.equal(dos.casos.length, 6);
    assert.equal(dos.estadisticas.coberturaParesPorc, 100);
    assert.equal(dos.estadisticas.reduccionPorc, 0);

    const unitario = generarMatrizPairwise({ a: [1], b: ['x'], c: [true] });
    assert.deepEqual(unitario.casos, [{ a: 1, b: 'x', c: true }]);
    assert.equal(unitario.estadisticas.coberturaParesPorc, 100);
  });

  it('respeta restricciones declarativas, acopladas e incompatibilidades indirectas sin generar casos invalidos', () => {
    const modelo = {
      navegador: ['chromium', 'firefox', 'safari'],
      so: ['linux', 'windows', 'macos'],
      dispositivo: ['desktop', 'mobile'],
      tema: ['claro', 'oscuro'],
    };
    const restricciones = [
      { navegador: 'safari', so: 'linux' },
      { navegador: 'safari', so: 'windows' },
      { navegador: 'firefox', so: 'macos', dispositivo: 'mobile' },
    ];

    const resultado = generarMatrizPairwise(modelo, { restricciones });
    assert.equal(resultado.estadisticas.coberturaParesPorc, 100);
    assert.equal(resultado.estadisticas.paresExcluidosPorRestriccion, 2);

    const auditoria = evaluarCoberturaPares(modelo, resultado.casos, { restricciones });
    assert.equal(auditoria.casosConRestriccionViolada.length, 0);
    assert.equal(auditoria.coberturaParesPorc, 100);

    // Restricciones acopladas que hacen un valor completamente insatisfacible
    const modeloAcoplado = {
      motor: ['sqlite', 'postgres'],
      modo: ['memoria', 'disco'],
      replica: ['activa', 'inactiva'],
    };
    const restriccionesAcopladas = [
      { motor: 'sqlite', replica: 'activa' },
      { motor: 'sqlite', replica: 'inactiva' },
    ];
    const resAcoplado = generarMatrizPairwise(modeloAcoplado, {
      restricciones: restriccionesAcopladas,
    });
    assert.equal(resAcoplado.estadisticas.coberturaParesPorc, 100);
    assert.ok(resAcoplado.casos.length > 0);
    assert.ok(resAcoplado.casos.every((c) => c.motor === 'postgres'));

    // Restriccion que referencia parametro inexistente lanza RangeError
    assert.throws(
      () => generarMatrizPairwise(modelo, { restricciones: [{ inexistente: 'x' }] }),
      RangeError
    );
  });

  it('soporta restricciones mediante predicados personalizados y escenarios totalmente prohibidos', () => {
    const modelo = {
      plan: ['gratis', 'pro', 'empresa'],
      usuarios: [1, 10, 100],
      auditoria: [false, true],
    };
    const restricciones = [
      {
        id: 'solo-pagos-mas-usuarios',
        prohibir: (caso) => caso.plan === 'gratis' && caso.usuarios > 1,
      },
      (caso) => caso.plan === 'gratis' && caso.auditoria === true,
    ];

    const res = generarMatrizPairwise(modelo, { restricciones });
    assert.equal(res.estadisticas.coberturaParesPorc, 100);
    const compuerta = evaluarCompuertaCombinatoria(modelo, res.casos, { restricciones });
    assert.equal(compuerta.aprobada, true);

    // Modelo donde todas las combinaciones estan prohibidas
    const vacio = generarMatrizPairwise(
      { a: [1, 2], b: [3, 4] },
      { restricciones: [() => true] }
    );
    assert.deepEqual(vacio.casos, []);
    assert.equal(vacio.estadisticas.paresValidos, 0);
    assert.equal(vacio.estadisticas.coberturaParesPorc, 100);
  });

  it('integra casosSemilla obligatorios y garantiza reproducibilidad determinista por semilla', () => {
    const modelo = {
      navegador: ['chromium', 'firefox', 'webkit'],
      so: ['linux', 'windows', 'macos'],
      rol: ['admin', 'editor', 'lector'],
    };
    const semillaObligatoria = [
      { navegador: 'chromium', so: 'linux', rol: 'admin' },
      { navegador: 'webkit', so: 'macos', rol: 'lector' },
    ];

    const conSemillaA = generarMatrizPairwise(modelo, {
      casosSemilla: semillaObligatoria,
      semilla: 'ci-run-2026',
    });
    const conSemillaB = generarMatrizPairwise(modelo, {
      casosSemilla: semillaObligatoria,
      semilla: 'ci-run-2026',
    });

    assert.deepEqual(conSemillaA.casos, conSemillaB.casos);
    assert.deepEqual(conSemillaA.casos.slice(0, 2), semillaObligatoria);
    assert.equal(conSemillaA.estadisticas.coberturaParesPorc, 100);

    // Caso semilla que incumple restriccion o dominio debe rechazarse
    assert.throws(
      () =>
        generarMatrizPairwise(modelo, {
          restricciones: [{ navegador: 'webkit', so: 'windows' }],
          casosSemilla: [{ navegador: 'webkit', so: 'windows', rol: 'admin' }],
        }),
      RangeError
    );
    assert.throws(
      () =>
        generarMatrizPairwise(modelo, {
          casosSemilla: [{ navegador: 'opera', so: 'linux', rol: 'admin' }],
        }),
      RangeError
    );
  });
});

describe('generador-combinatorio · Auditoria de suites, Compuerta CI y Exportadores', () => {
  const MODELO_API = {
    metodo: ['GET', 'POST'],
    auth: ['valida', 'expirada'],
    formato: ['json', 'xml'],
  };

  it('detecta pares faltantes, violaciones de restriccion, casos fuera de dominio y duplicados', () => {
    const casosParciales = [
      { metodo: 'GET', auth: 'valida', formato: 'json' },
      { metodo: 'GET', auth: 'valida', formato: 'json' }, // duplicado
      { metodo: 'POST', auth: 'expirada', formato: 'xml' }, // violara restriccion
      { metodo: 'DELETE', auth: 'valida', formato: 'json' }, // fuera de dominio
    ];
    const restricciones = [{ metodo: 'POST', auth: 'expirada' }];

    const evalPares = evaluarCoberturaPares(MODELO_API, casosParciales, { restricciones });
    assert.equal(evalPares.totalCasosAnalizados, 4);
    assert.equal(evalPares.casosValidos, 2);
    assert.equal(evalPares.casosDuplicados.length, 1);
    assert.equal(evalPares.casosConRestriccionViolada.length, 1);
    assert.equal(evalPares.casosFueraDeDominio.length, 1);
    // El caso que viola restriccion NO debe acreditar cobertura de pares
    assert.ok(evalPares.coberturaParesPorc < 100);
    assert.ok(evalPares.paresFaltantes.length > 0);
    assert.equal(evalPares.coberturaPorParParametros.length, 3);

    const compuerta = evaluarCompuertaCombinatoria(MODELO_API, casosParciales, {
      restricciones,
      minCoberturaParesPorc: 100,
      permitirDuplicados: false,
      maxCasos: 3,
    });
    assert.equal(compuerta.aprobada, false);
    assert.equal(compuerta.infracciones.length, 5);
  });

  it('formatea reportes Markdown (matriz y compuerta) y exporta CSV RFC 4180 escapado', () => {
    const modeloEspecial = {
      escenario: ['normal', 'con, coma', 'con "comillas" y | pipe'],
      estado: ['activo', 'inactivo'],
    };

    const generada = generarMatrizPairwise(modeloEspecial);
    const mdMatriz = formatearMatrizCombinatoriaMarkdown(generada);
    assert.match(mdMatriz, /Matriz de Pruebas Combinatorias/);
    assert.match(mdMatriz, /con "comillas" y \\\| pipe/);

    const csv = formatearMatrizCombinatoriaCsv(generada.casos, generada.ordenParametros);
    const lineasCsv = csv.split('\n');
    assert.equal(lineasCsv[0], 'escenario,estado');
    assert.ok(lineasCsv.some((l) => l.startsWith('"con, coma",')));
    assert.ok(lineasCsv.some((l) => l.startsWith('"con ""comillas"" y | pipe",')));
    assert.equal(formatearMatrizCombinatoriaCsv([]), '');

    const compuertaFallida = evaluarCompuertaCombinatoria(
      { a: [1, 2, 3, 4], b: ['w', 'x', 'y', 'z'] },
      [{ a: 1, b: 'w' }]
    );
    const mdCompuerta = formatearMatrizCombinatoriaMarkdown(compuertaFallida);
    assert.match(mdCompuerta, /Compuerta Combinatoria QA: RECHAZADA/);
    assert.match(mdCompuerta, /Infracciones Detectadas/);
    assert.match(mdCompuerta, /Pares Faltantes/);
    assert.match(mdCompuerta, /par\(es\) más/);
  });

  it('valida contratos de entrada, suites vacias, casos malformados y columnas CSV inferidas', () => {
    const compuertaVacia = evaluarCompuertaCombinatoria(MODELO_API, []);
    assert.equal(compuertaVacia.aprobada, false);
    assert.ok(compuertaVacia.infracciones.some((i) => /no contiene casos/i.test(i)));

    const evalMalformados = evaluarCoberturaPares(MODELO_API, [null, { metodo: 'GET' }]);
    assert.equal(evalMalformados.casosFueraDeDominio.length, 2);
    assert.equal(evalMalformados.casosValidos, 0);

    // Restriccion con valor fuera del subdominio acotado no debe impedir generacion
    const resSubdominio = generarMatrizPairwise(
      { navegador: ['chromium', 'firefox'], so: ['linux', 'macos'] },
      { restricciones: [{ navegador: 'safari', so: 'windows' }] }
    );
    assert.equal(resSubdominio.estadisticas.coberturaParesPorc, 100);
    assert.equal(resSubdominio.estadisticas.paresExcluidosPorRestriccion, 0);

    // CSV inferido sin ordenParametros explicito
    const csvInferido = formatearMatrizCombinatoriaCsv([
      { a: 1, b: null },
      { a: 2, b: 'ok' },
    ]);
    assert.equal(csvInferido, 'a,b\n1,\n2,ok');

    // Guardias de tipos en funciones publicas
    assert.throws(() => validarRestriccionesCaso(null, []), TypeError);
    assert.throws(() => evaluarCoberturaPares(MODELO_API, 'invalido'), TypeError);
    assert.throws(() => formatearMatrizCombinatoriaMarkdown(null), TypeError);
    assert.throws(() => formatearMatrizCombinatoriaCsv('no-arreglo'), TypeError);
  });
});

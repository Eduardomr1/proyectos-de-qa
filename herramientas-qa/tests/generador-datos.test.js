import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  derivarEstadoSemilla,
  crearGeneradorDeterminista,
  generarValoresLimiteTexto,
  generarValoresLimiteEntero,
  generarFronterasNumericasAvanzadas,
  generarVectoresEntradaHostil,
  generarFechasLimiteCalendario,
  generarCredencialesPrueba,
  generarPayloadTarea,
} from '../src/index.js';

describe('generador-datos · PRNG determinista con semilla', () => {
  it('reproduce exactamente la misma secuencia de enteros, tokens y UUIDv4 con igual semilla', () => {
    const a = crearGeneradorDeterminista('corrida-ci-4821');
    const b = crearGeneradorDeterminista('corrida-ci-4821');

    assert.equal(derivarEstadoSemilla('corrida-ci-4821'), derivarEstadoSemilla('corrida-ci-4821'));
    assert.equal(a.enteroEntre(10, 500), b.enteroEntre(10, 500));
    assert.equal(a.cadenaAlfanumerica(16), b.cadenaAlfanumerica(16));

    const uuidA = a.uuidDeterminista();
    const uuidB = b.uuidDeterminista();
    assert.equal(uuidA, uuidB);
    assert.match(
      uuidA,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
  });

  it('produce secuencias independientes cuando cambia la semilla', () => {
    const a = crearGeneradorDeterminista('semilla-alfa');
    const b = crearGeneradorDeterminista('semilla-beta');

    assert.notEqual(a.uuidDeterminista(), b.uuidDeterminista());
    assert.notEqual(a.cadenaAlfanumerica(12), b.cadenaAlfanumerica(12));
  });

  it('valida argumentos fuera de contrato en enteroEntre, elegir y cadenaAlfanumerica', () => {
    const rng = crearGeneradorDeterminista(99);
    assert.throws(() => rng.enteroEntre(20, 10), RangeError);
    assert.throws(() => rng.enteroEntre(1.5, 5), RangeError);
    assert.throws(() => rng.elegir([]), TypeError);
    assert.throws(() => rng.cadenaAlfanumerica(-1), RangeError);
  });
});

describe('generador-datos · Analisis de Valores Limite (BVA) en texto y enteros', () => {
  it('genera fronteras exactas [1, 200] para titulos de tareas (BUG-003 y BUG-004)', () => {
    const casos = generarValoresLimiteTexto({ min: 1, max: 200 });
    const porId = new Map(casos.map((c) => [c.id, c]));

    assert.equal(porId.get('vacio').longitud, 0);
    assert.equal(porId.get('vacio').validoEsperado, false);

    assert.equal(porId.get('solo-espacios').validoEsperado, false);
    assert.equal(porId.get('solo-espacios').valor.trim(), '');

    assert.equal(porId.get('en-minimo').longitud, 1);
    assert.equal(porId.get('en-minimo').validoEsperado, true);

    assert.equal(porId.get('sobre-minimo').longitud, 2);
    assert.equal(porId.get('bajo-maximo').longitud, 199);

    assert.equal(porId.get('en-maximo').longitud, 200);
    assert.equal(porId.get('en-maximo').validoEsperado, true);

    assert.equal(porId.get('sobre-maximo').longitud, 201);
    assert.equal(porId.get('sobre-maximo').validoEsperado, false);

    assert.ok(porId.has('bordes-con-espacios'));
    assert.ok(porId.has('unicode-nfc'));
  });

  it('marca cadena vacia como valida cuando el limite minimo es 0', () => {
    const casos = generarValoresLimiteTexto({ min: 0, max: 20, incluirUnicode: false });
    const vacio = casos.find((c) => c.id === 'vacio');
    assert.equal(vacio.validoEsperado, true);
    assert.equal(
      casos.some((c) => c.id === 'solo-espacios'),
      false
    );
  });

  it('genera fronteras enteras [1, 100] e invalidaciones de tipo para paginacion (BUG-007)', () => {
    const casos = generarValoresLimiteEntero({ min: 1, max: 100 });
    const porId = new Map(casos.map((c) => [c.id, c]));

    assert.equal(porId.get('bajo-minimo').valor, 0);
    assert.equal(porId.get('bajo-minimo').validoEsperado, false);
    assert.equal(porId.get('en-minimo').valor, 1);
    assert.equal(porId.get('en-minimo').validoEsperado, true);
    assert.equal(porId.get('en-maximo').valor, 100);
    assert.equal(porId.get('en-maximo').validoEsperado, true);
    assert.equal(porId.get('sobre-maximo').valor, 101);
    assert.equal(porId.get('sobre-maximo').validoEsperado, false);
    assert.equal(Number.isNaN(porId.get('nan').valor), true);
  });
});

describe('generador-datos · Fixtures de dominio Gestor de Tareas', () => {
  it('mantiene el mismo emailNormalizado entre variantes minusculas, mayusculas y mixto (BUG-001)', () => {
    const min = generarCredencialesPrueba('usuario-42', { varianteEmail: 'minusculas' });
    const may = generarCredencialesPrueba('usuario-42', { varianteEmail: 'mayusculas' });
    const mix = generarCredencialesPrueba('usuario-42', { varianteEmail: 'mixto' });

    assert.equal(min.emailNormalizado, may.emailNormalizado);
    assert.equal(min.emailNormalizado, mix.emailNormalizado);
    assert.equal(may.email, min.email.toUpperCase());
    assert.equal(min.esValidaEsperada, true);
  });

  it('marca como invalidas las credenciales con password comun o corta (BUG-005)', () => {
    const comun = generarCredencialesPrueba('usuario-99', { fortalezaPassword: 'comun' });
    const corta = generarCredencialesPrueba('usuario-99', { fortalezaPassword: 'corta' });
    const emailRoto = generarCredencialesPrueba('usuario-99', { varianteEmail: 'invalido' });

    assert.equal(comun.esValidaEsperada, false);
    assert.equal(corta.esValidaEsperada, false);
    assert.equal(corta.password.length, 5);
    assert.equal(emailRoto.esValidaEsperada, false);
    assert.equal(emailRoto.emailNormalizado, null);
  });

  it('construye payloads de tarea con longitudes exactas de frontera', () => {
    assert.equal(generarPayloadTarea('t1', 'limiteMaximo').title.length, 200);
    assert.equal(generarPayloadTarea('t1', 'excedeMaximo').title.length, 201);
    assert.equal(generarPayloadTarea('t1', 'soloEspacios').title.trim(), '');
    assert.equal(generarPayloadTarea('t1', 'vacia').title, '');
  });
});

describe('generador-datos · Fronteras numericas avanzadas IEEE-754', () => {
  it('incluye cero negativo, deriva binaria 0.1+0.2, subnormales, Safe Integer e infinitos', () => {
    const casos = generarFronterasNumericasAvanzadas({ min: 0, max: 100 });
    const porId = new Map(casos.map((c) => [c.id, c]));

    assert.equal(porId.get('bajo-minimo').valor, -1);
    assert.equal(porId.get('bajo-minimo').validoEsperado, false);
    assert.equal(porId.get('en-minimo').valor, 0);
    assert.equal(porId.get('en-minimo').validoEsperado, true);
    assert.equal(porId.get('sobre-maximo').valor, 101);
    assert.equal(porId.get('sobre-maximo').validoEsperado, false);

    assert.equal(porId.get('menos-cero').esCeroNegativo, true);
    assert.equal(Object.is(porId.get('menos-cero').valor, -0), true);
    assert.equal(porId.get('menos-cero').validoEsperado, false);

    assert.equal(porId.get('ieee754-suma-binaria').valor, 0.1 + 0.2);
    assert.equal(porId.get('ieee754-suma-binaria').validoEsperado, false);
    assert.equal(porId.get('subnormal-min-value').valor, Number.MIN_VALUE);
    assert.equal(porId.get('epsilon').valor, Number.EPSILON);
    assert.equal(porId.get('sobre-max-safe-integer').esEntero, true);
    assert.equal(porId.get('sobre-max-safe-integer').validoEsperado, false);
    assert.equal(porId.get('infinito-positivo').esFinito, false);
    assert.equal(porId.get('infinito-negativo').esFinito, false);
    assert.equal(Number.isNaN(porId.get('nan').valor), true);
  });

  it('calcula pasos decimales exactos y valida exceso de escala cuando permitirDecimales es true', () => {
    const casos = generarFronterasNumericasAvanzadas({
      min: -5.5,
      max: 12.25,
      permitirDecimales: true,
      precisionDecimales: 2,
    });
    const porId = new Map(casos.map((c) => [c.id, c]));

    assert.equal(porId.get('bajo-minimo').valor, -5.51);
    assert.equal(porId.get('bajo-minimo').validoEsperado, false);
    assert.equal(porId.get('en-minimo').valor, -5.5);
    assert.equal(porId.get('sobre-minimo').valor, -5.49);
    assert.equal(porId.get('bajo-maximo').valor, 12.24);
    assert.equal(porId.get('en-maximo').valor, 12.25);
    assert.equal(porId.get('sobre-maximo').valor, 12.26);
    assert.equal(porId.get('sobre-maximo').validoEsperado, false);
    assert.equal(porId.get('negativo-inmediato').valor, -0.01);
    assert.equal(porId.get('negativo-inmediato').validoEsperado, true);
    assert.equal(porId.get('precision-decimal-excedida').valor, -5.499);
    assert.equal(porId.get('precision-decimal-excedida').validoEsperado, false);
  });

  it('rechaza rangos, precisiones o limites decimales inconsistentes', () => {
    assert.throws(() => generarFronterasNumericasAvanzadas({ min: 50, max: 10 }), RangeError);
    assert.throws(() => generarFronterasNumericasAvanzadas({ min: 1.5, max: 5 }), RangeError);
    assert.throws(
      () => generarFronterasNumericasAvanzadas({ min: 0, max: 10, precisionDecimales: 12 }),
      RangeError
    );
    assert.throws(() => generarFronterasNumericasAvanzadas({ min: Number.NaN, max: 5 }), RangeError);
  });
});

describe('generador-datos · Vectores de entrada hostil sanitizados (BVA/Fuzzing)', () => {
  it('genera vectores reproducibles, inocuos y con desbordamiento exacto maxLongitud+1', () => {
    const a = generarVectoresEntradaHostil({ maxLongitud: 120, semilla: 'sec-2026' });
    const b = generarVectoresEntradaHostil({ maxLongitud: 120, semilla: 'sec-2026' });
    const c = generarVectoresEntradaHostil({ maxLongitud: 120, semilla: 'otra-semilla' });

    assert.deepEqual(a, b);
    assert.ok(a.length >= 15);
    assert.ok(a.every((v) => v.inocuo === true && v.longitud === v.valor.length));

    const sobreMaxA = a.find((v) => v.id === 'sobre-longitud-maxima');
    const sobreMaxC = c.find((v) => v.id === 'sobre-longitud-maxima');
    assert.equal(sobreMaxA.longitud, 121);
    assert.notEqual(sobreMaxA.valor, sobreMaxC.valor);

    const nfd = a.find((v) => v.id === 'unicode-nfd-descompuesto');
    assert.notEqual(nfd.valor, nfd.valor.normalize('NFC'));
    assert.equal(a.some((v) => /DROP\s+TABLE|<script/i.test(v.valor)), false);
  });

  it('filtra por categorias solicitadas y valida parametros invalidos', () => {
    const soloRutasYProto = generarVectoresEntradaHostil({
      categorias: ['ruta', 'prototipo'],
    });
    assert.equal(soloRutasYProto.length, 3);
    assert.ok(soloRutasYProto.every((v) => v.categoria === 'ruta' || v.categoria === 'prototipo'));

    assert.throws(() => generarVectoresEntradaHostil({ maxLongitud: 0 }), RangeError);
    assert.throws(() => generarVectoresEntradaHostil({ categorias: [] }), TypeError);
    assert.throws(() => generarVectoresEntradaHostil({ categorias: ['inexistente'] }), RangeError);
  });
});

describe('generador-datos · Limites de calendario y zonas horarias (America/Mazatlan)', () => {
  it('cubre años bisiestos validos/seculares e invalida 1900-02-29 y meses imposibles', () => {
    const casos = generarFechasLimiteCalendario({
      anioBase: 2026,
      zonaHoraria: 'America/Mazatlan',
    });
    const porId = new Map(casos.map((c) => [c.id, c]));

    assert.equal(porId.get('bisiesto-valido-div-4').validoEsperado, true);
    assert.equal(porId.get('bisiesto-valido-div-4').esAnioBisiesto, true);
    assert.match(porId.get('bisiesto-valido-div-4').valor, /^2028-02-29/);

    assert.equal(porId.get('bisiesto-secular-valido-400').validoEsperado, true);
    assert.equal(porId.get('bisiesto-secular-valido-400').esAnioBisiesto, true);

    assert.equal(porId.get('bisiesto-secular-invalido-100').validoEsperado, false);
    assert.equal(porId.get('bisiesto-secular-invalido-100').esAnioBisiesto, false);

    assert.equal(porId.get('bisiesto-anio-comun-invalido').valor, '2026-02-29');
    assert.equal(porId.get('bisiesto-anio-comun-invalido').validoEsperado, false);

    assert.equal(porId.get('dia-31-mes-30-invalido').validoEsperado, false);
    assert.equal(porId.get('mes-13-invalido').validoEsperado, false);
  });

  it('detecta desfases de dia y año entre America/Mazatlan (UTC-7) y UTC', () => {
    const mazatlan = generarFechasLimiteCalendario({
      anioBase: 2026,
      zonaHoraria: 'America/Mazatlan',
    });
    const porIdMaz = new Map(mazatlan.map((c) => [c.id, c]));

    const corteNocturno = porIdMaz.get('corte-nocturno-local-vs-utc');
    assert.equal(corteNocturno.fechaLocal, '2026-11-17');
    assert.equal(corteNocturno.horaLocal, '20:30:00');
    assert.equal(corteNocturno.fechaUtc, '2026-11-18');
    assert.equal(corteNocturno.desfaseDiaUtc, true);
    assert.equal(corteNocturno.desplazamientoZona, 'GMT-7');

    const cruceAnio = porIdMaz.get('inicio-anio-utc-madrugada');
    assert.equal(cruceAnio.fechaLocal, '2025-12-31');
    assert.equal(cruceAnio.fechaUtc, '2026-01-01');
    assert.equal(cruceAnio.desfaseDiaUtc, true);

    const soloValidasUtc = generarFechasLimiteCalendario({
      anioBase: 2026,
      zonaHoraria: 'UTC',
      incluirInvalidas: false,
    });
    assert.equal(soloValidasUtc.every((c) => c.validoEsperado === true), true);
    const corteUtc = soloValidasUtc.find((c) => c.id === 'corte-nocturno-local-vs-utc');
    assert.equal(corteUtc.desfaseDiaUtc, false);
  });

  it('rechaza años fuera de rango y zonas horarias IANA invalidas', () => {
    assert.throws(() => generarFechasLimiteCalendario({ anioBase: 1850 }), RangeError);
    assert.throws(() => generarFechasLimiteCalendario({ zonaHoraria: 'Mars/Olympus' }), RangeError);
    assert.throws(() => generarFechasLimiteCalendario({ zonaHoraria: '' }), TypeError);
  });
});

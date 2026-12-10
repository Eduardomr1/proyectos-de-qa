import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  REGLAS_I18N,
  aplanarCatalogoI18n,
  extraerPlaceholdersI18n,
  extraerEtiquetasFormatoI18n,
  auditarCatalogoI18n,
  auditarMultiplesLocalesI18n,
  evaluarCompuertaI18n,
  formatearReporteI18nMarkdown,
} from '../src/index.js';

describe('auditor-i18n · Aplanado de Catálogos, Placeholders y Etiquetas', () => {
  it('aplana catálogos JSON anidados, arreglos y cadenas ordenando claves y rechaza ciclos o JSON inválido', () => {
    const catalogo = {
      auth: {
        login: {
          title: 'Sign in',
          cta: 'Continue',
        },
        errors: ['Invalid email', 'Locked account'],
      },
      appName: 'PulseTrack',
    };

    const planoDesdeObjeto = aplanarCatalogoI18n(catalogo);
    const planoDesdeJson = aplanarCatalogoI18n(JSON.stringify(catalogo));

    assert.deepEqual(planoDesdeObjeto, {
      appName: 'PulseTrack',
      'auth.errors.0': 'Invalid email',
      'auth.errors.1': 'Locked account',
      'auth.login.cta': 'Continue',
      'auth.login.title': 'Sign in',
    });
    assert.deepEqual(planoDesdeJson, planoDesdeObjeto);

    const circular = { grupo: {} };
    circular.grupo.self = circular;
    assert.throws(() => aplanarCatalogoI18n(circular), /circular/);
    assert.throws(() => aplanarCatalogoI18n('   '), RangeError);
    assert.throws(() => aplanarCatalogoI18n('{invalido'), SyntaxError);
    assert.throws(() => aplanarCatalogoI18n(['no-es-objeto']), TypeError);
    assert.ok(Object.isFrozen(REGLAS_I18N));
  });

  it('extrae placeholders Mustache, posicionales, printf y Ruby ignorando porcentajes literales', () => {
    const texto =
      'Hola {{ usuario }}, tienes {0} tareas en %{proyecto} (${entorno}) con 50% de descuento y %1$s (%d errores).';
    const analisis = extraerPlaceholdersI18n(texto);

    assert.equal(analisis.erroresIcu.length, 0);
    assert.deepEqual(analisis.firmasNombradas, [
      '${entorno}',
      '%1$s',
      '%{proyecto}',
      '{0}',
      '{{usuario}}',
    ]);
    assert.deepEqual(
      analisis.secuencialesPrintf.map((p) => p.firma),
      ['%d']
    );
  });

  it('parsea bloques ICU plural/select con llaves anidadas y detecta sintaxis o selectores inválidos', () => {
    const icuValido =
      '{count, plural, =0 {Sin tareas en {{proyecto}}} one {# tarea en {{proyecto}}} other {# tareas en {{proyecto}}}}';
    const ok = extraerPlaceholdersI18n(icuValido);
    assert.equal(ok.erroresIcu.length, 0);
    assert.equal(ok.bloquesIcu.length, 1);
    assert.deepEqual([...ok.bloquesIcu[0].ramas.keys()], ['=0', 'one', 'other']);
    assert.deepEqual(ok.firmasNombradas, ['{{proyecto}}']);

    const icuTraducidoMal = '{count, plural, uno {# tarea} otros {# tareas}}';
    const malSelectores = extraerPlaceholdersI18n(icuTraducidoMal);
    assert.ok(malSelectores.erroresIcu.some((e) => e.includes('Selector plural ICU inválido')));
    assert.ok(malSelectores.erroresIcu.some((e) => e.includes('rama obligatoria "other"')));

    const icuDesbalanceado = '{count, plural, one {# item} other {# items';
    const malLlaves = extraerPlaceholdersI18n(icuDesbalanceado);
    assert.ok(malLlaves.erroresIcu.some((e) => e.includes('sin cierre')));
  });

  it('extrae etiquetas HTML/React y tokens Markdown detectando desbalances', () => {
    const ok = extraerEtiquetasFormatoI18n(
      'Pulsa <strong>aquí</strong><br/> o visita [guía](https://docs.ejemplo.com) con `npm test` y **cuidado**.'
    );
    assert.equal(ok.erroresSintaxis.length, 0);
    assert.deepEqual(ok.conteoHtml, {
      'close:strong': 1,
      'open:strong': 1,
      'self:br': 1,
    });
    assert.equal(ok.enlacesMarkdown.length, 1);
    assert.equal(ok.codigoInline.length, 1);
    assert.equal(ok.negritasMarkdown.length, 1);

    const roto = extraerEtiquetasFormatoI18n('Texto <b>sin cierre y `codigo roto');
    assert.ok(roto.erroresSintaxis.length >= 2);
  });
});

describe('auditor-i18n · Auditoría de Traducciones, Plurales ICU y Expansión Visual', () => {
  it('aprueba catálogos equivalentes (anidado vs plano y reordenamiento válido) con puntaje 100', () => {
    const base = {
      nav: {
        save: 'Save',
        ok: 'OK',
      },
      summary: '{0} loaded {1} items for {{user}}',
      meta: {
        version: '1.0.0',
        docsUrl: 'https://docs.ejemplo.com',
      },
    };
    const destinoPlano = {
      'nav.save': 'Guardar',
      'nav.ok': 'Aceptar',
      summary: 'Para {{user}}, {0} cargó {1} ítems',
      'meta.version': '1.0.0',
      'meta.docsUrl': 'https://docs.ejemplo.com',
    };

    const reporte = auditarCatalogoI18n(base, destinoPlano, {
      localeBase: 'en',
      localeDestino: 'es',
    });

    assert.equal(reporte.puntajeI18n, 100);
    assert.equal(reporte.clasificacion, 'EXCELENTE');
    assert.equal(reporte.coberturaTraduccionPorc, 100);
    assert.equal(reporte.resumenHallazgos.total, 0);
  });

  it('detecta claves faltantes, huérfanas, vacías y sin traducir respetando variantes del mismo idioma', () => {
    const base = {
      auth: {
        title: 'Sign in to workspace',
        subtitle: 'Enter your credentials',
        hint: 'Use your corporate email',
      },
    };
    const destino = {
      auth: {
        title: '   ',
        hint: 'Use your corporate email',
        legacyKey: 'Obsolete string',
      },
    };

    const reporte = auditarCatalogoI18n(base, destino, {
      localeBase: 'en',
      localeDestino: 'es',
    });

    assert.equal(reporte.metricas.faltantes, 1);
    assert.deepEqual(reporte.clavesFaltantes, ['auth.subtitle']);
    assert.equal(reporte.metricas.vacias, 1);
    assert.equal(reporte.metricas.sinCambios, 1);
    assert.equal(reporte.metricas.huerfanas, 1);
    assert.deepEqual(reporte.clavesHuerfanas, ['auth.legacyKey']);
    assert.ok(reporte.puntajeI18n < 80);

    // Variantes en-US -> en-GB no deben marcar traduccion-sin-cambios
    const reporteMismoIdioma = auditarCatalogoI18n(
      { color: 'Primary color settings' },
      { color: 'Primary color settings' },
      { localeBase: 'en-US', localeDestino: 'en-GB' }
    );
    assert.equal(reporteMismoIdioma.metricas.sinCambios, 0);
  });

  it('detecta placeholders incompatibles ({{var}}, {0}, %s), orden printf y ramas ICU por idioma', () => {
    const base = {
      saludo: 'Hello {{user}}, item {0}',
      metrica: 'User %s has %d alerts',
      bandeja: '{count, plural, one {# alert for {{user}}} other {# alerts for {{user}}}}',
      rol: '{role, select, admin {Admin} editor {Editor} other {Guest}}',
    };

    const destinoRoto = {
      saludo: 'Hola {{usuario}}, elemento {1}',
      metrica: 'Usuario %d tiene %s alertas',
      bandeja: '{count, plural, one {# alerta} other {# alertas para {{user}}}}',
      rol: '{role, select, admin {Administrador} other {Invitado}}',
    };

    const reporteEs = auditarCatalogoI18n(base, destinoRoto, {
      localeBase: 'en',
      localeDestino: 'es',
    });

    assert.equal(reporteEs.metricas.placeholdersIncompatibles, 3);
    assert.equal(reporteEs.metricas.pluralesIcuInvalidos, 1);
    assert.equal(reporteEs.conteoPorRegla['placeholder-incompatible'], 3);
    assert.equal(reporteEs.conteoPorRegla['plural-icu-invalido'], 1);

    // En ruso (ru) Intl.PluralRules exige few y many además de one y other
    const reporteRu = auditarCatalogoI18n(
      { items: '{count, plural, one {# item} other {# items}}' },
      { items: '{count, plural, one {# элемент} other {# элементов}}' },
      { localeBase: 'en', localeDestino: 'ru' }
    );
    assert.equal(reporteRu.metricas.pluralesIcuInvalidos, 1);
    assert.match(reporteRu.hallazgos[0].detalle, /few, many/);
  });

  it('detecta desajuste de etiquetas HTML/Markdown y expansión visual UI excesiva', () => {
    const base = {
      aviso: 'Click <strong>here</strong> to view [guide](https://docs.ejemplo.com) and run `npm test`.',
      botonEnviar: 'Submit order',
      tituloCorto: 'Save',
    };

    const destino = {
      aviso: 'Pulsa <em>aquí</em> para ver guía y ejecutar npm test.',
      botonEnviar: 'Confirmar y procesar la orden de compra completa inmediatamente en el sistema',
      tituloCorto: 'Guardar',
    };

    const reporte = auditarCatalogoI18n(base, destino, {
      localeBase: 'en',
      localeDestino: 'es',
      maxRatioExpansion: 1.6,
      minLongitudExpansion: 8,
    });

    assert.equal(reporte.metricas.etiquetasIncompatibles, 1);
    assert.equal(reporte.metricas.expansionesExcesivas, 1);
    assert.equal(reporte.expansionesCriticas[0].clave, 'botonEnviar');
    assert.ok(reporte.expansionesCriticas[0].ratio > 5);
    assert.ok(!reporte.hallazgos.some((h) => h.clave === 'tituloCorto'));
  });
});

describe('auditor-i18n · Multi-Locale, Compuerta CI y Reporte Markdown', () => {
  it('consolida múltiples locales, evalúa compuerta CI y formatea reporte Markdown legible', () => {
    const base = {
      auth: {
        login: 'Sign in',
        welcome: 'Welcome {{name}}',
      },
      items: '{count, plural, one {# item} other {# items}}',
    };

    const esSano = {
      auth: {
        login: 'Iniciar sesión',
        welcome: 'Bienvenido {{name}}',
      },
      items: '{count, plural, one {# elemento} other {# elementos}}',
    };

    const frRoto = {
      auth: {
        login: 'Se connecter avec beaucoup de texte supplémentaire inutile pour bouton',
      },
      items: '{count, plural, one {# élément}}',
    };

    const reporteMulti = auditarMultiplesLocalesI18n(
      base,
      { es: esSano, fr: frRoto },
      { localeBase: 'en' }
    );

    assert.equal(reporteMulti.totalLocales, 2);
    assert.deepEqual(reporteMulti.localesDestino, ['es', 'fr']);
    assert.equal(reporteMulti.metricas.faltantes, 1);
    assert.equal(reporteMulti.metricas.pluralesIcuInvalidos, 1);
    assert.ok(reporteMulti.coberturaTraduccionPorc < 100);

    const compuertaRechazada = evaluarCompuertaI18n(reporteMulti);
    assert.equal(compuertaRechazada.aprobada, false);
    assert.ok(compuertaRechazada.violaciones.length >= 3);

    const mdRechazada = formatearReporteI18nMarkdown(compuertaRechazada);
    assert.match(mdRechazada, /Auditoría i18n \(Catálogos, Placeholders e ICU\) — \*\*RECHAZADA\*\*/);
    assert.match(mdRechazada, /Resumen por Locale/);
    assert.match(mdRechazada, /Violaciones de Compuerta/);
    assert.match(mdRechazada, /Expansiones Visuales Destacadas/);

    const compuertaAprobada = evaluarCompuertaI18n({ base, destino: esSano }, { localeBase: 'en', localeDestino: 'es' });
    assert.equal(compuertaAprobada.aprobada, true);
    assert.equal(compuertaAprobada.violaciones.length, 0);
    const mdAprobada = formatearReporteI18nMarkdown(compuertaAprobada);
    assert.match(mdAprobada, /APROBADA/);

    const mdDirecto = formatearReporteI18nMarkdown(compuertaAprobada.reporte);
    assert.match(mdDirecto, /SALUDABLE/);
    assert.throws(() => evaluarCompuertaI18n('invalido'), TypeError);
    assert.throws(() => evaluarCompuertaI18n({ base, destino: esSano }, { minPuntaje: 120 }), RangeError);
    assert.throws(() => evaluarCompuertaI18n({ base, destino: esSano }, { maxFaltantes: -1 }), RangeError);
  });
});

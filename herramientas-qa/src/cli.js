#!/usr/bin/env node
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generarValoresLimiteTexto,
  generarCredencialesPrueba,
  validarRespuestaHttp,
  CONTRATOS_GESTOR_TAREAS,
  normalizarReportePlaywright,
  parsearReporteJUnitXml,
  analizarEstabilidadSuite,
  evaluarCompuertaCalidad,
  obtenerVectoresOwasp,
  auditarAccesibilidadHtml,
  evaluarContrasteWcag,
  parsearLcov,
  evaluarCompuertaCobertura,
  compararCoberturaContraLineaBase,
  formatearResumenCoberturaMarkdown,
  generarMatrizPairwise,
  evaluarCompuertaCombinatoria,
  formatearMatrizCombinatoriaMarkdown,
  formatearMatrizCombinatoriaCsv,
  evaluarPresupuestoRendimiento,
  compararRendimientoContraLineaBase,
  formatearReporteRendimientoMarkdown,
  auditarArchivoTests,
  auditarDirectorioTests,
  evaluarCompuertaCalidadTests,
  formatearResumenCalidadTestsMarkdown,
  evaluarCompuertaTrazasHttp,
  formatearReporteTrazasHttpMarkdown,
  evaluarCompuertaOpenApi,
  formatearReporteOpenApiMarkdown,
  evaluarCompuertaI18n,
  formatearReporteI18nMarkdown,
  redactarTextoSensible,
  evaluarCompuertaPrivacidad,
  formatearReportePrivacidadMarkdown,
  priorizarDesdeArchivos,
  evaluarCompuertaRegresion,
  formatearReporteRegresionMarkdown,
  simularBackoffJitters,
  evaluarCompuertaResilienciaRed,
  formatearReporteResilienciaRedMarkdown,
  auditarDirectorioDependencias,
  evaluarCompuertaDependencias,
  formatearReporteDependenciasMarkdown,
  auditarEsquemaGraphql,
  auditarConsultaGraphql,
  evaluarCompuertaGraphql,
  formatearReporteGraphqlMarkdown,
  evaluarCompuertaMigraciones,
  formatearReporteMigracionesMarkdown,
  auditarSqlMigracion,
  auditarDirectorioSql,
  evaluarCompuertaSqlMigraciones,
  formatearReporteSqlMigracionesMarkdown,
  auditarProyectoIntegral,
  generarReporteSarif,
  evaluarCompuertaIntegral,
  formatearReporteIntegralMarkdown,
  auditarWorkflowCi,
  auditarDirectorioWorkflowsCi,
  evaluarCompuertaWorkflowCi,
  formatearReporteWorkflowCiMarkdown,
} from './index.js';

function extraerDefinicionModelo(datos) {
  if (datos && typeof datos === 'object' && !Array.isArray(datos) && Object.hasOwn(datos, 'parametros')) {
    return {
      parametros: datos.parametros,
      restricciones: datos.restricciones ?? [],
      casosSemilla: datos.casosSemilla ?? [],
    };
  }
  return {
    parametros: datos,
    restricciones: [],
    casosSemilla: [],
  };
}

function leerOpcion(args, bandera, porDefecto = undefined) {
  const idx = args.indexOf(bandera);
  if (idx === -1 || idx + 1 >= args.length) return porDefecto;
  return args[idx + 1];
}

function leerNumeroOpcion(args, bandera, porDefecto = undefined) {
  const crudo = leerOpcion(args, bandera);
  if (crudo === undefined) return porDefecto;
  const limpio = crudo.trim();
  const numero = limpio === '' ? Number.NaN : Number(limpio);
  if (!Number.isFinite(numero)) {
    throw new RangeError(`Valor numérico inválido para ${bandera}: "${crudo}".`);
  }
  return numero;
}

function imprimirAyuda() {
  const texto = `herramientas-qa — Kit CLI de Ingenieria de Calidad (Node.js 22, 0 dependencias)

Uso:
  node src/cli.js <comando> [opciones]

Comandos disponibles:
  limites-texto [--min N] [--max N]
      Genera tabla JSON de Analisis de Valores Limite (BVA) y Particiones de Equivalencia.

  credenciales [--seed S] [--email minusculas|mayusculas|mixto|invalido] [--password fuerte|comun|corta]
      Genera credenciales deterministas reproducibles para pruebas de autenticacion.

  validar-contrato --contrato <nombre> --archivo <respuesta.json>
      Valida una respuesta HTTP serializada contra un contrato canonico
      (${Object.keys(CONTRATOS_GESTOR_TAREAS).join(', ')}).

  analizar-reporte --archivo <reporte.json|xml> [--formato playwright|junit] [--max-flaky N]
      Calcula tasa de flakiness, percentiles P50-P99 y evalua la compuerta de calidad CI.

  vectores-owasp [--categoria <ID>]
      Exporta el catalogo defensivo de vectores OWASP API Security Top 10 (2023).

  auditar-a11y [--archivo <componente.html>] [--html "<markup>"]
      Audita accesibilidad semántica WCAG 2.1 AA en fragmentos HTML.

  calcular-contraste --fg <#HEX> --bg <#HEX> [--grande]
      Calcula ratio de contraste y evalúa cumplimiento WCAG 2.1 AA/AAA.

  auditar-cobertura --archivo <lcov.info> [--min-lineas N] [--min-ramas N] [--base <base.lcov.info>] [--markdown]
      Audita cobertura LCOV, verifica regresiones contra linea base y evalua la compuerta CI.

  matriz-pairwise [--archivo <modelo.json>] [--modelo '<json>'] [--formato json|markdown|csv] [--semilla <seed>]
      Genera matriz minima de pruebas combinatorias 2-way (Pairwise / IPO) con restricciones.

  auditar-pares --modelo <modelo.json> --casos <suite.json> [--min-cobertura N] [--max-casos N] [--sin-duplicados] [--markdown]
      Audita cobertura de pares 2-way, restricciones y presupuesto de casos en una suite CI.

  evaluar-rendimiento --archivo <muestras.json|csv> [--p95-max N] [--p99-max N] [--max-error N] [--apdex-t N] [--min-apdex N] [--min-rps N] [--base <base.json|csv>] [--markdown]
      Calcula percentiles P50-P99, RPS, tasa de errores, Apdex [T, 4T], presupuesto SLA y regresion contra linea base.

  auditar-tests --archivo <file>|--dir <dir> [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-omitidas N] [--max-only N] [--max-flaky N] [--markdown]
      Audita calidad y resiliencia de pruebas JS/TS (aserciones vacias, tautologias, omitidas, duplicados y flakiness).

  auditar-har --archivo <traza.har|json> [--max-errores N] [--max-duplicadas N] [--p95-max N] [--ttfb-p95-max N] [--max-bytes N] [--max-peticiones N] [--max-altas N] [--min-puntaje N] [--ventana-dup-ms N] [--markdown]
      Audita trazas HTTP HAR 1.2 (errores 4xx/5xx, N+1, compresion, cache, TTFB, secretos URL y compuerta CI).

  auditar-openapi --archivo <spec.json> [--base <base.json>] [--min-puntaje N] [--max-altas N] [--max-medias N] [--max-rupturistas N] [--markdown]
      Audita especificaciones OpenAPI 3.x, detecta cambios rupturistas contra base y evalua la compuerta CI.

  auditar-i18n --base <base.json> (--destino <destino.json> | --dir <directorio>) [--locale-base <lang>] [--locale-destino <lang>] [--min-cobertura N] [--min-puntaje N] [--max-faltantes N] [--max-huerfanas N] [--max-vacias N] [--max-sin-cambios N] [--max-expansiones N] [--max-ratio-expansion N] [--min-longitud-expansion N] [--markdown]
      Audita catalogos i18n JSON (claves faltantes/huerfanas/sin traducir, placeholders, plurales ICU, etiquetas HTML/MD, expansion visual y compuerta CI).

  auditar-privacidad (--archivo <ruta> | --dir <directorio>) [--redactar] [--estilo-redaccion etiqueta|mascara|hash] [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--umbral-entropia N] [--sin-entropia] [--markdown]
      Audita secretos, entropia Shannon, PII (tarjeta Luhn, CURP, RFC, SSN, IBAN, email, telefono) y fugas en logs; opcionalmente redacta archivos sensibles.

  priorizar-regresion --inventario <tests.json> [--cambios <diff.txt|cambios.json>] [--cambios-lista a.js,b.js] [--dependencias <deps.json>] [--presupuesto-ms N] [--estrategia eficiencia|riesgo|optimo] [--min-cobertura-riesgo N] [--min-cobertura-impacto N] [--max-criticas-diferidas N] [--markdown]
      Prioriza suites de regresion por riesgo (cambios, dependencias, criticidad, fallos y flakiness) dentro de un presupuesto de tiempo CI.

  auditar-resiliencia-red (--archivo <ruta> | --dir <directorio> | --simular-backoff) [--max-timeout-ms N] [--max-reintentos N] [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--intentos N] [--base-ms N] [--max-ms N] [--clientes N] [--semilla S] [--markdown]
      Audita resiliencia de red en clientes HTTP/politicas (timeouts, reintentos infinitos, backoff sin jitter, POST/PATCH no idempotentes, circuit-breaker/fallback) y/o simula backoff+jitter.

  auditar-dependencias --ruta <dir|package.json> [--lockfile <package-lock.json>] [--puntaje-minimo N] [--licencias-prohibidas l1,l2] [--licencias-permitidas l1,l2] [--formato json|markdown] [--compuerta] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2]
      Audita dependencias y supply chain (DEP001-DEP006: scripts de ciclo de vida, rangos inseguros, integridad de lockfile, licencias SPDX, higiene del manifiesto y typosquatting) con compuerta CI opcional.

  auditar-graphql [--esquema <schema.graphql>] [--esquema-base <base.graphql>] [--consulta <query.graphql>] [--profundidad-maxima N] [--max-aliases N] [--permitir-introspeccion] [--formato json|markdown] [--puntaje-minimo N] [--max-criticos N] [--max-altos N] [--salida <ruta>]
      Audita contratos GraphQL SDL y seguridad de consultas (GQL-001 a GQL-007: paginacion, autorizacion, @deprecated, profundidad/aliases/ciclos, introspeccion, breaking changes y documentacion) con compuerta CI (codigos 0=aprobada, 1=rechazada, 2=error de uso/sintaxis).

  auditar-migraciones (--archivo <ruta.sql|js> | --dir <directorio>) [--exigir-rollback [true|false] | --sin-exigir-rollback] [--min-puntaje N] [--puntaje-minimo N] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--formato json|markdown] [--markdown]
      Audita migraciones SQL/JS (MIG001-MIG006: DDL destructivo, bloqueos sin CONCURRENTLY, ausencia de rollback -- down / down(), estrechamiento ALTER COLUMN, idempotencia e higiene) con compuerta CI.

  auditar-sql (--ruta <dir|archivo.sql> | --archivo <archivo.sql>) [--motor postgres|mysql|sqlite|generico] [--requerir-rollback] [--verificar-secuencia] [--puntaje-minimo N] [--max-criticos N] [--max-altos N] [--severidad-maxima ninguna|baja|media|alta|critica] [--ignorar-reglas r1,r2] [--formato json|markdown] [--compuerta]
      Audita migraciones SQL y seguridad DDL (SQL001-SQL007: operaciones destructivas, ADD COLUMN NOT NULL sin DEFAULT, CREATE INDEX sin CONCURRENTLY, ALTER/MODIFY COLUMN bloqueante, UPDATE/DELETE sin WHERE, transacciones/rollback y credenciales literales) con compuerta CI opcional.

  auditar-integral [--ruta <dir> | --dir <dir>] [--pilares p1,p2] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--pilares-obligatorios p1,p2] [--puntaje-minimo N] [--max-criticos N] [--max-altos N] [--max-medios N] [--max-bajos N] [--max-total N] [--prefijar-regla] [--formato json|markdown|sarif] [--markdown] [--sarif] [--compuerta] [--salida <archivo>]
      Ejecuta auditoria multi-pilar unificada (tests, privacidad, resiliencia-red, dependencias, migraciones, sql-migraciones, configuracion-ci) con puntaje global ponderado, compuerta CI opcional y exportacion a SARIF 2.1.0.

  auditar-ci (--archivo <workflow.yml> | --dir <directorio>) [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-medias N] [--ignorar-reglas r1,r2] [--markdown]
      Audita workflows YAML de GitHub Actions (CI001-CI006: inyeccion en run:, actions sin SHA-1, pull_request_target, permissions, timeout-minutes y secretos) con compuerta CI.
`;
  process.stdout.write(texto);
}

export function ejecutarCli(argv = process.argv.slice(2)) {
  const comando = argv[0];

  if (!comando || comando === '--help' || comando === '-h') {
    imprimirAyuda();
    return 0;
  }

  switch (comando) {
    case 'limites-texto': {
      const min = Number.parseInt(leerOpcion(argv, '--min', '1'), 10);
      const max = Number.parseInt(leerOpcion(argv, '--max', '200'), 10);
      const casos = generarValoresLimiteTexto({ min, max });
      process.stdout.write(`${JSON.stringify(casos, null, 2)}\n`);
      return 0;
    }

    case 'credenciales': {
      const seed = leerOpcion(argv, '--seed', 'qa-cli-seed');
      const varianteEmail = leerOpcion(argv, '--email', 'minusculas');
      const fortalezaPassword = leerOpcion(argv, '--password', 'fuerte');
      const resultado = generarCredencialesPrueba(seed, { varianteEmail, fortalezaPassword });
      process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
      return 0;
    }

    case 'validar-contrato': {
      const nombreContrato = leerOpcion(argv, '--contrato');
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!nombreContrato || !rutaArchivo) {
        process.stderr.write('Error: se requieren --contrato <nombre> y --archivo <ruta>\n');
        return 1;
      }
      const contrato = CONTRATOS_GESTOR_TAREAS[nombreContrato];
      if (!contrato) {
        process.stderr.write(`Error: contrato desconocido "${nombreContrato}"\n`);
        return 1;
      }
      const respuesta = JSON.parse(readFileSync(resolve(rutaArchivo), 'utf8'));
      const veredicto = validarRespuestaHttp(respuesta, contrato);
      process.stdout.write(`${JSON.stringify(veredicto, null, 2)}\n`);
      return veredicto.valido ? 0 : 1;
    }

    case 'analizar-reporte': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!rutaArchivo) {
        process.stderr.write('Error: se requiere --archivo <ruta>\n');
        return 1;
      }
      const formato =
        leerOpcion(argv, '--formato') ??
        (rutaArchivo.toLowerCase().endsWith('.xml') ? 'junit' : 'playwright');
      const maxFlaky = Number.parseFloat(leerOpcion(argv, '--max-flaky', '0'));

      const contenido = readFileSync(resolve(rutaArchivo), 'utf8');
      const normalizados =
        formato === 'junit'
          ? parsearReporteJUnitXml(contenido)
          : normalizarReportePlaywright(JSON.parse(contenido));

      const metricas = analizarEstabilidadSuite(normalizados);
      const compuerta = evaluarCompuertaCalidad(metricas, {
        maxFlakinessPorcentaje: maxFlaky,
      });
      process.stdout.write(`${JSON.stringify(compuerta, null, 2)}\n`);
      return compuerta.aprobada ? 0 : 1;
    }

    case 'vectores-owasp': {
      const categoria = leerOpcion(argv, '--categoria');
      const vectores = obtenerVectoresOwasp(categoria);
      process.stdout.write(`${JSON.stringify(vectores, null, 2)}\n`);
      return 0;
    }

    case 'auditar-a11y': {
      const ruta = leerOpcion(argv, '--archivo');
      const inlineHtml = leerOpcion(argv, '--html');
      let html = inlineHtml;
      if (!html && ruta) {
        html = readFileSync(resolve(ruta), 'utf8');
      }
      if (!html) {
        process.stderr.write('Se requiere especificar --archivo <ruta> o --html "<markup>".\n');
        return 1;
      }
      const resultado = auditarAccesibilidadHtml(html);
      process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
      return resultado.pasaCompuertaA11y ? 0 : 1;
    }

    case 'calcular-contraste': {
      const fg = leerOpcion(argv, '--fg');
      const bg = leerOpcion(argv, '--bg');
      const esGrande = argv.includes('--grande');
      if (!fg || !bg) {
        process.stderr.write('Se requiere especificar --fg <#HEX> y --bg <#HEX>.\n');
        return 1;
      }
      const resultado = evaluarContrasteWcag(fg, bg, esGrande);
      process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
      return resultado.pasaAa ? 0 : 1;
    }

    case 'auditar-cobertura': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!rutaArchivo) {
        process.stderr.write('Se requiere especificar --archivo <ruta/lcov.info>.\n');
        return 1;
      }
      const minLineas = Number.parseFloat(leerOpcion(argv, '--min-lineas', '80'));
      const minRamas = Number.parseFloat(leerOpcion(argv, '--min-ramas', '70'));
      const minFunciones = Number.parseFloat(leerOpcion(argv, '--min-funciones', '80'));
      const rutaBase = leerOpcion(argv, '--base');
      const formatoMarkdown = argv.includes('--markdown');

      const registros = parsearLcov(readFileSync(resolve(rutaArchivo), 'utf8'));
      const evaluacion = evaluarCompuertaCobertura(registros, {
        minLineasPorc: minLineas,
        minRamasPorc: minRamas,
        minFuncionesPorc: minFunciones,
      });

      let comparativaBase = null;
      let pasaRegresion = true;
      if (rutaBase) {
        const registrosBase = parsearLcov(readFileSync(resolve(rutaBase), 'utf8'));
        comparativaBase = compararCoberturaContraLineaBase(registros, registrosBase);
        pasaRegresion = comparativaBase.sinRegresion;
      }

      const aprobadaTotal = evaluacion.aprobada && pasaRegresion;

      if (formatoMarkdown) {
        process.stdout.write(`${formatearResumenCoberturaMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(
          `${JSON.stringify({ ...evaluacion, aprobada: aprobadaTotal, comparativaBase }, null, 2)}\n`
        );
      }

      return aprobadaTotal ? 0 : 1;
    }

    case 'matriz-pairwise': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      const modeloInline = leerOpcion(argv, '--modelo');
      const formato = (leerOpcion(argv, '--formato', 'json') ?? 'json').toLowerCase();
      const semilla = leerOpcion(argv, '--semilla');

      if (!rutaArchivo && !modeloInline) {
        process.stderr.write('Error: se requiere especificar --archivo <modelo.json> o --modelo "<json>".\n');
        return 1;
      }
      if (!['json', 'markdown', 'csv'].includes(formato)) {
        process.stderr.write(`Error: formato no soportado "${formato}". Usa json, markdown o csv.\n`);
        return 1;
      }

      const textoJson = modeloInline ?? readFileSync(resolve(rutaArchivo), 'utf8');
      const { parametros, restricciones, casosSemilla } = extraerDefinicionModelo(JSON.parse(textoJson));
      const resultado = generarMatrizPairwise(parametros, {
        restricciones,
        casosSemilla,
        semilla,
      });

      if (formato === 'markdown') {
        process.stdout.write(`${formatearMatrizCombinatoriaMarkdown(resultado)}\n`);
      } else if (formato === 'csv') {
        process.stdout.write(
          `${formatearMatrizCombinatoriaCsv(resultado.casos, resultado.ordenParametros)}\n`
        );
      } else {
        process.stdout.write(`${JSON.stringify(resultado, null, 2)}\n`);
      }
      return 0;
    }

    case 'auditar-pares': {
      const rutaModelo = leerOpcion(argv, '--modelo');
      const rutaCasos = leerOpcion(argv, '--casos');
      if (!rutaModelo || !rutaCasos) {
        process.stderr.write('Error: se requieren --modelo <modelo.json> y --casos <suite.json>.\n');
        return 1;
      }

      const minCobertura = Number.parseFloat(leerOpcion(argv, '--min-cobertura', '100'));
      const maxCasosCrudo = leerOpcion(argv, '--max-casos');
      const maxCasos = maxCasosCrudo !== undefined ? Number.parseInt(maxCasosCrudo, 10) : Infinity;
      const permitirDuplicados = !argv.includes('--sin-duplicados');
      const formatoMarkdown = argv.includes('--markdown');

      const { parametros, restricciones } = extraerDefinicionModelo(
        JSON.parse(readFileSync(resolve(rutaModelo), 'utf8'))
      );
      const entradaCasos = JSON.parse(readFileSync(resolve(rutaCasos), 'utf8'));
      const listaCasos = Array.isArray(entradaCasos)
        ? entradaCasos
        : Array.isArray(entradaCasos?.casos)
          ? entradaCasos.casos
          : null;

      if (!listaCasos) {
        process.stderr.write(
          'Error: el archivo --casos debe contener un arreglo JSON o un objeto con la propiedad "casos".\n'
        );
        return 1;
      }

      const compuerta = evaluarCompuertaCombinatoria(parametros, listaCasos, {
        restricciones,
        minCoberturaParesPorc: minCobertura,
        maxCasos,
        permitirDuplicados,
      });

      if (formatoMarkdown) {
        process.stdout.write(`${formatearMatrizCombinatoriaMarkdown(compuerta)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(compuerta, null, 2)}\n`);
      }
      return compuerta.aprobada ? 0 : 1;
    }

    case 'evaluar-rendimiento': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!rutaArchivo) {
        process.stderr.write('Error: se requiere especificar --archivo <muestras.json|csv>.\n');
        return 1;
      }

      let opciones;
      try {
        opciones = {
          maxP95Ms: leerNumeroOpcion(argv, '--p95-max', 500),
          maxP99Ms: leerNumeroOpcion(argv, '--p99-max', 1000),
          maxTasaErroresPorc: leerNumeroOpcion(argv, '--max-error', 1),
          umbralSatisfaccionMs: leerNumeroOpcion(argv, '--apdex-t', 500),
          minApdex: leerNumeroOpcion(argv, '--min-apdex', 0.85),
          minRps: leerNumeroOpcion(argv, '--min-rps', 0),
          duracionTotalMs: leerNumeroOpcion(argv, '--duracion-ms', undefined),
          toleranciaP95Porc: leerNumeroOpcion(argv, '--tolerancia-p95', 10),
          toleranciaP99Porc: leerNumeroOpcion(argv, '--tolerancia-p99', 15),
          toleranciaApdex: leerNumeroOpcion(argv, '--tolerancia-apdex', 0.05),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const rutaBase = leerOpcion(argv, '--base');
      const formatoMarkdown = argv.includes('--markdown');
      const contenido = readFileSync(resolve(rutaArchivo), 'utf8');

      const evaluacion = evaluarPresupuestoRendimiento(contenido, opciones);

      let comparativaBase = null;
      let pasaRegresion = true;
      if (rutaBase) {
        const contenidoBase = readFileSync(resolve(rutaBase), 'utf8');
        comparativaBase = compararRendimientoContraLineaBase(evaluacion.metricas, contenidoBase, {
          toleranciaP95Porc: opciones.toleranciaP95Porc,
          toleranciaP99Porc: opciones.toleranciaP99Porc,
          toleranciaApdex: opciones.toleranciaApdex,
          umbralSatisfaccionMs: opciones.umbralSatisfaccionMs,
        });
        pasaRegresion = comparativaBase.sinRegresion;
      }

      const aprobadaTotal = evaluacion.aprobada && pasaRegresion;
      const resultadoFinal = {
        ...evaluacion,
        aprobada: aprobadaTotal,
        comparativaBase,
      };

      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteRendimientoMarkdown(resultadoFinal)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(resultadoFinal, null, 2)}\n`);
      }
      return aprobadaTotal ? 0 : 1;
    }

    case 'auditar-tests': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      const rutaDir = leerOpcion(argv, '--dir');
      if (!rutaArchivo && !rutaDir) {
        process.stderr.write('Error: se requiere especificar --archivo <ruta> o --dir <directorio>.\n');
        return 1;
      }
      if (rutaArchivo && rutaDir) {
        process.stderr.write('Error: especifique solo --archivo o --dir, no ambos simultaneamente.\n');
        return 1;
      }

      let opciones;
      try {
        opciones = {
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          maxCriticas: leerNumeroOpcion(argv, '--max-criticas', 0),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxOmitidas: leerNumeroOpcion(argv, '--max-omitidas', Infinity),
          maxExclusivasOnly: leerNumeroOpcion(argv, '--max-only', 0),
          maxFlakiness: leerNumeroOpcion(argv, '--max-flaky', Infinity),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const formatoMarkdown = argv.includes('--markdown');
      const reporte = rutaArchivo ? auditarArchivoTests(rutaArchivo) : auditarDirectorioTests(rutaDir);
      const evaluacion = evaluarCompuertaCalidadTests(reporte, opciones);

      if (formatoMarkdown) {
        process.stdout.write(`${formatearResumenCalidadTestsMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-har': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!rutaArchivo) {
        process.stderr.write('Error: se requiere especificar --archivo <traza.har|json>.\n');
        return 1;
      }

      let opciones;
      try {
        opciones = {
          maxErroresHttp: leerNumeroOpcion(argv, '--max-errores', 0),
          maxDuplicadas: leerNumeroOpcion(argv, '--max-duplicadas', 0),
          maxP95Ms: leerNumeroOpcion(argv, '--p95-max', 1500),
          maxTtfbP95Ms: leerNumeroOpcion(argv, '--ttfb-p95-max', 800),
          maxBytesTotales: leerNumeroOpcion(argv, '--max-bytes', Infinity),
          maxPeticiones: leerNumeroOpcion(argv, '--max-peticiones', Infinity),
          maxHallazgosAltos: leerNumeroOpcion(argv, '--max-altas', 0),
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          ventanaDuplicadosMs: leerNumeroOpcion(argv, '--ventana-dup-ms', 2000),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const formatoMarkdown = argv.includes('--markdown');
      const contenido = readFileSync(resolve(rutaArchivo), 'utf8');
      const evaluacion = evaluarCompuertaTrazasHttp(contenido, opciones);

      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteTrazasHttpMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-openapi': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!rutaArchivo) {
        process.stderr.write('Error: se requiere especificar --archivo <spec.json>.\n');
        return 1;
      }

      const rutaBase = leerOpcion(argv, '--base');
      let opciones;
      try {
        opciones = {
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxMedias: leerNumeroOpcion(argv, '--max-medias', Infinity),
          maxRupturistas: leerNumeroOpcion(argv, '--max-rupturistas', 0),
          ...(rutaBase ? { base: readFileSync(resolve(rutaBase), 'utf8') } : {}),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const formatoMarkdown = argv.includes('--markdown');
      const contenido = readFileSync(resolve(rutaArchivo), 'utf8');
      const evaluacion = evaluarCompuertaOpenApi(contenido, opciones);

      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteOpenApiMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-i18n': {
      const rutaBase = leerOpcion(argv, '--base');
      const rutaDestino = leerOpcion(argv, '--destino');
      const rutaDir = leerOpcion(argv, '--dir');

      if (!rutaBase) {
        process.stderr.write('Error: se requiere especificar --base <base.json>.\n');
        return 1;
      }
      if (!rutaDestino && !rutaDir) {
        process.stderr.write('Error: se requiere especificar --destino <destino.json> o --dir <directorio>.\n');
        return 1;
      }
      if (rutaDestino && rutaDir) {
        process.stderr.write('Error: especifique solo --destino o --dir, no ambos simultaneamente.\n');
        return 1;
      }

      let opciones;
      try {
        opciones = {
          minCoberturaPorc: leerNumeroOpcion(argv, '--min-cobertura', 100),
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          maxFaltantes: leerNumeroOpcion(argv, '--max-faltantes', 0),
          maxHuerfanas: leerNumeroOpcion(argv, '--max-huerfanas', Infinity),
          maxVacias: leerNumeroOpcion(argv, '--max-vacias', 0),
          maxSinCambios: leerNumeroOpcion(argv, '--max-sin-cambios', Infinity),
          maxExpansiones: leerNumeroOpcion(argv, '--max-expansiones', Infinity),
          maxRatioExpansion: leerNumeroOpcion(argv, '--max-ratio-expansion', 1.6),
          minLongitudExpansion: leerNumeroOpcion(argv, '--min-longitud-expansion', 8),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const rutaBaseAbs = resolve(rutaBase);
      const contenidoBase = readFileSync(rutaBaseAbs, 'utf8');
      const localeBase = leerOpcion(argv, '--locale-base') ?? basename(rutaBaseAbs, extname(rutaBaseAbs));
      const formatoMarkdown = argv.includes('--markdown');

      let evaluacion;
      if (rutaDestino) {
        const rutaDestinoAbs = resolve(rutaDestino);
        const contenidoDestino = readFileSync(rutaDestinoAbs, 'utf8');
        const localeDestino =
          leerOpcion(argv, '--locale-destino') ?? basename(rutaDestinoAbs, extname(rutaDestinoAbs));

        evaluacion = evaluarCompuertaI18n(
          { base: contenidoBase, destino: contenidoDestino },
          { ...opciones, localeBase, localeDestino }
        );
      } else {
        const dirAbs = resolve(rutaDir);
        const info = statSync(dirAbs);
        if (!info.isDirectory()) {
          process.stderr.write(`Error: la ruta especificada en --dir no es un directorio: "${rutaDir}".\n`);
          return 1;
        }
        const archivosDestino = readdirSync(dirAbs, { withFileTypes: true })
          .filter((ent) => ent.isFile() && ent.name.toLowerCase().endsWith('.json'))
          .map((ent) => join(dirAbs, ent.name))
          .filter((rutaAbs) => resolve(rutaAbs) !== rutaBaseAbs)
          .sort((a, b) => a.localeCompare(b));

        if (archivosDestino.length === 0) {
          process.stderr.write(
            `Error: no se encontraron archivos JSON de locales destino en "${rutaDir}".\n`
          );
          return 1;
        }

        const locales = archivosDestino.map((rutaAbs) => ({
          locale: basename(rutaAbs, extname(rutaAbs)),
          catalogo: readFileSync(rutaAbs, 'utf8'),
        }));

        evaluacion = evaluarCompuertaI18n(
          { base: contenidoBase, locales },
          { ...opciones, localeBase }
        );
      }

      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteI18nMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-privacidad': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      const rutaDir = leerOpcion(argv, '--dir');
      if (!rutaArchivo && !rutaDir) {
        process.stderr.write('Error: se requiere especificar --archivo <ruta> o --dir <directorio>.\n');
        return 1;
      }
      if (rutaArchivo && rutaDir) {
        process.stderr.write('Error: especifique solo --archivo o --dir, no ambos simultaneamente.\n');
        return 1;
      }

      const redactar = argv.includes('--redactar');
      if (redactar && rutaDir) {
        process.stderr.write('Error: la bandera --redactar solo puede usarse junto con --archivo.\n');
        return 1;
      }

      const estiloRedaccion = leerOpcion(argv, '--estilo-redaccion', 'etiqueta');
      if (!['etiqueta', 'mascara', 'hash'].includes(estiloRedaccion)) {
        process.stderr.write(
          `Error: estilo de redaccion invalido "${estiloRedaccion}". Usa etiqueta, mascara o hash.\n`
        );
        return 1;
      }

      const ignorarReglasRaw = leerOpcion(argv, '--ignorar-reglas');
      const reglasDesactivadas = ignorarReglasRaw
        ? ignorarReglasRaw
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
        : [];

      const ignorarDirsRaw = leerOpcion(argv, '--ignorar-dirs');
      const directoriosIgnorados = ignorarDirsRaw
        ? ignorarDirsRaw
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean)
        : [];

      let opciones;
      try {
        opciones = {
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          maxCriticas: leerNumeroOpcion(argv, '--max-criticas', 0),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxMedias: leerNumeroOpcion(argv, '--max-medias', Infinity),
          maxBajas: leerNumeroOpcion(argv, '--max-bajas', Infinity),
          maxTotal: leerNumeroOpcion(argv, '--max-total', Infinity),
          umbralEntropia: leerNumeroOpcion(argv, '--umbral-entropia', 3.8),
          detectarEntropia: !argv.includes('--sin-entropia'),
          reglasDesactivadas,
          directoriosIgnorados,
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      if (redactar) {
        const contenido = readFileSync(resolve(rutaArchivo), 'utf8');
        const resultado = redactarTextoSensible(contenido, {
          estilo: estiloRedaccion,
          reglasDesactivadas: opciones.reglasDesactivadas,
          detectarEntropia: opciones.detectarEntropia,
          umbralEntropia: opciones.umbralEntropia,
        });
        process.stdout.write(
          resultado.textoRedactado.endsWith('\n')
            ? resultado.textoRedactado
            : `${resultado.textoRedactado}\n`
        );
        return 0;
      }

      const formatoMarkdown = argv.includes('--markdown');
      const entrada = rutaArchivo ? { archivo: rutaArchivo } : { directorio: rutaDir };
      const evaluacion = evaluarCompuertaPrivacidad(entrada, opciones);

      if (formatoMarkdown) {
        process.stdout.write(`${formatearReportePrivacidadMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'priorizar-regresion': {
      const rutaInventario = leerOpcion(argv, '--inventario');
      if (!rutaInventario) {
        process.stderr.write('Error: se requiere especificar --inventario <tests.json>.\n');
        return 1;
      }

      const rutaCambios = leerOpcion(argv, '--cambios');
      const cambiosLista = leerOpcion(argv, '--cambios-lista');
      const rutaDependencias = leerOpcion(argv, '--dependencias');
      const estrategia = leerOpcion(argv, '--estrategia', 'eficiencia');

      if (!['eficiencia', 'riesgo', 'optimo'].includes(estrategia)) {
        process.stderr.write(
          `Error: estrategia invalida "${estrategia}". Usa eficiencia, riesgo u optimo.\n`
        );
        return 1;
      }

      let presupuestoMs;
      let minCoberturaRiesgoPorc;
      let minCoberturaImpactoPorc;
      let maxPruebasCriticasDiferidas;
      try {
        presupuestoMs = leerNumeroOpcion(argv, '--presupuesto-ms', Infinity);
        minCoberturaRiesgoPorc = leerNumeroOpcion(argv, '--min-cobertura-riesgo', 80);
        minCoberturaImpactoPorc = leerNumeroOpcion(argv, '--min-cobertura-impacto', 100);
        maxPruebasCriticasDiferidas = leerNumeroOpcion(argv, '--max-criticas-diferidas', 0);
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const plan = priorizarDesdeArchivos({
        rutaInventario,
        rutaCambios,
        rutaDependencias,
        opciones: {
          cambios: cambiosLista ?? [],
          presupuestoMs,
          estrategia,
        },
      });

      const evaluacion = evaluarCompuertaRegresion(plan, {
        minCoberturaRiesgoPorc,
        minCoberturaImpactoPorc,
        maxPruebasCriticasDiferidas,
      });

      const formatoMarkdown = argv.includes('--markdown');
      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteRegresionMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-resiliencia-red': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      const rutaDir = leerOpcion(argv, '--dir');
      const simularBackoff = argv.includes('--simular-backoff');

      if (!rutaArchivo && !rutaDir && !simularBackoff) {
        process.stderr.write(
          'Error: se requiere especificar --archivo <ruta>, --dir <directorio> o --simular-backoff.\n'
        );
        return 1;
      }
      if (rutaArchivo && rutaDir) {
        process.stderr.write('Error: especifique solo --archivo o --dir, no ambos simultaneamente.\n');
        return 1;
      }

      const ignorarReglasRaw = leerOpcion(argv, '--ignorar-reglas');
      const reglasDesactivadas = ignorarReglasRaw
        ? ignorarReglasRaw
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
        : [];

      const ignorarDirsRaw = leerOpcion(argv, '--ignorar-dirs');
      const directoriosIgnorados = ignorarDirsRaw
        ? ignorarDirsRaw
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean)
        : [];

      let opciones;
      let opcionesSim;
      try {
        opciones = {
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          maxCriticas: leerNumeroOpcion(argv, '--max-criticas', 0),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxMedias: leerNumeroOpcion(argv, '--max-medias', Infinity),
          maxBajas: leerNumeroOpcion(argv, '--max-bajas', Infinity),
          maxTotal: leerNumeroOpcion(argv, '--max-total', Infinity),
          maxTimeoutMs: leerNumeroOpcion(argv, '--max-timeout-ms', 30_000),
          maxReintentos: leerNumeroOpcion(argv, '--max-reintentos', 5),
          reglasDesactivadas,
          directoriosIgnorados,
        };
        opcionesSim = {
          intentos: leerNumeroOpcion(argv, '--intentos', 5),
          baseMs: leerNumeroOpcion(argv, '--base-ms', 100),
          maxMs: leerNumeroOpcion(argv, '--max-ms', 10_000),
          clientesConcurrentes: leerNumeroOpcion(argv, '--clientes', 50),
          semilla: leerOpcion(argv, '--semilla', 'qa-resiliencia-red'),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const formatoMarkdown = argv.includes('--markdown');
      let simulacion = null;
      if (simularBackoff) {
        try {
          simulacion = simularBackoffJitters(opcionesSim);
        } catch (err) {
          process.stderr.write(`Error: ${err.message}\n`);
          return 1;
        }
      }

      if (!rutaArchivo && !rutaDir) {
        if (formatoMarkdown) {
          process.stdout.write(`${formatearReporteResilienciaRedMarkdown(simulacion)}\n`);
        } else {
          process.stdout.write(`${JSON.stringify(simulacion, null, 2)}\n`);
        }
        return 0;
      }

      const entrada = rutaArchivo ? { archivo: rutaArchivo } : { directorio: rutaDir };
      let evaluacion;
      try {
        evaluacion = evaluarCompuertaResilienciaRed(entrada, opciones);
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const salida = simulacion ? { ...evaluacion, simulacionBackoff: simulacion } : evaluacion;
      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteResilienciaRedMarkdown(salida)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(salida, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-dependencias': {
      const ruta = leerOpcion(argv, '--ruta');
      if (!ruta) {
        process.stderr.write('Error: se requiere especificar --ruta <directorio|package.json>.\n');
        return 1;
      }

      const formatoExplicito = leerOpcion(argv, '--formato');
      const formato = (formatoExplicito ?? (argv.includes('--markdown') ? 'markdown' : 'json')).toLowerCase();
      if (!['json', 'markdown'].includes(formato)) {
        process.stderr.write(`Error: formato no soportado "${formato}". Usa json o markdown.\n`);
        return 1;
      }

      const leerListaCsv = (bandera) => {
        const crudo = leerOpcion(argv, bandera);
        return crudo
          ? crudo
              .split(',')
              .map((item) => item.trim())
              .filter(Boolean)
          : [];
      };

      const rutaLockfile = leerOpcion(argv, '--lockfile');
      const activarCompuerta = argv.includes('--compuerta');
      const licenciasProhibidas = leerListaCsv('--licencias-prohibidas');
      const licenciasPermitidas = leerListaCsv('--licencias-permitidas');
      const reglasDesactivadas = leerListaCsv('--ignorar-reglas');

      let opcionesCompuerta;
      try {
        const puntajeMinimo = leerNumeroOpcion(
          argv,
          '--puntaje-minimo',
          leerNumeroOpcion(argv, '--min-puntaje', 80)
        );
        if (puntajeMinimo < 0 || puntajeMinimo > 100) {
          throw new RangeError(`--puntaje-minimo debe estar entre 0 y 100 (recibido: ${puntajeMinimo}).`);
        }
        opcionesCompuerta = {
          puntajeMinimo,
          maxCriticas: leerNumeroOpcion(argv, '--max-criticas', 0),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxMedias: leerNumeroOpcion(argv, '--max-medias', Infinity),
          maxBajas: leerNumeroOpcion(argv, '--max-bajas', Infinity),
          maxTotal: leerNumeroOpcion(argv, '--max-total', Infinity),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      let reporte;
      try {
        reporte = auditarDirectorioDependencias(ruta, {
          ...(rutaLockfile ? { lockfile: rutaLockfile } : {}),
          licenciasProhibidas,
          licenciasPermitidas,
          reglasDesactivadas,
        });
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      if (activarCompuerta) {
        let compuerta;
        try {
          compuerta = evaluarCompuertaDependencias(reporte, opcionesCompuerta);
        } catch (err) {
          process.stderr.write(`Error: ${err.message}\n`);
          return 1;
        }

        if (formato === 'markdown') {
          process.stdout.write(`${formatearReporteDependenciasMarkdown(reporte, compuerta)}\n`);
        } else {
          process.stdout.write(`${JSON.stringify(compuerta, null, 2)}\n`);
        }
        return compuerta.aprobada ? 0 : 1;
      }

      if (formato === 'markdown') {
        process.stdout.write(`${formatearReporteDependenciasMarkdown(reporte)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(reporte, null, 2)}\n`);
      }
      return 0;
    }

    case 'auditar-graphql': {
      const rutaEsquema = leerOpcion(argv, '--esquema');
      const rutaEsquemaBase = leerOpcion(argv, '--esquema-base');
      const rutaConsulta = leerOpcion(argv, '--consulta');
      const rutaSalida = leerOpcion(argv, '--salida');

      if (!rutaEsquema && !rutaConsulta) {
        process.stderr.write(
          'Error: se requiere especificar --esquema <archivo.graphql> y/o --consulta <consulta.graphql>.\n'
        );
        return 2;
      }

      if (rutaEsquemaBase && !rutaEsquema) {
        process.stderr.write(
          'Error: --esquema-base requiere especificar tambien --esquema <archivo.graphql>.\n'
        );
        return 2;
      }

      const formatoExplicito = leerOpcion(argv, '--formato');
      const formato = (formatoExplicito ?? (argv.includes('--markdown') ? 'markdown' : 'json')).toLowerCase();
      if (!['json', 'markdown'].includes(formato)) {
        process.stderr.write(`Error: formato no soportado "${formato}". Usa json o markdown.\n`);
        return 2;
      }

      const permitirIntrospeccion = argv.includes('--permitir-introspeccion');
      const esquemaPublico = !argv.includes('--esquema-privado');
      const ignorarReglasRaw = leerOpcion(argv, '--ignorar-reglas');
      const reglasDesactivadas = ignorarReglasRaw
        ? ignorarReglasRaw
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
        : [];

      let profundidadMaxima;
      let maxAliases;
      let umbrales;
      try {
        profundidadMaxima = leerNumeroOpcion(argv, '--profundidad-maxima', 6);
        maxAliases = leerNumeroOpcion(argv, '--max-aliases', 10);
        const puntajeMinimo = leerNumeroOpcion(
          argv,
          '--puntaje-minimo',
          leerNumeroOpcion(argv, '--min-puntaje', 80)
        );
        const maxCriticos = leerNumeroOpcion(argv, '--max-criticos', 0);
        const maxAltos = leerNumeroOpcion(argv, '--max-altos', 0);
        const maxMedios = leerNumeroOpcion(argv, '--max-medios', Infinity);
        const maxBajos = leerNumeroOpcion(argv, '--max-bajos', Infinity);
        const maxBreakingChanges = leerNumeroOpcion(argv, '--max-breaking', 0);

        if (!Number.isInteger(profundidadMaxima) || profundidadMaxima < 1) {
          throw new RangeError(
            `--profundidad-maxima debe ser un entero >= 1 (recibido: ${profundidadMaxima}).`
          );
        }
        if (!Number.isInteger(maxAliases) || maxAliases < 0) {
          throw new RangeError(`--max-aliases debe ser un entero >= 0 (recibido: ${maxAliases}).`);
        }
        if (puntajeMinimo < 0 || puntajeMinimo > 100) {
          throw new RangeError(
            `--puntaje-minimo debe estar entre 0 y 100 (recibido: ${puntajeMinimo}).`
          );
        }
        if (maxCriticos < 0 || maxAltos < 0 || maxMedios < 0 || maxBajos < 0 || maxBreakingChanges < 0) {
          throw new RangeError('Los umbrales maximos de hallazgos deben ser >= 0.');
        }

        umbrales = {
          puntajeMinimo,
          maxCriticos,
          maxAltos,
          maxMedios,
          maxBajos,
          maxBreakingChanges,
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 2;
      }

      let resultado;
      let compuerta;
      try {
        const contenidoConsulta = rutaConsulta ? readFileSync(resolve(rutaConsulta), 'utf8') : null;
        if (rutaEsquema) {
          const sdl = readFileSync(resolve(rutaEsquema), 'utf8');
          const sdlBase = rutaEsquemaBase ? readFileSync(resolve(rutaEsquemaBase), 'utf8') : null;
          resultado = auditarEsquemaGraphql(sdl, {
            esquemaPublico,
            reglasDesactivadas,
            ...(sdlBase !== null ? { esquemaBase: sdlBase } : {}),
            ...(contenidoConsulta !== null
              ? {
                  consulta: contenidoConsulta,
                  profundidadMaxima,
                  maxAliases,
                  permitirIntrospeccion,
                }
              : {}),
          });
        } else {
          resultado = auditarConsultaGraphql(contenidoConsulta, {
            profundidadMaxima,
            maxAliases,
            permitirIntrospeccion,
            reglasDesactivadas,
          });
        }
        compuerta = evaluarCompuertaGraphql(resultado, umbrales);
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 2;
      }

      const textoSalida =
        formato === 'markdown'
          ? `${formatearReporteGraphqlMarkdown(resultado, compuerta)}\n`
          : `${JSON.stringify(compuerta, null, 2)}\n`;

      if (rutaSalida) {
        try {
          const rutaAbsSalida = resolve(rutaSalida);
          mkdirSync(dirname(rutaAbsSalida), { recursive: true });
          writeFileSync(rutaAbsSalida, textoSalida, 'utf8');
        } catch (err) {
          process.stderr.write(`Error al escribir archivo de salida "${rutaSalida}": ${err.message}\n`);
          return 2;
        }
      }

      process.stdout.write(textoSalida);
      return compuerta.aprobada ? 0 : 1;
    }

    case 'auditar-migraciones': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      const rutaDir = leerOpcion(argv, '--dir');
      if (!rutaArchivo && !rutaDir) {
        process.stderr.write('Error: se requiere especificar --archivo <ruta> o --dir <directorio>.\n');
        return 1;
      }
      if (rutaArchivo && rutaDir) {
        process.stderr.write('Error: especifique solo --archivo o --dir, no ambos simultaneamente.\n');
        return 1;
      }

      const formatoExplicito = leerOpcion(argv, '--formato');
      const formato = (formatoExplicito ?? (argv.includes('--markdown') ? 'markdown' : 'json')).toLowerCase();
      if (!['json', 'markdown'].includes(formato)) {
        process.stderr.write(`Error: formato no soportado "${formato}". Usa json o markdown.\n`);
        return 1;
      }

      let exigirRollback = true;
      if (argv.includes('--sin-exigir-rollback')) {
        exigirRollback = false;
      } else {
        const idxRollback = argv.indexOf('--exigir-rollback');
        if (idxRollback !== -1) {
          const siguiente = argv[idxRollback + 1];
          if (siguiente !== undefined && !siguiente.startsWith('--')) {
            const norm = siguiente.trim().toLowerCase();
            if (norm === 'false' || norm === '0' || norm === 'no') {
              exigirRollback = false;
            } else if (norm === 'true' || norm === '1' || norm === 'si') {
              exigirRollback = true;
            } else {
              process.stderr.write(
                `Error: valor invalido para --exigir-rollback: "${siguiente}". Usa true o false.\n`
              );
              return 1;
            }
          }
        }
      }

      const leerListaCsv = (bandera) => {
        const crudo = leerOpcion(argv, bandera);
        return crudo
          ? crudo
              .split(',')
              .map((item) => item.trim())
              .filter(Boolean)
          : [];
      };

      const reglasDesactivadas = leerListaCsv('--ignorar-reglas');
      const directoriosIgnorados = leerListaCsv('--ignorar-dirs');

      let opciones;
      try {
        const puntajeMinimo = leerNumeroOpcion(
          argv,
          '--puntaje-minimo',
          leerNumeroOpcion(argv, '--min-puntaje', 80)
        );
        opciones = {
          puntajeMinimo,
          maxCriticas: leerNumeroOpcion(argv, '--max-criticas', 0),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxMedias: leerNumeroOpcion(argv, '--max-medias', Infinity),
          maxBajas: leerNumeroOpcion(argv, '--max-bajas', Infinity),
          maxTotal: leerNumeroOpcion(argv, '--max-total', Infinity),
          exigirRollback,
          reglasDesactivadas,
          directoriosIgnorados,
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      let evaluacion;
      try {
        const entrada = rutaArchivo ? { archivo: rutaArchivo } : { directorio: rutaDir };
        evaluacion = evaluarCompuertaMigraciones(entrada, opciones);
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      if (formato === 'markdown') {
        process.stdout.write(`${formatearReporteMigracionesMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    case 'auditar-sql': {
      const ruta = leerOpcion(argv, '--ruta');
      const rutaArchivo = leerOpcion(argv, '--archivo');
      if (!ruta && !rutaArchivo) {
        process.stderr.write(
          'Error: se requiere especificar --ruta <directorio|archivo.sql> o --archivo <archivo.sql>.\n'
        );
        return 1;
      }
      if (ruta && rutaArchivo) {
        process.stderr.write('Error: especifique solo --ruta o --archivo, no ambos simultaneamente.\n');
        return 1;
      }

      const formatoExplicito = leerOpcion(argv, '--formato');
      const formato = (formatoExplicito ?? (argv.includes('--markdown') ? 'markdown' : 'json')).toLowerCase();
      if (!['json', 'markdown'].includes(formato)) {
        process.stderr.write(`Error: formato no soportado "${formato}". Usa json o markdown.\n`);
        return 1;
      }

      const motor = leerOpcion(argv, '--motor', 'postgres');
      const requerirRollback = argv.includes('--requerir-rollback');
      const verificarSecuencia = argv.includes('--verificar-secuencia');
      const activarCompuerta = argv.includes('--compuerta');
      const severidadMaxima = leerOpcion(argv, '--severidad-maxima', null);

      const ignorarReglasRaw = leerOpcion(argv, '--ignorar-reglas');
      const reglasDesactivadas = ignorarReglasRaw
        ? ignorarReglasRaw
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : [];

      let opcionesCompuerta;
      try {
        const puntajeMinimo = leerNumeroOpcion(
          argv,
          '--puntaje-minimo',
          leerNumeroOpcion(argv, '--min-puntaje', 80)
        );
        if (puntajeMinimo < 0 || puntajeMinimo > 100) {
          throw new RangeError(
            `--puntaje-minimo debe estar entre 0 y 100 (recibido: ${puntajeMinimo}).`
          );
        }
        opcionesCompuerta = {
          puntajeMinimo,
          maxHallazgosCriticos: leerNumeroOpcion(
            argv,
            '--max-criticos',
            leerNumeroOpcion(argv, '--max-criticas', 0)
          ),
          maxHallazgosAltos: leerNumeroOpcion(
            argv,
            '--max-altos',
            leerNumeroOpcion(argv, '--max-altas', 0)
          ),
          maxHallazgosMedios: leerNumeroOpcion(
            argv,
            '--max-medios',
            leerNumeroOpcion(argv, '--max-medias', Infinity)
          ),
          maxHallazgosBajos: leerNumeroOpcion(
            argv,
            '--max-bajos',
            leerNumeroOpcion(argv, '--max-bajas', Infinity)
          ),
          ...(severidadMaxima !== null ? { severidadMaxima } : {}),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      let reporte;
      try {
        const opcionesAuditoria = {
          motor,
          requerirRollback,
          reglasDesactivadas,
        };
        if (rutaArchivo) {
          reporte = auditarSqlMigracion({
            archivo: rutaArchivo,
            opciones: opcionesAuditoria,
          });
        } else {
          const infoRuta = statSync(resolve(ruta));
          if (infoRuta.isDirectory()) {
            reporte = auditarDirectorioSql(ruta, {
              ...opcionesAuditoria,
              verificarSecuencia,
            });
          } else {
            reporte = auditarSqlMigracion({
              archivo: ruta,
              opciones: opcionesAuditoria,
            });
          }
        }
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      if (activarCompuerta) {
        let compuerta;
        try {
          compuerta = evaluarCompuertaSqlMigraciones(reporte, opcionesCompuerta);
        } catch (err) {
          process.stderr.write(`Error: ${err.message}\n`);
          return 1;
        }

        if (formato === 'markdown') {
          process.stdout.write(`${formatearReporteSqlMigracionesMarkdown(reporte, compuerta)}\n`);
        } else {
          process.stdout.write(`${JSON.stringify(compuerta, null, 2)}\n`);
        }
        return compuerta.aprobada ? 0 : 1;
      }

      if (formato === 'markdown') {
        process.stdout.write(`${formatearReporteSqlMigracionesMarkdown(reporte)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(reporte, null, 2)}\n`);
      }
      return 0;
    }

    case 'auditar-integral': {
      const rutaDir = leerOpcion(argv, '--ruta', leerOpcion(argv, '--dir', '.'));
      const formatoExplicito = leerOpcion(argv, '--formato');
      const formato = (
        formatoExplicito ??
        (argv.includes('--sarif') ? 'sarif' : argv.includes('--markdown') ? 'markdown' : 'json')
      ).toLowerCase();

      if (!['json', 'markdown', 'sarif'].includes(formato)) {
        process.stderr.write(
          `Error: formato no soportado "${formato}". Usa json, markdown o sarif.\n`
        );
        return 1;
      }

      const pilaresRaw = leerOpcion(argv, '--pilares');
      const pilares = pilaresRaw
        ? pilaresRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

      const ignorarReglasRaw = leerOpcion(argv, '--ignorar-reglas');
      const reglasDesactivadas = ignorarReglasRaw
        ? ignorarReglasRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      const ignorarDirsRaw = leerOpcion(argv, '--ignorar-dirs');
      const directoriosIgnorados = ignorarDirsRaw
        ? ignorarDirsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      const pilaresObligatoriosRaw = leerOpcion(argv, '--pilares-obligatorios');
      const pilaresObligatorios = pilaresObligatoriosRaw
        ? pilaresObligatoriosRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      const activarCompuerta = argv.includes('--compuerta');
      const prefijarRegla = argv.includes('--prefijar-regla');
      const rutaSalida = leerOpcion(argv, '--salida');

      let opcionesCompuerta;
      try {
        const minPuntajeGlobal = leerNumeroOpcion(
          argv,
          '--puntaje-minimo',
          leerNumeroOpcion(argv, '--min-puntaje', 80)
        );
        if (minPuntajeGlobal < 0 || minPuntajeGlobal > 100) {
          throw new RangeError(
            `--puntaje-minimo debe estar entre 0 y 100 (recibido: ${minPuntajeGlobal}).`
          );
        }
        opcionesCompuerta = {
          minPuntajeGlobal,
          maxCriticas: leerNumeroOpcion(
            argv,
            '--max-criticos',
            leerNumeroOpcion(argv, '--max-criticas', 0)
          ),
          maxAltas: leerNumeroOpcion(
            argv,
            '--max-altos',
            leerNumeroOpcion(argv, '--max-altas', 0)
          ),
          maxMedias: leerNumeroOpcion(
            argv,
            '--max-medios',
            leerNumeroOpcion(argv, '--max-medias', Infinity)
          ),
          maxBajas: leerNumeroOpcion(
            argv,
            '--max-bajos',
            leerNumeroOpcion(argv, '--max-bajas', Infinity)
          ),
          maxTotal: leerNumeroOpcion(argv, '--max-total', Infinity),
          pilaresObligatorios,
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      let reporte;
      let compuerta = null;
      try {
        reporte = auditarProyectoIntegral(rutaDir, {
          ...(pilares !== undefined ? { pilares } : {}),
          reglasDesactivadas,
          directoriosIgnorados,
        });
        if (activarCompuerta) {
          compuerta = evaluarCompuertaIntegral(reporte, opcionesCompuerta);
        }
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      let textoSalida;
      if (formato === 'sarif') {
        const sarif = generarReporteSarif(reporte, { prefijarRegla });
        textoSalida = `${JSON.stringify(sarif, null, 2)}\n`;
      } else if (formato === 'markdown') {
        textoSalida = `${formatearReporteIntegralMarkdown(compuerta ?? reporte)}\n`;
      } else {
        textoSalida = `${JSON.stringify(compuerta ?? reporte, null, 2)}\n`;
      }

      if (rutaSalida) {
        try {
          const rutaAbsSalida = resolve(rutaSalida);
          mkdirSync(dirname(rutaAbsSalida), { recursive: true });
          writeFileSync(rutaAbsSalida, textoSalida, 'utf8');
        } catch (err) {
          process.stderr.write(`Error al escribir archivo de salida "${rutaSalida}": ${err.message}\n`);
          return 1;
        }
      }

      process.stdout.write(textoSalida);
      if (compuerta) {
        return compuerta.aprobada ? 0 : 1;
      }
      return 0;
    }

    case 'auditar-ci': {
      const rutaArchivo = leerOpcion(argv, '--archivo');
      const rutaDir = leerOpcion(argv, '--dir');
      if (!rutaArchivo && !rutaDir) {
        process.stderr.write('Error: se requiere especificar --archivo <workflow.yml> o --dir <directorio>.\n');
        return 1;
      }
      if (rutaArchivo && rutaDir) {
        process.stderr.write('Error: especifique solo --archivo o --dir, no ambos simultaneamente.\n');
        return 1;
      }

      let opciones;
      try {
        opciones = {
          minPuntaje: leerNumeroOpcion(argv, '--min-puntaje', 80),
          maxCriticas: leerNumeroOpcion(argv, '--max-criticas', 0),
          maxAltas: leerNumeroOpcion(argv, '--max-altas', 0),
          maxMedias: leerNumeroOpcion(argv, '--max-medias', Infinity),
        };
      } catch (err) {
        process.stderr.write(`Error: ${err.message}\n`);
        return 1;
      }

      const ignorarReglasRaw = leerOpcion(argv, '--ignorar-reglas');
      const reglasDesactivadas = ignorarReglasRaw
        ? ignorarReglasRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

      const formatoMarkdown = argv.includes('--markdown');
      const reporte = rutaArchivo
        ? auditarWorkflowCi(readFileSync(resolve(rutaArchivo), 'utf8'), rutaArchivo, {
            reglasDesactivadas,
          })
        : auditarDirectorioWorkflowsCi(rutaDir, { reglasDesactivadas });
      const evaluacion = evaluarCompuertaWorkflowCi(reporte, opciones);

      if (formatoMarkdown) {
        process.stdout.write(`${formatearReporteWorkflowCiMarkdown(evaluacion)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(evaluacion, null, 2)}\n`);
      }
      return evaluacion.aprobada ? 0 : 1;
    }

    default:
      process.stderr.write(`Comando no reconocido: "${comando}". Usa --help para ver opciones.\n`);
      return 1;
  }
}

const esEjecucionDirecta =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (esEjecucionDirecta) {
  try {
    const codigo = ejecutarCli(process.argv.slice(2));
    process.exitCode = codigo;
  } catch (error) {
    process.stderr.write(`Error fatal en herramientas-qa: ${error.message}\n`);
    process.exitCode = 1;
  }
}

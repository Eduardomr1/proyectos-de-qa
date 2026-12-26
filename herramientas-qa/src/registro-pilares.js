import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { CONTRATOS_GESTOR_TAREAS } from './validador-contratos.js';
import {
  REGLAS_CALIDAD_TESTS,
  auditarDirectorioTests,
} from './auditor-calidad-tests.js';
import {
  REGLAS_PRIVACIDAD,
  auditarDirectorioPrivacidad,
} from './auditor-privacidad.js';
import {
  REGLAS_RESILIENCIA_RED,
  auditarDirectorioResilienciaRed,
} from './auditor-resiliencia-red.js';
import {
  REGLAS_DEPENDENCIAS,
  auditarDirectorioDependencias,
} from './auditor-dependencias.js';
import {
  REGLAS_MIGRACIONES,
  auditarDirectorioMigraciones,
} from './auditor-migraciones.js';
import {
  REGLAS_SQL_MIGRACIONES,
  auditarDirectorioSql,
} from './auditor-sql-migraciones.js';
import { REGLAS_GRAPHQL } from './auditor-graphql.js';
import { REGLAS_OPENAPI } from './auditor-openapi.js';
import { REGLAS_I18N } from './auditor-i18n.js';
import { REGLAS_TRAZAS_HTTP } from './auditor-trazas-http.js';
import {
  REGLAS_CI_WORKFLOW,
  auditarDirectorioWorkflowsCi,
} from './auditor-configuracion-ci.js';

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function definirComando(comando, uso, descripcion) {
  return Object.freeze({ comando, uso, descripcion });
}

function definirPilar(descriptor) {
  return Object.freeze({
    ...descriptor,
    comandosCli: Object.freeze(descriptor.comandosCli),
  });
}

/**
 * Registro único e inmutable de los 21 Pilares QA de herramientas-qa.
 * Deriva automáticamente:
 * - El catálogo de auditoría multi-pilar (`PILARES_AUDITORIA`) y pilares de directorio (`PILARES_DIRECTORIO_DEFECTO`)
 * - La resolución de metadatos de Reglas de Auditoría para reportes SARIF 2.1.0
 * - Los adaptadores de aplicabilidad, ejecución por directorio y extracción de métricas
 * - La documentación y listado de subcomandos CLI
 */
export const REGISTRO_PILARES = Object.freeze({
  'generador-datos': definirPilar({
    id: 'generador-datos',
    nombre: 'Generador Determinista de Valores Límite (BVA/EP) y Credenciales',
    categoria: 'diseno-pruebas',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'limites-texto',
        'limites-texto [--min N] [--max N]',
        'Genera tabla JSON de Analisis de Valores Limite (BVA) y Particiones de Equivalencia.'
      ),
      definirComando(
        'credenciales',
        'credenciales [--seed S] [--email minusculas|mayusculas|mixto|invalido] [--password fuerte|comun|corta]',
        'Genera credenciales deterministas reproducibles para pruebas de autenticacion.'
      ),
    ],
  }),

  'validador-contratos': definirPilar({
    id: 'validador-contratos',
    nombre: 'Validador de Contratos HTTP y JSON Schema',
    categoria: 'contratos',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'validar-contrato',
        'validar-contrato --contrato <nombre> --archivo <respuesta.json>',
        `Valida una respuesta HTTP serializada contra un contrato canonico (${Object.keys(CONTRATOS_GESTOR_TAREAS).join(', ')}).`
      ),
    ],
  }),

  'analizador-estabilidad': definirPilar({
    id: 'analizador-estabilidad',
    nombre: 'Analizador de Estabilidad, Flakiness y Percentiles de Suites',
    categoria: 'estabilidad',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'analizar-reporte',
        'analizar-reporte --archivo <reporte.json|xml> [--formato playwright|junit] [--max-flaky N]',
        'Calcula tasa de flakiness, percentiles P50-P99 y evalua la compuerta de calidad CI.'
      ),
    ],
  }),

  'auditor-seguridad-api': definirPilar({
    id: 'auditor-seguridad-api',
    nombre: 'Auditor de Seguridad API OWASP Top 10 (2023)',
    categoria: 'seguridad',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'vectores-owasp',
        'vectores-owasp [--categoria <ID>]',
        'Exporta el catalogo defensivo de vectores OWASP API Security Top 10 (2023).'
      ),
    ],
  }),

  'auditor-accesibilidad-web': definirPilar({
    id: 'auditor-accesibilidad-web',
    nombre: 'Auditor de Accesibilidad Web WCAG 2.1 AA y Contraste',
    categoria: 'accesibilidad',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'auditar-a11y',
        'auditar-a11y [--archivo <componente.html>] [--html "<markup>"]',
        'Audita accesibilidad semántica WCAG 2.1 AA en fragmentos HTML.'
      ),
      definirComando(
        'calcular-contraste',
        'calcular-contraste --fg <#HEX> --bg <#HEX> [--grande]',
        'Calcula ratio de contraste y evalúa cumplimiento WCAG 2.1 AA/AAA.'
      ),
    ],
  }),

  'analizador-cobertura': definirPilar({
    id: 'analizador-cobertura',
    nombre: 'Analizador de Cobertura LCOV y Compuerta Ratchet',
    categoria: 'cobertura',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'auditar-cobertura',
        'auditar-cobertura --archivo <lcov.info> [--min-lineas N] [--min-ramas N] [--base <base.lcov.info>] [--markdown]',
        'Audita cobertura LCOV, verifica regresiones contra linea base y evalua la compuerta CI.'
      ),
    ],
  }),

  'generador-combinatorio': definirPilar({
    id: 'generador-combinatorio',
    nombre: 'Generador Combinatorio 2-Way Pairwise (IPO)',
    categoria: 'diseno-pruebas',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'matriz-pairwise',
        "matriz-pairwise [--archivo <modelo.json>] [--modelo '<json>'] [--formato json|markdown|csv] [--semilla <seed>]",
        'Genera matriz minima de pruebas combinatorias 2-way (Pairwise / IPO) con restricciones.'
      ),
      definirComando(
        'auditar-pares',
        'auditar-pares --modelo <modelo.json> --casos <suite.json> [--min-cobertura N] [--max-casos N] [--sin-duplicados] [--markdown]',
        'Audita cobertura de pares 2-way, restricciones y presupuesto de casos en una suite CI.'
      ),
    ],
  }),

  'evaluador-rendimiento': definirPilar({
    id: 'evaluador-rendimiento',
    nombre: 'Evaluador de Rendimiento, Latencia P95-P99 y Apdex',
    categoria: 'rendimiento',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'evaluar-rendimiento',
        'evaluar-rendimiento --archivo <muestras.json|csv> [--p95-max N] [--p99-max N] [--max-error N] [--apdex-t N] [--min-apdex N] [--min-rps N] [--base <base.json|csv>] [--markdown]',
        'Calcula percentiles P50-P99, RPS, tasa de errores, Apdex [T, 4T], presupuesto SLA y regresion contra linea base.'
      ),
    ],
  }),

  'calidad-tests': definirPilar({
    id: 'calidad-tests',
    nombre: 'Calidad de Tests y Resiliencia a Mutación',
    categoria: 'calidad-codigo',
    pesoPorDefecto: 1.0,
    campoPuntaje: 'puntajeResiliencia',
    reglas: REGLAS_CALIDAD_TESTS,
    soportaDirectorio: true,
    ejecutarDirectorio: (rutaAbs, { reglasDesactivadas = [], optsPilar = {} } = {}) =>
      auditarDirectorioTests(rutaAbs, {
        ignorarReglas: reglasDesactivadas,
        ...optsPilar,
      }),
    comandosCli: [
      definirComando(
        'auditar-tests',
        'auditar-tests --archivo <file>|--dir <dir> [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-omitidas N] [--max-only N] [--max-flaky N] [--markdown]',
        'Audita calidad y resiliencia de pruebas JS/TS (aserciones vacias, tautologias, omitidas, duplicados y flakiness).'
      ),
    ],
  }),

  'trazas-http': definirPilar({
    id: 'trazas-http',
    nombre: 'Trazas HTTP HAR 1.2 y Cuellos de Botella E2E',
    categoria: 'rendimiento',
    pesoPorDefecto: 1.0,
    campoPuntaje: 'puntajeTrazas',
    reglas: REGLAS_TRAZAS_HTTP,
    soportaDirectorio: false,
    comandosCli: [
      definirComando(
        'auditar-har',
        'auditar-har --archivo <traza.har|json> [--max-errores N] [--max-duplicadas N] [--p95-max N] [--ttfb-p95-max N] [--max-bytes N] [--max-peticiones N] [--max-altas N] [--min-puntaje N] [--ventana-dup-ms N] [--markdown]',
        'Audita trazas HTTP HAR 1.2 (errores 4xx/5xx, N+1, compresion, cache, TTFB, secretos URL y compuerta CI).'
      ),
    ],
  }),

  openapi: definirPilar({
    id: 'openapi',
    nombre: 'Especificaciones OpenAPI 3.x y Drift Contractual',
    categoria: 'contratos',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeOpenApi',
    reglas: REGLAS_OPENAPI,
    soportaDirectorio: false,
    comandosCli: [
      definirComando(
        'auditar-openapi',
        'auditar-openapi --archivo <spec.json> [--base <base.json>] [--min-puntaje N] [--max-altas N] [--max-medias N] [--max-rupturistas N] [--markdown]',
        'Audita especificaciones OpenAPI 3.x, detecta cambios rupturistas contra base y evalua la compuerta CI.'
      ),
    ],
  }),

  i18n: definirPilar({
    id: 'i18n',
    nombre: 'Catálogos i18n, Plurales ICU y Expansión Visual',
    categoria: 'localizacion',
    pesoPorDefecto: 0.9,
    campoPuntaje: 'puntajeI18n',
    reglas: REGLAS_I18N,
    soportaDirectorio: false,
    comandosCli: [
      definirComando(
        'auditar-i18n',
        'auditar-i18n --base <base.json> (--destino <destino.json> | --dir <directorio>) [--locale-base <lang>] [--locale-destino <lang>] [--min-cobertura N] [--min-puntaje N] [--max-faltantes N] [--max-huerfanas N] [--max-vacias N] [--max-sin-cambios N] [--max-expansiones N] [--max-ratio-expansion N] [--min-longitud-expansion N] [--markdown]',
        'Audita catalogos i18n JSON (claves faltantes/huerfanas/sin traducir, placeholders, plurales ICU, etiquetas HTML/MD, expansion visual y compuerta CI).'
      ),
    ],
  }),

  privacidad: definirPilar({
    id: 'privacidad',
    nombre: 'Privacidad, PII, Secretos y Fugas en Logs',
    categoria: 'seguridad',
    pesoPorDefecto: 1.5,
    campoPuntaje: 'puntajePrivacidad',
    reglas: REGLAS_PRIVACIDAD,
    soportaDirectorio: true,
    ejecutarDirectorio: (
      rutaAbs,
      { reglasDesactivadas = [], directoriosIgnorados = [], optsPilar = {} } = {}
    ) =>
      auditarDirectorioPrivacidad(rutaAbs, {
        reglasDesactivadas,
        directoriosIgnorados,
        ...optsPilar,
      }),
    comandosCli: [
      definirComando(
        'auditar-privacidad',
        'auditar-privacidad (--archivo <ruta> | --dir <directorio>) [--redactar] [--estilo-redaccion etiqueta|mascara|hash] [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--umbral-entropia N] [--sin-entropia] [--markdown]',
        'Audita secretos, entropia Shannon, PII (tarjeta Luhn, CURP, RFC, SSN, IBAN, email, telefono) y fugas en logs; opcionalmente redacta archivos sensibles.'
      ),
    ],
  }),

  'priorizador-regresion': definirPilar({
    id: 'priorizador-regresion',
    nombre: 'Priorizador de Regresión Basado en Riesgo y Presupuesto CI',
    categoria: 'estabilidad',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: null,
    reglas: null,
    comandosCli: [
      definirComando(
        'priorizar-regresion',
        'priorizar-regresion --inventario <tests.json> [--cambios <diff.txt|cambios.json>] [--cambios-lista a.js,b.js] [--dependencias <deps.json>] [--presupuesto-ms N] [--estrategia eficiencia|riesgo|optimo] [--min-cobertura-riesgo N] [--min-cobertura-impacto N] [--max-criticas-diferidas N] [--markdown]',
        'Prioriza suites de regresion por riesgo (cambios, dependencias, criticidad, fallos y flakiness) dentro de un presupuesto de tiempo CI.'
      ),
    ],
  }),

  'resiliencia-red': definirPilar({
    id: 'resiliencia-red',
    nombre: 'Resiliencia de Red, Timeouts y Circuit-Breaker',
    categoria: 'resiliencia',
    pesoPorDefecto: 1.2,
    campoPuntaje: 'puntajeResilienciaRed',
    reglas: REGLAS_RESILIENCIA_RED,
    soportaDirectorio: true,
    ejecutarDirectorio: (
      rutaAbs,
      { reglasDesactivadas = [], directoriosIgnorados = [], optsPilar = {} } = {}
    ) =>
      auditarDirectorioResilienciaRed(rutaAbs, {
        reglasDesactivadas,
        directoriosIgnorados,
        ...optsPilar,
      }),
    comandosCli: [
      definirComando(
        'auditar-resiliencia-red',
        'auditar-resiliencia-red (--archivo <ruta> | --dir <directorio> | --simular-backoff) [--max-timeout-ms N] [--max-reintentos N] [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--intentos N] [--base-ms N] [--max-ms N] [--clientes N] [--semilla S] [--markdown]',
        'Audita resiliencia de red en clientes HTTP/politicas (timeouts, reintentos infinitos, backoff sin jitter, POST/PATCH no idempotentes, circuit-breaker/fallback) y/o simula backoff+jitter.'
      ),
    ],
  }),

  dependencias: definirPilar({
    id: 'dependencias',
    nombre: 'Dependencias y Supply Chain',
    categoria: 'seguridad',
    pesoPorDefecto: 1.3,
    campoPuntaje: 'puntajeDependencias',
    reglas: REGLAS_DEPENDENCIAS,
    soportaDirectorio: true,
    verificarAplicabilidad: (rutaAbs) =>
      existsSync(join(rutaAbs, 'package.json'))
        ? null
        : 'No se encontró package.json en la raíz del proyecto.',
    extraerArchivosAuditados: (reporte) =>
      typeof reporte.puntajeDependencias === 'number' ? 1 : null,
    ejecutarDirectorio: (rutaAbs, { reglasDesactivadas = [], optsPilar = {} } = {}) =>
      auditarDirectorioDependencias(rutaAbs, {
        reglasDesactivadas,
        ...optsPilar,
      }),
    comandosCli: [
      definirComando(
        'auditar-dependencias',
        'auditar-dependencias --ruta <dir|package.json> [--lockfile <package-lock.json>] [--puntaje-minimo N] [--licencias-prohibidas l1,l2] [--licencias-permitidas l1,l2] [--formato json|markdown] [--compuerta] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2]',
        'Audita dependencias y supply chain (DEP001-DEP006: scripts de ciclo de vida, rangos inseguros, integridad de lockfile, licencias SPDX, higiene del manifiesto y typosquatting) con compuerta CI opcional.'
      ),
    ],
  }),

  graphql: definirPilar({
    id: 'graphql',
    nombre: 'Contratos GraphQL SDL y Seguridad de Consultas',
    categoria: 'contratos',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeGraphql',
    reglas: REGLAS_GRAPHQL,
    soportaDirectorio: false,
    comandosCli: [
      definirComando(
        'auditar-graphql',
        'auditar-graphql [--esquema <schema.graphql>] [--esquema-base <base.graphql>] [--consulta <query.graphql>] [--profundidad-maxima N] [--max-aliases N] [--permitir-introspeccion] [--formato json|markdown] [--puntaje-minimo N] [--max-criticos N] [--max-altos N] [--salida <ruta>]',
        'Audita contratos GraphQL SDL y seguridad de consultas (GQL-001 a GQL-007: paginacion, autorizacion, @deprecated, profundidad/aliases/ciclos, introspeccion, breaking changes y documentacion) con compuerta CI (codigos 0=aprobada, 1=rechazada, 2=error de uso/sintaxis).'
      ),
    ],
  }),

  migraciones: definirPilar({
    id: 'migraciones',
    nombre: 'Migraciones SQL/JS (MIG001-MIG006)',
    categoria: 'datos',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeMigraciones',
    reglas: REGLAS_MIGRACIONES,
    soportaDirectorio: true,
    ejecutarDirectorio: (
      rutaAbs,
      { reglasDesactivadas = [], directoriosIgnorados = [], optsPilar = {} } = {}
    ) => {
      const {
        directorio: dirMigracionesOpt,
        extensionesIncluidas = ['.sql'],
        ...restoMigracionesOpts
      } = optsPilar;
      const dirMigraciones = dirMigracionesOpt ? resolve(rutaAbs, dirMigracionesOpt) : rutaAbs;
      return auditarDirectorioMigraciones(dirMigraciones, {
        reglasDesactivadas,
        directoriosIgnorados,
        extensionesIncluidas,
        ...restoMigracionesOpts,
      });
    },
    comandosCli: [
      definirComando(
        'auditar-migraciones',
        'auditar-migraciones (--archivo <ruta.sql|js> | --dir <directorio>) [--exigir-rollback [true|false] | --sin-exigir-rollback] [--min-puntaje N] [--puntaje-minimo N] [--max-criticas N] [--max-altas N] [--max-medias N] [--max-bajas N] [--max-total N] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--formato json|markdown] [--markdown]',
        'Audita migraciones SQL/JS (MIG001-MIG006: DDL destructivo, bloqueos sin CONCURRENTLY, ausencia de rollback -- down / down(), estrechamiento ALTER COLUMN, idempotencia e higiene) con compuerta CI.'
      ),
    ],
  }),

  'sql-migraciones': definirPilar({
    id: 'sql-migraciones',
    nombre: 'Seguridad DDL y Migraciones SQL (SQL001-SQL007)',
    categoria: 'datos',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeSql',
    reglas: REGLAS_SQL_MIGRACIONES,
    soportaDirectorio: true,
    ejecutarDirectorio: (
      rutaAbs,
      { reglasDesactivadas = [], directoriosIgnorados = [], optsPilar = {} } = {}
    ) =>
      auditarDirectorioSql(rutaAbs, {
        reglasDesactivadas,
        directoriosIgnorados,
        ...optsPilar,
      }),
    comandosCli: [
      definirComando(
        'auditar-sql',
        'auditar-sql (--ruta <dir|archivo.sql> | --archivo <archivo.sql>) [--motor postgres|mysql|sqlite|generico] [--requerir-rollback] [--verificar-secuencia] [--puntaje-minimo N] [--max-criticos N] [--max-altos N] [--severidad-maxima ninguna|baja|media|alta|critica] [--ignorar-reglas r1,r2] [--formato json|markdown] [--compuerta]',
        'Audita migraciones SQL y seguridad DDL (SQL001-SQL007: operaciones destructivas, ADD COLUMN NOT NULL sin DEFAULT, CREATE INDEX sin CONCURRENTLY, ALTER/MODIFY COLUMN bloqueante, UPDATE/DELETE sin WHERE, transacciones/rollback y credenciales literales) con compuerta CI opcional.'
      ),
    ],
  }),

  'auditor-integral': definirPilar({
    id: 'auditor-integral',
    nombre: 'Orquestador de Auditoría Integral Multi-Pilar y SARIF 2.1.0',
    categoria: 'gobernanza',
    soportaDirectorio: false,
    pesoPorDefecto: null,
    campoPuntaje: 'puntajeGlobal',
    reglas: null,
    comandosCli: [
      definirComando(
        'auditar-integral',
        'auditar-integral [--ruta <dir> | --dir <dir>] [--pilares p1,p2] [--ignorar-reglas r1,r2] [--ignorar-dirs d1,d2] [--pilares-obligatorios p1,p2] [--puntaje-minimo N] [--max-criticos N] [--max-altos N] [--max-medios N] [--max-bajos N] [--max-total N] [--prefijar-regla] [--formato json|markdown|sarif] [--markdown] [--sarif] [--compuerta] [--salida <archivo>]',
        'Ejecuta auditoria multi-pilar unificada (tests, privacidad, resiliencia-red, dependencias, migraciones, sql-migraciones, configuracion-ci) con puntaje global ponderado, compuerta CI opcional y exportacion a SARIF 2.1.0.'
      ),
    ],
  }),

  'configuracion-ci': definirPilar({
    id: 'configuracion-ci',
    nombre: 'Workflows CI/CD GitHub Actions (CI001-CI006)',
    categoria: 'ci-cd',
    pesoPorDefecto: 1.2,
    campoPuntaje: 'puntajeSeguridadCi',
    reglas: REGLAS_CI_WORKFLOW,
    soportaDirectorio: true,
    verificarAplicabilidad: (rutaAbs, optsPilar = {}) => {
      if (optsPilar.directorio) return null;
      const dirWorkflowsDefecto = join(rutaAbs, '.github', 'workflows');
      if (!existsSync(dirWorkflowsDefecto) || !statSync(dirWorkflowsDefecto).isDirectory()) {
        return 'No se encontró el directorio .github/workflows en el proyecto.';
      }
      return null;
    },
    extraerArchivosAuditados: (reporte) =>
      typeof reporte.totalJobs === 'number' ? 1 : null,
    ejecutarDirectorio: (rutaAbs, { reglasDesactivadas = [], optsPilar = {} } = {}) => {
      const { directorio: dirCiOpt, ...restoCiOpts } = optsPilar;
      const dirWorkflows = dirCiOpt
        ? resolve(rutaAbs, dirCiOpt)
        : join(rutaAbs, '.github', 'workflows');
      return auditarDirectorioWorkflowsCi(dirWorkflows, {
        reglasDesactivadas,
        baseDir: rutaAbs,
        ...restoCiOpts,
      });
    },
    comandosCli: [
      definirComando(
        'auditar-ci',
        'auditar-ci (--archivo <workflow.yml> | --dir <directorio>) [--min-puntaje N] [--max-criticas N] [--max-altas N] [--max-medias N] [--ignorar-reglas r1,r2] [--markdown]',
        'Audita workflows YAML de GitHub Actions (CI001-CI006: inyeccion en run:, actions sin SHA-1, pull_request_target, permissions, timeout-minutes y secretos) con compuerta CI.'
      ),
    ],
  }),
});

/**
 * Vista compatible de pilares con catálogo de Reglas de Auditoría y scoring
 * ponderado (derivada automáticamente de `REGISTRO_PILARES`).
 */
export const PILARES_AUDITORIA = Object.freeze(
  Object.fromEntries(
    Object.values(REGISTRO_PILARES)
      .filter((p) => p.reglas !== null)
      .map((p) => [
        p.id,
        Object.freeze({
          id: p.id,
          nombre: p.nombre,
          pesoPorDefecto: p.pesoPorDefecto,
          campoPuntaje: p.campoPuntaje,
          reglas: p.reglas,
          soportaDirectorio: p.soportaDirectorio,
        }),
      ])
  )
);

/**
 * Lista inmutable de IDs de pilares ejecutados por defecto en Auditoría Integral.
 */
export const PILARES_DIRECTORIO_DEFECTO = Object.freeze(
  Object.values(REGISTRO_PILARES)
    .filter((p) => p.soportaDirectorio)
    .map((p) => p.id)
);

export function obtenerPilar(id) {
  if (typeof id !== 'string') return null;
  return Object.hasOwn(REGISTRO_PILARES, id) ? REGISTRO_PILARES[id] : null;
}

export function listarPilares(filtro = {}) {
  let resultado = Object.values(REGISTRO_PILARES);
  if (typeof filtro.soportaDirectorio === 'boolean') {
    resultado = resultado.filter((p) => p.soportaDirectorio === filtro.soportaDirectorio);
  }
  if (typeof filtro.conReglas === 'boolean') {
    resultado = resultado.filter((p) => Boolean(p.reglas) === filtro.conReglas);
  }
  if (typeof filtro.categoria === 'string' && filtro.categoria.trim() !== '') {
    resultado = resultado.filter((p) => p.categoria === filtro.categoria.trim());
  }
  return resultado;
}

export function buscarMetaRegla(reglaId, pilarId = null) {
  const defPilar = obtenerPilar(pilarId);
  if (defPilar && defPilar.reglas && Object.hasOwn(defPilar.reglas, reglaId)) {
    return defPilar.reglas[reglaId];
  }
  for (const pilar of Object.values(REGISTRO_PILARES)) {
    if (pilar.reglas && Object.hasOwn(pilar.reglas, reglaId)) {
      return pilar.reglas[reglaId];
    }
  }
  return null;
}

export function detectarPilarDeReporte(reporte, fallback = 'general') {
  if (!esObjetoPlano(reporte)) return fallback;
  for (const pilar of Object.values(PILARES_AUDITORIA)) {
    if (typeof reporte[pilar.campoPuntaje] === 'number') {
      return pilar.id;
    }
  }
  if (typeof reporte.pilar === 'string' && reporte.pilar.trim() !== '') {
    return reporte.pilar.trim();
  }
  return fallback;
}

export function extraerPuntajeReporte(reporte, pilarId) {
  if (!esObjetoPlano(reporte)) return null;
  const def = obtenerPilar(pilarId);
  if (def && def.campoPuntaje && typeof reporte[def.campoPuntaje] === 'number') {
    return reporte[def.campoPuntaje];
  }
  for (const key of Object.keys(reporte)) {
    if (key.startsWith('puntaje') && typeof reporte[key] === 'number') {
      return reporte[key];
    }
  }
  return null;
}

export function detectarArchivosAuditados(reporte, pilarId) {
  if (!esObjetoPlano(reporte)) return null;
  if (typeof reporte.archivosAuditados === 'number') return reporte.archivosAuditados;
  if (typeof reporte.totalArchivos === 'number') return reporte.totalArchivos;
  if (typeof reporte.totalWorkflows === 'number') return reporte.totalWorkflows;
  if (esObjetoPlano(reporte.metricas) && typeof reporte.metricas.archivosAuditados === 'number') {
    return reporte.metricas.archivosAuditados;
  }
  if (Array.isArray(reporte.archivos)) return reporte.archivos.length;
  const def = obtenerPilar(pilarId);
  if (def && typeof def.extraerArchivosAuditados === 'function') {
    return def.extraerArchivosAuditados(reporte);
  }
  return null;
}

/**
 * Ejecuta un Pilar QA de directorio a través de su contrato declarativo,
 * aplicando primero su verificación de aplicabilidad si existe.
 */
export function ejecutarPilarDirectorio(pilarId, rutaAbs, contexto = {}) {
  const def = obtenerPilar(pilarId);
  if (!def || !def.soportaDirectorio || typeof def.ejecutarDirectorio !== 'function') {
    throw new RangeError(
      `Pilar no soportado para auditoría de directorio: "${pilarId}". Soportados: ${PILARES_DIRECTORIO_DEFECTO.join(', ')}.`
    );
  }

  const optsPilar = esObjetoPlano(contexto.optsPilar) ? contexto.optsPilar : {};
  if (typeof def.verificarAplicabilidad === 'function') {
    const motivoOmision = def.verificarAplicabilidad(rutaAbs, optsPilar);
    if (motivoOmision) {
      return {
        estado: 'omitido',
        motivoOmision,
        archivosAuditados: 0,
        puntaje: null,
        reporte: null,
      };
    }
  }

  const reporte = def.ejecutarDirectorio(rutaAbs, {
    reglasDesactivadas: contexto.reglasDesactivadas ?? [],
    directoriosIgnorados: contexto.directoriosIgnorados ?? [],
    optsPilar,
  });

  const archivosAuditados = detectarArchivosAuditados(reporte, pilarId) ?? 0;
  const incluirPilaresVacios = Boolean(contexto.incluirPilaresVacios ?? false);

  if (archivosAuditados === 0 && !incluirPilaresVacios) {
    return {
      estado: 'omitido',
      motivoOmision: 'Sin archivos aplicables en el directorio.',
      archivosAuditados: 0,
      puntaje: null,
      reporte,
    };
  }

  return {
    estado: 'evaluado',
    archivosAuditados,
    puntaje: extraerPuntajeReporte(reporte, pilarId),
    reporte,
  };
}

export function listarComandosCli() {
  return Object.values(REGISTRO_PILARES).flatMap((pilar) =>
    pilar.comandosCli.map((cmd) => ({ ...cmd, pilarId: pilar.id }))
  );
}

export function generarTextoAyudaCli() {
  const bloques = listarComandosCli().map(
    (cmd) => `  ${cmd.uso}\n      ${cmd.descripcion}`
  );
  return [
    'herramientas-qa — Kit CLI de Ingenieria de Calidad (Node.js 22, 0 dependencias)',
    '',
    'Uso:',
    '  node src/cli.js <comando> [opciones]',
    '',
    'Comandos disponibles:',
    bloques.join('\n\n'),
    '',
  ].join('\n');
}

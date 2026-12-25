import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

const SARIF_SCHEMA_URL = 'https://json.schemastore.org/sarif-2.1.0.json';
const HERRAMIENTA_NOMBRE = '@eduardomr1/herramientas-qa';
const HERRAMIENTA_URI = 'https://github.com/Eduardomr1/proyectos-de-qa';
const HERRAMIENTA_VERSION = '1.0.0';

const MAPA_SEVERIDAD_CANONICA = Object.freeze({
  critica: 'critica',
  critico: 'critica',
  critical: 'critica',
  alta: 'alta',
  alto: 'alta',
  high: 'alta',
  error: 'alta',
  media: 'media',
  medio: 'media',
  medium: 'media',
  warning: 'media',
  baja: 'baja',
  bajo: 'baja',
  low: 'baja',
  note: 'baja',
  info: 'baja',
});

const ORDEN_SEVERIDAD = Object.freeze({
  critica: 0,
  alta: 1,
  media: 2,
  baja: 3,
});

const SEVERIDAD_A_SARIF = Object.freeze({
  critica: Object.freeze({ level: 'error', securitySeverity: '9.5' }),
  alta: Object.freeze({ level: 'error', securitySeverity: '7.5' }),
  media: Object.freeze({ level: 'warning', securitySeverity: '5.0' }),
  baja: Object.freeze({ level: 'note', securitySeverity: '2.5' }),
});

/**
 * Catálogo inmutable de pilares de auditoría soportados por el orquestador
 * integral y por el exportador SARIF 2.1.0.
 */
export const PILARES_AUDITORIA = Object.freeze({
  'calidad-tests': Object.freeze({
    id: 'calidad-tests',
    nombre: 'Calidad de Tests y Resiliencia a Mutación',
    pesoPorDefecto: 1.0,
    campoPuntaje: 'puntajeResiliencia',
    reglas: REGLAS_CALIDAD_TESTS,
    soportaDirectorio: true,
  }),
  privacidad: Object.freeze({
    id: 'privacidad',
    nombre: 'Privacidad, PII, Secretos y Fugas en Logs',
    pesoPorDefecto: 1.5,
    campoPuntaje: 'puntajePrivacidad',
    reglas: REGLAS_PRIVACIDAD,
    soportaDirectorio: true,
  }),
  'resiliencia-red': Object.freeze({
    id: 'resiliencia-red',
    nombre: 'Resiliencia de Red, Timeouts y Circuit-Breaker',
    pesoPorDefecto: 1.2,
    campoPuntaje: 'puntajeResilienciaRed',
    reglas: REGLAS_RESILIENCIA_RED,
    soportaDirectorio: true,
  }),
  dependencias: Object.freeze({
    id: 'dependencias',
    nombre: 'Dependencias y Supply Chain',
    pesoPorDefecto: 1.3,
    campoPuntaje: 'puntajeDependencias',
    reglas: REGLAS_DEPENDENCIAS,
    soportaDirectorio: true,
  }),
  migraciones: Object.freeze({
    id: 'migraciones',
    nombre: 'Migraciones SQL/JS (MIG001-MIG006)',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeMigraciones',
    reglas: REGLAS_MIGRACIONES,
    soportaDirectorio: true,
  }),
  'sql-migraciones': Object.freeze({
    id: 'sql-migraciones',
    nombre: 'Seguridad DDL y Migraciones SQL (SQL001-SQL007)',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeSql',
    reglas: REGLAS_SQL_MIGRACIONES,
    soportaDirectorio: true,
  }),
  'configuracion-ci': Object.freeze({
    id: 'configuracion-ci',
    nombre: 'Workflows CI/CD GitHub Actions (CI001-CI006)',
    pesoPorDefecto: 1.2,
    campoPuntaje: 'puntajeSeguridadCi',
    reglas: REGLAS_CI_WORKFLOW,
    soportaDirectorio: true,
  }),
  graphql: Object.freeze({
    id: 'graphql',
    nombre: 'Contratos GraphQL SDL y Seguridad de Consultas',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeGraphql',
    reglas: REGLAS_GRAPHQL,
    soportaDirectorio: false,
  }),
  openapi: Object.freeze({
    id: 'openapi',
    nombre: 'Especificaciones OpenAPI 3.x y Drift Contractual',
    pesoPorDefecto: 1.1,
    campoPuntaje: 'puntajeOpenApi',
    reglas: REGLAS_OPENAPI,
    soportaDirectorio: false,
  }),
  i18n: Object.freeze({
    id: 'i18n',
    nombre: 'Catálogos i18n, Plurales ICU y Expansión Visual',
    pesoPorDefecto: 0.9,
    campoPuntaje: 'puntajeI18n',
    reglas: REGLAS_I18N,
    soportaDirectorio: false,
  }),
  'trazas-http': Object.freeze({
    id: 'trazas-http',
    nombre: 'Trazas HTTP HAR 1.2 y Cuellos de Botella E2E',
    pesoPorDefecto: 1.0,
    campoPuntaje: 'puntajeTrazas',
    reglas: REGLAS_TRAZAS_HTTP,
    soportaDirectorio: false,
  }),
});

export const PILARES_DIRECTORIO_DEFECTO = Object.freeze(
  Object.values(PILARES_AUDITORIA)
    .filter((p) => p.soportaDirectorio)
    .map((p) => p.id)
);

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarRutaPosix(ruta) {
  return String(ruta).replace(/\\/g, '/');
}

function normalizarSeveridad(valor) {
  if (typeof valor !== 'string') return 'media';
  const clave = valor.trim().toLowerCase();
  return MAPA_SEVERIDAD_CANONICA[clave] ?? 'media';
}

function clasificarPuntajeGlobal(puntaje) {
  if (puntaje >= 90) return 'excelente';
  if (puntaje >= 80) return 'solida';
  if (puntaje >= 60) return 'mejorable';
  return 'critica';
}

function normalizarListaStrings(valor, nombre) {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor)) {
    throw new TypeError(`${nombre} debe ser un arreglo de cadenas.`);
  }
  const resultado = [];
  for (const item of valor) {
    if (typeof item !== 'string') {
      throw new TypeError(`Cada elemento de ${nombre} debe ser una cadena.`);
    }
    const limpio = item.trim();
    if (limpio) resultado.push(limpio);
  }
  return resultado;
}

function extraerUriYLinea(hallazgo) {
  const bruto =
    typeof hallazgo.archivo === 'string' && hallazgo.archivo.trim() !== ''
      ? hallazgo.archivo.trim()
      : typeof hallazgo.ubicacion === 'string' && hallazgo.ubicacion.trim() !== ''
        ? hallazgo.ubicacion.trim()
        : 'proyecto';

  let uri = normalizarRutaPosix(bruto);
  let lineaExtraida = null;

  const indiceFragmento = uri.indexOf('#');
  if (indiceFragmento !== -1) {
    uri = uri.slice(0, indiceFragmento);
  }

  const coincidenciaLinea = uri.match(/^(.*?):(\d+)(?::(\d+))?$/);
  if (coincidenciaLinea) {
    uri = coincidenciaLinea[1];
    lineaExtraida = Number.parseInt(coincidenciaLinea[2], 10);
  }

  uri = uri.replace(/^\.\//, '').replace(/^\/+/, '') || 'proyecto';

  const linea =
    Number.isInteger(hallazgo.linea) && hallazgo.linea >= 1
      ? hallazgo.linea
      : Number.isInteger(lineaExtraida) && lineaExtraida >= 1
        ? lineaExtraida
        : 1;

  const columna =
    Number.isInteger(hallazgo.columna) && hallazgo.columna >= 1
      ? hallazgo.columna
      : undefined;

  return { uri, linea, columna };
}

function detectarPilarDeReporte(reporte, fallback = 'general') {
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

function extraerPuntajeReporte(reporte, pilarId) {
  if (!esObjetoPlano(reporte)) return null;
  const def = PILARES_AUDITORIA[pilarId];
  if (def && typeof reporte[def.campoPuntaje] === 'number') {
    return reporte[def.campoPuntaje];
  }
  for (const key of Object.keys(reporte)) {
    if (key.startsWith('puntaje') && typeof reporte[key] === 'number') {
      return reporte[key];
    }
  }
  return null;
}

function detectarArchivosAuditados(reporte, pilarId) {
  if (!esObjetoPlano(reporte)) return null;
  if (typeof reporte.archivosAuditados === 'number') return reporte.archivosAuditados;
  if (typeof reporte.totalArchivos === 'number') return reporte.totalArchivos;
  if (typeof reporte.totalWorkflows === 'number') return reporte.totalWorkflows;
  if (esObjetoPlano(reporte.metricas) && typeof reporte.metricas.archivosAuditados === 'number') {
    return reporte.metricas.archivosAuditados;
  }
  if (Array.isArray(reporte.archivos)) return reporte.archivos.length;
  if (pilarId === 'dependencias' && typeof reporte.puntajeDependencias === 'number') {
    return 1;
  }
  if (pilarId === 'configuracion-ci' && typeof reporte.totalJobs === 'number') {
    return 1;
  }
  return null;
}

function buscarMetaRegla(reglaId, pilarId) {
  const defPilar = PILARES_AUDITORIA[pilarId];
  if (defPilar && defPilar.reglas && Object.hasOwn(defPilar.reglas, reglaId)) {
    return defPilar.reglas[reglaId];
  }
  for (const pilar of Object.values(PILARES_AUDITORIA)) {
    if (pilar.reglas && Object.hasOwn(pilar.reglas, reglaId)) {
      return pilar.reglas[reglaId];
    }
  }
  return null;
}

/**
 * Normaliza un hallazgo heterogéneo de cualquier auditor del kit al formato
 * canónico interno y construye su representación SARIF 2.1.0 (`result`).
 *
 * @param {object} hallazgo
 * @param {object} [contexto]
 * @param {string} [contexto.pilar='general']
 * @param {boolean} [contexto.prefijarRegla=false]
 */
export function normalizarHallazgoSarif(hallazgo, contexto = {}) {
  if (!esObjetoPlano(hallazgo)) {
    throw new TypeError('hallazgo debe ser un objeto plano.');
  }
  if (!esObjetoPlano(contexto)) {
    throw new TypeError('contexto debe ser un objeto plano.');
  }

  const pilar = typeof hallazgo.pilar === 'string' && hallazgo.pilar.trim() !== ''
    ? hallazgo.pilar.trim()
    : typeof contexto.pilar === 'string' && contexto.pilar.trim() !== ''
      ? contexto.pilar.trim()
      : 'general';

  const reglaBase =
    typeof hallazgo.regla === 'string' && hallazgo.regla.trim() !== ''
      ? hallazgo.regla.trim()
      : 'QA-GENERAL';

  const prefijarRegla = Boolean(contexto.prefijarRegla ?? false);
  const ruleId = prefijarRegla && !reglaBase.includes('/') ? `${pilar}/${reglaBase}` : reglaBase;
  const metaRegla = buscarMetaRegla(reglaBase, pilar);

  const severidad = normalizarSeveridad(hallazgo.severidad ?? metaRegla?.severidad);
  const mapeoSarif = SEVERIDAD_A_SARIF[severidad];
  const { uri, linea, columna } = extraerUriYLinea(hallazgo);

  const detalle =
    typeof hallazgo.detalle === 'string' && hallazgo.detalle.trim() !== ''
      ? hallazgo.detalle.trim()
      : typeof hallazgo.mensaje === 'string' && hallazgo.mensaje.trim() !== ''
        ? hallazgo.mensaje.trim()
        : metaRegla?.descripcion ?? `Hallazgo detectado por regla ${reglaBase}.`;

  const sugerencia =
    typeof hallazgo.sugerencia === 'string' && hallazgo.sugerencia.trim() !== ''
      ? hallazgo.sugerencia.trim()
      : metaRegla?.sugerencia ?? null;

  const categoria =
    typeof hallazgo.categoria === 'string' && hallazgo.categoria.trim() !== ''
      ? hallazgo.categoria.trim()
      : metaRegla?.categoria ?? pilar;

  const nombreRegla =
    typeof hallazgo.nombreRegla === 'string' && hallazgo.nombreRegla.trim() !== ''
      ? hallazgo.nombreRegla.trim()
      : typeof hallazgo.nombre === 'string' && hallazgo.nombre.trim() !== ''
        ? hallazgo.nombre.trim()
        : metaRegla?.nombre ?? reglaBase;

  const huella = createHash('sha256')
    .update(`${pilar}|${ruleId}|${uri}|${linea}|${detalle}`, 'utf8')
    .digest('hex')
    .slice(0, 16);

  const region = columna !== undefined ? { startLine: linea, startColumn: columna } : { startLine: linea };

  const sarifResult = {
    ruleId,
    level: mapeoSarif.level,
    message: {
      text: sugerencia ? `${detalle} Sugerencia: ${sugerencia}` : detalle,
    },
    locations: [
      {
        physicalLocation: {
          artifactLocation: {
            uri,
            uriBaseId: '%SRCROOT%',
          },
          region,
        },
      },
    ],
    partialFingerprints: {
      primaryLocationLineHash: huella,
    },
    properties: {
      pilar,
      reglaBase,
      severidadOriginal: severidad,
      categoria,
      'security-severity': mapeoSarif.securitySeverity,
      ...(sugerencia ? { sugerencia } : {}),
      ...(typeof hallazgo.ubicacion === 'string' ? { ubicacion: hallazgo.ubicacion } : {}),
    },
  };

  return {
    canonico: {
      pilar,
      regla: reglaBase,
      ruleIdSarif: ruleId,
      nombreRegla,
      categoria,
      severidad,
      archivo: uri,
      linea,
      ...(columna !== undefined ? { columna } : {}),
      ubicacion: `${uri}:${linea}`,
      detalle,
      ...(sugerencia ? { sugerencia } : {}),
      huella,
    },
    sarifResult,
  };
}

function resumirConteosHallazgos(hallazgos) {
  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  const conteoPorPilar = {};
  const conteoPorRegla = {};

  for (const h of hallazgos) {
    if (h.severidad === 'critica') criticas += 1;
    else if (h.severidad === 'alta') altas += 1;
    else if (h.severidad === 'media') medias += 1;
    else bajas += 1;

    conteoPorPilar[h.pilar] = (conteoPorPilar[h.pilar] ?? 0) + 1;
    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
  }

  return {
    resumenHallazgos: {
      total: hallazgos.length,
      criticas,
      altas,
      medias,
      bajas,
    },
    conteoPorPilar,
    conteoPorRegla,
  };
}

function ordenarHallazgosCanonicos(hallazgos) {
  return [...hallazgos].sort(
    (a, b) =>
      ORDEN_SEVERIDAD[a.severidad] - ORDEN_SEVERIDAD[b.severidad] ||
      a.pilar.localeCompare(b.pilar, 'en') ||
      a.archivo.localeCompare(b.archivo, 'en') ||
      a.linea - b.linea ||
      a.regla.localeCompare(b.regla, 'en')
  );
}

/**
 * Ejecuta una auditoría estática multi-pilar sobre un directorio de proyecto y
 * consolida un puntaje global ponderado, desglose por pilar y hallazgos
 * unificados listos para compuertas CI o exportación SARIF 2.1.0.
 *
 * @param {string} rutaDirectorio
 * @param {object} [opciones]
 */
export function auditarProyectoIntegral(rutaDirectorio, opciones = {}) {
  if (typeof rutaDirectorio !== 'string' || rutaDirectorio.trim() === '') {
    throw new TypeError('rutaDirectorio debe ser una ruta de directorio no vacía.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const rutaAbs = resolve(rutaDirectorio);
  if (!existsSync(rutaAbs)) {
    throw new Error(`El directorio especificado no existe: "${rutaDirectorio}".`);
  }
  const info = statSync(rutaAbs);
  if (!info.isDirectory()) {
    throw new Error(`La ruta especificada no es un directorio: "${rutaDirectorio}".`);
  }

  const pilaresSolicitados =
    opciones.pilares !== undefined
      ? normalizarListaStrings(opciones.pilares, 'pilares')
      : [...PILARES_DIRECTORIO_DEFECTO];

  if (pilaresSolicitados.length === 0) {
    throw new RangeError('Debe especificarse al menos un pilar válido en opciones.pilares.');
  }

  for (const pilarId of pilaresSolicitados) {
    if (!Object.hasOwn(PILARES_AUDITORIA, pilarId) || !PILARES_AUDITORIA[pilarId].soportaDirectorio) {
      throw new RangeError(
        `Pilar no soportado para auditoría de directorio: "${pilarId}". Soportados: ${PILARES_DIRECTORIO_DEFECTO.join(', ')}.`
      );
    }
  }

  const reglasDesactivadas = normalizarListaStrings(
    opciones.reglasDesactivadas ?? opciones.ignorarReglas,
    'reglasDesactivadas'
  );
  const directoriosIgnorados = normalizarListaStrings(
    opciones.directoriosIgnorados,
    'directoriosIgnorados'
  );
  const incluirPilaresVacios = Boolean(opciones.incluirPilaresVacios ?? false);
  const pesosPersonalizados = esObjetoPlano(opciones.pesos) ? opciones.pesos : {};
  const opcionesPorPilar = esObjetoPlano(opciones.opcionesPorPilar) ? opciones.opcionesPorPilar : {};
  const reportesExternos = Array.isArray(opciones.reportesExternos) ? opciones.reportesExternos : [];

  const resultadosPorPilar = {};
  const hallazgosTotales = [];

  for (const pilarId of pilaresSolicitados) {
    const def = PILARES_AUDITORIA[pilarId];
    const peso =
      typeof pesosPersonalizados[pilarId] === 'number' &&
      Number.isFinite(pesosPersonalizados[pilarId]) &&
      pesosPersonalizados[pilarId] >= 0
        ? pesosPersonalizados[pilarId]
        : def.pesoPorDefecto;

    const optsPilar = esObjetoPlano(opcionesPorPilar[pilarId]) ? opcionesPorPilar[pilarId] : {};

    if (pilarId === 'dependencias' && !existsSync(join(rutaAbs, 'package.json'))) {
      resultadosPorPilar[pilarId] = {
        pilar: pilarId,
        nombre: def.nombre,
        estado: 'omitido',
        motivoOmision: 'No se encontró package.json en la raíz del proyecto.',
        peso,
        archivosAuditados: 0,
        puntaje: null,
        resumenHallazgos: { total: 0, criticas: 0, altas: 0, medias: 0, bajas: 0 },
      };
      continue;
    }

    if (pilarId === 'configuracion-ci' && !optsPilar.directorio) {
      const dirWorkflowsDefecto = join(rutaAbs, '.github', 'workflows');
      if (!existsSync(dirWorkflowsDefecto) || !statSync(dirWorkflowsDefecto).isDirectory()) {
        resultadosPorPilar[pilarId] = {
          pilar: pilarId,
          nombre: def.nombre,
          estado: 'omitido',
          motivoOmision: 'No se encontró el directorio .github/workflows en el proyecto.',
          peso,
          archivosAuditados: 0,
          puntaje: null,
          resumenHallazgos: { total: 0, criticas: 0, altas: 0, medias: 0, bajas: 0 },
        };
        continue;
      }
    }

    let reporte;
    switch (pilarId) {
      case 'calidad-tests':
        reporte = auditarDirectorioTests(rutaAbs, {
          ignorarReglas: reglasDesactivadas,
          ...optsPilar,
        });
        break;
      case 'privacidad':
        reporte = auditarDirectorioPrivacidad(rutaAbs, {
          reglasDesactivadas,
          directoriosIgnorados,
          ...optsPilar,
        });
        break;
      case 'resiliencia-red':
        reporte = auditarDirectorioResilienciaRed(rutaAbs, {
          reglasDesactivadas,
          directoriosIgnorados,
          ...optsPilar,
        });
        break;
      case 'dependencias':
        reporte = auditarDirectorioDependencias(rutaAbs, {
          reglasDesactivadas,
          ...optsPilar,
        });
        break;
      case 'migraciones': {
        const {
          directorio: dirMigracionesOpt,
          extensionesIncluidas = ['.sql'],
          ...restoMigracionesOpts
        } = optsPilar;
        const dirMigraciones = dirMigracionesOpt ? resolve(rutaAbs, dirMigracionesOpt) : rutaAbs;
        reporte = auditarDirectorioMigraciones(dirMigraciones, {
          reglasDesactivadas,
          directoriosIgnorados,
          extensionesIncluidas,
          ...restoMigracionesOpts,
        });
        break;
      }
      case 'sql-migraciones':
        reporte = auditarDirectorioSql(rutaAbs, {
          reglasDesactivadas,
          directoriosIgnorados,
          ...optsPilar,
        });
        break;
      case 'configuracion-ci': {
        const { directorio: dirCiOpt, ...restoCiOpts } = optsPilar;
        const dirWorkflows = dirCiOpt
          ? resolve(rutaAbs, dirCiOpt)
          : join(rutaAbs, '.github', 'workflows');
        reporte = auditarDirectorioWorkflowsCi(dirWorkflows, {
          reglasDesactivadas,
          baseDir: rutaAbs,
          ...restoCiOpts,
        });
        break;
      }
    }

    const archivosAuditados = detectarArchivosAuditados(reporte, pilarId) ?? 0;
    if (archivosAuditados === 0 && !incluirPilaresVacios) {
      resultadosPorPilar[pilarId] = {
        pilar: pilarId,
        nombre: def.nombre,
        estado: 'omitido',
        motivoOmision: 'Sin archivos aplicables en el directorio.',
        peso,
        archivosAuditados: 0,
        puntaje: null,
        resumenHallazgos: { total: 0, criticas: 0, altas: 0, medias: 0, bajas: 0 },
      };
      continue;
    }

    const puntaje = extraerPuntajeReporte(reporte, pilarId);
    const canonicos = (Array.isArray(reporte.hallazgos) ? reporte.hallazgos : []).map(
      (h) => normalizarHallazgoSarif(h, { pilar: pilarId }).canonico
    );
    hallazgosTotales.push(...canonicos);
    const resumenPilar = resumirConteosHallazgos(canonicos).resumenHallazgos;

    resultadosPorPilar[pilarId] = {
      pilar: pilarId,
      nombre: def.nombre,
      estado: 'evaluado',
      peso,
      archivosAuditados,
      puntaje,
      resumenHallazgos: resumenPilar,
      reporte,
    };
  }

  for (const item of reportesExternos) {
    if (!esObjetoPlano(item)) continue;
    const reporte = esObjetoPlano(item.reporte) ? item.reporte : item;
    const pilarId =
      typeof item.pilar === 'string' && item.pilar.trim() !== ''
        ? item.pilar.trim()
        : detectarPilarDeReporte(reporte);
    const def = PILARES_AUDITORIA[pilarId];
    const peso =
      typeof item.peso === 'number' && Number.isFinite(item.peso) && item.peso >= 0
        ? item.peso
        : typeof pesosPersonalizados[pilarId] === 'number'
          ? pesosPersonalizados[pilarId]
          : def?.pesoPorDefecto ?? 1.0;

    const puntaje = extraerPuntajeReporte(reporte, pilarId);
    const canonicos = (Array.isArray(reporte.hallazgos) ? reporte.hallazgos : []).map(
      (h) => normalizarHallazgoSarif(h, { pilar: pilarId }).canonico
    );
    hallazgosTotales.push(...canonicos);
    const resumenPilar = resumirConteosHallazgos(canonicos).resumenHallazgos;

    resultadosPorPilar[pilarId] = {
      pilar: pilarId,
      nombre: def?.nombre ?? pilarId,
      estado: 'evaluado',
      peso,
      archivosAuditados: detectarArchivosAuditados(reporte, pilarId) ?? 1,
      puntaje,
      resumenHallazgos: resumenPilar,
      reporte,
    };
  }

  const pilaresEvaluados = Object.values(resultadosPorPilar).filter((r) => r.estado === 'evaluado');
  const pilaresOmitidos = Object.values(resultadosPorPilar).filter((r) => r.estado === 'omitido');

  let sumaPonderada = 0;
  let sumaPesos = 0;
  for (const r of pilaresEvaluados) {
    if (typeof r.puntaje === 'number' && r.peso > 0) {
      sumaPonderada += r.puntaje * r.peso;
      sumaPesos += r.peso;
    }
  }

  const puntajeGlobal =
    sumaPesos > 0
      ? Number((sumaPonderada / sumaPesos).toFixed(2))
      : pilaresEvaluados.length === 0
        ? 0
        : 100;

  const hallazgosOrdenados = ordenarHallazgosCanonicos(hallazgosTotales);
  const { resumenHallazgos, conteoPorPilar, conteoPorRegla } =
    resumirConteosHallazgos(hallazgosOrdenados);

  return {
    directorio: normalizarRutaPosix(rutaAbs),
    puntajeGlobal,
    clasificacion: clasificarPuntajeGlobal(puntajeGlobal),
    totalPilaresEvaluados: pilaresEvaluados.length,
    totalPilaresOmitidos: pilaresOmitidos.length,
    resumenHallazgos,
    conteoPorPilar,
    conteoPorRegla,
    resultadosPorPilar,
    hallazgos: hallazgosOrdenados,
  };
}

function construirReglasDriverSarif(hallazgosNormalizados) {
  const mapaReglas = new Map();

  for (const { canonico, sarifResult } of hallazgosNormalizados) {
    const ruleId = sarifResult.ruleId;
    if (mapaReglas.has(ruleId)) continue;

    const meta = buscarMetaRegla(canonico.regla, canonico.pilar);
    const sevInfo = SEVERIDAD_A_SARIF[canonico.severidad];

    mapaReglas.set(ruleId, {
      id: ruleId,
      name: canonico.nombreRegla,
      shortDescription: {
        text: meta?.descripcion ?? canonico.detalle,
      },
      fullDescription: {
        text: meta?.descripcion ?? canonico.detalle,
      },
      ...(meta?.sugerencia || canonico.sugerencia
        ? {
            help: {
              text: meta?.sugerencia ?? canonico.sugerencia,
            },
          }
        : {}),
      defaultConfiguration: {
        level: sevInfo.level,
      },
      properties: {
        pilar: canonico.pilar,
        categoria: canonico.categoria,
        tags: ['qa', canonico.pilar, canonico.categoria],
        'security-severity': sevInfo.securitySeverity,
      },
    });
  }

  return [...mapaReglas.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

/**
 * Genera un documento estándar **SARIF 2.1.0** (`application/sarif+json`) a
 * partir de un reporte de `auditarProyectoIntegral`, un reporte individual de
 * cualquier pilar o una lista de `{ pilar, reporte }` / hallazgos.
 *
 * @param {object | Array<object>} entrada
 * @param {object} [opciones]
 * @param {string} [opciones.herramientaNombre]
 * @param {string} [opciones.herramientaVersion]
 * @param {boolean} [opciones.prefijarRegla=false]
 */
export function generarReporteSarif(entrada, opciones = {}) {
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const herramientaNombre =
    typeof opciones.herramientaNombre === 'string' && opciones.herramientaNombre.trim() !== ''
      ? opciones.herramientaNombre.trim()
      : HERRAMIENTA_NOMBRE;
  const herramientaVersion =
    typeof opciones.herramientaVersion === 'string' && opciones.herramientaVersion.trim() !== ''
      ? opciones.herramientaVersion.trim()
      : HERRAMIENTA_VERSION;
  const prefijarRegla = Boolean(opciones.prefijarRegla ?? false);

  const hallazgosNormalizados = [];
  const propiedadesRun = {};

  const recolectarDeReporte = (rep, pilarForzado = null) => {
    if (!esObjetoPlano(rep) || !Array.isArray(rep.hallazgos)) {
      throw new TypeError('Cada reporte para generarReporteSarif debe incluir un arreglo hallazgos.');
    }
    const pilar = pilarForzado ?? detectarPilarDeReporte(rep);
    for (const h of rep.hallazgos) {
      hallazgosNormalizados.push(normalizarHallazgoSarif(h, { pilar, prefijarRegla }));
    }
  };

  if (Array.isArray(entrada)) {
    for (const elem of entrada) {
      if (esObjetoPlano(elem) && esObjetoPlano(elem.reporte)) {
        recolectarDeReporte(elem.reporte, elem.pilar ?? null);
      } else if (esObjetoPlano(elem) && Array.isArray(elem.hallazgos)) {
        recolectarDeReporte(elem);
      } else if (esObjetoPlano(elem) && typeof elem.regla === 'string') {
        hallazgosNormalizados.push(normalizarHallazgoSarif(elem, { prefijarRegla }));
      } else {
        throw new TypeError(
          'Elemento inválido en arreglo de entrada para generarReporteSarif.'
        );
      }
    }
  } else if (esObjetoPlano(entrada)) {
    if (esObjetoPlano(entrada.reporte) && typeof entrada.aprobada === 'boolean') {
      return generarReporteSarif(entrada.reporte, opciones);
    }
    if (
      esObjetoPlano(entrada.resultadosPorPilar) &&
      typeof entrada.puntajeGlobal === 'number' &&
      Array.isArray(entrada.hallazgos)
    ) {
      for (const h of entrada.hallazgos) {
        hallazgosNormalizados.push(
          normalizarHallazgoSarif(h, { pilar: h.pilar ?? 'general', prefijarRegla })
        );
      }
      propiedadesRun.puntajeGlobal = entrada.puntajeGlobal;
      propiedadesRun.clasificacion = entrada.clasificacion;
      propiedadesRun.resumenHallazgos = entrada.resumenHallazgos;
    } else if (Array.isArray(entrada.hallazgos)) {
      recolectarDeReporte(entrada, opciones.pilar ?? null);
    } else {
      throw new TypeError(
        'Entrada no reconocida para generarReporteSarif: se esperaba reporte integral, reporte de pilar o arreglo.'
      );
    }
  } else {
    throw new TypeError('Se requiere un objeto de reporte o arreglo para generarReporteSarif.');
  }

  const rules = construirReglasDriverSarif(hallazgosNormalizados);

  return {
    $schema: SARIF_SCHEMA_URL,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: herramientaNombre,
            version: herramientaVersion,
            informationUri: HERRAMIENTA_URI,
            rules,
          },
        },
        results: hallazgosNormalizados.map((item) => item.sarifResult),
        ...(Object.keys(propiedadesRun).length > 0 ? { properties: propiedadesRun } : {}),
      },
    ],
  };
}

/**
 * Evalúa la compuerta bloqueante CI multi-pilar sobre un directorio de proyecto
 * o un reporte previamente calculado por `auditarProyectoIntegral`.
 *
 * @param {string | object} entrada
 * @param {object} [opciones]
 */
export function evaluarCompuertaIntegral(entrada, opciones = {}) {
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const minPuntajeGlobal = opciones.minPuntajeGlobal ?? opciones.puntajeMinimo ?? opciones.minPuntaje ?? 80;
  const maxCriticas = opciones.maxCriticas ?? opciones.maxCriticos ?? 0;
  const maxAltas = opciones.maxAltas ?? opciones.maxAltos ?? 0;
  const maxMedias = opciones.maxMedias ?? opciones.maxMedios ?? Infinity;
  const maxBajas = opciones.maxBajas ?? opciones.maxBajos ?? Infinity;
  const maxTotal = opciones.maxTotal ?? Infinity;
  const exigirAlMenosUnPilar = opciones.exigirAlMenosUnPilar ?? true;
  const pilaresObligatorios = normalizarListaStrings(
    opciones.pilaresObligatorios,
    'pilaresObligatorios'
  );
  const puntajeMinimoPorPilar = esObjetoPlano(opciones.puntajeMinimoPorPilar)
    ? opciones.puntajeMinimoPorPilar
    : {};

  if (
    typeof minPuntajeGlobal !== 'number' ||
    !Number.isFinite(minPuntajeGlobal) ||
    minPuntajeGlobal < 0 ||
    minPuntajeGlobal > 100
  ) {
    throw new RangeError(
      `minPuntajeGlobal debe estar entre 0 y 100 (recibido: ${minPuntajeGlobal}).`
    );
  }

  for (const [nombre, valor] of [
    ['maxCriticas', maxCriticas],
    ['maxAltas', maxAltas],
    ['maxMedias', maxMedias],
    ['maxBajas', maxBajas],
    ['maxTotal', maxTotal],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  for (const [pilarId, umbral] of Object.entries(puntajeMinimoPorPilar)) {
    if (typeof umbral !== 'number' || !Number.isFinite(umbral) || umbral < 0 || umbral > 100) {
      throw new RangeError(
        `puntajeMinimoPorPilar["${pilarId}"] debe estar entre 0 y 100 (recibido: ${umbral}).`
      );
    }
  }

  let reporte;
  if (typeof entrada === 'string') {
    reporte = auditarProyectoIntegral(entrada, opciones);
  } else if (esObjetoPlano(entrada)) {
    const esReporteIntegral =
      typeof entrada.puntajeGlobal === 'number' &&
      esObjetoPlano(entrada.resultadosPorPilar) &&
      Array.isArray(entrada.hallazgos);

    if (esReporteIntegral) {
      reporte = entrada;
    } else if (typeof entrada.directorio === 'string') {
      reporte = auditarProyectoIntegral(entrada.directorio, opciones);
    } else {
      throw new TypeError(
        'Objeto de entrada no reconocido para evaluarCompuertaIntegral.'
      );
    }
  } else {
    throw new TypeError(
      'Se requiere ruta de directorio o reporte de auditarProyectoIntegral para evaluarCompuertaIntegral.'
    );
  }

  const violaciones = [];

  if (exigirAlMenosUnPilar && reporte.totalPilaresEvaluados === 0) {
    violaciones.push('No se evaluó ningún pilar aplicable en el directorio indicado.');
  }

  if (reporte.totalPilaresEvaluados > 0 && reporte.puntajeGlobal < minPuntajeGlobal) {
    violaciones.push(
      `Puntaje global QA (${reporte.puntajeGlobal}/100) inferior al mínimo requerido (${minPuntajeGlobal}/100).`
    );
  }
  if (reporte.resumenHallazgos.criticas > maxCriticas) {
    violaciones.push(
      `Hallazgos críticos (${reporte.resumenHallazgos.criticas}) superan el máximo permitido (${maxCriticas}).`
    );
  }
  if (reporte.resumenHallazgos.altas > maxAltas) {
    violaciones.push(
      `Hallazgos altos (${reporte.resumenHallazgos.altas}) superan el máximo permitido (${maxAltas}).`
    );
  }
  if (reporte.resumenHallazgos.medias > maxMedias) {
    violaciones.push(
      `Hallazgos medios (${reporte.resumenHallazgos.medias}) superan el máximo permitido (${maxMedias}).`
    );
  }
  if (reporte.resumenHallazgos.bajas > maxBajas) {
    violaciones.push(
      `Hallazgos bajos (${reporte.resumenHallazgos.bajas}) superan el máximo permitido (${maxBajas}).`
    );
  }
  if (reporte.resumenHallazgos.total > maxTotal) {
    violaciones.push(
      `Total de hallazgos (${reporte.resumenHallazgos.total}) supera el máximo permitido (${maxTotal}).`
    );
  }

  for (const pilarId of pilaresObligatorios) {
    const res = reporte.resultadosPorPilar[pilarId];
    if (!res || res.estado !== 'evaluado') {
      violaciones.push(`Pilar obligatorio "${pilarId}" no fue evaluado o no tuvo archivos aplicables.`);
    }
  }

  for (const [pilarId, umbral] of Object.entries(puntajeMinimoPorPilar)) {
    const res = reporte.resultadosPorPilar[pilarId];
    if (!res || res.estado !== 'evaluado') continue;
    if (typeof res.puntaje === 'number' && res.puntaje < umbral) {
      violaciones.push(
        `Pilar "${pilarId}" obtuvo ${res.puntaje}/100 (< mínimo requerido ${umbral}/100).`
      );
    }
  }

  return {
    aprobada: violaciones.length === 0,
    puntajeGlobal: reporte.puntajeGlobal,
    clasificacion: reporte.clasificacion,
    resumenHallazgos: reporte.resumenHallazgos,
    violaciones,
    umbrales: {
      minPuntajeGlobal,
      maxCriticas,
      maxAltas,
      maxMedias,
      maxBajas,
      maxTotal,
      pilaresObligatorios,
      puntajeMinimoPorPilar,
    },
    reporte,
  };
}

/**
 * Formatea un reporte integral o compuerta en Markdown ejecutivo para PRs.
 *
 * @param {object} entrada
 */
export function formatearReporteIntegralMarkdown(entrada) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError('entrada debe ser un reporte o evaluación integral válida.');
  }

  const esCompuerta = typeof entrada.aprobada === 'boolean' && esObjetoPlano(entrada.reporte);
  const reporte = esCompuerta ? entrada.reporte : entrada;

  if (!esObjetoPlano(reporte.resultadosPorPilar) || !esObjetoPlano(reporte.resumenHallazgos)) {
    throw new TypeError('La entrada no contiene la estructura de un reporte integral.');
  }

  const lineas = [
    esCompuerta
      ? `## Compuerta Integral QA: ${entrada.aprobada ? 'APROBADA' : 'RECHAZADA'}`
      : '## Reporte Integral Multi-Pilar QA',
    '',
    `- **Directorio:** \`${reporte.directorio}\``,
    `- **Puntaje Global Ponderado:** **${reporte.puntajeGlobal}/100** (${reporte.clasificacion})`,
    `- **Pilares evaluados:** ${reporte.totalPilaresEvaluados} (omitidos: ${reporte.totalPilaresOmitidos})`,
    `- **Hallazgos:** ${reporte.resumenHallazgos.total} total (Críticas: ${reporte.resumenHallazgos.criticas}, Altas: ${reporte.resumenHallazgos.altas}, Medias: ${reporte.resumenHallazgos.medias}, Bajas: ${reporte.resumenHallazgos.bajas})`,
    '',
    '### Desglose por Pilar',
    '',
    '| Pilar | Estado | Archivos | Puntaje | Crít. | Altas | Medias | Bajas |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
  ];

  for (const res of Object.values(reporte.resultadosPorPilar)) {
    const puntajeStr = typeof res.puntaje === 'number' ? `${res.puntaje}/100` : 'N/A';
    lineas.push(
      `| \`${res.pilar}\` | ${res.estado} | ${res.archivosAuditados} | ${puntajeStr} | ${res.resumenHallazgos.criticas} | ${res.resumenHallazgos.altas} | ${res.resumenHallazgos.medias} | ${res.resumenHallazgos.bajas} |`
    );
  }

  if (esCompuerta && entrada.violaciones.length > 0) {
    lineas.push('', '### Violaciones de Compuerta', '');
    for (const v of entrada.violaciones) {
      lineas.push(`- ${v}`);
    }
  }

  if (Array.isArray(reporte.hallazgos) && reporte.hallazgos.length > 0) {
    lineas.push('', '### Hallazgos Prioritarios', '');
    for (const h of reporte.hallazgos.slice(0, 15)) {
      lineas.push(
        `- **[${h.severidad.toUpperCase()}]** \`${h.pilar}/${h.regla}\` en \`${h.ubicacion}\` — ${h.detalle}`
      );
    }
    if (reporte.hallazgos.length > 15) {
      lineas.push(`- ... y ${reporte.hallazgos.length - 15} hallazgos adicionales.`);
    }
  }

  return lineas.join('\n');
}

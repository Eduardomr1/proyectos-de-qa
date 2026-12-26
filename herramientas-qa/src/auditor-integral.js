import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  PILARES_AUDITORIA,
  PILARES_DIRECTORIO_DEFECTO,
  obtenerPilar,
  detectarPilarDeReporte,
  extraerPuntajeReporte,
  detectarArchivosAuditados,
  ejecutarPilarDirectorio,
} from './registro-pilares.js';
import {
  ORDEN_SEVERIDAD,
  normalizarRutaPosix,
  normalizarHallazgoSarif,
  generarReporteSarif,
} from './sarif.js';

export {
  PILARES_AUDITORIA,
  PILARES_DIRECTORIO_DEFECTO,
  normalizarHallazgoSarif,
  generarReporteSarif,
};

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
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
 * Ejecuta una Auditoría Integral multi-pilar sobre un directorio de proyecto y
 * consolida un puntaje global ponderado, desglose por Pilar QA y Hallazgos
 * unificados listos para Compuerta CI o exportación a Reporte SARIF 2.1.0.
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
    const def = obtenerPilar(pilarId);
    if (!def || !def.soportaDirectorio) {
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
    const def = obtenerPilar(pilarId);
    const peso =
      typeof pesosPersonalizados[pilarId] === 'number' &&
      Number.isFinite(pesosPersonalizados[pilarId]) &&
      pesosPersonalizados[pilarId] >= 0
        ? pesosPersonalizados[pilarId]
        : def.pesoPorDefecto;

    const optsPilar = esObjetoPlano(opcionesPorPilar[pilarId]) ? opcionesPorPilar[pilarId] : {};
    const ejecucion = ejecutarPilarDirectorio(pilarId, rutaAbs, {
      reglasDesactivadas,
      directoriosIgnorados,
      incluirPilaresVacios,
      optsPilar,
    });

    if (ejecucion.estado === 'omitido') {
      resultadosPorPilar[pilarId] = {
        pilar: pilarId,
        nombre: def.nombre,
        estado: 'omitido',
        motivoOmision: ejecucion.motivoOmision,
        peso,
        archivosAuditados: 0,
        puntaje: null,
        resumenHallazgos: { total: 0, criticas: 0, altas: 0, medias: 0, bajas: 0 },
      };
      continue;
    }

    const canonicos = (Array.isArray(ejecucion.reporte.hallazgos) ? ejecucion.reporte.hallazgos : []).map(
      (h) => normalizarHallazgoSarif(h, { pilar: pilarId }).canonico
    );
    hallazgosTotales.push(...canonicos);
    const resumenPilar = resumirConteosHallazgos(canonicos).resumenHallazgos;

    resultadosPorPilar[pilarId] = {
      pilar: pilarId,
      nombre: def.nombre,
      estado: 'evaluado',
      peso,
      archivosAuditados: ejecucion.archivosAuditados,
      puntaje: ejecucion.puntaje,
      resumenHallazgos: resumenPilar,
      reporte: ejecucion.reporte,
    };
  }

  for (const item of reportesExternos) {
    if (!esObjetoPlano(item)) continue;
    const reporte = esObjetoPlano(item.reporte) ? item.reporte : item;
    const pilarId =
      typeof item.pilar === 'string' && item.pilar.trim() !== ''
        ? item.pilar.trim()
        : detectarPilarDeReporte(reporte);
    const def = obtenerPilar(pilarId);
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

/**
 * Evalúa la Compuerta CI bloqueante multi-pilar sobre un directorio de proyecto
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

import { createHash } from 'node:crypto';
import { buscarMetaRegla, detectarPilarDeReporte } from './registro-pilares.js';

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

export const ORDEN_SEVERIDAD = Object.freeze({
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

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

export function normalizarRutaPosix(ruta) {
  return String(ruta).replace(/\\/g, '/');
}

export function normalizarSeveridad(valor) {
  if (typeof valor !== 'string') return 'media';
  const clave = valor.trim().toLowerCase();
  return MAPA_SEVERIDAD_CANONICA[clave] ?? 'media';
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

/**
 * Normaliza un Hallazgo heterogéneo de cualquier Pilar QA al formato canónico
 * interno y construye su representación SARIF 2.1.0 (`result`).
 */
export function normalizarHallazgoSarif(hallazgo, contexto = {}) {
  if (!esObjetoPlano(hallazgo)) {
    throw new TypeError('hallazgo debe ser un objeto plano.');
  }
  if (!esObjetoPlano(contexto)) {
    throw new TypeError('contexto debe ser un objeto plano.');
  }

  const pilar =
    typeof hallazgo.pilar === 'string' && hallazgo.pilar.trim() !== ''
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
 * Genera un Reporte SARIF 2.1.0 (`application/sarif+json`) a partir de un
 * reporte de Auditoría Integral, un reporte individual de cualquier Pilar QA
 * o una lista de `{ pilar, reporte }` / Hallazgos.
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

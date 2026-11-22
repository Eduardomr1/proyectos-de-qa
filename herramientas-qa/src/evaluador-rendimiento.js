/**
 * Evaluador de Carga, Latencia P95/P99, Apdex Score y Regresión de Rendimiento
 *
 * Módulo puro sin dependencias externas para ingerir muestras de rendimiento
 * (arreglos de muestras, objetos columnares o reportes JSON/NDJSON/CSV estilo k6),
 * calcular percentiles reutilizando `calcularPercentil`, throughput (RPS),
 * dispersión estadística, puntaje Apdex [T, 4T], compuertas de presupuesto SLA
 * y detección de regresiones contra línea base.
 */

import { calcularPercentil } from './analizador-estabilidad.js';

const CLAVES_LATENCIA = [
  'latenciams',
  'latenciasms',
  'latencia_ms',
  'latencyms',
  'latency_ms',
  'durationms',
  'duration_ms',
  'duration',
  'http_req_duration',
  'latencia',
  'tiempoms',
  'tiempo_ms',
];

const CLAVES_STATUS = [
  'statushttp',
  'status_http',
  'statuscode',
  'status_code',
  'status',
  'codigo',
];

const CLAVES_TIMESTAMP = ['timestampms', 'timestamp_ms', 'timestamp', 'ts', 'time', 'fecha'];

const CLAVES_ENDPOINT = ['endpoint', 'ruta', 'url', 'path', 'name'];

const CLAVES_EXITO = ['exitosa', 'ok', 'success', 'expected_response'];

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function redondear2(numero) {
  return Math.round(numero * 100) / 100;
}

function redondear4(numero) {
  return Math.round(numero * 10000) / 10000;
}

function parsearLatenciaNumero(valor, contexto) {
  const numero = typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : valor;
  if (typeof numero !== 'number' || !Number.isFinite(numero) || numero < 0) {
    throw new RangeError(
      `Latencia inválida en ${contexto}: se esperaba un número finito >= 0 (recibido: ${JSON.stringify(valor)}).`
    );
  }
  return redondear2(numero);
}

function parsearStatusHttp(valor, porDefecto = 200) {
  if (valor === undefined || valor === null || valor === '') {
    return porDefecto;
  }
  let numero = valor;
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    numero = /^\d+$/.test(limpio) ? Number(limpio) : Number.NaN;
  }
  if (typeof numero !== 'number' || !Number.isInteger(numero) || numero < 0 || numero > 599) {
    throw new RangeError(`Código de estado HTTP inválido: ${JSON.stringify(valor)}.`);
  }
  return numero;
}

function parsearTimestamp(valor, convertirSegundosK6 = false) {
  if (valor === undefined || valor === null || valor === '') {
    return null;
  }
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor) || valor < 0) {
      throw new RangeError(`Timestamp numérico inválido: ${valor}.`);
    }
    if (convertirSegundosK6 && valor >= 1e9 && valor < 1e11) {
      return Math.round(valor * 1000);
    }
    return Math.round(valor);
  }
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    if (!limpio) return null;
    if (/^\d+(?:\.\d+)?$/.test(limpio)) {
      const numero = Number(limpio);
      if (convertirSegundosK6 && numero >= 1e9 && numero < 1e11) {
        return Math.round(numero * 1000);
      }
      return Math.round(numero);
    }
    const ms = Date.parse(limpio);
    if (Number.isFinite(ms) && ms >= 0) {
      return ms;
    }
  }
  throw new RangeError(`Timestamp de muestra inválido: ${JSON.stringify(valor)}.`);
}

function parsearBooleanoOpcional(valor) {
  if (valor === undefined || valor === null || valor === '') return undefined;
  if (typeof valor === 'boolean') return valor;
  if (typeof valor === 'number') return valor !== 0;
  if (typeof valor === 'string') {
    const normalizado = valor.trim().toLowerCase();
    if (normalizado === 'true' || normalizado === '1' || normalizado === 'si') return true;
    if (normalizado === 'false' || normalizado === '0' || normalizado === 'no') return false;
  }
  return undefined;
}

function determinarExito(statusHttp, banderaExito, banderaError) {
  if (banderaError === true || (typeof banderaError === 'string' && banderaError.trim() !== '')) {
    return false;
  }
  if (banderaExito === false) {
    return false;
  }
  if (statusHttp === 0 || statusHttp >= 400) {
    return false;
  }
  return true;
}

function buscarCampo(objeto, claves) {
  const entradas = Object.entries(objeto);
  for (const clave of claves) {
    if (Object.hasOwn(objeto, clave) && objeto[clave] !== undefined) {
      return objeto[clave];
    }
    const encontrada = entradas.find(([k, v]) => k.toLowerCase() === clave && v !== undefined);
    if (encontrada) {
      return encontrada[1];
    }
  }
  return undefined;
}

function construirMuestraNormalizada({
  latenciaCruda,
  contexto,
  statusCrudo,
  timestampCrudo,
  convertirSegundosK6 = false,
  banderaExito,
  banderaError,
  endpointCrudo,
}) {
  const latenciaMs = parsearLatenciaNumero(latenciaCruda, contexto);
  const hayStatusExplicito = statusCrudo !== undefined && statusCrudo !== null && statusCrudo !== '';
  const statusInicial = parsearStatusHttp(statusCrudo, 200);
  const exitosa = determinarExito(statusInicial, banderaExito, banderaError);
  const statusHttp = !hayStatusExplicito && !exitosa ? 0 : statusInicial;
  const timestampMs = parsearTimestamp(timestampCrudo, convertirSegundosK6);

  return {
    latenciaMs,
    statusHttp,
    timestampMs,
    exitosa,
    endpoint: endpointCrudo ? String(endpointCrudo) : null,
  };
}

function normalizarPuntoK6(punto, indice) {
  const data = punto.data ?? {};
  const tags = esObjetoPlano(data.tags) ? data.tags : {};

  return construirMuestraNormalizada({
    latenciaCruda: data.value,
    contexto: `punto k6 #${indice + 1}`,
    statusCrudo: tags.status,
    timestampCrudo: data.time,
    convertirSegundosK6: true,
    banderaExito: parsearBooleanoOpcional(tags.expected_response),
    banderaError: tags.error,
    endpointCrudo: tags.url || tags.name || tags.endpoint,
  });
}

function normalizarMuestraObjeto(muestra, indice) {
  if (muestra.type === 'Point' && typeof muestra.metric === 'string' && esObjetoPlano(muestra.data)) {
    return normalizarPuntoK6(muestra, indice);
  }

  const crudoLatencia = buscarCampo(muestra, CLAVES_LATENCIA);
  if (crudoLatencia === undefined) {
    throw new TypeError(
      `La muestra en el índice ${indice} debe incluir un campo numérico de latencia (ej. latenciaMs o duration).`
    );
  }

  return construirMuestraNormalizada({
    latenciaCruda: crudoLatencia,
    contexto: `índice ${indice}`,
    statusCrudo: buscarCampo(muestra, CLAVES_STATUS),
    timestampCrudo: buscarCampo(muestra, CLAVES_TIMESTAMP),
    convertirSegundosK6: false,
    banderaExito: parsearBooleanoOpcional(buscarCampo(muestra, CLAVES_EXITO)),
    banderaError: muestra.error ?? muestra.fallo ?? muestra.failed,
    endpointCrudo: buscarCampo(muestra, CLAVES_ENDPOINT),
  });
}

function normalizarArregloMuestras(arreglo) {
  const muestras = [];
  for (let i = 0; i < arreglo.length; i += 1) {
    const item = arreglo[i];
    if (typeof item === 'number') {
      muestras.push({
        latenciaMs: parsearLatenciaNumero(item, `índice ${i}`),
        statusHttp: 200,
        timestampMs: null,
        exitosa: true,
        endpoint: null,
      });
      continue;
    }

    if (!esObjetoPlano(item)) {
      throw new TypeError(`La muestra en el índice ${i} debe ser un objeto o un número.`);
    }

    if (typeof item.type === 'string' && typeof item.metric === 'string') {
      if (item.type === 'Point' && item.metric === 'http_req_duration') {
        muestras.push(normalizarPuntoK6(item, i));
      }
      continue;
    }

    muestras.push(normalizarMuestraObjeto(item, i));
  }
  return muestras;
}

function validarLongitudColumnar(campo, nombre, total) {
  if (Array.isArray(campo) && campo.length !== total) {
    throw new RangeError(
      `Longitud inconsistente en "${nombre}" (${campo.length}) respecto a "latenciasMs" (${total}).`
    );
  }
}

function normalizarObjetoColumnar(objeto) {
  const { latenciasMs, statusHttp, timestampMs, endpoints, errores } = objeto;
  if (!Array.isArray(latenciasMs)) {
    throw new TypeError('El campo "latenciasMs" debe ser un arreglo numérico.');
  }

  const total = latenciasMs.length;
  validarLongitudColumnar(statusHttp, 'statusHttp', total);
  validarLongitudColumnar(timestampMs, 'timestampMs', total);
  validarLongitudColumnar(endpoints, 'endpoints', total);
  validarLongitudColumnar(errores, 'errores', total);

  const muestras = [];
  for (let i = 0; i < total; i += 1) {
    muestras.push(
      construirMuestraNormalizada({
        latenciaCruda: latenciasMs[i],
        contexto: `latenciasMs[${i}]`,
        statusCrudo: Array.isArray(statusHttp) ? statusHttp[i] : statusHttp,
        timestampCrudo: Array.isArray(timestampMs) ? timestampMs[i] : undefined,
        banderaError: Array.isArray(errores) ? errores[i] : undefined,
        endpointCrudo: Array.isArray(endpoints) ? endpoints[i] : undefined,
      })
    );
  }
  return muestras;
}

function parsearLineaCsv(linea) {
  const campos = [];
  let actual = '';
  let enComillas = false;

  for (let i = 0; i < linea.length; i += 1) {
    const ch = linea[i];
    if (enComillas) {
      if (ch === '"') {
        if (linea[i + 1] === '"') {
          actual += '"';
          i += 1;
        } else {
          enComillas = false;
        }
      } else {
        actual += ch;
      }
      continue;
    }

    if (ch === '"') {
      enComillas = true;
    } else if (ch === ',') {
      campos.push(actual.trim());
      actual = '';
    } else {
      actual += ch;
    }
  }
  campos.push(actual.trim());
  return campos;
}

function encontrarIndiceColumna(encabezadosNormalizados, candidatas) {
  for (const candidata of candidatas) {
    const idx = encabezadosNormalizados.indexOf(candidata);
    if (idx !== -1) return idx;
  }
  return -1;
}

function parsearCsvRendimiento(textoCsv) {
  const lineas = textoCsv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lineas.length === 0) return [];

  const encabezados = parsearLineaCsv(lineas[0]);
  const encabezadosNorm = encabezados.map((h) => h.toLowerCase());

  const idxMetricName = encabezadosNorm.indexOf('metric_name');
  const idxMetricValue = encabezadosNorm.indexOf('metric_value');
  const esFormatoK6 = idxMetricName !== -1 && idxMetricValue !== -1;

  const idxLatencia = esFormatoK6
    ? idxMetricValue
    : encontrarIndiceColumna(encabezadosNorm, CLAVES_LATENCIA);

  if (idxLatencia === -1) {
    throw new Error(
      'El CSV de rendimiento no contiene columna de latencia reconocida (latenciaMs, latencia_ms, duration o metric_value).'
    );
  }

  const idxStatus = encontrarIndiceColumna(encabezadosNorm, CLAVES_STATUS);
  const idxTimestamp = encontrarIndiceColumna(encabezadosNorm, CLAVES_TIMESTAMP);
  const idxEndpoint = encontrarIndiceColumna(encabezadosNorm, CLAVES_ENDPOINT);
  const idxExpected = encontrarIndiceColumna(encabezadosNorm, CLAVES_EXITO);
  const idxError = encontrarIndiceColumna(encabezadosNorm, ['error', 'failed']);

  const muestras = [];
  for (let i = 1; i < lineas.length; i += 1) {
    const celdas = parsearLineaCsv(lineas[i]);
    if (esFormatoK6 && celdas[idxMetricName] !== 'http_req_duration') {
      continue;
    }

    muestras.push(
      construirMuestraNormalizada({
        latenciaCruda: celdas[idxLatencia],
        contexto: `fila CSV #${i + 1}`,
        statusCrudo: idxStatus !== -1 ? celdas[idxStatus] : undefined,
        timestampCrudo: idxTimestamp !== -1 ? celdas[idxTimestamp] : undefined,
        convertirSegundosK6: esFormatoK6,
        banderaExito: parsearBooleanoOpcional(
          idxExpected !== -1 ? celdas[idxExpected] : undefined
        ),
        banderaError: idxError !== -1 ? celdas[idxError] : undefined,
        endpointCrudo: idxEndpoint !== -1 ? celdas[idxEndpoint] : undefined,
      })
    );
  }

  return muestras;
}

function parsearCadenaRendimiento(texto) {
  const limpio = texto.replace(/^\uFEFF/, '').trim();
  if (!limpio) return [];

  if (limpio.startsWith('{') || limpio.startsWith('[')) {
    let parsed;
    let esJsonUnico = false;
    try {
      parsed = JSON.parse(limpio);
      esJsonUnico = true;
    } catch {
      esJsonUnico = false;
    }

    if (esJsonUnico) {
      return parsearMuestrasRendimiento(parsed);
    }

    const lineas = limpio
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lineas.every((l) => l.startsWith('{'))) {
      const objetos = lineas.map((linea, idx) => {
        try {
          return JSON.parse(linea);
        } catch (err) {
          throw new SyntaxError(
            `Línea NDJSON inválida en posición ${idx + 1}: ${err.message}`
          );
        }
      });
      return normalizarArregloMuestras(objetos);
    }
    throw new SyntaxError('El contenido JSON de muestras de rendimiento no es válido.');
  }

  return parsearCsvRendimiento(limpio);
}

/**
 * Parsea y normaliza muestras de rendimiento desde arreglos de objetos/números,
 * objetos columnares `{ latenciasMs, statusHttp, timestampMs }`, JSON/NDJSON de k6 o CSV.
 *
 * @param {string | Array<number | Record<string, unknown>> | Record<string, unknown>} entrada
 * @returns {Array<{ latenciaMs: number, statusHttp: number, timestampMs: number | null, exitosa: boolean, endpoint: string | null }>}
 */
export function parsearMuestrasRendimiento(entrada) {
  if (typeof entrada === 'string') {
    return parsearCadenaRendimiento(entrada);
  }
  if (Array.isArray(entrada)) {
    return normalizarArregloMuestras(entrada);
  }
  if (esObjetoPlano(entrada)) {
    if (Object.hasOwn(entrada, 'latenciasMs')) {
      return normalizarObjetoColumnar(entrada);
    }
    const contenedor = entrada.muestras ?? entrada.samples ?? entrada.registros ?? entrada.data;
    if (Array.isArray(contenedor)) {
      return normalizarArregloMuestras(contenedor);
    }
  }

  throw new TypeError(
    'Las muestras de rendimiento deben ser un arreglo, un objeto con latenciasMs/muestras o texto JSON/CSV válido.'
  );
}

function validarNumeroPositivo(valor, nombre) {
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor <= 0) {
    throw new RangeError(`${nombre} debe ser un número finito mayor a 0 (recibido: ${valor}).`);
  }
}

function clasificarApdex(puntaje, totalMuestras) {
  if (totalMuestras === 0) return 'sin-datos';
  if (puntaje >= 0.94) return 'excelente';
  if (puntaje >= 0.85) return 'bueno';
  if (puntaje >= 0.7) return 'aceptable';
  if (puntaje >= 0.5) return 'pobre';
  return 'inaceptable';
}

function evaluarExitoMuestra(muestra, incluir4xxComoError) {
  if (!incluir4xxComoError && muestra.statusHttp >= 400 && muestra.statusHttp < 500) {
    return true;
  }
  return muestra.exitosa;
}

function extraerDuracionMetadatos(entrada) {
  if (esObjetoPlano(entrada) && entrada.duracionTotalMs !== undefined) {
    validarNumeroPositivo(entrada.duracionTotalMs, 'duracionTotalMs');
    return entrada.duracionTotalMs;
  }
  if (typeof entrada === 'string') {
    const limpio = entrada.replace(/^\uFEFF/, '').trim();
    if (limpio.startsWith('{')) {
      try {
        const parsed = JSON.parse(limpio);
        if (esObjetoPlano(parsed) && parsed.duracionTotalMs !== undefined) {
          validarNumeroPositivo(parsed.duracionTotalMs, 'duracionTotalMs');
          return parsed.duracionTotalMs;
        }
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function calcularVentanaDuracion(muestras, sumaLatencias, duracionTotalMs) {
  if (duracionTotalMs !== undefined) {
    validarNumeroPositivo(duracionTotalMs, 'duracionTotalMs');
    return { duracionVentanaMs: redondear2(duracionTotalMs), fuenteDuracion: 'explicita' };
  }

  let minTs = Infinity;
  let maxTs = -Infinity;
  let conteoTs = 0;

  for (const m of muestras) {
    if (typeof m.timestampMs === 'number' && Number.isFinite(m.timestampMs)) {
      if (m.timestampMs < minTs) minTs = m.timestampMs;
      if (m.timestampMs > maxTs) maxTs = m.timestampMs;
      conteoTs += 1;
    }
  }

  if (conteoTs >= 2 && maxTs > minTs) {
    return { duracionVentanaMs: redondear2(maxTs - minTs), fuenteDuracion: 'timestamps' };
  }

  if (sumaLatencias > 0) {
    return { duracionVentanaMs: redondear2(sumaLatencias), fuenteDuracion: 'latencia-acumulada' };
  }

  return { duracionVentanaMs: 0, fuenteDuracion: 'sin-datos' };
}

function calcularApdexDesdeMuestras(muestras, umbralSatisfaccionMs, incluir4xxComoError) {
  validarNumeroPositivo(umbralSatisfaccionMs, 'umbralSatisfaccionMs');
  const umbralToleranciaMs = redondear2(umbralSatisfaccionMs * 4);

  let satisfechas = 0;
  let toleradas = 0;
  let frustradas = 0;

  for (const muestra of muestras) {
    const ok = evaluarExitoMuestra(muestra, incluir4xxComoError);
    if (!ok || muestra.latenciaMs > umbralToleranciaMs) {
      frustradas += 1;
    } else if (muestra.latenciaMs <= umbralSatisfaccionMs) {
      satisfechas += 1;
    } else {
      toleradas += 1;
    }
  }

  const totalMuestras = muestras.length;
  const puntaje =
    totalMuestras > 0 ? redondear4((satisfechas + 0.5 * toleradas) / totalMuestras) : 0;

  return {
    puntaje,
    clasificacion: clasificarApdex(puntaje, totalMuestras),
    umbralSatisfaccionMs,
    umbralToleranciaMs,
    totalMuestras,
    satisfechas,
    toleradas,
    frustradas,
  };
}

/**
 * Calcula el puntaje Apdex [T, 4T] de un conjunto de muestras de rendimiento.
 * Las peticiones fallidas se clasifican siempre como frustradas independientemente de su latencia.
 *
 * @param {string | Array<number | Record<string, unknown>> | Record<string, unknown>} entrada
 * @param {number} [umbralSatisfaccionMs=500]
 * @param {{ incluir4xxComoError?: boolean }} [opciones]
 */
export function calcularApdex(entrada, umbralSatisfaccionMs = 500, opciones = {}) {
  const { incluir4xxComoError = true } = opciones;
  const muestras = parsearMuestrasRendimiento(entrada);
  return calcularApdexDesdeMuestras(muestras, umbralSatisfaccionMs, incluir4xxComoError);
}

/**
 * Analiza muestras de carga HTTP calculando percentiles P50-P99 (mediante `calcularPercentil`),
 * throughput (RPS), tasa de errores, desviación estándar, coeficiente de variación y Apdex Score.
 *
 * @param {string | Array<number | Record<string, unknown>> | Record<string, unknown>} entrada
 * @param {{ umbralSatisfaccionMs?: number, duracionTotalMs?: number, incluir4xxComoError?: boolean }} [opciones]
 */
export function analizarRendimiento(entrada, opciones = {}) {
  const {
    umbralSatisfaccionMs = 500,
    duracionTotalMs = extraerDuracionMetadatos(entrada),
    incluir4xxComoError = true,
  } = opciones;

  validarNumeroPositivo(umbralSatisfaccionMs, 'umbralSatisfaccionMs');
  const muestras = parsearMuestrasRendimiento(entrada);
  const totalMuestras = muestras.length;

  let exitosas = 0;
  let fallidas = 0;
  let sumaLatencias = 0;
  let minimo = totalMuestras > 0 ? Infinity : 0;
  let maximo = totalMuestras > 0 ? -Infinity : 0;
  const latencias = new Array(totalMuestras);
  const erroresPorCodigo = {};

  for (let i = 0; i < totalMuestras; i += 1) {
    const muestra = muestras[i];
    const lat = muestra.latenciaMs;
    latencias[i] = lat;
    sumaLatencias += lat;
    if (lat < minimo) minimo = lat;
    if (lat > maximo) maximo = lat;

    if (evaluarExitoMuestra(muestra, incluir4xxComoError)) {
      exitosas += 1;
    } else {
      fallidas += 1;
      const claveCodigo = String(muestra.statusHttp);
      erroresPorCodigo[claveCodigo] = (erroresPorCodigo[claveCodigo] ?? 0) + 1;
    }
  }

  const promedioExacto = totalMuestras > 0 ? sumaLatencias / totalMuestras : 0;
  let sumaCuadrados = 0;
  for (let i = 0; i < totalMuestras; i += 1) {
    const diff = latencias[i] - promedioExacto;
    sumaCuadrados += diff * diff;
  }
  const desvExacta = totalMuestras > 0 ? Math.sqrt(sumaCuadrados / totalMuestras) : 0;
  const cvExacto = promedioExacto > 0 ? desvExacta / promedioExacto : 0;

  const { duracionVentanaMs, fuenteDuracion } = calcularVentanaDuracion(
    muestras,
    sumaLatencias,
    duracionTotalMs
  );
  const rps = duracionVentanaMs > 0 ? redondear2(totalMuestras / (duracionVentanaMs / 1000)) : 0;
  const tasaErroresPorc = totalMuestras > 0 ? redondear2((fallidas / totalMuestras) * 100) : 0;

  const apdex = calcularApdexDesdeMuestras(muestras, umbralSatisfaccionMs, incluir4xxComoError);

  return {
    totalMuestras,
    exitosas,
    fallidas,
    tasaErroresPorc,
    erroresPorCodigo,
    rps,
    duracionVentanaMs,
    fuenteDuracion,
    latenciaMs: {
      minimo: redondear2(minimo),
      p50: calcularPercentil(latencias, 50),
      p90: calcularPercentil(latencias, 90),
      p95: calcularPercentil(latencias, 95),
      p99: calcularPercentil(latencias, 99),
      maximo: redondear2(maximo),
      promedio: redondear2(promedioExacto),
      desviacionEstandar: redondear2(desvExacta),
      coeficienteVariacion: redondear4(cvExacto),
      coeficienteVariacionPorc: redondear2(cvExacto * 100),
    },
    apdex,
  };
}

function esReporteMetricas(valor) {
  return (
    esObjetoPlano(valor) &&
    typeof valor.totalMuestras === 'number' &&
    esObjetoPlano(valor.latenciaMs) &&
    typeof valor.latenciaMs.p95 === 'number' &&
    esObjetoPlano(valor.apdex) &&
    typeof valor.apdex.puntaje === 'number'
  );
}

function obtenerMetricasRendimiento(entrada, opcionesAnalisis) {
  if (esReporteMetricas(entrada)) {
    return entrada;
  }
  return analizarRendimiento(entrada, opcionesAnalisis);
}

function validarUmbralNoNegativo(valor, nombre) {
  if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
    throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
  }
}

function validarRangoApdex(valor, nombre) {
  if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0 || valor > 1) {
    throw new RangeError(`${nombre} debe estar entre 0 y 1 (recibido: ${valor}).`);
  }
}

/**
 * Evalúa una compuerta de calidad de rendimiento (SLA / Performance Budget Gate)
 * validando latencias P95/P99, tasa máxima de errores, Apdex mínimo y throughput mínimo (RPS).
 *
 * @param {ReturnType<typeof analizarRendimiento> | string | Array<number | Record<string, unknown>> | Record<string, unknown>} entrada
 * @param {object} [opciones]
 * @param {number} [opciones.maxP95Ms=500]
 * @param {number} [opciones.maxP99Ms=1000]
 * @param {number} [opciones.maxTasaErroresPorc=1]
 * @param {number} [opciones.minApdex=0.85]
 * @param {number} [opciones.minRps=0]
 * @param {number} [opciones.umbralSatisfaccionMs=500]
 * @param {number} [opciones.duracionTotalMs]
 * @param {boolean} [opciones.incluir4xxComoError=true]
 */
export function evaluarPresupuestoRendimiento(entrada, opciones = {}) {
  const {
    maxP95Ms = 500,
    maxP99Ms = 1000,
    maxTasaErroresPorc = 1,
    minApdex = 0.85,
    minRps = 0,
    umbralSatisfaccionMs = 500,
    duracionTotalMs = undefined,
    incluir4xxComoError = true,
  } = opciones;

  validarUmbralNoNegativo(maxP95Ms, 'maxP95Ms');
  validarUmbralNoNegativo(maxP99Ms, 'maxP99Ms');
  validarUmbralNoNegativo(maxTasaErroresPorc, 'maxTasaErroresPorc');
  validarRangoApdex(minApdex, 'minApdex');
  validarUmbralNoNegativo(minRps, 'minRps');

  const metricas = obtenerMetricasRendimiento(entrada, {
    umbralSatisfaccionMs,
    duracionTotalMs,
    incluir4xxComoError,
  });

  const infracciones = [];

  if (metricas.totalMuestras === 0) {
    infracciones.push('No se encontraron muestras de rendimiento válidas para evaluar.');
  } else {
    if (metricas.latenciaMs.p95 > maxP95Ms) {
      infracciones.push(
        `Latencia P95 (${metricas.latenciaMs.p95} ms) supera el presupuesto máximo (${maxP95Ms} ms).`
      );
    }
    if (metricas.latenciaMs.p99 > maxP99Ms) {
      infracciones.push(
        `Latencia P99 (${metricas.latenciaMs.p99} ms) supera el presupuesto máximo (${maxP99Ms} ms).`
      );
    }
    if (metricas.tasaErroresPorc > maxTasaErroresPorc) {
      infracciones.push(
        `Tasa de errores (${metricas.tasaErroresPorc}%) excede el máximo permitido (${maxTasaErroresPorc}%).`
      );
    }
    if (metricas.apdex.puntaje < minApdex) {
      infracciones.push(
        `Puntaje Apdex (${metricas.apdex.puntaje}) es inferior al mínimo requerido (${minApdex}).`
      );
    }
    if (minRps > 0 && metricas.rps < minRps) {
      infracciones.push(
        `Throughput (${metricas.rps} RPS) es inferior al mínimo requerido (${minRps} RPS).`
      );
    }
  }

  return {
    aprobada: infracciones.length === 0,
    infracciones,
    umbrales: {
      maxP95Ms,
      maxP99Ms,
      maxTasaErroresPorc,
      minApdex,
      minRps,
      umbralSatisfaccionMs: metricas.apdex.umbralSatisfaccionMs,
    },
    metricas,
  };
}

function evaluarDeltaLatencia(metrica, valorBase, valorActual, toleranciaPorc) {
  const deltaAbsoluto = redondear2(valorActual - valorBase);
  const deltaPorc =
    valorBase > 0 ? redondear2((deltaAbsoluto / valorBase) * 100) : valorActual > 0 ? null : 0;
  const hayRegresion = valorBase > 0 ? deltaPorc > toleranciaPorc : valorActual > 0;
  const hayMejora = deltaAbsoluto < 0;

  return {
    metrica,
    base: valorBase,
    actual: valorActual,
    deltaAbsoluto,
    deltaPorc,
    tolerancia: toleranciaPorc,
    hayRegresion,
    hayMejora,
  };
}

/**
 * Compara métricas actuales contra una línea base para detectar regresiones
 * de latencia P95/P99 fuera de tolerancia porcentual y caídas en el puntaje Apdex.
 *
 * @param {ReturnType<typeof analizarRendimiento> | string | Array<number | Record<string, unknown>> | Record<string, unknown>} actual
 * @param {ReturnType<typeof analizarRendimiento> | string | Array<number | Record<string, unknown>> | Record<string, unknown>} lineaBase
 * @param {object} [opciones]
 * @param {number} [opciones.toleranciaP95Porc=10]
 * @param {number} [opciones.toleranciaP99Porc=15]
 * @param {number} [opciones.toleranciaApdex=0.05]
 * @param {number} [opciones.umbralSatisfaccionMs=500]
 * @param {number} [opciones.duracionTotalMsActual]
 * @param {number} [opciones.duracionTotalMsBase]
 * @param {boolean} [opciones.incluir4xxComoError=true]
 */
export function compararRendimientoContraLineaBase(actual, lineaBase, opciones = {}) {
  const {
    toleranciaP95Porc = 10,
    toleranciaP99Porc = 15,
    toleranciaApdex = 0.05,
    umbralSatisfaccionMs = 500,
    duracionTotalMsActual = undefined,
    duracionTotalMsBase = undefined,
    incluir4xxComoError = true,
  } = opciones;

  validarUmbralNoNegativo(toleranciaP95Porc, 'toleranciaP95Porc');
  validarUmbralNoNegativo(toleranciaP99Porc, 'toleranciaP99Porc');
  validarRangoApdex(toleranciaApdex, 'toleranciaApdex');

  const metricasActuales = obtenerMetricasRendimiento(actual, {
    umbralSatisfaccionMs,
    duracionTotalMs: duracionTotalMsActual,
    incluir4xxComoError,
  });
  const metricasBase = obtenerMetricasRendimiento(lineaBase, {
    umbralSatisfaccionMs:
      opciones.umbralSatisfaccionMs ?? metricasActuales.apdex.umbralSatisfaccionMs,
    duracionTotalMs: duracionTotalMsBase,
    incluir4xxComoError,
  });

  const evalP95 = evaluarDeltaLatencia(
    'p95',
    metricasBase.latenciaMs.p95,
    metricasActuales.latenciaMs.p95,
    toleranciaP95Porc
  );
  const evalP99 = evaluarDeltaLatencia(
    'p99',
    metricasBase.latenciaMs.p99,
    metricasActuales.latenciaMs.p99,
    toleranciaP99Porc
  );

  const regresiones = [];
  const mejoras = [];

  for (const ev of [evalP95, evalP99]) {
    if (ev.hayRegresion) {
      const sufijoPorc = ev.deltaPorc !== null ? ` (+${ev.deltaPorc}%)` : '';
      regresiones.push({
        metrica: ev.metrica,
        base: ev.base,
        actual: ev.actual,
        deltaAbsoluto: ev.deltaAbsoluto,
        deltaPorc: ev.deltaPorc,
        tolerancia: ev.tolerancia,
        detalle: `Regresión en latencia ${ev.metrica.toUpperCase()}: ${ev.base} ms -> ${ev.actual} ms${sufijoPorc}, supera tolerancia de +${ev.tolerancia}%.`,
      });
    } else if (ev.hayMejora) {
      mejoras.push({
        metrica: ev.metrica,
        base: ev.base,
        actual: ev.actual,
        deltaAbsoluto: ev.deltaAbsoluto,
        deltaPorc: ev.deltaPorc,
      });
    }
  }

  const deltaApdex = redondear4(metricasActuales.apdex.puntaje - metricasBase.apdex.puntaje);
  const caidaValor = redondear4(metricasBase.apdex.puntaje - metricasActuales.apdex.puntaje);
  const caidaApdex = caidaValor > toleranciaApdex;

  if (caidaApdex) {
    const deltaApdexPorc =
      metricasBase.apdex.puntaje > 0
        ? redondear2((deltaApdex / metricasBase.apdex.puntaje) * 100)
        : null;
    regresiones.push({
      metrica: 'apdex',
      base: metricasBase.apdex.puntaje,
      actual: metricasActuales.apdex.puntaje,
      deltaAbsoluto: deltaApdex,
      deltaPorc: deltaApdexPorc,
      tolerancia: toleranciaApdex,
      detalle: `Caída de Apdex: ${metricasBase.apdex.puntaje} -> ${metricasActuales.apdex.puntaje} (-${caidaValor}), supera tolerancia máxima de -${toleranciaApdex}.`,
    });
  } else if (deltaApdex > 0) {
    mejoras.push({
      metrica: 'apdex',
      base: metricasBase.apdex.puntaje,
      actual: metricasActuales.apdex.puntaje,
      deltaAbsoluto: deltaApdex,
      deltaPorc:
        metricasBase.apdex.puntaje > 0
          ? redondear2((deltaApdex / metricasBase.apdex.puntaje) * 100)
          : null,
    });
  }

  return {
    sinRegresion: regresiones.length === 0,
    regresionP95: evalP95.hayRegresion,
    regresionP99: evalP99.hayRegresion,
    caidaApdex,
    regresiones,
    mejoras,
    deltas: {
      p50Ms: redondear2(metricasActuales.latenciaMs.p50 - metricasBase.latenciaMs.p50),
      p95Ms: evalP95.deltaAbsoluto,
      p95Porc: evalP95.deltaPorc,
      p99Ms: evalP99.deltaAbsoluto,
      p99Porc: evalP99.deltaPorc,
      apdex: deltaApdex,
      rps: redondear2(metricasActuales.rps - metricasBase.rps),
      tasaErroresPorc: redondear2(
        metricasActuales.tasaErroresPorc - metricasBase.tasaErroresPorc
      ),
    },
    metricasBase,
    metricasActuales,
  };
}

function formatearSigno(numero, unidad = '') {
  const prefijo = numero > 0 ? '+' : '';
  return `${prefijo}${numero}${unidad}`;
}

/**
 * Formatea un reporte ejecutivo en Markdown a partir de una evaluación de presupuesto
 * (con comparativa de línea base opcional) o de métricas directas de `analizarRendimiento`.
 *
 * @param {ReturnType<typeof evaluarPresupuestoRendimiento> | ReturnType<typeof analizarRendimiento>} entrada
 * @returns {string}
 */
export function formatearReporteRendimientoMarkdown(entrada) {
  let metricas;
  let aprobada;
  let infracciones = [];
  let comparativaBase = null;

  if (esObjetoPlano(entrada) && esReporteMetricas(entrada.metricas)) {
    metricas = entrada.metricas;
    aprobada = Boolean(entrada.aprobada);
    infracciones = Array.isArray(entrada.infracciones) ? entrada.infracciones : [];
    comparativaBase = esObjetoPlano(entrada.comparativaBase) ? entrada.comparativaBase : null;
  } else if (esReporteMetricas(entrada)) {
    metricas = entrada;
  } else {
    throw new TypeError(
      'Se requiere un resultado de evaluarPresupuestoRendimiento o analizarRendimiento para formatear Markdown.'
    );
  }

  const titulo =
    aprobada === undefined
      ? '## Reporte de Rendimiento QA'
      : `## Compuerta de Rendimiento QA: ${aprobada ? 'APROBADA' : 'RECHAZADA'}`;

  const { latenciaMs: lat, apdex } = metricas;
  const filas = [
    titulo,
    '',
    '| Indicador | Valor |',
    '|---|---:|',
    `| **Muestras totales** | ${metricas.totalMuestras} (${metricas.exitosas} OK / ${metricas.fallidas} error) |`,
    `| **Throughput (RPS)** | **${metricas.rps} req/s** |`,
    `| **Tasa de errores** | **${metricas.tasaErroresPorc}%** |`,
    `| **Apdex Score (T=${apdex.umbralSatisfaccionMs} ms)** | **${apdex.puntaje}** (${apdex.clasificacion}: ${apdex.satisfechas}S / ${apdex.toleradas}T / ${apdex.frustradas}F) |`,
    '',
    '### Distribución de Latencias (ms)',
    '',
    '| Mínimo | P50 | P90 | P95 | P99 | Máximo | Promedio | Desv. Estándar | CV |',
    '|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    `| ${lat.minimo} | ${lat.p50} | ${lat.p90} | **${lat.p95}** | **${lat.p99}** | ${lat.maximo} | ${lat.promedio} | ${lat.desviacionEstandar} | ${lat.coeficienteVariacionPorc}% |`,
  ];

  if (comparativaBase) {
    const { deltas, sinRegresion, regresiones } = comparativaBase;
    const p95PorcTxt = deltas.p95Porc !== null ? ` (${formatearSigno(deltas.p95Porc, '%')})` : '';
    const p99PorcTxt = deltas.p99Porc !== null ? ` (${formatearSigno(deltas.p99Porc, '%')})` : '';

    filas.push(
      '',
      `### Comparativa contra Línea Base: ${sinRegresion ? 'SIN REGRESIÓN' : 'REGRESIÓN DETECTADA'}`,
      '',
      '| Métrica | Delta |',
      '|---|---:|',
      `| **P50** | ${formatearSigno(deltas.p50Ms, ' ms')} |`,
      `| **P95** | ${formatearSigno(deltas.p95Ms, ' ms')}${p95PorcTxt} |`,
      `| **P99** | ${formatearSigno(deltas.p99Ms, ' ms')}${p99PorcTxt} |`,
      `| **Apdex** | ${formatearSigno(deltas.apdex)} |`,
      `| **RPS** | ${formatearSigno(deltas.rps, ' req/s')} |`
    );

    if (Array.isArray(regresiones) && regresiones.length > 0) {
      filas.push('', '#### Regresiones Detectadas');
      for (const reg of regresiones) {
        filas.push(`- ${reg.detalle}`);
      }
    }
  }

  if (infracciones.length > 0) {
    filas.push('', '### Infracciones Detectadas');
    for (const inf of infracciones) {
      filas.push(`- ${inf}`);
    }
  }

  return filas.join('\n');
}

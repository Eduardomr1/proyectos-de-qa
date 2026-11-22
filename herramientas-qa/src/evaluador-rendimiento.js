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

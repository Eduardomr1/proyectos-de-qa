/**
 * Auditor de Trazas HTTP (HAR 1.2) y Cuellos de Botella E2E (10.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para ingerir archivos HAR 1.2 o arreglos
 * de trazas de red (Playwright, Chrome DevTools), calcular percentiles de latencia
 * reutilizando `calcularPercentil`, detectar peticiones fallidas, llamadas duplicadas
 * estilo N+1, respuestas sin compresión, activos estáticos sin caché, TTFB lento,
 * contenido mixto HTTP/HTTPS, cadenas de redirección y secretos expuestos en query URL.
 */

import { calcularPercentil } from './analizador-estabilidad.js';

export const REGLAS_TRAZAS_HTTP = Object.freeze({
  'peticion-fallida-http': Object.freeze({
    id: 'peticion-fallida-http',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Petición HTTP con estado >= 400 o fallo de transporte/aborto (status 0).',
    sugerencia: 'Corregir el endpoint o contrato de red para evitar errores 4xx/5xx y peticiones abortadas en el flujo E2E.',
  }),
  'secreto-en-query-url': Object.freeze({
    id: 'secreto-en-query-url',
    severidad: 'alta',
    penalizacion: 25,
    descripcion: 'Parámetro de consulta potencialmente sensible (token, api_key, secret, password) expuesto en la URL.',
    sugerencia: 'Mover credenciales y tokens a cabeceras Authorization o cookies HttpOnly en lugar de query strings.',
  }),
  'contenido-mixto-http': Object.freeze({
    id: 'contenido-mixto-http',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Recurso servido por HTTP plano dentro de una traza con origen HTTPS.',
    sugerencia: 'Servir todos los subrecursos y llamadas API sobre HTTPS para evitar bloqueos de contenido mixto.',
  }),
  'peticion-duplicada-n-mas-1': Object.freeze({
    id: 'peticion-duplicada-n-mas-1',
    severidad: 'media',
    penalizacion: 12,
    descripcion: 'Misma petición HTTP ejecutada múltiples veces dentro de una ventana corta (patrón N+1 o falta de caché cliente).',
    sugerencia: 'Deduplicar solicitudes concurrentes, usar caché en memoria/SWR o consolidar endpoints batch.',
  }),
  'latencia-ttfb-lenta': Object.freeze({
    id: 'latencia-ttfb-lenta',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Tiempo hasta el primer byte (TTFB) o duración total por encima del presupuesto por petición.',
    sugerencia: 'Optimizar consultas de backend, añadir índices o habilitar caché de servidor/CDN.',
  }),
  'respuesta-sin-compresion': Object.freeze({
    id: 'respuesta-sin-compresion',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Payload textual (JSON, JS, CSS, HTML, SVG) grande transferido sin Content-Encoding (gzip, br, zstd).',
    sugerencia: 'Habilitar compresión Brotli o Gzip en el proxy inverso o servidor de aplicaciones.',
  }),
  'recurso-estatico-sin-cache': Object.freeze({
    id: 'recurso-estatico-sin-cache',
    severidad: 'baja',
    penalizacion: 5,
    descripcion: 'Activo estático (script, stylesheet, font, image) sin directivas de caché efectivas (Cache-Control max-age/immutable o ETag).',
    sugerencia: 'Configurar Cache-Control con max-age apropiado (e immutable para assets con hash) o validadores ETag.',
  }),
  'cadena-redireccion-http': Object.freeze({
    id: 'cadena-redireccion-http',
    severidad: 'baja',
    penalizacion: 5,
    descripcion: 'Cadena de redirecciones HTTP consecutivas (3xx -> 3xx) que agrega viajes de ida y vuelta innecesarios.',
    sugerencia: 'Apuntar directamente a la URL canónica final para ahorrar latencia de red.',
  }),
});

const PARAMETROS_SENSIBLES = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'api_key',
  'apikey',
  'key',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'jwt',
  'session_id',
  'sessionid',
  'auth',
  'authorization',
]);

const CODIFICACIONES_COMPRESION = new Set(['gzip', 'x-gzip', 'br', 'deflate', 'zstd']);
const TIPOS_ESTATICOS = new Set(['script', 'stylesheet', 'font', 'image']);
const HOSTS_LOCALES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function redondear2(numero) {
  return Math.round(numero * 100) / 100;
}

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarCabecerasHar(headers) {
  const mapa = new Map();
  if (Array.isArray(headers)) {
    for (const item of headers) {
      if (item && typeof item.name === 'string' && item.value !== undefined && item.value !== null) {
        const clave = item.name.trim().toLowerCase();
        const valor = String(item.value).trim();
        if (clave) {
          mapa.set(clave, mapa.has(clave) ? `${mapa.get(clave)}, ${valor}` : valor);
        }
      }
    }
    return mapa;
  }
  if (headers instanceof Map) {
    for (const [k, v] of headers.entries()) {
      if (v !== undefined && v !== null) {
        mapa.set(String(k).trim().toLowerCase(), String(v).trim());
      }
    }
    return mapa;
  }
  if (esObjetoPlano(headers)) {
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined && v !== null) {
        mapa.set(k.trim().toLowerCase(), String(v).trim());
      }
    }
  }
  return mapa;
}

function inferirTipoRecurso(entrada, cabecerasReq, mimeType, pathname) {
  const explicito = entrada._resourceType ?? entrada.resourceType ?? entrada.tipoRecurso;
  if (typeof explicito === 'string' && explicito.trim() !== '') {
    const limpio = explicito.trim().toLowerCase();
    if (limpio === 'styles' || limpio === 'css') return 'stylesheet';
    if (limpio === 'js') return 'script';
    if (limpio === 'img') return 'image';
    return limpio;
  }

  const secFetchDest = (cabecerasReq.get('sec-fetch-dest') ?? '').toLowerCase();
  if (secFetchDest && secFetchDest !== 'empty') {
    if (secFetchDest === 'style') return 'stylesheet';
    return secFetchDest;
  }

  const mime = mimeType.toLowerCase();
  if (mime.includes('text/html') || mime.includes('application/xhtml')) return 'document';
  if (mime.includes('javascript') || mime.includes('ecmascript')) return 'script';
  if (mime.includes('text/css')) return 'stylesheet';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('font/') || mime.includes('woff') || mime.includes('opentype') || mime.includes('truetype')) {
    return 'font';
  }
  if (mime.includes('application/json') || mime.includes('+json') || mime.includes('application/xml')) {
    return 'fetch';
  }

  const rutaLower = pathname.toLowerCase();
  if (/\.(?:js|mjs|cjs)$/.test(rutaLower)) return 'script';
  if (/\.css$/.test(rutaLower)) return 'stylesheet';
  if (/\.(?:woff2?|ttf|otf|eot)$/.test(rutaLower)) return 'font';
  if (/\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/.test(rutaLower)) return 'image';

  return 'other';
}

function esMimeComprimible(mimeType) {
  const mime = mimeType.toLowerCase();
  if (!mime) return false;
  if (mime.startsWith('text/')) return true;
  return (
    mime.includes('application/json') ||
    mime.includes('+json') ||
    mime.includes('application/javascript') ||
    mime.includes('application/x-javascript') ||
    mime.includes('application/xml') ||
    mime.includes('image/svg+xml')
  );
}

function parsearInicioMs(entrada) {
  if (typeof entrada.timestampMs === 'number' && Number.isFinite(entrada.timestampMs)) {
    return Math.round(entrada.timestampMs);
  }
  if (typeof entrada.startedDateTime === 'string' && entrada.startedDateTime.trim() !== '') {
    const parsed = Date.parse(entrada.startedDateTime);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function calcularDuracionEntradaMs(entrada) {
  if (typeof entrada.time === 'number' && Number.isFinite(entrada.time) && entrada.time >= 0) {
    return redondear2(entrada.time);
  }
  if (typeof entrada.duracionMs === 'number' && Number.isFinite(entrada.duracionMs) && entrada.duracionMs >= 0) {
    return redondear2(entrada.duracionMs);
  }
  if (esObjetoPlano(entrada.timings)) {
    const fases = ['blocked', 'dns', 'connect', 'send', 'wait', 'receive'];
    let total = 0;
    let encontroAlguna = false;
    for (const fase of fases) {
      const val = entrada.timings[fase];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        total += val;
        encontroAlguna = true;
      }
    }
    if (encontroAlguna) return redondear2(total);
  }
  return 0;
}

function parsearNumeroNoNegativo(valor) {
  if (typeof valor === 'number' && Number.isFinite(valor) && valor >= 0) {
    return valor;
  }
  return null;
}

function normalizarEntradaHar(entrada, indice) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError(`La entrada HAR en el índice ${indice} debe ser un objeto válido.`);
  }

  const req = esObjetoPlano(entrada.request) ? entrada.request : {};
  const res = esObjetoPlano(entrada.response) ? entrada.response : {};

  const urlCruda = req.url ?? entrada.url;
  if (typeof urlCruda !== 'string' || urlCruda.trim() === '') {
    throw new TypeError(`La entrada HAR en el índice ${indice} carece de una URL válida.`);
  }

  let urlParseada = null;
  try {
    urlParseada = new URL(urlCruda.trim());
  } catch {
    try {
      urlParseada = new URL(urlCruda.trim(), 'https://local.invalid');
    } catch {
      urlParseada = null;
    }
  }

  const metodo = String(req.method ?? entrada.method ?? entrada.metodo ?? 'GET')
    .trim()
    .toUpperCase();

  const cabecerasReq = normalizarCabecerasHar(req.headers ?? entrada.requestHeaders);
  const cabecerasRes = normalizarCabecerasHar(res.headers ?? entrada.headers);

  const statusCrudo = res.status ?? entrada.status ?? 0;
  const status = typeof statusCrudo === 'number' && Number.isInteger(statusCrudo) ? statusCrudo : 0;
  const errorRed = status === 0 || Boolean(entrada._error) || Boolean(res._error);

  const contenido = esObjetoPlano(res.content) ? res.content : {};
  const mimeRaw =
    (typeof contenido.mimeType === 'string' && contenido.mimeType) ||
    cabecerasRes.get('content-type') ||
    '';
  const mimeType = mimeRaw.split(';')[0].trim().toLowerCase();

  const contentSize = parsearNumeroNoNegativo(contenido.size);
  const transferExplicit = parsearNumeroNoNegativo(res._transferSize);
  const bodySize = parsearNumeroNoNegativo(res.bodySize);
  const headersSize = parsearNumeroNoNegativo(res.headersSize) ?? 0;

  const bytesTransferidos =
    transferExplicit ??
    (bodySize !== null ? bodySize + headersSize : null) ??
    contentSize ??
    0;

  const bytesDescomprimidos = contentSize ?? bytesTransferidos;
  const duracionMs = calcularDuracionEntradaMs(entrada);
  const ttfbMs =
    esObjetoPlano(entrada.timings) &&
    typeof entrada.timings.wait === 'number' &&
    Number.isFinite(entrada.timings.wait) &&
    entrada.timings.wait >= 0
      ? redondear2(entrada.timings.wait)
      : null;

  const pathname = urlParseada ? urlParseada.pathname : urlCruda.trim().split('?')[0];
  const esquema = urlParseada && urlCruda.includes('://') ? urlParseada.protocol.replace(/:$/, '').toLowerCase() : '';
  const host = urlParseada && urlCruda.includes('://') ? urlParseada.hostname.toLowerCase() : '';

  const queryParams = [];
  if (urlParseada) {
    for (const [nombre, valor] of urlParseada.searchParams.entries()) {
      queryParams.push({ nombre, valor });
    }
  }

  const bodyTexto =
    esObjetoPlano(req.postData) && typeof req.postData.text === 'string'
      ? req.postData.text
      : typeof entrada.body === 'string'
        ? entrada.body
        : '';

  const redirectRaw =
    (typeof res.redirectURL === 'string' && res.redirectURL.trim()) ||
    cabecerasRes.get('location') ||
    '';

  let redirectUrl = '';
  if (redirectRaw) {
    try {
      redirectUrl = urlParseada ? new URL(redirectRaw, urlParseada).toString() : redirectRaw;
    } catch {
      redirectUrl = redirectRaw;
    }
  }

  return {
    indice,
    metodo,
    url: urlCruda.trim(),
    urlSinHash: urlParseada ? `${urlParseada.origin}${urlParseada.pathname}${urlParseada.search}` : urlCruda.trim(),
    esquema,
    host,
    ruta: pathname,
    queryParams,
    tipoRecurso: inferirTipoRecurso(entrada, cabecerasReq, mimeType, pathname),
    status,
    statusText: String(res.statusText ?? ''),
    errorRed,
    cabecerasReq,
    cabecerasRes,
    mimeType,
    bytesTransferidos: Math.round(bytesTransferidos),
    bytesDescomprimidos: Math.round(bytesDescomprimidos),
    inicioMs: parsearInicioMs(entrada),
    duracionMs,
    ttfbMs,
    bodyFingerprint: bodyTexto,
    redirectUrl,
  };
}

/**
 * Parsea y normaliza una traza HTTP en formato HAR 1.2 (JSON string u objeto)
 * o un arreglo de entradas de red.
 *
 * @param {string | Record<string, any> | Array<Record<string, any>>} entrada
 * @returns {Array<ReturnType<typeof normalizarEntradaHar>>}
 */
export function parsearTrazaHttp(entrada) {
  let datos = entrada;
  if (typeof entrada === 'string') {
    const limpio = entrada.trim();
    if (!limpio) {
      throw new RangeError('La cadena HAR/JSON de traza HTTP está vacía.');
    }
    try {
      datos = JSON.parse(limpio);
    } catch (err) {
      throw new SyntaxError(`Traza HTTP JSON/HAR inválida: ${err.message}`);
    }
  }

  let listaCruda;
  if (Array.isArray(datos)) {
    listaCruda = datos;
  } else if (esObjetoPlano(datos) && esObjetoPlano(datos.log) && Array.isArray(datos.log.entries)) {
    listaCruda = datos.log.entries;
  } else if (esObjetoPlano(datos) && Array.isArray(datos.entries)) {
    listaCruda = datos.entries;
  } else {
    throw new TypeError(
      'Formato de traza HTTP no reconocido: se esperaba objeto HAR 1.2 ({ log: { entries } }) o arreglo de entradas.'
    );
  }

  if (listaCruda.length === 0) {
    throw new RangeError('La traza HTTP no contiene entradas de red para auditar.');
  }

  return listaCruda.map((item, idx) => normalizarEntradaHar(item, idx));
}

function tieneCacheEfectivo(cabecerasRes) {
  const cacheControl = (cabecerasRes.get('cache-control') ?? '').toLowerCase();
  if (cacheControl) {
    if (cacheControl.includes('no-store') || cacheControl.includes('no-cache')) {
      return false;
    }
    const maxAgeMatch = cacheControl.match(/(?:^|,\s*)(?:s-maxage|max-age)\s*=\s*(\d+)/);
    if (maxAgeMatch) {
      return Number.parseInt(maxAgeMatch[1], 10) > 0;
    }
    if (cacheControl.includes('immutable')) {
      return true;
    }
  }
  return cabecerasRes.has('etag') || cabecerasRes.has('expires');
}

function calcularDuracionVentanaMs(entradas) {
  const conInicio = entradas.filter((e) => e.inicioMs !== null);
  if (conInicio.length > 0) {
    let minInicio = Infinity;
    let maxFin = -Infinity;
    for (const e of conInicio) {
      if (e.inicioMs < minInicio) minInicio = e.inicioMs;
      const fin = e.inicioMs + e.duracionMs;
      if (fin > maxFin) maxFin = fin;
    }
    return redondear2(Math.max(0, maxFin - minInicio));
  }
  return redondear2(entradas.reduce((acc, e) => acc + e.duracionMs, 0));
}

function detectarDuplicadasNMas1(entradas, ventanaDuplicadosMs) {
  const grupos = new Map();
  for (const e of entradas) {
    const clave = `${e.metodo} ${e.urlSinHash}::${e.bodyFingerprint}`;
    if (!grupos.has(clave)) {
      grupos.set(clave, []);
    }
    grupos.get(clave).push(e);
  }

  const hallazgos = [];
  let totalDuplicadas = 0;

  for (const [clave, lista] of grupos.entries()) {
    if (lista.length < 2) continue;

    // Si hay marcas de tiempo, agrupamos por ventana temporal; si no, toda la traza cuenta como ventana
    const ordenadas = [...lista].sort((a, b) => (a.inicioMs ?? a.indice) - (b.inicioMs ?? b.indice));
    const gruposVentana = [];
    let grupoActual = [ordenadas[0]];

    for (let i = 1; i < ordenadas.length; i += 1) {
      const prev = ordenadas[i - 1];
      const curr = ordenadas[i];
      const dentroDeVentana =
        prev.inicioMs === null ||
        curr.inicioMs === null ||
        curr.inicioMs - prev.inicioMs <= ventanaDuplicadosMs;

      if (dentroDeVentana) {
        grupoActual.push(curr);
      } else {
        gruposVentana.push(grupoActual);
        grupoActual = [curr];
      }
    }
    gruposVentana.push(grupoActual);

    for (const grupo of gruposVentana) {
      if (grupo.length < 2) continue;
      const extras = grupo.length - 1;
      totalDuplicadas += extras;
      const ejemplo = grupo[0];
      hallazgos.push({
        regla: 'peticion-duplicada-n-mas-1',
        severidad: REGLAS_TRAZAS_HTTP['peticion-duplicada-n-mas-1'].severidad,
        indice: ejemplo.indice,
        metodo: ejemplo.metodo,
        url: ejemplo.url,
        repeticiones: grupo.length,
        detalle: `Petición repetida ${grupo.length} veces (${ejemplo.metodo} ${ejemplo.urlSinHash}) dentro de ${ventanaDuplicadosMs} ms.`,
        claveGrupo: clave,
      });
    }
  }

  return { totalDuplicadas, hallazgos };
}

function detectarCadenasRedireccion(entradas) {
  const hallazgos = [];
  const esRedirect = (status) => [301, 302, 303, 307, 308].includes(status);
  const reportadas = new Set();

  for (let i = 0; i < entradas.length; i += 1) {
    const actual = entradas[i];
    if (!esRedirect(actual.status) || !actual.redirectUrl || reportadas.has(actual.indice)) {
      continue;
    }

    const cadena = [actual];
    let destinoActual = actual.redirectUrl;

    for (let j = i + 1; j < entradas.length; j += 1) {
      const siguiente = entradas[j];
      if (siguiente.url === destinoActual || siguiente.urlSinHash === destinoActual) {
        cadena.push(siguiente);
        reportadas.add(siguiente.indice);
        if (esRedirect(siguiente.status) && siguiente.redirectUrl) {
          destinoActual = siguiente.redirectUrl;
        } else {
          break;
        }
      }
    }

    const saltosRedirect = cadena.filter((item) => esRedirect(item.status)).length;
    if (saltosRedirect >= 2) {
      hallazgos.push({
        regla: 'cadena-redireccion-http',
        severidad: REGLAS_TRAZAS_HTTP['cadena-redireccion-http'].severidad,
        indice: actual.indice,
        metodo: actual.metodo,
        url: actual.url,
        saltos: saltosRedirect,
        detalle: `Cadena de ${saltosRedirect} redirecciones HTTP consecutivas iniciando en ${actual.url}.`,
      });
    }
  }

  return hallazgos;
}

/**
 * Audita una traza HTTP (HAR 1.2 o arreglo de entradas) calculando métricas de
 * latencia, transferencia, desglose por tipo de recurso y antipatrones de red E2E.
 *
 * @param {string | Record<string, any> | Array<Record<string, any>>} entrada
 * @param {object} [opciones]
 * @param {number} [opciones.ventanaDuplicadosMs=2000]
 * @param {number} [opciones.umbralSinCompresionBytes=10240]
 * @param {number} [opciones.maxTtfbEntradaMs=800]
 * @param {number} [opciones.maxDuracionEntradaMs=2000]
 * @param {boolean} [opciones.ignorarLocalhostEnMixto=true]
 */
export function auditarTrazasHttp(entrada, opciones = {}) {
  const {
    ventanaDuplicadosMs = 2000,
    umbralSinCompresionBytes = 10240,
    maxTtfbEntradaMs = 800,
    maxDuracionEntradaMs = 2000,
    ignorarLocalhostEnMixto = true,
  } = opciones;

  if (typeof ventanaDuplicadosMs !== 'number' || !Number.isFinite(ventanaDuplicadosMs) || ventanaDuplicadosMs < 0) {
    throw new RangeError('ventanaDuplicadosMs debe ser un número finito >= 0');
  }
  if (
    typeof umbralSinCompresionBytes !== 'number' ||
    !Number.isFinite(umbralSinCompresionBytes) ||
    umbralSinCompresionBytes < 0
  ) {
    throw new RangeError('umbralSinCompresionBytes debe ser un número finito >= 0');
  }

  const entradas = parsearTrazaHttp(entrada);
  const hayContextoHttps = entradas.some((e) => e.esquema === 'https');
  const hallazgos = [];

  let exitosas = 0;
  let fallidas = 0;
  let errores4xx = 0;
  let errores5xx = 0;
  let erroresRed = 0;
  let redirecciones = 0;
  let bytesTransferidos = 0;
  let bytesDescomprimidos = 0;

  const porTipoRecurso = {};
  const duraciones = [];
  const ttfbs = [];

  for (const e of entradas) {
    duraciones.push(e.duracionMs);
    if (e.ttfbMs !== null) {
      ttfbs.push(e.ttfbMs);
    }

    bytesTransferidos += e.bytesTransferidos;
    bytesDescomprimidos += e.bytesDescomprimidos;

    if (!porTipoRecurso[e.tipoRecurso]) {
      porTipoRecurso[e.tipoRecurso] = { peticiones: 0, bytesTransferidos: 0, fallidas: 0 };
    }
    porTipoRecurso[e.tipoRecurso].peticiones += 1;
    porTipoRecurso[e.tipoRecurso].bytesTransferidos += e.bytesTransferidos;

    if (e.errorRed || e.status >= 400) {
      fallidas += 1;
      porTipoRecurso[e.tipoRecurso].fallidas += 1;
      if (e.status === 0 || e.errorRed) erroresRed += 1;
      else if (e.status >= 500) errores5xx += 1;
      else if (e.status >= 400) errores4xx += 1;

      hallazgos.push({
        regla: 'peticion-fallida-http',
        severidad: REGLAS_TRAZAS_HTTP['peticion-fallida-http'].severidad,
        indice: e.indice,
        metodo: e.metodo,
        url: e.url,
        status: e.status,
        detalle:
          e.status === 0
            ? `Petición abortada o fallo de red en ${e.metodo} ${e.url}`
            : `Respuesta HTTP ${e.status} en ${e.metodo} ${e.url}`,
      });
    } else {
      exitosas += 1;
      if (e.status >= 300 && e.status < 400) {
        redirecciones += 1;
      }
    }

    const paramsSensibles = e.queryParams
      .map((p) => p.nombre)
      .filter((nombre) => PARAMETROS_SENSIBLES.has(nombre.toLowerCase()));
    if (paramsSensibles.length > 0) {
      hallazgos.push({
        regla: 'secreto-en-query-url',
        severidad: REGLAS_TRAZAS_HTTP['secreto-en-query-url'].severidad,
        indice: e.indice,
        metodo: e.metodo,
        url: e.url,
        parametros: [...new Set(paramsSensibles)],
        detalle: `Parámetro(s) sensible(s) [${[...new Set(paramsSensibles)].join(', ')}] en query string de ${e.urlSinHash}`,
      });
    }

    if (
      hayContextoHttps &&
      e.esquema === 'http' &&
      !(ignorarLocalhostEnMixto && HOSTS_LOCALES.has(e.host))
    ) {
      hallazgos.push({
        regla: 'contenido-mixto-http',
        severidad: REGLAS_TRAZAS_HTTP['contenido-mixto-http'].severidad,
        indice: e.indice,
        metodo: e.metodo,
        url: e.url,
        detalle: `Recurso inseguro HTTP en traza HTTPS: ${e.url}`,
      });
    }

    const superaTtfb = e.ttfbMs !== null && e.ttfbMs > maxTtfbEntradaMs;
    const superaDuracion = e.duracionMs > maxDuracionEntradaMs;
    if (superaTtfb || superaDuracion) {
      hallazgos.push({
        regla: 'latencia-ttfb-lenta',
        severidad: REGLAS_TRAZAS_HTTP['latencia-ttfb-lenta'].severidad,
        indice: e.indice,
        metodo: e.metodo,
        url: e.url,
        duracionMs: e.duracionMs,
        ttfbMs: e.ttfbMs,
        detalle: `Latencia excesiva en ${e.metodo} ${e.urlSinHash} (total=${e.duracionMs} ms, TTFB=${e.ttfbMs ?? 'n/d'} ms).`,
      });
    }

    const contentEncoding = (e.cabecerasRes.get('content-encoding') ?? '').toLowerCase();
    const tieneCompresion = [...CODIFICACIONES_COMPRESION].some((cod) => contentEncoding.includes(cod));
    if (
      e.status >= 200 &&
      e.status < 300 &&
      esMimeComprimible(e.mimeType) &&
      e.bytesDescomprimidos >= umbralSinCompresionBytes &&
      !tieneCompresion
    ) {
      hallazgos.push({
        regla: 'respuesta-sin-compresion',
        severidad: REGLAS_TRAZAS_HTTP['respuesta-sin-compresion'].severidad,
        indice: e.indice,
        metodo: e.metodo,
        url: e.url,
        bytes: e.bytesDescomprimidos,
        mimeType: e.mimeType,
        detalle: `Respuesta ${e.mimeType} de ${e.bytesDescomprimidos} bytes sin Content-Encoding comprimido.`,
      });
    }

    if (e.status === 200 && TIPOS_ESTATICOS.has(e.tipoRecurso) && !tieneCacheEfectivo(e.cabecerasRes)) {
      hallazgos.push({
        regla: 'recurso-estatico-sin-cache',
        severidad: REGLAS_TRAZAS_HTTP['recurso-estatico-sin-cache'].severidad,
        indice: e.indice,
        metodo: e.metodo,
        url: e.url,
        tipoRecurso: e.tipoRecurso,
        detalle: `Activo estático (${e.tipoRecurso}) sin Cache-Control efectivo ni ETag: ${e.urlSinHash}`,
      });
    }
  }

  const { totalDuplicadas, hallazgos: hallazgosDuplicadas } = detectarDuplicadasNMas1(
    entradas,
    ventanaDuplicadosMs
  );
  hallazgos.push(...hallazgosDuplicadas);

  const hallazgosRedireccion = detectarCadenasRedireccion(entradas);
  hallazgos.push(...hallazgosRedireccion);

  const sumaDuraciones = duraciones.reduce((acc, n) => acc + n, 0);
  const sumaTtfb = ttfbs.reduce((acc, n) => acc + n, 0);
  const ahorroCompresionPorc =
    bytesDescomprimidos > 0 && bytesDescomprimidos >= bytesTransferidos
      ? redondear2(((bytesDescomprimidos - bytesTransferidos) / bytesDescomprimidos) * 100)
      : 0;

  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;

  for (const h of hallazgos) {
    if (h.severidad === 'alta') altas += 1;
    else if (h.severidad === 'media') medias += 1;
    else bajas += 1;
    penalizacionTotal += REGLAS_TRAZAS_HTTP[h.regla]?.penalizacion ?? 5;
  }

  const puntajeSaludRed = Math.max(0, Math.min(100, 100 - penalizacionTotal));

  const cuellosDeBotella = [...entradas]
    .sort((a, b) => b.duracionMs - a.duracionMs)
    .slice(0, 5)
    .map((e) => ({
      indice: e.indice,
      metodo: e.metodo,
      url: e.url,
      status: e.status,
      tipoRecurso: e.tipoRecurso,
      duracionMs: e.duracionMs,
      ttfbMs: e.ttfbMs,
      bytesTransferidos: e.bytesTransferidos,
    }));

  return {
    totalPeticiones: entradas.length,
    metricas: {
      exitosas,
      fallidas,
      errores4xx,
      errores5xx,
      erroresRed,
      redirecciones,
      duplicadas: totalDuplicadas,
      bytesTransferidos,
      bytesDescomprimidos,
      ahorroCompresionPorc,
      duracionVentanaMs: calcularDuracionVentanaMs(entradas),
      latenciaMs: {
        min: duraciones.length > 0 ? redondear2(Math.min(...duraciones)) : 0,
        promedio: duraciones.length > 0 ? redondear2(sumaDuraciones / duraciones.length) : 0,
        p50: calcularPercentil(duraciones, 50),
        p90: calcularPercentil(duraciones, 90),
        p95: calcularPercentil(duraciones, 95),
        p99: calcularPercentil(duraciones, 99),
        max: duraciones.length > 0 ? redondear2(Math.max(...duraciones)) : 0,
      },
      ttfbMs: {
        promedio: ttfbs.length > 0 ? redondear2(sumaTtfb / ttfbs.length) : 0,
        p95: calcularPercentil(ttfbs, 95),
        max: ttfbs.length > 0 ? redondear2(Math.max(...ttfbs)) : 0,
      },
      porTipoRecurso,
    },
    resumenHallazgos: {
      total: hallazgos.length,
      altas,
      medias,
      bajas,
    },
    puntajeSaludRed,
    hallazgos,
    cuellosDeBotella,
  };
}

/**
 * Evalúa una compuerta bloqueante de CI sobre una traza HTTP (o reporte ya auditado).
 *
 * @param {ReturnType<typeof auditarTrazasHttp> | string | Record<string, any> | Array<Record<string, any>>} entradaOReporte
 * @param {object} [opciones]
 * @param {number} [opciones.maxErroresHttp=0]
 * @param {number} [opciones.maxDuplicadas=0]
 * @param {number} [opciones.maxP95Ms=1500]
 * @param {number} [opciones.maxTtfbP95Ms=800]
 * @param {number} [opciones.maxBytesTotales=Infinity]
 * @param {number} [opciones.maxPeticiones=Infinity]
 * @param {number} [opciones.maxHallazgosAltos=0]
 * @param {number} [opciones.minPuntaje=80]
 */
export function evaluarCompuertaTrazasHttp(entradaOReporte, opciones = {}) {
  const {
    maxErroresHttp = 0,
    maxDuplicadas = 0,
    maxP95Ms = 1500,
    maxTtfbP95Ms = 800,
    maxBytesTotales = Infinity,
    maxPeticiones = Infinity,
    maxHallazgosAltos = 0,
    minPuntaje = 80,
    ...opcionesAuditoria
  } = opciones;

  const esReporteYaAuditado =
    esObjetoPlano(entradaOReporte) &&
    esObjetoPlano(entradaOReporte.metricas) &&
    esObjetoPlano(entradaOReporte.resumenHallazgos) &&
    typeof entradaOReporte.puntajeSaludRed === 'number';

  const reporte = esReporteYaAuditado
    ? entradaOReporte
    : auditarTrazasHttp(entradaOReporte, opcionesAuditoria);

  const violaciones = [];

  if (reporte.metricas.fallidas > maxErroresHttp) {
    violaciones.push(
      `Peticiones fallidas (${reporte.metricas.fallidas}) supera máximo permitido (${maxErroresHttp}).`
    );
  }
  if (reporte.metricas.duplicadas > maxDuplicadas) {
    violaciones.push(
      `Peticiones duplicadas N+1 (${reporte.metricas.duplicadas}) supera máximo permitido (${maxDuplicadas}).`
    );
  }
  if (reporte.metricas.latenciaMs.p95 > maxP95Ms) {
    violaciones.push(
      `Latencia P95 (${reporte.metricas.latenciaMs.p95} ms) supera presupuesto (${maxP95Ms} ms).`
    );
  }
  if (reporte.metricas.ttfbMs.p95 > maxTtfbP95Ms) {
    violaciones.push(
      `TTFB P95 (${reporte.metricas.ttfbMs.p95} ms) supera presupuesto (${maxTtfbP95Ms} ms).`
    );
  }
  if (reporte.metricas.bytesTransferidos > maxBytesTotales) {
    violaciones.push(
      `Transferencia total (${reporte.metricas.bytesTransferidos} bytes) supera presupuesto (${maxBytesTotales} bytes).`
    );
  }
  if (reporte.totalPeticiones > maxPeticiones) {
    violaciones.push(
      `Total de peticiones (${reporte.totalPeticiones}) supera presupuesto (${maxPeticiones}).`
    );
  }
  if (reporte.resumenHallazgos.altas > maxHallazgosAltos) {
    violaciones.push(
      `Hallazgos de severidad alta (${reporte.resumenHallazgos.altas}) supera máximo permitido (${maxHallazgosAltos}).`
    );
  }
  if (reporte.puntajeSaludRed < minPuntaje) {
    violaciones.push(
      `Puntaje de salud de red (${reporte.puntajeSaludRed}) inferior al mínimo (${minPuntaje}).`
    );
  }

  return {
    aprobada: violaciones.length === 0,
    violaciones,
    umbrales: {
      maxErroresHttp,
      maxDuplicadas,
      maxP95Ms,
      maxTtfbP95Ms,
      maxBytesTotales,
      maxPeticiones,
      maxHallazgosAltos,
      minPuntaje,
    },
    reporte,
  };
}

/**
 * Formatea un reporte o evaluación de compuerta de trazas HTTP en Markdown legible para PRs.
 *
 * @param {ReturnType<typeof evaluarCompuertaTrazasHttp> | ReturnType<typeof auditarTrazasHttp>} entrada
 * @returns {string}
 */
export function formatearReporteTrazasHttpMarkdown(entrada) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError('Se requiere un reporte o evaluación de trazas HTTP válida para formatear Markdown.');
  }

  const esEvaluacion = Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.reporte);
  const reporte = esEvaluacion ? entrada.reporte : entrada;
  const estado = esEvaluacion
    ? entrada.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.resumenHallazgos.altas === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const lineas = [
    `## Auditoría de Trazas HTTP (HAR) — **${estado}**`,
    '',
    `- **Peticiones:** ${reporte.totalPeticiones} (${reporte.metricas.exitosas} exitosas / ${reporte.metricas.fallidas} fallidas / ${reporte.metricas.duplicadas} duplicadas N+1)`,
    `- **Puntaje Salud de Red:** ${reporte.puntajeSaludRed}/100`,
    `- **Latencia (ms):** P50 \`${reporte.metricas.latenciaMs.p50}\` · P95 \`${reporte.metricas.latenciaMs.p95}\` · P99 \`${reporte.metricas.latenciaMs.p99}\` · Máx \`${reporte.metricas.latenciaMs.max}\``,
    `- **TTFB (ms):** Promedio \`${reporte.metricas.ttfbMs.promedio}\` · P95 \`${reporte.metricas.ttfbMs.p95}\``,
    `- **Transferencia:** ${reporte.metricas.bytesTransferidos} bytes (descomprimidos: ${reporte.metricas.bytesDescomprimidos} bytes, ahorro: ${reporte.metricas.ahorroCompresionPorc}%)`,
  ];

  if (esEvaluacion && entrada.violaciones.length > 0) {
    lineas.push('', '### Violaciones de Compuerta', '');
    for (const v of entrada.violaciones) {
      lineas.push(`- ${v}`);
    }
  }

  if (reporte.cuellosDeBotella.length > 0) {
    lineas.push(
      '',
      '### Principales Cuellos de Botella',
      '',
      '| Método | URL | Status | Tipo | Duración (ms) | TTFB (ms) |',
      '|---|---|---:|---|---:|---:|'
    );
    for (const c of reporte.cuellosDeBotella) {
      lineas.push(
        `| \`${c.metodo}\` | \`${c.url}\` | ${c.status} | ${c.tipoRecurso} | ${c.duracionMs} | ${c.ttfbMs ?? 'n/d'} |`
      );
    }
  }

  if (reporte.hallazgos.length > 0) {
    lineas.push('', '### Hallazgos Detectados', '');
    for (const h of reporte.hallazgos) {
      lineas.push(`- **[${h.severidad.toUpperCase()}]** \`${h.regla}\`: ${h.detalle}`);
    }
  }

  return lineas.join('\n');
}

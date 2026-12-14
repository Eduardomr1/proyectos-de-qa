import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

/**
 * Auditor de Privacidad, PII, Secretos y Fugas en Logs + Redactor Seguro (13.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para detectar credenciales expuestas, tokens
 * de proveedores nube, URIs con contraseñas, llaves privadas PEM, secretos de alta
 * entropía Shannon, PII global y LATAM (tarjetas validadas con Luhn, CURP con dígito
 * verificador RENAPO, RFC mexicano, US SSN, IBAN Mod-97, correos y teléfonos) y fugas
 * sensibles en sentencias de log, con redacción segura y compuerta CI.
 */

export const REGLAS_PRIVACIDAD = Object.freeze({
  'secreto-clave-privada-pem': Object.freeze({
    id: 'secreto-clave-privada-pem',
    categoria: 'secreto',
    severidad: 'critica',
    penalizacion: 35,
    descripcion: 'Encabezado de llave privada criptográfica (RSA, EC, DSA, OpenSSH o PGP) incrustada.',
    sugerencia: 'Eliminar la llave privada del repositorio/log, rotarla de inmediato y cargarla desde un gestor de secretos.',
  }),
  'secreto-proveedor-nube': Object.freeze({
    id: 'secreto-proveedor-nube',
    categoria: 'secreto',
    severidad: 'critica',
    penalizacion: 30,
    descripcion: 'Credencial o token de API con firma conocida de proveedor nube o SaaS (AWS, GCP, GitHub, Stripe, Slack, SendGrid, OpenAI/Anthropic).',
    sugerencia: 'Revocar el token comprometido y mover la credencial a variables de entorno o bóveda segura.',
  }),
  'secreto-uri-credenciales': Object.freeze({
    id: 'secreto-uri-credenciales',
    categoria: 'secreto',
    severidad: 'critica',
    penalizacion: 30,
    descripcion: 'Cadena de conexión (PostgreSQL, MySQL, MongoDB, Redis, AMQP) con usuario y contraseña embebidos.',
    sugerencia: 'Inyectar credenciales mediante secretos de runtime o autenticación IAM sin exponer contraseñas en URIs.',
  }),
  'pii-tarjeta-pago-luhn': Object.freeze({
    id: 'pii-tarjeta-pago-luhn',
    categoria: 'pii',
    severidad: 'critica',
    penalizacion: 28,
    descripcion: 'Número de tarjeta de pago (13-19 dígitos) validado mediante algoritmo de Luhn.',
    sugerencia: 'Tokenizar o enmascarar el PAN antes de almacenarlo o registrarlo para cumplir PCI-DSS.',
  }),
  'secreto-bearer-jwt': Object.freeze({
    id: 'secreto-bearer-jwt',
    categoria: 'secreto',
    severidad: 'alta',
    penalizacion: 22,
    descripcion: 'Token JWT firmado o cabecera Authorization Bearer con credencial expuesta.',
    sugerencia: 'Omitir cabeceras Authorization y tokens portadores en fixtures, snapshots y registros de auditoría.',
  }),
  'secreto-asignacion-credencial': Object.freeze({
    id: 'secreto-asignacion-credencial',
    categoria: 'secreto',
    severidad: 'alta',
    penalizacion: 18,
    descripcion: 'Asignación literal de contraseña, secret, api_key o token codificada en duro.',
    sugerencia: 'Sustituir valores literales por referencias de entorno (${SECRET}) o placeholders no sensibles.',
  }),
  'log-leak-sensible': Object.freeze({
    id: 'log-leak-sensible',
    categoria: 'log-leak',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Sentencia de log o traza estructurada que expone campos sensibles (password, token, cookie, CURP, RFC, tarjeta o process.env).',
    sugerencia: 'Filtrar o redactar campos sensibles en el logger antes de emitir eventos a stdout/observabilidad.',
  }),
  'pii-curp-mx': Object.freeze({
    id: 'pii-curp-mx',
    categoria: 'pii',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Clave Única de Registro de Población (CURP) mexicana válida expuesta en texto plano.',
    sugerencia: 'Anonimizar o seudonimizar CURPs reales en datos de prueba y salidas de diagnóstico.',
  }),
  'pii-ssn-us': Object.freeze({
    id: 'pii-ssn-us',
    categoria: 'pii',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Número de Seguro Social estadounidense (SSN) con formato NNN-NN-NNNN.',
    sugerencia: 'Reemplazar SSN reales por identificadores sintéticos y bloquear su registro en logs.',
  }),
  'pii-rfc-mx': Object.freeze({
    id: 'pii-rfc-mx',
    categoria: 'pii',
    severidad: 'alta',
    penalizacion: 18,
    descripcion: 'Registro Federal de Contribuyentes (RFC) mexicano con fecha válida expuesto en texto.',
    sugerencia: 'Enmascarar el RFC fiscal en reportes públicos y sustituirlo por datos sintéticos en suites QA.',
  }),
  'pii-iban': Object.freeze({
    id: 'pii-iban',
    categoria: 'pii',
    severidad: 'media',
    penalizacion: 14,
    descripcion: 'Número de cuenta bancaria internacional (IBAN) verificado mediante suma de comprobación Mod-97.',
    sugerencia: 'Mostrar únicamente los últimos 4 caracteres del IBAN en pantallas y logs operativos.',
  }),
  'secreto-entropia-alta': Object.freeze({
    id: 'secreto-entropia-alta',
    categoria: 'secreto',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Cadena opaca de alta entropía Shannon sugestiva de clave criptográfica o secreto no tipado.',
    sugerencia: 'Verificar si corresponde a un secreto real; si es un fixture inocuo, agregarlo a valoresPermitidos o supresión en línea.',
  }),
  'pii-correo-electronico': Object.freeze({
    id: 'pii-correo-electronico',
    categoria: 'pii',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Dirección de correo electrónico personal expuesta fuera de listas permitidas.',
    sugerencia: 'Redondear o enmascarar correos en logs y usar dominios sintéticos controlados en pruebas.',
  }),
  'pii-telefono-internacional': Object.freeze({
    id: 'pii-telefono-internacional',
    categoria: 'pii',
    severidad: 'baja',
    penalizacion: 6,
    descripcion: 'Número telefónico con código internacional (+CC) expuesto en texto plano.',
    sugerencia: 'Enmascarar el número telefónico dejando visibles solo los dígitos finales si se requiere soporte.',
  }),
});

const ESTADOS_CURP_VALIDOS = new Set([
  'AS', 'BC', 'BS', 'CC', 'CL', 'CM', 'CS', 'CH', 'DF', 'DG',
  'GT', 'GR', 'HG', 'JC', 'MC', 'MN', 'MS', 'NT', 'NL', 'OC',
  'PL', 'QT', 'QR', 'SP', 'SL', 'SR', 'TC', 'TS', 'TL', 'VZ',
  'YN', 'ZS', 'NE',
]);

const DICCIONARIO_CURP = '0123456789ABCDEFGHIJKLMNÑOPQRSTUVWXYZ';

const LONGITUDES_IBAN = Object.freeze({
  AL: 28, AD: 24, AT: 20, AZ: 28, BH: 22, BY: 28, BE: 16, BA: 20,
  BR: 29, BG: 22, CR: 22, HR: 21, CY: 28, CZ: 24, DK: 18, DO: 28,
  EG: 29, SV: 28, EE: 20, FO: 18, FI: 18, FR: 27, GE: 22, DE: 22,
  GI: 23, GR: 27, GL: 18, GT: 28, HU: 28, IS: 26, IQ: 23, IE: 22,
  IL: 23, IT: 27, JO: 30, KZ: 20, XK: 20, KW: 30, LV: 21, LB: 28,
  LY: 25, LI: 21, LT: 20, LU: 20, MK: 19, MT: 31, MR: 27, MU: 30,
  MC: 27, MD: 24, ME: 22, NL: 18, NO: 15, PK: 24, PS: 29, PL: 28,
  PT: 25, QA: 29, RO: 24, LC: 32, SM: 27, ST: 25, SA: 24, RS: 22,
  SC: 31, SK: 24, SI: 19, ES: 24, SD: 18, SE: 24, CH: 21, TL: 23,
  TN: 24, TR: 26, UA: 29, AE: 23, GB: 22, VA: 22, VG: 24,
});

const PREFIJOS_TARJETA_CONOCIDOS = /^(?:4\d|5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720|3[47]|6011|65|35)/;

const REGEX_PLACEHOLDER_SECRETO =
  /^(?:<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\}|\[(?:REDACTED|REDACTADO|MASKED|OMITIDO)[^\]]*\]|changeme|placeholder|example|ejemplo|dummy|fake|falso|test[-_]?only|redacted|redactado|none|null|undefined|true|false|n\/a|\*{3,}|x{4,}|\.{3,})$/i;

const PRIORIDAD_REGLAS = Object.freeze([
  'secreto-clave-privada-pem',
  'secreto-proveedor-nube',
  'secreto-uri-credenciales',
  'pii-tarjeta-pago-luhn',
  'secreto-bearer-jwt',
  'secreto-asignacion-credencial',
  'log-leak-sensible',
  'pii-curp-mx',
  'pii-ssn-us',
  'pii-rfc-mx',
  'pii-iban',
  'secreto-entropia-alta',
  'pii-correo-electronico',
  'pii-telefono-internacional',
]);

const INDICE_PRIORIDAD_REGLA = new Map(PRIORIDAD_REGLAS.map((id, idx) => [id, idx]));

function redondear2(numero) {
  return Math.round(numero * 100) / 100;
}

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function clasificarPuntajePrivacidad(puntaje) {
  if (puntaje >= 90) return 'EXCELENTE';
  if (puntaje >= 75) return 'ACEPTABLE';
  if (puntaje >= 50) return 'OBSERVADO';
  return 'CRITICO';
}

function esFechaCalendarioValida(anio, mes, dia) {
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false;
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  return (
    fecha.getUTCFullYear() === anio &&
    fecha.getUTCMonth() === mes - 1 &&
    fecha.getUTCDate() === dia
  );
}

/**
 * Enmascara una cadena sensible preservando únicamente un prefijo/sufijo mínimo
 * para diagnóstico sin exponer el valor real en los reportes.
 *
 * @param {string} valor
 * @returns {string}
 */
export function enmascararValor(valor) {
  if (typeof valor !== 'string') {
    throw new TypeError('Se esperaba una cadena de texto para enmascarar.');
  }
  const limpio = valor.trim();
  if (limpio.length === 0) return '';
  if (limpio.length <= 4) return '*'.repeat(limpio.length);
  if (limpio.length <= 8) return `${limpio[0]}${'*'.repeat(limpio.length - 2)}${limpio.at(-1)}`;
  return `${limpio.slice(0, 3)}***${limpio.slice(-2)}`;
}

/**
 * Calcula la entropía de Shannon (bits por carácter) de una cadena de texto.
 *
 * @param {string} texto
 * @returns {number}
 */
export function calcularEntropiaShannon(texto) {
  if (typeof texto !== 'string') {
    throw new TypeError('Se esperaba una cadena de texto para calcular entropía Shannon.');
  }
  if (texto.length === 0) return 0;

  const frecuencias = new Map();
  for (let i = 0; i < texto.length; i += 1) {
    const ch = texto[i];
    frecuencias.set(ch, (frecuencias.get(ch) ?? 0) + 1);
  }

  let entropia = 0;
  const longitud = texto.length;
  for (const conteo of frecuencias.values()) {
    const p = conteo / longitud;
    entropia -= p * Math.log2(p);
  }
  return redondear2(entropia);
}

/**
 * Valida un número de tarjeta de pago (o identificador numérico) con el algoritmo de Luhn (Mod-10).
 *
 * @param {string} numero
 * @param {object} [opciones]
 * @param {number} [opciones.minDigitos=13]
 * @param {number} [opciones.maxDigitos=19]
 * @returns {boolean}
 */
export function validarTarjetaLuhn(numero, { minDigitos = 13, maxDigitos = 19 } = {}) {
  if (typeof numero !== 'string') return false;
  const soloDigitos = numero.replace(/[\s-]/g, '');
  if (!/^\d+$/.test(soloDigitos)) return false;
  if (soloDigitos.length < minDigitos || soloDigitos.length > maxDigitos) return false;
  if (/^(\d)\1+$/.test(soloDigitos)) return false;

  let suma = 0;
  let duplicar = false;
  for (let i = soloDigitos.length - 1; i >= 0; i -= 1) {
    let d = soloDigitos.charCodeAt(i) - 48;
    if (duplicar) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    suma += d;
    duplicar = !duplicar;
  }
  return suma % 10 === 0;
}

/**
 * Valida una CURP mexicana (estructura oficial, entidad federativa, fecha calendario
 * y dígito verificador RENAPO).
 *
 * @param {string} curp
 * @param {object} [opciones]
 * @param {boolean} [opciones.verificarDigito=true]
 * @returns {boolean}
 */
export function validarCurp(curp, { verificarDigito = true } = {}) {
  if (typeof curp !== 'string') return false;
  const valor = curp.trim().toUpperCase();
  const match =
    /^([A-Z][AEIOUX][A-Z]{2})(\d{2})(\d{2})(\d{2})([HMX])([A-Z]{2})([B-DF-HJ-NP-TV-Z]{3})([0-9A-Z])(\d)$/.exec(
      valor
    );
  if (!match) return false;

  const yy = Number.parseInt(match[2], 10);
  const mm = Number.parseInt(match[3], 10);
  const dd = Number.parseInt(match[4], 10);
  const entidad = match[6];
  const homoclave1 = match[8];
  const digitoFinal = Number.parseInt(match[9], 10);

  if (!ESTADOS_CURP_VALIDOS.has(entidad)) return false;

  const siglo = /\d/.test(homoclave1) ? 1900 : 2000;
  if (!esFechaCalendarioValida(siglo + yy, mm, dd)) return false;

  if (!verificarDigito) return true;

  let suma = 0;
  for (let i = 0; i < 17; i += 1) {
    const idx = DICCIONARIO_CURP.indexOf(valor[i]);
    if (idx === -1) return false;
    suma += idx * (18 - i);
  }
  const esperado = (10 - (suma % 10)) % 10;
  return digitoFinal === esperado;
}

/**
 * Valida un Registro Federal de Contribuyentes (RFC) mexicano de persona física (13)
 * o moral (12), verificando formato y fecha calendario YYMMDD.
 *
 * @param {string} rfc
 * @returns {boolean}
 */
export function validarRfc(rfc) {
  if (typeof rfc !== 'string') return false;
  const valor = rfc.trim().toUpperCase();
  const match = /^([A-ZÑ&]{3,4})(\d{2})(\d{2})(\d{2})([A-Z0-9]{3})$/.exec(valor);
  if (!match) return false;

  const yy = Number.parseInt(match[2], 10);
  const mm = Number.parseInt(match[3], 10);
  const dd = Number.parseInt(match[4], 10);

  return esFechaCalendarioValida(2000 + yy, mm, dd) || esFechaCalendarioValida(1900 + yy, mm, dd);
}

/**
 * Valida un código IBAN verificando longitud por país e integridad ISO 7064 Mod-97-10.
 *
 * @param {string} iban
 * @returns {boolean}
 */
export function validarIban(iban) {
  if (typeof iban !== 'string') return false;
  const limpio = iban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(limpio)) return false;

  const pais = limpio.slice(0, 2);
  const longitudEsperada = LONGITUDES_IBAN[pais];
  if (longitudEsperada !== undefined && limpio.length !== longitudEsperada) {
    return false;
  }

  const reordenado = `${limpio.slice(4)}${limpio.slice(0, 4)}`;
  let numerico = '';
  for (let i = 0; i < reordenado.length; i += 1) {
    const code = reordenado.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      numerico += String(code - 55);
    } else {
      numerico += reordenado[i];
    }
  }

  return BigInt(numerico) % 97n === 1n;
}

function construirIndiceLineas(texto) {
  const inicios = [0];
  for (let i = 0; i < texto.length; i += 1) {
    if (texto[i] === '\n') {
      inicios.push(i + 1);
    }
  }
  return inicios;
}

function ubicarLineaColumna(iniciosLinea, indice) {
  let lo = 0;
  let hi = iniciosLinea.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (iniciosLinea[mid] <= indice) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const idxLinea = Math.max(0, hi);
  return {
    linea: idxLinea + 1,
    columna: indice - iniciosLinea[idxLinea] + 1,
  };
}

function extraerSupresionesPorLinea(lineas) {
  const supresiones = new Map();
  const regexSupresion = /(?:privacidad-ignore|qa-ignore\s*:\s*privacidad)(?:\s*:\s*([a-z0-9_,-]+))?/i;

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas[i];
    const match = regexSupresion.exec(linea);
    if (!match) continue;

    const reglas = match[1]
      ? new Set(
          match[1]
            .split(',')
            .map((r) => r.trim())
            .filter(Boolean)
        )
      : 'todas';

    const lineaActual = i + 1;
    const soloComentario = /^\s*(?:\/\/|#|\/\*|\*)/.test(linea);
    const destino = soloComentario && i + 1 < lineas.length ? lineaActual + 1 : lineaActual;

    const previo = supresiones.get(destino);
    if (previo === 'todas' || reglas === 'todas') {
      supresiones.set(destino, 'todas');
    } else if (previo instanceof Set) {
      for (const r of reglas) previo.add(r);
    } else {
      supresiones.set(destino, reglas);
    }
  }

  return supresiones;
}

function estaSuprimidoPorLinea(supresiones, linea, reglaId) {
  const entrada = supresiones.get(linea);
  if (!entrada) return false;
  if (entrada === 'todas') return true;
  return entrada.has(reglaId);
}

function compilarPatronesPermitidos(patronesPermitidos = []) {
  if (!Array.isArray(patronesPermitidos)) {
    throw new TypeError('patronesPermitidos debe ser un arreglo de RegExp o cadenas.');
  }
  return patronesPermitidos.map((p) => {
    if (p instanceof RegExp) {
      return new RegExp(p.source, p.flags.replace(/g/g, ''));
    }
    if (typeof p === 'string' && p.length > 0) {
      return new RegExp(p);
    }
    throw new TypeError('Cada elemento de patronesPermitidos debe ser un RegExp o string no vacío.');
  });
}

function esValorPermitido(valor, setValoresPermitidos, regexesPermitidas) {
  if (setValoresPermitidos.has(valor) || setValoresPermitidos.has(valor.trim())) {
    return true;
  }
  for (const re of regexesPermitidas) {
    if (re.test(valor)) return true;
  }
  return false;
}

function crearCandidato(reglaId, inicio, fin, valorCrudo, detalle, metadata = undefined) {
  return {
    regla: reglaId,
    inicio,
    fin,
    valorCrudo,
    detalle,
    metadata,
  };
}

function seSuperponen(a, b) {
  return a.inicio < b.fin && b.inicio < a.fin;
}

function esMismoTipoOConflicto(a, b) {
  if (a.regla === b.regla) return true;
  const catA = REGLAS_PRIVACIDAD[a.regla].categoria;
  const catB = REGLAS_PRIVACIDAD[b.regla].categoria;
  if (catA === 'secreto' && catB === 'secreto') return true;
  if (catA === 'pii' && catB === 'pii') return true;
  return false;
}

function contextoPareceHashOIdentificador(texto, inicio, fin) {
  const prefijo = texto.slice(Math.max(0, inicio - 48), inicio).toLowerCase();
  if (/(?:sha(?:1|256|384|512)|md5|integrity|checksum|digest|commit|etag|hash)\s*[:=\-("']{0,6}$/.test(prefijo)) {
    return true;
  }
  const sufijo = texto.slice(fin, Math.min(texto.length, fin + 16));
  if (prefijo.endsWith('/') || sufijo.startsWith('/') || sufijo.startsWith('.js') || sufijo.startsWith('.ts')) {
    return true;
  }
  return false;
}

function esSecuenciaAlfabetaOIdentificador(cadena) {
  const lower = cadena.toLowerCase();
  if (lower.includes('0123456789') || lower.includes('abcdefghij') || lower.includes('zyxwvutsrq')) {
    return true;
  }
  // Excluir identificadores camelCase/PascalCase legibles (ej. extraerPlaceholdersI18n)
  if (/^[A-Za-z0-9]+$/.test(cadena) && /[a-z]{5,}[A-Z][a-z]{4,}/.test(cadena)) {
    return true;
  }
  // Excluir identificadores kebab-case / snake_case de palabras legibles (ej. bisiesto-secular-valido-2000)
  if (/^[a-z0-9]+(?:[-_][a-z0-9]+){2,}$/i.test(cadena) && /(?:^|[-_])[a-z]{4,}[-_][a-z]{4,}/i.test(cadena)) {
    return true;
  }
  return false;
}

function clasificarClasesCaracteres(cadena) {
  let clases = 0;
  if (/[a-z]/.test(cadena)) clases += 1;
  if (/[A-Z]/.test(cadena)) clases += 1;
  if (/[0-9]/.test(cadena)) clases += 1;
  if (/[+/_=-]/.test(cadena)) clases += 1;
  return {
    clases,
    tieneDigito: /[0-9]/.test(cadena),
    esHexPuro: /^[0-9a-fA-F]+$/.test(cadena),
  };
}

/**
 * Audita un texto (código fuente, archivo `.env`, JSON, log o fixture) buscando secretos
 * expuestos, PII global/LATAM, cadenas de alta entropía Shannon y fugas en logs.
 *
 * @param {string} texto
 * @param {object} [opciones]
 * @param {string | null} [opciones.archivo=null]
 * @param {string[]} [opciones.reglasDesactivadas=[]]
 * @param {string[]} [opciones.valoresPermitidos=[]]
 * @param {Array<RegExp | string>} [opciones.patronesPermitidos=[]]
 * @param {boolean} [opciones.detectarEntropia=true]
 * @param {number} [opciones.umbralEntropia=3.8]
 * @param {number} [opciones.longitudMinEntropia=20]
 * @param {boolean} [opciones.verificarDigitoCurp=true]
 * @param {boolean} [opciones.respetarSupresiones=true]
 */
export function auditarTextoPrivacidad(texto, opciones = {}) {
  if (typeof texto !== 'string') {
    throw new TypeError('El texto a auditar por privacidad debe ser una cadena.');
  }

  const {
    archivo = null,
    reglasDesactivadas = [],
    valoresPermitidos = [],
    patronesPermitidos = [],
    detectarEntropia = true,
    umbralEntropia = 3.8,
    longitudMinEntropia = 20,
    verificarDigitoCurp = true,
    respetarSupresiones = true,
  } = opciones;

  if (!Array.isArray(reglasDesactivadas)) {
    throw new TypeError('reglasDesactivadas debe ser un arreglo de IDs de regla.');
  }
  if (!Array.isArray(valoresPermitidos)) {
    throw new TypeError('valoresPermitidos debe ser un arreglo de cadenas.');
  }
  if (typeof umbralEntropia !== 'number' || !Number.isFinite(umbralEntropia) || umbralEntropia <= 0) {
    throw new RangeError(`umbralEntropia debe ser un número positivo (recibido: ${umbralEntropia}).`);
  }
  if (!Number.isInteger(longitudMinEntropia) || longitudMinEntropia < 8) {
    throw new RangeError(`longitudMinEntropia debe ser un entero >= 8 (recibido: ${longitudMinEntropia}).`);
  }

  const desactivadas = new Set(reglasDesactivadas);
  const setValoresPermitidos = new Set(valoresPermitidos.filter((v) => typeof v === 'string'));
  const regexesPermitidas = compilarPatronesPermitidos(patronesPermitidos);
  const iniciosLinea = construirIndiceLineas(texto);
  const lineas = texto.split(/\r?\n/);
  const supresiones = respetarSupresiones ? extraerSupresionesPorLinea(lineas) : new Map();

  const candidatos = [];

  // 1. Llaves privadas PEM
  const regexPem = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g;
  for (const m of texto.matchAll(regexPem)) {
    candidatos.push(
      crearCandidato(
        'secreto-clave-privada-pem',
        m.index,
        m.index + m[0].length,
        m[0],
        'Encabezado de llave privada PEM detectado en texto plano.'
      )
    );
  }

  // 2. Tokens y llaves de proveedores nube / SaaS
  const regexNube =
    /\b(?:(?:AKIA|ASIA|AROA|AIDA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,82}|(?:sk|rk)_live_[0-9A-Za-z]{16,}|xox[baprs]-[0-9A-Za-z-]{10,48}|SG\.[0-9A-Za-z_-]{22}\.[0-9A-Za-z_-]{43}|sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{24,})\b/g;
  for (const m of texto.matchAll(regexNube)) {
    candidatos.push(
      crearCandidato(
        'secreto-proveedor-nube',
        m.index,
        m.index + m[0].length,
        m[0],
        'Token o clave API de proveedor nube/SaaS expuesta.'
      )
    );
  }

  // 3. URIs de base de datos/broker con credenciales embebidas
  const regexUri =
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql):\/\/([^\s:/@]+):([^\s/@]+)@([^\s/?#]+)/gi;
  for (const m of texto.matchAll(regexUri)) {
    const usuario = m[1];
    const password = m[2];
    if (REGEX_PLACEHOLDER_SECRETO.test(password)) continue;
    const inicioCreds = m.index + m[0].indexOf(`${usuario}:${password}`);
    const valorCreds = `${usuario}:${password}`;
    candidatos.push(
      crearCandidato(
        'secreto-uri-credenciales',
        inicioCreds,
        inicioCreds + valorCreds.length,
        valorCreds,
        'URI de conexión incluye credenciales en texto plano antes de "@".'
      )
    );
  }

  // 4. JWT y cabeceras Authorization Bearer
  const regexJwt = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g;
  for (const m of texto.matchAll(regexJwt)) {
    candidatos.push(
      crearCandidato(
        'secreto-bearer-jwt',
        m.index,
        m.index + m[0].length,
        m[0],
        'Token JWT expuesto en texto plano.'
      )
    );
  }

  const regexBearer = /\bBearer\s+([^\s"'`,;)}\]]{16,})/gi;
  for (const m of texto.matchAll(regexBearer)) {
    const token = m[1];
    if (REGEX_PLACEHOLDER_SECRETO.test(token)) continue;
    const inicioToken = m.index + m[0].lastIndexOf(token);
    candidatos.push(
      crearCandidato(
        'secreto-bearer-jwt',
        inicioToken,
        inicioToken + token.length,
        token,
        'Credencial Authorization Bearer expuesta.'
      )
    );
  }

  // 5. Asignaciones literales de secretos en código / JSON / .env
  const regexAsignacionEntrecomillada =
    /(?:^|[\s,{;("'`])["']?(?:[A-Za-z0-9_]{0,32}?)(?:password|passwd|pwd|contrasena|contraseña|secret|api_?key|access_?token|refresh_?token|auth_?token|bearer_?token|private_?key|signing_?key|encryption_?key|master_?key)(?:[0-9]*)["']?\s*(?:=|:)\s*(["'`])([^\r\n]{4,160}?)\1/gi;
  for (const m of texto.matchAll(regexAsignacionEntrecomillada)) {
    const valor = m[2];
    if (REGEX_PLACEHOLDER_SECRETO.test(valor.trim())) continue;
    if (/^\s*$/.test(valor)) continue;
    const offsetValor = m[0].lastIndexOf(valor);
    const inicio = m.index + offsetValor;
    candidatos.push(
      crearCandidato(
        'secreto-asignacion-credencial',
        inicio,
        inicio + valor.length,
        valor,
        'Asignación literal de credencial o clave secreta detectada.'
      )
    );
  }

  const regexEnvSinComillas =
    /(?:^|\n)\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|APIKEY|TOKEN|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*([^\s#"'`\r\n]{6,160})/g;
  for (const m of texto.matchAll(regexEnvSinComillas)) {
    const valor = m[1];
    if (REGEX_PLACEHOLDER_SECRETO.test(valor)) continue;
    const offsetValor = m[0].lastIndexOf(valor);
    const inicio = m.index + offsetValor;
    candidatos.push(
      crearCandidato(
        'secreto-asignacion-credencial',
        inicio,
        inicio + valor.length,
        valor,
        'Variable de entorno con secreto literal sin referencia segura.'
      )
    );
  }

  // 6. Tarjetas de pago (Luhn-validadas + IIN conocido)
  const regexTarjeta = /(?<![\d.])(?:\d[ -]?){12,18}\d(?![\d.])/g;
  for (const m of texto.matchAll(regexTarjeta)) {
    const crudo = m[0].trim();
    const digitos = crudo.replace(/[\s-]/g, '');
    if (!PREFIJOS_TARJETA_CONOCIDOS.test(digitos)) continue;
    if (!validarTarjetaLuhn(digitos)) continue;
    candidatos.push(
      crearCandidato(
        'pii-tarjeta-pago-luhn',
        m.index,
        m.index + m[0].length,
        crudo,
        `Número de tarjeta de pago (${digitos.length} dígitos) validado con Luhn.`
      )
    );
  }

  // 7. CURP mexicana
  const regexCurp = /\b[A-Z][AEIOUX][A-Z]{2}\d{6}[HMX][A-Z]{2}[B-DF-HJ-NP-TV-Z]{3}[0-9A-Z]\d\b/gi;
  for (const m of texto.matchAll(regexCurp)) {
    if (!validarCurp(m[0], { verificarDigito: verificarDigitoCurp })) continue;
    candidatos.push(
      crearCandidato(
        'pii-curp-mx',
        m.index,
        m.index + m[0].length,
        m[0],
        'CURP mexicana válida expuesta en texto plano.'
      )
    );
  }

  // 8. US SSN
  const regexSsn = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
  for (const m of texto.matchAll(regexSsn)) {
    candidatos.push(
      crearCandidato(
        'pii-ssn-us',
        m.index,
        m.index + m[0].length,
        m[0],
        'Número de Seguro Social estadounidense (SSN) expuesto.'
      )
    );
  }

  // 9. RFC mexicano
  const regexRfc = /\b[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}\b/gi;
  for (const m of texto.matchAll(regexRfc)) {
    if (!validarRfc(m[0])) continue;
    candidatos.push(
      crearCandidato(
        'pii-rfc-mx',
        m.index,
        m.index + m[0].length,
        m[0],
        'RFC mexicano válido expuesto en texto plano.'
      )
    );
  }

  // 10. IBAN bancario internacional
  const regexIban = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/g;
  for (const m of texto.matchAll(regexIban)) {
    if (!validarIban(m[0])) continue;
    candidatos.push(
      crearCandidato(
        'pii-iban',
        m.index,
        m.index + m[0].length,
        m[0],
        'Código bancario IBAN válido (Mod-97) expuesto.'
      )
    );
  }

  // 11. Correo electrónico
  const regexEmail = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g;
  for (const m of texto.matchAll(regexEmail)) {
    candidatos.push(
      crearCandidato(
        'pii-correo-electronico',
        m.index,
        m.index + m[0].length,
        m[0],
        'Correo electrónico detectado en texto plano.'
      )
    );
  }

  // 12. Teléfono internacional
  const regexTelefono =
    /(?<!\w)\+[1-9]\d{0,2}[\s.-]?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{4}(?!\w)/g;
  for (const m of texto.matchAll(regexTelefono)) {
    const digitos = m[0].replace(/\D/g, '');
    if (digitos.length < 10 || digitos.length > 15) continue;
    candidatos.push(
      crearCandidato(
        'pii-telefono-internacional',
        m.index,
        m.index + m[0].length,
        m[0],
        'Número telefónico internacional expuesto en texto plano.'
      )
    );
  }

  // 13. Fugas en sentencias de log o trazas estructuradas
  const regexLogLlama =
    /\b(?:console|logger|log)\.(?:log|info|warn|error|debug|trace)\s*\([^\r\n]{0,180}?\b(password|passwd|pwd|secret|client_secret|api_key|apikey|access_token|refresh_token|jwt_secret|auth_token|authorization|set-cookie|cookie|curp|rfc|ssn|credit_?card|numero_?tarjeta|cvv|process\.env)\b/gi;
  const regexLogTraza =
    /(?:"(?:level|severity)"\s*:\s*"(?:info|debug|warn|error)"|(?:^|\s)(?:\[(?:INFO|DEBUG|WARN|ERROR)\]|(?:INFO|DEBUG|WARN|ERROR)\s+[A-Za-z0-9._-]+(?:\s*[:|-])))[^\r\n]{0,180}?\b(password|passwd|pwd|secret|client_secret|api_key|apikey|access_token|refresh_token|jwt_secret|auth_token|authorization|set-cookie|cookie|curp|rfc|ssn|credit_?card|numero_?tarjeta|cvv|process\.env)\b/g;

  for (const regexLog of [regexLogLlama, regexLogTraza]) {
    for (const m of texto.matchAll(regexLog)) {
      const campo = m[1];
      candidatos.push(
        crearCandidato(
          'log-leak-sensible',
          m.index,
          m.index + m[0].length,
          m[0],
          `Posible fuga de campo sensible "${campo}" en sentencia o traza de log.`,
          { campo }
        )
      );
    }
  }

  // 14. Detector de entropía Shannon para secretos opacos no tipados
  if (detectarEntropia && !desactivadas.has('secreto-entropia-alta')) {
    const regexTokens = new RegExp(
      `(?<![A-Za-z0-9+/_=-])[A-Za-z0-9+/_-]{${longitudMinEntropia},160}={0,2}(?![A-Za-z0-9+/_=-])`,
      'g'
    );
    for (const m of texto.matchAll(regexTokens)) {
      const token = m[0];
      if (REGEX_PLACEHOLDER_SECRETO.test(token)) continue;
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) continue;
      if (/^[A-Za-z]+$/.test(token) || /^\d+$/.test(token)) continue;
      if (esSecuenciaAlfabetaOIdentificador(token)) continue;
      if (contextoPareceHashOIdentificador(texto, m.index, m.index + token.length)) continue;

      const { clases, tieneDigito, esHexPuro } = clasificarClasesCaracteres(token);
      if (esHexPuro && token.length < 32) continue;
      if (!esHexPuro && !tieneDigito && clases < 3) continue;

      const entropia = calcularEntropiaShannon(token);
      if (entropia < umbralEntropia) continue;

      candidatos.push(
        crearCandidato(
          'secreto-entropia-alta',
          m.index,
          m.index + token.length,
          token,
          `Token opaco de ${token.length} caracteres con alta entropía Shannon (${entropia} bits/carácter).`,
          { entropiaShannon: entropia, longitud: token.length }
        )
      );
    }
  }

  // Filtrar reglas desactivadas, allowlist y supresiones por línea, luego ordenar por prioridad
  const filtrados = [];
  for (const cand of candidatos) {
    if (desactivadas.has(cand.regla)) continue;
    if (esValorPermitido(cand.valorCrudo, setValoresPermitidos, regexesPermitidas)) continue;
    const pos = ubicarLineaColumna(iniciosLinea, cand.inicio);
    if (respetarSupresiones && estaSuprimidoPorLinea(supresiones, pos.linea, cand.regla)) continue;
    filtrados.push({ ...cand, linea: pos.linea, columna: pos.columna });
  }

  filtrados.sort((a, b) => {
    const prioA = INDICE_PRIORIDAD_REGLA.get(a.regla) ?? 99;
    const prioB = INDICE_PRIORIDAD_REGLA.get(b.regla) ?? 99;
    if (prioA !== prioB) return prioA - prioB;
    if (a.inicio !== b.inicio) return a.inicio - b.inicio;
    return b.fin - b.inicio - (a.fin - a.inicio);
  });

  const aceptados = [];
  for (const cand of filtrados) {
    const colisiona = aceptados.some((prev) => seSuperponen(prev, cand) && esMismoTipoOConflicto(prev, cand));
    if (!colisiona) {
      aceptados.push(cand);
    }
  }

  aceptados.sort((a, b) => a.inicio - b.inicio || a.regla.localeCompare(b.regla));

  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;
  const conteoPorRegla = {};
  const conteoPorCategoria = { secreto: 0, pii: 0, 'log-leak': 0 };

  const hallazgos = aceptados.map((item) => {
    const meta = REGLAS_PRIVACIDAD[item.regla];
    if (meta.severidad === 'critica') criticas += 1;
    else if (meta.severidad === 'alta') altas += 1;
    else if (meta.severidad === 'media') medias += 1;
    else bajas += 1;

    penalizacionTotal += meta.penalizacion;
    conteoPorRegla[meta.id] = (conteoPorRegla[meta.id] ?? 0) + 1;
    conteoPorCategoria[meta.categoria] = (conteoPorCategoria[meta.categoria] ?? 0) + 1;

    return {
      regla: meta.id,
      categoria: meta.categoria,
      severidad: meta.severidad,
      penalizacion: meta.penalizacion,
      linea: item.linea,
      columna: item.columna,
      inicio: item.inicio,
      fin: item.fin,
      archivo,
      muestraEnmascarada: enmascararValor(item.valorCrudo),
      detalle: item.detalle,
      sugerencia: meta.sugerencia,
      ...(item.metadata ? { metadata: item.metadata } : {}),
    };
  });

  const puntajePrivacidad = Math.max(0, Math.min(100, 100 - penalizacionTotal));

  return {
    archivo,
    totalLineas: texto.length === 0 ? 0 : lineas.length,
    caracteres: texto.length,
    puntajePrivacidad,
    clasificacion: clasificarPuntajePrivacidad(puntajePrivacidad),
    libreDeFugas: criticas === 0 && altas === 0,
    resumenHallazgos: {
      total: hallazgos.length,
      criticas,
      altas,
      medias,
      bajas,
    },
    conteoPorCategoria,
    conteoPorRegla,
    hallazgos,
  };
}

const ESTILOS_REDACCION = new Set(['etiqueta', 'mascara', 'hash']);

const DIRECTORIOS_IGNORADOS_PRIVACIDAD = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
]);

const EXTENSIONES_BINARIAS_IGNORADAS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svgz',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.pdf', '.zip', '.gz', '.tar', '.7z',
  '.exe', '.dll', '.so', '.dylib', '.bin',
  '.lock', '.db', '.sqlite', '.sqlite3',
  '.mp4', '.mp3', '.wav',
]);

const ARCHIVOS_IGNORADOS_DEFECTO = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  '.env.example',
  '.env.template',
  '.env.sample',
]);

function normalizarRutaPosix(ruta) {
  return ruta.replace(/\\/g, '/');
}

function esBufferBinario(buffer) {
  const limite = Math.min(buffer.length, 4096);
  for (let i = 0; i < limite; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function seleccionarSpansNoSolapados(hallazgos) {
  const ordenados = [...hallazgos].sort((a, b) => {
    if (a.inicio !== b.inicio) return a.inicio - b.inicio;
    return b.fin - b.inicio - (a.fin - a.inicio);
  });

  const seleccionados = [];
  let ultimoFin = -1;
  for (const h of ordenados) {
    if (h.inicio < ultimoFin) continue;
    seleccionados.push(h);
    ultimoFin = h.fin;
  }
  return seleccionados;
}

/**
 * Redacta secretos y PII detectados en un texto devolviendo una versión segura
 * lista para logs, reportes o diagnósticos sin alterar el código circundante.
 *
 * @param {string} texto
 * @param {object} [opciones]
 * @param {'etiqueta' | 'mascara' | 'hash'} [opciones.estilo='etiqueta']
 * @param {string[]} [opciones.categoriasRedactar=['secreto', 'pii']]
 * @param {string} [opciones.etiquetaFormato='[REDACTADO:{regla}]']
 */
export function redactarTextoSensible(texto, opciones = {}) {
  if (typeof texto !== 'string') {
    throw new TypeError('Se esperaba una cadena de texto para redactar.');
  }

  const {
    estilo = 'etiqueta',
    categoriasRedactar = ['secreto', 'pii'],
    etiquetaFormato = '[REDACTADO:{regla}]',
    ...opcionesAuditoria
  } = opciones;

  if (!ESTILOS_REDACCION.has(estilo)) {
    throw new RangeError(
      `Estilo de redacción inválido "${estilo}". Permitidos: etiqueta, mascara, hash.`
    );
  }
  if (!Array.isArray(categoriasRedactar)) {
    throw new TypeError('categoriasRedactar debe ser un arreglo de categorías.');
  }

  const reporte = auditarTextoPrivacidad(texto, opcionesAuditoria);
  const categoriasPermitidas = new Set(categoriasRedactar);
  const candidatos = reporte.hallazgos.filter((h) => categoriasPermitidas.has(h.categoria));
  const spans = seleccionarSpansNoSolapados(candidatos);

  const reemplazos = [];
  let cursor = 0;
  let salida = '';

  for (const h of spans) {
    salida += texto.slice(cursor, h.inicio);
    const original = texto.slice(h.inicio, h.fin);
    let sustituto;
    if (estilo === 'mascara') {
      sustituto = h.muestraEnmascarada;
    } else if (estilo === 'hash') {
      const digest = createHash('sha256').update(original, 'utf8').digest('hex').slice(0, 8);
      sustituto = `[HASH:${digest}]`;
    } else {
      sustituto = etiquetaFormato
        .replaceAll('{regla}', h.regla)
        .replaceAll('{categoria}', h.categoria);
    }

    salida += sustituto;
    reemplazos.push({
      regla: h.regla,
      categoria: h.categoria,
      linea: h.linea,
      columna: h.columna,
      inicio: h.inicio,
      fin: h.fin,
      reemplazo: sustituto,
    });
    cursor = h.fin;
  }

  salida += texto.slice(cursor);

  return {
    textoRedactado: salida,
    totalRedacciones: reemplazos.length,
    estilo,
    puntajePrivacidadOriginal: reporte.puntajePrivacidad,
    reemplazos,
    hallazgos: reporte.hallazgos,
  };
}

/**
 * Audita un archivo individual del sistema de archivos buscando fugas de secretos, PII o logs.
 *
 * @param {string} rutaArchivo
 * @param {object} [opciones]
 */
export function auditarArchivoPrivacidad(rutaArchivo, opciones = {}) {
  if (typeof rutaArchivo !== 'string' || rutaArchivo.trim() === '') {
    throw new TypeError('Se requiere una ruta de archivo válida para auditar privacidad.');
  }

  const rutaAbs = resolve(rutaArchivo);
  const info = statSync(rutaAbs);
  if (!info.isFile()) {
    throw new RangeError(`La ruta especificada no es un archivo regular: "${rutaArchivo}".`);
  }

  const nombreArchivo = opciones.archivo ?? normalizarRutaPosix(rutaArchivo);
  const buffer = readFileSync(rutaAbs);
  if (esBufferBinario(buffer)) {
    return {
      archivo: nombreArchivo,
      omitidoPorBinario: true,
      totalLineas: 0,
      caracteres: 0,
      puntajePrivacidad: 100,
      clasificacion: 'EXCELENTE',
      libreDeFugas: true,
      resumenHallazgos: { total: 0, criticas: 0, altas: 0, medias: 0, bajas: 0 },
      conteoPorCategoria: { secreto: 0, pii: 0, 'log-leak': 0 },
      conteoPorRegla: {},
      hallazgos: [],
    };
  }

  return auditarTextoPrivacidad(buffer.toString('utf8'), {
    ...opciones,
    archivo: nombreArchivo,
  });
}

/**
 * Audita recursivamente un directorio omitiendo artefactos binarios, dependencias y
 * archivos ignorados configurables, consolidando puntaje y hallazgos globales.
 *
 * @param {string} rutaDirectorio
 * @param {object} [opciones]
 * @param {string[]} [opciones.directoriosIgnorados=[]]
 * @param {string[]} [opciones.archivosIgnorados=[]]
 * @param {Array<RegExp | string>} [opciones.patronesIgnorados=[]]
 * @param {string[] | null} [opciones.extensionesIncluidas=null]
 * @param {number} [opciones.tamanoMaxBytes=1048576]
 */
export function auditarDirectorioPrivacidad(rutaDirectorio, opciones = {}) {
  if (typeof rutaDirectorio !== 'string' || rutaDirectorio.trim() === '') {
    throw new TypeError('Se requiere una ruta de directorio válida para auditar privacidad.');
  }

  const {
    directoriosIgnorados = [],
    archivosIgnorados = [],
    patronesIgnorados = [],
    extensionesIncluidas = null,
    tamanoMaxBytes = 1_048_576,
    ...opcionesAuditoria
  } = opciones;

  if (!Array.isArray(directoriosIgnorados) || !Array.isArray(archivosIgnorados)) {
    throw new TypeError('directoriosIgnorados y archivosIgnorados deben ser arreglos de cadenas.');
  }
  if (typeof tamanoMaxBytes !== 'number' || !Number.isFinite(tamanoMaxBytes) || tamanoMaxBytes <= 0) {
    throw new RangeError(`tamanoMaxBytes debe ser un número positivo (recibido: ${tamanoMaxBytes}).`);
  }

  const regexesIgnorados = compilarPatronesPermitidos(patronesIgnorados);
  const dirsIgnorados = new Set([...DIRECTORIOS_IGNORADOS_PRIVACIDAD, ...directoriosIgnorados]);
  const filesIgnorados = new Set([...ARCHIVOS_IGNORADOS_DEFECTO, ...archivosIgnorados]);
  const extsPermitidas = Array.isArray(extensionesIncluidas)
    ? new Set(
        extensionesIncluidas.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
      )
    : null;

  const raizAbsoluta = resolve(rutaDirectorio);
  const infoRaiz = statSync(raizAbsoluta);
  if (!infoRaiz.isDirectory()) {
    throw new RangeError(`La ruta especificada no es un directorio: "${rutaDirectorio}".`);
  }

  const reportes = [];
  let archivosOmitidos = 0;

  function explorar(dirActual) {
    const entradas = readdirSync(dirActual, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    for (const entrada of entradas) {
      const rutaAbs = join(dirActual, entrada.name);
      if (entrada.isDirectory()) {
        if (dirsIgnorados.has(entrada.name)) {
          archivosOmitidos += 1;
          continue;
        }
        explorar(rutaAbs);
        continue;
      }

      if (!entrada.isFile()) continue;

      const relPosix = normalizarRutaPosix(relative(raizAbsoluta, rutaAbs));
      const nombre = basename(entrada.name);
      const ext = extname(nombre).toLowerCase();

      if (
        filesIgnorados.has(nombre) ||
        filesIgnorados.has(relPosix) ||
        EXTENSIONES_BINARIAS_IGNORADAS.has(ext) ||
        (extsPermitidas !== null && !extsPermitidas.has(ext)) ||
        regexesIgnorados.some((re) => re.test(relPosix))
      ) {
        archivosOmitidos += 1;
        continue;
      }

      const st = statSync(rutaAbs);
      if (st.size > tamanoMaxBytes) {
        archivosOmitidos += 1;
        continue;
      }

      const rep = auditarArchivoPrivacidad(rutaAbs, {
        ...opcionesAuditoria,
        archivo: relPosix,
      });
      if (rep.omitidoPorBinario) {
        archivosOmitidos += 1;
        continue;
      }
      reportes.push(rep);
    }
  }

  explorar(raizAbsoluta);

  const hallazgos = [];
  const conteoPorRegla = {};
  const conteoPorCategoria = { secreto: 0, pii: 0, 'log-leak': 0 };
  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;
  let archivosConHallazgos = 0;

  for (const rep of reportes) {
    if (rep.resumenHallazgos.total > 0) {
      archivosConHallazgos += 1;
    }
    criticas += rep.resumenHallazgos.criticas;
    altas += rep.resumenHallazgos.altas;
    medias += rep.resumenHallazgos.medias;
    bajas += rep.resumenHallazgos.bajas;

    for (const [cat, val] of Object.entries(rep.conteoPorCategoria)) {
      conteoPorCategoria[cat] = (conteoPorCategoria[cat] ?? 0) + val;
    }
    for (const [regla, val] of Object.entries(rep.conteoPorRegla)) {
      conteoPorRegla[regla] = (conteoPorRegla[regla] ?? 0) + val;
    }
    for (const h of rep.hallazgos) {
      penalizacionTotal += h.penalizacion;
      hallazgos.push(h);
    }
  }

  const puntajePrivacidad = Math.max(0, Math.min(100, 100 - penalizacionTotal));

  return {
    directorio: normalizarRutaPosix(rutaDirectorio),
    totalArchivos: reportes.length,
    archivosOmitidos,
    archivosConHallazgos,
    puntajePrivacidad,
    clasificacion: clasificarPuntajePrivacidad(puntajePrivacidad),
    libreDeFugas: criticas === 0 && altas === 0,
    resumenHallazgos: {
      total: hallazgos.length,
      criticas,
      altas,
      medias,
      bajas,
    },
    conteoPorCategoria,
    conteoPorRegla,
    hallazgos,
    archivos: reportes.map((r) => ({
      archivo: r.archivo,
      puntajePrivacidad: r.puntajePrivacidad,
      resumenHallazgos: r.resumenHallazgos,
    })),
  };
}

/**
 * Evalúa la compuerta bloqueante CI de privacidad, PII y secretos sobre texto plano,
 * ruta de archivo/directorio o reporte ya auditado.
 *
 * @param {string | ReturnType<typeof auditarTextoPrivacidad> | ReturnType<typeof auditarDirectorioPrivacidad> | { texto?: string, archivo?: string, directorio?: string }} entrada
 * @param {object} [opciones]
 * @param {number} [opciones.minPuntaje=80]
 * @param {number} [opciones.maxCriticas=0]
 * @param {number} [opciones.maxAltas=0]
 * @param {number} [opciones.maxMedias=Infinity]
 * @param {number} [opciones.maxBajas=Infinity]
 * @param {number} [opciones.maxTotal=Infinity]
 * @param {number} [opciones.maxSecretos=Infinity]
 * @param {number} [opciones.maxPii=Infinity]
 * @param {number} [opciones.maxLogLeaks=Infinity]
 */
export function evaluarCompuertaPrivacidad(entrada, opciones = {}) {
  const {
    minPuntaje = 80,
    maxCriticas = 0,
    maxAltas = 0,
    maxMedias = Infinity,
    maxBajas = Infinity,
    maxTotal = Infinity,
    maxSecretos = Infinity,
    maxPii = Infinity,
    maxLogLeaks = Infinity,
    ...opcionesAuditoria
  } = opciones;

  if (typeof minPuntaje !== 'number' || !Number.isFinite(minPuntaje) || minPuntaje < 0 || minPuntaje > 100) {
    throw new RangeError(`minPuntaje debe estar entre 0 y 100 (recibido: ${minPuntaje}).`);
  }

  for (const [nombre, valor] of [
    ['maxCriticas', maxCriticas],
    ['maxAltas', maxAltas],
    ['maxMedias', maxMedias],
    ['maxBajas', maxBajas],
    ['maxTotal', maxTotal],
    ['maxSecretos', maxSecretos],
    ['maxPii', maxPii],
    ['maxLogLeaks', maxLogLeaks],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  let reporte;
  if (typeof entrada === 'string') {
    reporte = auditarTextoPrivacidad(entrada, opcionesAuditoria);
  } else if (esObjetoPlano(entrada)) {
    const esReporteYaAuditado =
      typeof entrada.puntajePrivacidad === 'number' &&
      esObjetoPlano(entrada.resumenHallazgos) &&
      Array.isArray(entrada.hallazgos);

    if (esReporteYaAuditado) {
      reporte = entrada;
    } else if (typeof entrada.directorio === 'string') {
      reporte = auditarDirectorioPrivacidad(entrada.directorio, opcionesAuditoria);
    } else if (typeof entrada.archivo === 'string') {
      reporte = auditarArchivoPrivacidad(entrada.archivo, opcionesAuditoria);
    } else if (typeof entrada.texto === 'string') {
      reporte = auditarTextoPrivacidad(entrada.texto, opcionesAuditoria);
    } else {
      throw new TypeError(
        'Objeto de entrada no reconocido para evaluarCompuertaPrivacidad: se esperaba reporte auditado o { texto | archivo | directorio }.'
      );
    }
  } else {
    throw new TypeError(
      'Se requiere texto, reporte auditado o descriptor { texto | archivo | directorio } para evaluarCompuertaPrivacidad.'
    );
  }

  const violaciones = [];

  if (reporte.puntajePrivacidad < minPuntaje) {
    violaciones.push(
      `Puntaje de privacidad (${reporte.puntajePrivacidad}/100) inferior al mínimo (${minPuntaje}/100).`
    );
  }
  if (reporte.resumenHallazgos.criticas > maxCriticas) {
    violaciones.push(
      `Hallazgos críticos de privacidad (${reporte.resumenHallazgos.criticas}) superan máximo permitido (${maxCriticas}).`
    );
  }
  if (reporte.resumenHallazgos.altas > maxAltas) {
    violaciones.push(
      `Hallazgos altos de privacidad (${reporte.resumenHallazgos.altas}) superan máximo permitido (${maxAltas}).`
    );
  }
  if (reporte.resumenHallazgos.medias > maxMedias) {
    violaciones.push(
      `Hallazgos medios de privacidad (${reporte.resumenHallazgos.medias}) superan máximo permitido (${maxMedias}).`
    );
  }
  if (reporte.resumenHallazgos.bajas > maxBajas) {
    violaciones.push(
      `Hallazgos bajos de privacidad (${reporte.resumenHallazgos.bajas}) superan máximo permitido (${maxBajas}).`
    );
  }
  if (reporte.resumenHallazgos.total > maxTotal) {
    violaciones.push(
      `Total de hallazgos (${reporte.resumenHallazgos.total}) supera máximo permitido (${maxTotal}).`
    );
  }
  if ((reporte.conteoPorCategoria.secreto ?? 0) > maxSecretos) {
    violaciones.push(
      `Secretos detectados (${reporte.conteoPorCategoria.secreto}) superan máximo permitido (${maxSecretos}).`
    );
  }
  if ((reporte.conteoPorCategoria.pii ?? 0) > maxPii) {
    violaciones.push(
      `Exposiciones PII (${reporte.conteoPorCategoria.pii}) superan máximo permitido (${maxPii}).`
    );
  }
  if ((reporte.conteoPorCategoria['log-leak'] ?? 0) > maxLogLeaks) {
    violaciones.push(
      `Fugas en logs (${reporte.conteoPorCategoria['log-leak']}) superan máximo permitido (${maxLogLeaks}).`
    );
  }

  return {
    aprobada: violaciones.length === 0,
    violaciones,
    umbrales: {
      minPuntaje,
      maxCriticas,
      maxAltas,
      maxMedias,
      maxBajas,
      maxTotal,
      maxSecretos,
      maxPii,
      maxLogLeaks,
    },
    reporte,
  };
}

/**
 * Formatea un reporte o evaluación de compuerta de privacidad, PII y secretos en
 * Markdown legible para comentarios de Pull Request y artefactos de CI.
 *
 * @param {ReturnType<typeof evaluarCompuertaPrivacidad> | ReturnType<typeof auditarTextoPrivacidad> | ReturnType<typeof auditarDirectorioPrivacidad>} entrada
 * @returns {string}
 */
export function formatearReportePrivacidadMarkdown(entrada) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError('Se requiere un reporte o evaluación de privacidad válida para formatear Markdown.');
  }

  const esEvaluacion = Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.reporte);
  const reporte = esEvaluacion ? entrada.reporte : entrada;
  const estado = esEvaluacion
    ? entrada.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.resumenHallazgos.criticas === 0 && reporte.resumenHallazgos.altas === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const lineas = [
    `## Auditoría de Privacidad, PII y Secretos — **${estado}**`,
    '',
  ];

  if (typeof reporte.directorio === 'string') {
    lineas.push(
      `- **Directorio:** \`${reporte.directorio}\` (${reporte.totalArchivos} archivos auditados · ${reporte.archivosOmitidos} omitidos · ${reporte.archivosConHallazgos} con hallazgos)`
    );
  } else if (typeof reporte.archivo === 'string') {
    lineas.push(`- **Archivo:** \`${reporte.archivo}\` (${reporte.totalLineas} líneas)`);
  } else {
    lineas.push(`- **Alcance:** Texto en memoria (${reporte.totalLineas} líneas)`);
  }

  lineas.push(
    `- **Puntaje de Privacidad:** ${reporte.puntajePrivacidad}/100 (${reporte.clasificacion})`,
    `- **Hallazgos:** ${reporte.resumenHallazgos.total} (${reporte.resumenHallazgos.criticas} críticas · ${reporte.resumenHallazgos.altas} altas · ${reporte.resumenHallazgos.medias} medias · ${reporte.resumenHallazgos.bajas} bajas)`,
    `- **Por Categoría:** ${reporte.conteoPorCategoria.secreto ?? 0} secretos · ${reporte.conteoPorCategoria.pii ?? 0} PII · ${reporte.conteoPorCategoria['log-leak'] ?? 0} fugas en logs`
  );

  if (esEvaluacion && Array.isArray(entrada.violaciones) && entrada.violaciones.length > 0) {
    lineas.push('', '### Violaciones de Compuerta', '');
    for (const v of entrada.violaciones) {
      lineas.push(`- ${v}`);
    }
  }

  if (Array.isArray(reporte.archivos)) {
    const conHallazgos = reporte.archivos.filter((a) => a.resumenHallazgos.total > 0);
    if (conHallazgos.length > 0) {
      lineas.push(
        '',
        '### Resumen por Archivo',
        '',
        '| Archivo | Puntaje | Total | Críticas | Altas | Medias | Bajas |',
        '|---|---:|---:|---:|---:|---:|---:|'
      );
      for (const a of conHallazgos.slice(0, 20)) {
        lineas.push(
          `| \`${a.archivo.replaceAll('|', '\\|')}\` | ${a.puntajePrivacidad}/100 | ${a.resumenHallazgos.total} | ${a.resumenHallazgos.criticas} | ${a.resumenHallazgos.altas} | ${a.resumenHallazgos.medias} | ${a.resumenHallazgos.bajas} |`
        );
      }
    }
  }

  if (Array.isArray(reporte.hallazgos) && reporte.hallazgos.length > 0) {
    lineas.push(
      '',
      '### Hallazgos Detectados',
      '',
      '| Ubicación | Categoría | Regla | Severidad | Muestra | Detalle |',
      '|---|---|---|---|---|---|'
    );
    for (const h of reporte.hallazgos.slice(0, 30)) {
      const ubicacion = `${h.archivo ?? 'entrada'}:${h.linea}:${h.columna}`;
      const muestra = h.muestraEnmascarada.replaceAll('|', '\\|');
      const detalle = h.detalle.replaceAll('|', '\\|');
      lineas.push(
        `| \`${ubicacion}\` | ${h.categoria} | \`${h.regla}\` | ${h.severidad.toUpperCase()} | \`${muestra}\` | ${detalle} |`
      );
    }
    if (reporte.hallazgos.length > 30) {
      lineas.push('', `_Se muestran los primeros 30 de ${reporte.hallazgos.length} hallazgos totales._`);
    }
  }

  return lineas.join('\n');
}

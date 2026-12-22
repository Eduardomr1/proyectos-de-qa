import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Auditor de Dependencias y Supply Chain (16.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para auditar `package.json` y
 * `package-lock.json` (v1/v2/v3), detectar scripts de ciclo de vida riesgosos y
 * hooks `hasInstallScript`, rangos de versión inseguros o no deterministas,
 * problemas de integridad en el lockfile (`integrity`, `sha1-`, `http://`,
 * desincronización semver), violaciones de política de licencias SPDX, problemas
 * de higiene del manifiesto y posibles ataques de typosquatting mediante
 * distancia de Levenshtein, con compuerta CI bloqueante y reporte Markdown.
 */

export const REGLAS_DEPENDENCIAS = Object.freeze({
  DEP001: Object.freeze({
    id: 'DEP001',
    nombre: 'scripts-ciclo-vida-riesgosos',
    categoria: 'ciclo-vida',
    severidad: 'critica',
    penalizacion: 25,
    descripcion:
      'Scripts de ciclo de vida (preinstall, install, postinstall, prepare) con patrones maliciosos/peligrosos (curl|wget | sh, eval, base64, powershell, exfiltración de process.env o descargas remotas) o dependencias en lockfile con hooks de instalación (hasInstallScript).',
    sugerencia:
      'Eliminar comandos remotos, ofuscados o de exfiltración en scripts de ciclo de vida, revisar dependencias con hasInstallScript y ejecutar instalaciones con --ignore-scripts en CI.',
  }),
  DEP002: Object.freeze({
    id: 'DEP002',
    nombre: 'rangos-version-inseguros',
    categoria: 'versionado',
    severidad: 'alta',
    penalizacion: 15,
    descripcion:
      'Rangos de versión inseguros o no deterministas (*, latest, >= sin cota superior, rangos x), URLs en texto plano (http:// o git+http://) o repositorios Git sin commit SHA fijado.',
    sugerencia:
      'Fijar versiones semver acotadas (^ / ~ / exactas), utilizar exclusivamente HTTPS y anclar referencias Git a un commit SHA completo de 40 caracteres hexadecimales.',
  }),
  DEP003: Object.freeze({
    id: 'DEP003',
    nombre: 'integridad-lockfile',
    categoria: 'integridad',
    severidad: 'alta',
    penalizacion: 15,
    descripcion:
      'Problemas de integridad o sincronización en package-lock.json: campo integrity faltante, algoritmo débil sha1-, URL resolved por http:// o versión instalada incompatible/desincronizada respecto a package.json.',
    sugerencia:
      'Regenerar package-lock.json con npm >= 9 para asegurar hashes SHA-512, orígenes HTTPS verificados y total sincronización con package.json.',
  }),
  DEP004: Object.freeze({
    id: 'DEP004',
    nombre: 'politica-licencias',
    categoria: 'licencias',
    severidad: 'alta',
    penalizacion: 15,
    descripcion:
      'Incumplimiento de política de licencias SPDX: licencia prohibida, fuera de la lista permitida, ausente o marcada como UNLICENSED en el paquete raíz o en dependencias del lockfile.',
    sugerencia:
      'Declarar una licencia SPDX válida compatible con el proyecto y sustituir dependencias con licencias restringidas o no declaradas.',
  }),
  DEP005: Object.freeze({
    id: 'DEP005',
    nombre: 'higiene-manifiesto',
    categoria: 'higiene',
    severidad: 'media',
    penalizacion: 8,
    descripcion:
      'Problemas de higiene del manifiesto: dependencias duplicadas simultáneamente en dependencies y devDependencies, o package.json sin campo engines definido.',
    sugerencia:
      'Declarar cada dependencia en una única sección (dependencies o devDependencies) y especificar engines.node para garantizar reproducibilidad del entorno.',
  }),
  DEP006: Object.freeze({
    id: 'DEP006',
    nombre: 'posible-typosquatting',
    categoria: 'typosquatting',
    severidad: 'alta',
    penalizacion: 22,
    descripcion:
      'Dependencia cuyo nombre se encuentra a distancia de Levenshtein = 1 de un paquete popular del ecosistema Node.js (posible ataque de typosquatting).',
    sugerencia:
      'Verificar la ortografía exacta del paquete, el mantenedor en npm y el historial de descargas antes de instalarlo o promoverlo a producción.',
  }),
});

const PAQUETES_POPULARES_NODE = Object.freeze([
  'express',
  'lodash',
  'react',
  'axios',
  'chalk',
  'vitest',
  'eslint',
  'typescript',
  'playwright',
  'webpack',
  'dotenv',
  'semver',
  'next',
  'fastify',
  'zod',
]);

const SCRIPTS_CICLO_VIDA = Object.freeze(['preinstall', 'install', 'postinstall', 'prepare']);

const SECCIONES_DEPENDENCIAS = Object.freeze([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]);

const ORDEN_SEVERIDAD = Object.freeze({
  critica: 4,
  alta: 3,
  media: 2,
  baja: 1,
});

const PATRONES_SCRIPT_PELIGROSO = Object.freeze([
  Object.freeze({
    id: 'pipe-remoto-a-shell',
    etiqueta: 'descarga remota canalizada a shell (curl/wget | sh)',
    regex:
      /\b(?:curl|wget)\b[^|;\n]*\|\s*(?:\/[\w/.-]+\/)?(?:sh|bash|zsh|dash|ksh|node|python3?|perl|powershell|pwsh|cmd)\b/i,
  }),
  Object.freeze({
    id: 'descarga-remota',
    etiqueta: 'descarga remota en script de ciclo de vida',
    regex:
      /\b(?:curl|wget|Invoke-WebRequest|iwr|certutil\s+-urlcache)\b|\b(?:fetch|https?\.get)\s*\(\s*['"`]https?:\/\//i,
  }),
  Object.freeze({
    id: 'ejecucion-dinamica-eval',
    etiqueta: 'ejecución dinámica (eval / Function / node -e)',
    regex: /\beval\s*\(|\beval\s+["'`$]|\bnew\s+Function\s*\(|\bnode\s+(?:-[a-zA-Z]*e|--eval)\b/i,
  }),
  Object.freeze({
    id: 'ofuscacion-base64',
    etiqueta: 'decodificación u ofuscación base64',
    regex: /\bbase64\b|Buffer\.from\([^)]*['"`]base64['"`]\)|\batob\s*\(/i,
  }),
  Object.freeze({
    id: 'ejecucion-powershell',
    etiqueta: 'invocación de PowerShell',
    regex: /\b(?:powershell|pwsh)(?:\.exe)?\b/i,
  }),
  Object.freeze({
    id: 'exfiltracion-entorno',
    etiqueta: 'acceso o exfiltración de variables de entorno (process.env / tokens)',
    regex:
      /\bprocess\.env\b|\$\{?(?:NPM_TOKEN|GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY|AWS_ACCESS_KEY_ID|CI_JOB_TOKEN|SECRET_KEY)\}?|\b(?:printenv|env)\b[^|;\n]*\|\s*(?:curl|wget|nc|netcat|base64)\b/i,
  }),
]);

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarRutaPosix(ruta) {
  return String(ruta).replaceAll('\\', '/');
}

function parsearEntradaJson(valor, nombreCampo) {
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    if (limpio === '') {
      throw new TypeError(`${nombreCampo} no puede ser una cadena vacía.`);
    }
    try {
      const parsed = JSON.parse(limpio);
      if (!esObjetoPlano(parsed)) {
        throw new TypeError(`${nombreCampo} debe ser un objeto JSON válido.`);
      }
      return parsed;
    } catch (err) {
      if (err instanceof TypeError) throw err;
      throw new SyntaxError(`${nombreCampo} contiene JSON inválido: ${err.message}`);
    }
  }
  if (!esObjetoPlano(valor)) {
    throw new TypeError(`${nombreCampo} debe ser un objeto plano o una cadena JSON.`);
  }
  return valor;
}

function normalizarListaStrings(valor, nombreOpcion) {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor)) {
    throw new TypeError(`${nombreOpcion} debe ser un arreglo de cadenas.`);
  }
  const resultado = [];
  for (const item of valor) {
    if (typeof item !== 'string') {
      throw new TypeError(`Todos los elementos de ${nombreOpcion} deben ser cadenas.`);
    }
    const limpio = item.trim();
    if (limpio !== '') resultado.push(limpio);
  }
  return resultado;
}

function clasificarPuntajeDependencias(puntaje) {
  if (puntaje >= 90) return 'excelente';
  if (puntaje >= 80) return 'buena';
  if (puntaje >= 60) return 'aceptable';
  if (puntaje >= 40) return 'debil';
  return 'critica';
}

/**
 * Calcula la distancia de edición de Levenshtein entre dos cadenas.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function calcularDistanciaLevenshtein(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    throw new TypeError('calcularDistanciaLevenshtein requiere dos argumentos de tipo string.');
  }
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let corta = a;
  let larga = b;
  if (corta.length > larga.length) {
    corta = b;
    larga = a;
  }

  const m = corta.length;
  const n = larga.length;
  let filaAnterior = new Uint32Array(m + 1);
  let filaActual = new Uint32Array(m + 1);

  for (let i = 0; i <= m; i += 1) {
    filaAnterior[i] = i;
  }

  for (let j = 1; j <= n; j += 1) {
    filaActual[0] = j;
    const charLarga = larga.charCodeAt(j - 1);
    for (let i = 1; i <= m; i += 1) {
      const costo = corta.charCodeAt(i - 1) === charLarga ? 0 : 1;
      const borrado = filaAnterior[i] + 1;
      const insercion = filaActual[i - 1] + 1;
      const sustitucion = filaAnterior[i - 1] + costo;
      let minimo = borrado < insercion ? borrado : insercion;
      if (sustitucion < minimo) minimo = sustitucion;
      filaActual[i] = minimo;
    }
    const tmp = filaAnterior;
    filaAnterior = filaActual;
    filaActual = tmp;
  }

  return filaAnterior[m];
}

function extraerNombrePaqueteDesdeRutaLock(rutaPaquete, info) {
  if (typeof info?.name === 'string' && info.name.trim() !== '') {
    return info.name.trim();
  }
  const normalizada = normalizarRutaPosix(rutaPaquete);
  const marcador = 'node_modules/';
  const ultimoIdx = normalizada.lastIndexOf(marcador);
  if (ultimoIdx === -1) return normalizada;
  return normalizada.slice(ultimoIdx + marcador.length);
}

function extraerPaquetesLockfile(packageLock) {
  const entradas = [];
  const topLevelMap = new Map();

  if (esObjetoPlano(packageLock.packages)) {
    for (const [rutaPaquete, info] of Object.entries(packageLock.packages)) {
      if (rutaPaquete === '' || !esObjetoPlano(info)) continue;
      if (info.link === true) continue;
      const nombre = extraerNombrePaqueteDesdeRutaLock(rutaPaquete, info);
      const entrada = {
        nombre,
        ruta: rutaPaquete,
        ubicacion: `package-lock.json#packages["${rutaPaquete}"]`,
        version: typeof info.version === 'string' ? info.version.trim() : null,
        resolved: typeof info.resolved === 'string' ? info.resolved.trim() : null,
        integrity: typeof info.integrity === 'string' ? info.integrity.trim() : null,
        hasInstallScript: info.hasInstallScript === true,
        license: extraerLicenciaDeObjeto(info),
        esTopLevel: rutaPaquete === `node_modules/${nombre}`,
      };
      entradas.push(entrada);
      if (entrada.esTopLevel) {
        topLevelMap.set(nombre, entrada);
      }
    }
    return { entradas, topLevelMap };
  }

  if (esObjetoPlano(packageLock.dependencies)) {
    function recorrerDeps(mapaDeps, prefijoRuta, nivel) {
      for (const [nombre, info] of Object.entries(mapaDeps)) {
        if (!esObjetoPlano(info)) continue;
        const ruta = prefijoRuta ? `${prefijoRuta}.dependencies.${nombre}` : `dependencies.${nombre}`;
        const entrada = {
          nombre,
          ruta,
          ubicacion: `package-lock.json#${ruta}`,
          version: typeof info.version === 'string' ? info.version.trim() : null,
          resolved: typeof info.resolved === 'string' ? info.resolved.trim() : null,
          integrity: typeof info.integrity === 'string' ? info.integrity.trim() : null,
          hasInstallScript: info.hasInstallScript === true,
          license: extraerLicenciaDeObjeto(info),
          esTopLevel: nivel === 0,
        };
        entradas.push(entrada);
        if (nivel === 0) {
          topLevelMap.set(nombre, entrada);
        }
        if (esObjetoPlano(info.dependencies)) {
          recorrerDeps(info.dependencies, ruta, nivel + 1);
        }
      }
    }
    recorrerDeps(packageLock.dependencies, '', 0);
  }

  return { entradas, topLevelMap };
}

function extraerLicenciaDeObjeto(obj) {
  if (!esObjetoPlano(obj)) return null;
  if (typeof obj.license === 'string') {
    const limpio = obj.license.trim();
    return limpio === '' ? null : limpio;
  }
  if (esObjetoPlano(obj.license) && typeof obj.license.type === 'string') {
    const limpio = obj.license.type.trim();
    return limpio === '' ? null : limpio;
  }
  if (Array.isArray(obj.licenses) && obj.licenses.length > 0) {
    const tipos = obj.licenses
      .map((l) => (typeof l === 'string' ? l.trim() : typeof l?.type === 'string' ? l.type.trim() : ''))
      .filter(Boolean);
    if (tipos.length > 0) return tipos.join(' OR ');
  }
  return null;
}

function coincideLicenciaToken(tokenLicencia, reglaLicencia) {
  const token = tokenLicencia.trim().toUpperCase();
  const regla = reglaLicencia.trim().toUpperCase();
  if (token === regla) return true;
  if (!regla.endsWith('-ONLY') && !regla.endsWith('-OR-LATER')) {
    if (token === `${regla}-ONLY` || token === `${regla}-OR-LATER`) return true;
  }
  return false;
}

function quitarParentesisExternos(expr) {
  let texto = expr.trim();
  while (texto.startsWith('(') && texto.endsWith(')')) {
    let profundidad = 0;
    let envuelveTodo = true;
    for (let i = 0; i < texto.length; i += 1) {
      if (texto[i] === '(') profundidad += 1;
      else if (texto[i] === ')') profundidad -= 1;
      if (profundidad === 0 && i < texto.length - 1) {
        envuelveTodo = false;
        break;
      }
    }
    if (!envuelveTodo) break;
    texto = texto.slice(1, -1).trim();
  }
  return texto;
}

function dividirOperadorNivelSuperior(expr, operador) {
  const partes = [];
  let profundidad = 0;
  let inicio = 0;
  const patron = ` ${operador} `;
  const upper = expr.toUpperCase();

  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') profundidad += 1;
    else if (ch === ')') profundidad = Math.max(0, profundidad - 1);
    else if (profundidad === 0 && upper.startsWith(patron, i)) {
      partes.push(expr.slice(inicio, i).trim());
      i += patron.length - 1;
      inicio = i + 1;
    }
  }
  if (partes.length === 0) return null;
  partes.push(expr.slice(inicio).trim());
  return partes.filter(Boolean);
}

function evaluarExpresionLicencia(expr, evaluadorHoja, modo) {
  const limpio = quitarParentesisExternos(expr);
  if (limpio === '') return false;

  const ramasOr = dividirOperadorNivelSuperior(limpio, 'OR');
  if (ramasOr && ramasOr.length > 1) {
    if (modo === 'prohibida') {
      return ramasOr.every((rama) => evaluarExpresionLicencia(rama, evaluadorHoja, modo));
    }
    return ramasOr.some((rama) => evaluarExpresionLicencia(rama, evaluadorHoja, modo));
  }

  const terminosAnd = dividirOperadorNivelSuperior(limpio, 'AND');
  if (terminosAnd && terminosAnd.length > 1) {
    if (modo === 'prohibida') {
      return terminosAnd.some((termino) => evaluarExpresionLicencia(termino, evaluadorHoja, modo));
    }
    return terminosAnd.every((termino) => evaluarExpresionLicencia(termino, evaluadorHoja, modo));
  }

  return evaluadorHoja(limpio);
}

function parsearSemver(texto) {
  if (typeof texto !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(texto.trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compararSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  const preA = a.prerelease;
  const preB = b.prerelease;
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const maxLen = Math.max(preA.length, preB.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i >= preA.length) return -1;
    if (i >= preB.length) return 1;
    const idA = preA[i];
    const idB = preB[i];
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const diff = Number.parseInt(idA, 10) - Number.parseInt(idB, 10);
      if (diff !== 0) return diff;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else if (idA !== idB) {
      return idA < idB ? -1 : 1;
    }
  }
  return 0;
}

function parsearVersionParcial(texto) {
  const match = /^v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    texto.trim()
  );
  if (!match) return null;
  const parseParte = (p) => (p === undefined || p === 'x' || p === 'X' || p === '*' ? null : Number.parseInt(p, 10));
  return {
    major: parseParte(match[1]),
    minor: parseParte(match[2]),
    patch: parseParte(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function cumpleComparadorSimple(version, token) {
  const limpio = token.trim();
  if (limpio === '' || limpio === '*' || limpio === 'x' || limpio === 'X') return true;

  if (limpio.startsWith('^')) {
    const base = parsearVersionParcial(limpio.slice(1));
    if (!base || base.major === null) return null;
    const inf = {
      major: base.major,
      minor: base.minor ?? 0,
      patch: base.patch ?? 0,
      prerelease: base.prerelease,
    };
    let sup;
    if (base.major > 0) {
      sup = { major: base.major + 1, minor: 0, patch: 0, prerelease: [] };
    } else if (base.minor !== null && base.minor > 0) {
      sup = { major: 0, minor: base.minor + 1, patch: 0, prerelease: [] };
    } else if (base.minor === null) {
      sup = { major: 1, minor: 0, patch: 0, prerelease: [] };
    } else if (base.patch !== null) {
      sup = { major: 0, minor: 0, patch: base.patch + 1, prerelease: [] };
    } else {
      sup = { major: 0, minor: 1, patch: 0, prerelease: [] };
    }
    return compararSemver(version, inf) >= 0 && compararSemver(version, sup) < 0;
  }

  if (limpio.startsWith('~')) {
    const base = parsearVersionParcial(limpio.slice(1));
    if (!base || base.major === null) return null;
    const inf = {
      major: base.major,
      minor: base.minor ?? 0,
      patch: base.patch ?? 0,
      prerelease: base.prerelease,
    };
    const sup =
      base.minor === null
        ? { major: base.major + 1, minor: 0, patch: 0, prerelease: [] }
        : { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [] };
    return compararSemver(version, inf) >= 0 && compararSemver(version, sup) < 0;
  }

  const opMatch = /^(>=|<=|>|<|=)\s*(.+)$/.exec(limpio);
  if (opMatch) {
    const op = opMatch[1];
    const base = parsearVersionParcial(opMatch[2]);
    if (!base || base.major === null) return null;
    const objetivo = {
      major: base.major,
      minor: base.minor ?? 0,
      patch: base.patch ?? 0,
      prerelease: base.prerelease,
    };
    const cmp = compararSemver(version, objetivo);
    if (op === '>=') return cmp >= 0;
    if (op === '<=') return cmp <= 0;
    if (op === '>') return cmp > 0;
    if (op === '<') return cmp < 0;
    return cmp === 0;
  }

  const parcial = parsearVersionParcial(limpio);
  if (!parcial) return null;
  if (parcial.major === null) return true;
  if (parcial.minor === null) return version.major === parcial.major;
  if (parcial.patch === null) return version.major === parcial.major && version.minor === parcial.minor;
  return compararSemver(version, parcial) === 0;
}

/**
 * Evalúa si una versión semver concreta satisface un rango declarado en package.json.
 * Devuelve `null` si el rango no es un especificador semver evaluable (p. ej. URL, git, file, latest).
 */
function satisfaceRangoSemver(versionInstalada, rangoDeclarado) {
  const version = parsearSemver(versionInstalada);
  if (!version || typeof rangoDeclarado !== 'string') return null;

  const rango = rangoDeclarado.trim();
  if (
    rango === '' ||
    rango === '*' ||
    /^latest$/i.test(rango) ||
    /^(?:https?|git(?:\+[a-z]+)?|file|link|workspace|npm|github|gitlab|bitbucket):/i.test(rango)
  ) {
    return null;
  }

  const alternativas = rango.split('||').map((s) => s.trim()).filter(Boolean);
  if (alternativas.length === 0) return null;

  let evaluable = false;
  for (const alt of alternativas) {
    const hyphenMatch = /^(.+?)\s+-\s+(.+)$/.exec(alt);
    if (hyphenMatch) {
      const izq = cumpleComparadorSimple(version, `>=${hyphenMatch[1].trim()}`);
      const der = cumpleComparadorSimple(version, `<=${hyphenMatch[2].trim()}`);
      if (izq === null || der === null) return null;
      evaluable = true;
      if (izq && der) return true;
      continue;
    }

    const tokens = alt
      .replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1')
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) continue;

    let cumpleAlt = true;
    for (const token of tokens) {
      const res = cumpleComparadorSimple(version, token);
      if (res === null) return null;
      evaluable = true;
      if (!res) {
        cumpleAlt = false;
        break;
      }
    }
    if (cumpleAlt) return true;
  }

  return evaluable ? false : null;
}

function esReferenciaGit(especificador) {
  return (
    /^git(?:\+(?:https?|ssh))?:\/\//i.test(especificador) ||
    /^(?:github|gitlab|bitbucket):/i.test(especificador) ||
    (/^https?:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+/i.test(especificador) &&
      (/\.git(?:$|#)/i.test(especificador) ||
        /^https?:\/\/(?:github\.com|gitlab\.com|bitbucket\.org)\/[^/\s]+\/[^/\s]+(?:#.*)?$/i.test(
          especificador
        )) &&
      !/\.(?:tgz|tar\.gz|zip)(?:\?.*)?$/i.test(especificador)) ||
    /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:#.+)?$/.test(especificador)
  );
}

function tieneCommitShaFijado(especificador) {
  return /#(?:commit:)?[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(especificador);
}

function auditarRangoVersion(especificador) {
  const valor = especificador.trim();

  if (valor === '' || valor === '*') {
    return {
      severidad: 'alta',
      penalizacion: 15,
      detalle: `Rango comodín no determinista ("${valor}") permite instalar cualquier versión mayor potencialmente incompatible o comprometida.`,
      sugerencia: 'Fijar una versión semver exacta o un rango acotado con ^ o ~.',
    };
  }

  if (/^latest$/i.test(valor)) {
    return {
      severidad: 'alta',
      penalizacion: 15,
      detalle: `Etiqueta mutable "${valor}" impide builds reproducibles y expone a actualizaciones inesperadas de supply chain.`,
      sugerencia: 'Sustituir "latest" por una versión semver concreta (p. ej. ^1.2.3).',
    };
  }

  if (/^(?:git\+)?http:\/\//i.test(valor)) {
    return {
      severidad: 'alta',
      penalizacion: 18,
      detalle: `Dependencia descargada mediante protocolo inseguro en texto plano ("${valor}"), vulnerable a ataques MITM.`,
      sugerencia: 'Migrar a un registro npm sobre HTTPS con verificación de integridad o a una URL HTTPS fijada por commit SHA.',
    };
  }

  if (esReferenciaGit(valor)) {
    if (!tieneCommitShaFijado(valor)) {
      return {
        severidad: 'alta',
        penalizacion: 15,
        detalle: `Dependencia Git ("${valor}") sin commit SHA inmutable de 40 caracteres; una rama o tag puede ser reescrito.`,
        sugerencia: 'Anclar la dependencia Git a un commit SHA completo (p. ej. #0123456789abcdef0123456789abcdef01234567).',
      };
    }
    return null;
  }

  const alternativas = valor.split('||').map((s) => s.trim());
  if (alternativas.some((alt) => /^>=/.test(alt) && !/</.test(alt))) {
    return {
      severidad: 'media',
      penalizacion: 10,
      detalle: `Rango abierto sin cota superior ("${valor}") acepta cualquier versión mayor futura sin validación previa.`,
      sugerencia: 'Acotar el rango con ^, ~ o añadir una cota superior explícita (p. ej. >=1.0.0 <2.0.0).',
    };
  }

  if (/^(?:v)?(?:\d+\.)*[xX*](?:\.[xX*])*$/.test(valor)) {
    return {
      severidad: 'media',
      penalizacion: 10,
      detalle: `Rango con comodín x ("${valor}") reduce la previsibilidad de resoluciones entre entornos.`,
      sugerencia: 'Reemplazar rangos con x/* por semver estándar (^M.m.p o ~M.m.p) o versión exacta.',
    };
  }

  return null;
}

/**
 * Audita dependencias y riesgos de supply chain en `package.json` y opcionalmente `package-lock.json`.
 *
 * @param {object} entrada
 * @param {object | string} entrada.packageJson
 * @param {object | string | null} [entrada.packageLock]
 * @param {object} [entrada.opciones]
 */
export function auditarDependencias({ packageJson, packageLock = null, opciones = {} } = {}) {
  const pkg = parsearEntradaJson(packageJson, 'packageJson');
  const lock = packageLock !== null && packageLock !== undefined
    ? parsearEntradaJson(packageLock, 'packageLock')
    : null;

  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const licenciasProhibidas = normalizarListaStrings(opciones.licenciasProhibidas, 'licenciasProhibidas');
  const licenciasPermitidas = normalizarListaStrings(opciones.licenciasPermitidas, 'licenciasPermitidas');
  const reglasDesactivadas = new Set(
    normalizarListaStrings(opciones.reglasDesactivadas, 'reglasDesactivadas').map((r) => r.toUpperCase())
  );
  const paquetesPopulares = opciones.paquetesPopulares !== undefined
    ? normalizarListaStrings(opciones.paquetesPopulares, 'paquetesPopulares').map((p) => p.toLowerCase())
    : PAQUETES_POPULARES_NODE;
  const paquetesPermitidosTyposquatting = new Set(
    normalizarListaStrings(
      opciones.paquetesPermitidosTyposquatting,
      'paquetesPermitidosTyposquatting'
    ).map((p) => p.toLowerCase())
  );

  const origen = typeof opciones.origen === 'string' && opciones.origen.trim() !== ''
    ? normalizarRutaPosix(opciones.origen.trim())
    : 'package.json';
  const origenLockfile = typeof opciones.origenLockfile === 'string' && opciones.origenLockfile.trim() !== ''
    ? normalizarRutaPosix(opciones.origenLockfile.trim())
    : 'package-lock.json';

  const nombreProyecto = typeof pkg.name === 'string' && pkg.name.trim() !== '' ? pkg.name.trim() : '(sin-nombre)';
  const versionProyecto = typeof pkg.version === 'string' && pkg.version.trim() !== '' ? pkg.version.trim() : '(sin-version)';
  const licenciaRaiz = extraerLicenciaDeObjeto(pkg);

  const hallazgos = [];
  const reglaActiva = (id) => !reglasDesactivadas.has(id);

  function registrarHallazgo({
    regla,
    severidad,
    penalizacion,
    paquete,
    ubicacion,
    detalle,
    evidencia,
    sugerencia,
  }) {
    if (!reglaActiva(regla)) return;
    const def = REGLAS_DEPENDENCIAS[regla];
    hallazgos.push({
      regla,
      nombreRegla: def.nombre,
      categoria: def.categoria,
      severidad: severidad ?? def.severidad,
      penalizacion: penalizacion ?? def.penalizacion,
      paquete,
      ubicacion,
      detalle,
      evidencia: evidencia ?? null,
      sugerencia: sugerencia ?? def.sugerencia,
    });
  }

  // --- DEP001: Scripts de ciclo de vida riesgosos en package.json ---
  let scriptsCicloVidaAnalizados = 0;
  if (esObjetoPlano(pkg.scripts)) {
    for (const nombreScript of SCRIPTS_CICLO_VIDA) {
      const comando = pkg.scripts[nombreScript];
      if (typeof comando !== 'string' || comando.trim() === '') continue;
      scriptsCicloVidaAnalizados += 1;

      const patronesDetectados = [];
      for (const patron of PATRONES_SCRIPT_PELIGROSO) {
        if (patron.regex.test(comando)) {
          patronesDetectados.push(patron);
        }
      }

      if (patronesDetectados.length > 0) {
        const etiquetas = patronesDetectados.map((p) => p.etiqueta).join('; ');
        registrarHallazgo({
          regla: 'DEP001',
          severidad: 'critica',
          penalizacion: 25,
          paquete: nombreProyecto,
          ubicacion: `${origen}#scripts.${nombreScript}`,
          detalle: `Script de ciclo de vida "${nombreScript}" contiene patrones de alto riesgo: ${etiquetas}.`,
          evidencia: comando,
        });
      }
    }
  }

  // --- Recolección de dependencias directas y auditoría DEP002 ---
  const secciones = {};
  const nombresDirectosUnicos = new Set();
  for (const seccion of SECCIONES_DEPENDENCIAS) {
    const mapa = esObjetoPlano(pkg[seccion]) ? pkg[seccion] : {};
    secciones[seccion] = mapa;
    for (const [nombreDep, rango] of Object.entries(mapa)) {
      nombresDirectosUnicos.add(nombreDep);
      if (typeof rango !== 'string') {
        registrarHallazgo({
          regla: 'DEP002',
          severidad: 'alta',
          penalizacion: 15,
          paquete: nombreDep,
          ubicacion: `${origen}#${seccion}.${nombreDep}`,
          detalle: `Especificador de versión inválido para "${nombreDep}" en ${seccion}.`,
          evidencia: String(rango),
        });
        continue;
      }

      const alertaRango = auditarRangoVersion(rango);
      if (alertaRango) {
        registrarHallazgo({
          regla: 'DEP002',
          severidad: alertaRango.severidad,
          penalizacion: alertaRango.penalizacion,
          paquete: nombreDep,
          ubicacion: `${origen}#${seccion}.${nombreDep}`,
          detalle: alertaRango.detalle,
          evidencia: rango,
          sugerencia: alertaRango.sugerencia,
        });
      }
    }
  }

  // --- DEP005: Dependencias duplicadas entre dependencies y devDependencies, y engines ausente ---
  for (const nombreDep of Object.keys(secciones.dependencies)) {
    if (Object.hasOwn(secciones.devDependencies, nombreDep)) {
      registrarHallazgo({
        regla: 'DEP005',
        severidad: 'media',
        penalizacion: 8,
        paquete: nombreDep,
        ubicacion: `${origen}#dependencies+devDependencies.${nombreDep}`,
        detalle: `La dependencia "${nombreDep}" está declarada simultáneamente en dependencies (${secciones.dependencies[nombreDep]}) y devDependencies (${secciones.devDependencies[nombreDep]}).`,
        evidencia: `dependencies: ${secciones.dependencies[nombreDep]} | devDependencies: ${secciones.devDependencies[nombreDep]}`,
        sugerencia: 'Conservar el paquete únicamente en dependencies si se requiere en tiempo de ejecución, o solo en devDependencies si es herramienta de desarrollo.',
      });
    }
  }

  const tieneEnginesValido =
    esObjetoPlano(pkg.engines) &&
    Object.values(pkg.engines).some((v) => typeof v === 'string' && v.trim() !== '');
  if (!tieneEnginesValido) {
    registrarHallazgo({
      regla: 'DEP005',
      severidad: 'baja',
      penalizacion: 5,
      paquete: nombreProyecto,
      ubicacion: `${origen}#engines`,
      detalle: 'El manifiesto package.json no declara el campo "engines" (p. ej. engines.node).',
      evidencia: null,
      sugerencia: 'Declarar "engines": { "node": ">=22.0.0" } para estandarizar el runtime en desarrollo y CI.',
    });
  }

  // --- Política de licencias (helper para DEP004) ---
  const licenciasDetectadas = {};
  function registrarLicencia(licencia) {
    const clave = licencia ?? '(ausente)';
    licenciasDetectadas[clave] = (licenciasDetectadas[clave] ?? 0) + 1;
  }

  function auditarLicencia(licencia, paquete, ubicacion) {
    registrarLicencia(licencia);

    if (!licencia || /^UNLICENSED$/i.test(licencia.trim())) {
      const esUnlicensed = Boolean(licencia && /^UNLICENSED$/i.test(licencia.trim()));
      registrarHallazgo({
        regla: 'DEP004',
        severidad: 'media',
        penalizacion: 10,
        paquete,
        ubicacion,
        detalle: esUnlicensed
          ? `El paquete "${paquete}" está marcado como "UNLICENSED", sin permisos estándar de redistribución.`
          : `El paquete "${paquete}" no declara licencia SPDX.`,
        evidencia: licencia ?? '(ausente)',
      });
      return;
    }

    if (licenciasProhibidas.length > 0) {
      const esProhibida = evaluarExpresionLicencia(
        licencia,
        (token) => licenciasProhibidas.some((proh) => coincideLicenciaToken(token, proh)),
        'prohibida'
      );
      if (esProhibida) {
        registrarHallazgo({
          regla: 'DEP004',
          severidad: 'alta',
          penalizacion: 15,
          paquete,
          ubicacion,
          detalle: `La licencia "${licencia}" del paquete "${paquete}" incumple la lista de licencias prohibidas (${licenciasProhibidas.join(', ')}).`,
          evidencia: licencia,
        });
        return;
      }
    }

    if (licenciasPermitidas.length > 0) {
      const estaPermitida = evaluarExpresionLicencia(
        licencia,
        (token) => licenciasPermitidas.some((perm) => coincideLicenciaToken(token, perm)),
        'permitida'
      );
      if (!estaPermitida) {
        registrarHallazgo({
          regla: 'DEP004',
          severidad: 'alta',
          penalizacion: 15,
          paquete,
          ubicacion,
          detalle: `La licencia "${licencia}" del paquete "${paquete}" no figura en la lista de licencias permitidas (${licenciasPermitidas.join(', ')}).`,
          evidencia: licencia,
        });
      }
    }
  }

  // Auditar licencia del paquete raíz
  auditarLicencia(licenciaRaiz, nombreProyecto, `${origen}#license`);

  // --- Auditoría de package-lock.json (DEP001 hasInstallScript, DEP003, DEP004) ---
  let totalPaquetesLockfile = 0;
  const nombresLockfile = new Set();

  if (lock !== null) {
    const { entradas, topLevelMap } = extraerPaquetesLockfile(lock);
    totalPaquetesLockfile = entradas.length;

    for (const entrada of entradas) {
      nombresLockfile.add(entrada.nombre);

      if (entrada.hasInstallScript) {
        registrarHallazgo({
          regla: 'DEP001',
          severidad: 'alta',
          penalizacion: 15,
          paquete: entrada.nombre,
          ubicacion: entrada.ubicacion,
          detalle: `La dependencia "${entrada.nombre}@${entrada.version ?? '?'}" declara hasInstallScript=true en el lockfile, ejecutando código arbitrario durante npm install.`,
          evidencia: 'hasInstallScript: true',
        });
      }

      if (!entrada.integrity) {
        registrarHallazgo({
          regla: 'DEP003',
          severidad: 'alta',
          penalizacion: 15,
          paquete: entrada.nombre,
          ubicacion: entrada.ubicacion,
          detalle: `Falta el campo "integrity" para "${entrada.nombre}@${entrada.version ?? '?'}" en package-lock.json.`,
          evidencia: 'integrity: (ausente)',
        });
      } else if (/^(?:sha1|md5)-/i.test(entrada.integrity)) {
        registrarHallazgo({
          regla: 'DEP003',
          severidad: 'alta',
          penalizacion: 15,
          paquete: entrada.nombre,
          ubicacion: entrada.ubicacion,
          detalle: `El paquete "${entrada.nombre}@${entrada.version ?? '?'}" utiliza un algoritmo de integridad débil (${entrada.integrity.split('-')[0]}) en package-lock.json.`,
          evidencia: entrada.integrity,
        });
      }

      if (entrada.resolved && /^http:\/\//i.test(entrada.resolved)) {
        registrarHallazgo({
          regla: 'DEP003',
          severidad: 'alta',
          penalizacion: 15,
          paquete: entrada.nombre,
          ubicacion: entrada.ubicacion,
          detalle: `La URL resolved de "${entrada.nombre}@${entrada.version ?? '?'}" utiliza HTTP sin cifrado (${entrada.resolved}).`,
          evidencia: entrada.resolved,
        });
      }

      auditarLicencia(entrada.license, entrada.nombre, `${entrada.ubicacion}.license`);
    }

    // Sincronización de versiones package.json vs package-lock.json
    const seccionesSincronizar = ['dependencies', 'devDependencies', 'optionalDependencies'];
    const verificadosSync = new Set();
    for (const seccion of seccionesSincronizar) {
      for (const [nombreDep, rango] of Object.entries(secciones[seccion])) {
        const claveSync = `${seccion}:${nombreDep}`;
        if (verificadosSync.has(claveSync)) continue;
        verificadosSync.add(claveSync);

        const instalado = topLevelMap.get(nombreDep);
        if (!instalado) {
          if (seccion !== 'optionalDependencies') {
            registrarHallazgo({
              regla: 'DEP003',
              severidad: 'media',
              penalizacion: 10,
              paquete: nombreDep,
              ubicacion: `${origen}#${seccion}.${nombreDep}`,
              detalle: `La dependencia "${nombreDep}" (${rango}) declarada en ${seccion} no se encuentra resuelta en package-lock.json (lockfile desincronizado).`,
              evidencia: `package.json: ${rango} | lockfile: (ausente)`,
            });
          }
          continue;
        }

        if (instalado.version && typeof rango === 'string') {
          const compatible = satisfaceRangoSemver(instalado.version, rango);
          if (compatible === false) {
            registrarHallazgo({
              regla: 'DEP003',
              severidad: 'media',
              penalizacion: 10,
              paquete: nombreDep,
              ubicacion: instalado.ubicacion,
              detalle: `Versión instalada de "${nombreDep}" en lockfile (${instalado.version}) incompatible con el rango declarado en package.json (${rango}).`,
              evidencia: `package.json: ${rango} | lockfile: ${instalado.version}`,
            });
          }
        }
      }
    }
  }

  // --- DEP006: Detección de posible typosquatting (distancia de Levenshtein = 1) ---
  const setPopulares = new Set(paquetesPopulares);
  const nombresEvaluarTyposquatting = new Map();
  for (const seccion of SECCIONES_DEPENDENCIAS) {
    for (const nombreDep of Object.keys(secciones[seccion])) {
      if (!nombresEvaluarTyposquatting.has(nombreDep)) {
        nombresEvaluarTyposquatting.set(nombreDep, `${origen}#${seccion}.${nombreDep}`);
      }
    }
  }
  for (const nombreLock of nombresLockfile) {
    if (!nombresEvaluarTyposquatting.has(nombreLock)) {
      nombresEvaluarTyposquatting.set(nombreLock, `${origenLockfile}#${nombreLock}`);
    }
  }

  for (const [nombreDep, ubicacion] of nombresEvaluarTyposquatting.entries()) {
    const lower = nombreDep.toLowerCase();
    if (setPopulares.has(lower) || paquetesPermitidosTyposquatting.has(lower)) continue;

    for (const popular of paquetesPopulares) {
      if (Math.abs(lower.length - popular.length) > 1) continue;
      if (calcularDistanciaLevenshtein(lower, popular) === 1) {
        registrarHallazgo({
          regla: 'DEP006',
          severidad: 'alta',
          penalizacion: 22,
          paquete: nombreDep,
          ubicacion,
          detalle: `El paquete "${nombreDep}" tiene distancia de Levenshtein = 1 respecto al paquete popular "${popular}" (posible typosquatting).`,
          evidencia: `${nombreDep} ≈ ${popular} (distancia = 1)`,
        });
        break;
      }
    }
  }

  // Orden determinista de hallazgos
  hallazgos.sort((a, b) => {
    const diffSev = (ORDEN_SEVERIDAD[b.severidad] ?? 0) - (ORDEN_SEVERIDAD[a.severidad] ?? 0);
    if (diffSev !== 0) return diffSev;
    const diffRegla = a.regla.localeCompare(b.regla);
    if (diffRegla !== 0) return diffRegla;
    const diffPaq = a.paquete.localeCompare(b.paquete);
    if (diffPaq !== 0) return diffPaq;
    return a.ubicacion.localeCompare(b.ubicacion);
  });

  const conteoPorRegla = {
    DEP001: 0,
    DEP002: 0,
    DEP003: 0,
    DEP004: 0,
    DEP005: 0,
    DEP006: 0,
  };
  const conteoPorCategoria = {
    'ciclo-vida': 0,
    versionado: 0,
    integridad: 0,
    licencias: 0,
    higiene: 0,
    typosquatting: 0,
  };
  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;

  for (const h of hallazgos) {
    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
    conteoPorCategoria[h.categoria] = (conteoPorCategoria[h.categoria] ?? 0) + 1;
    penalizacionTotal += h.penalizacion;
    if (h.severidad === 'critica') criticas += 1;
    else if (h.severidad === 'alta') altas += 1;
    else if (h.severidad === 'media') medias += 1;
    else bajas += 1;
  }

  const puntajeDependencias = Math.max(0, Math.min(100, Math.round(100 - penalizacionTotal)));

  return {
    proyecto: {
      nombre: nombreProyecto,
      version: versionProyecto,
      licencia: licenciaRaiz,
      engines: esObjetoPlano(pkg.engines) ? { ...pkg.engines } : null,
      origen,
      origenLockfile: lock !== null ? origenLockfile : null,
    },
    tieneLockfile: lock !== null,
    lockfileVersion: lock !== null ? (lock.lockfileVersion ?? null) : null,
    puntajeDependencias,
    clasificacion: clasificarPuntajeDependencias(puntajeDependencias),
    seguro: criticas === 0 && altas === 0,
    metricas: {
      totalDependencies: Object.keys(secciones.dependencies).length,
      totalDevDependencies: Object.keys(secciones.devDependencies).length,
      totalOptionalDependencies: Object.keys(secciones.optionalDependencies).length,
      totalPeerDependencies: Object.keys(secciones.peerDependencies).length,
      totalDependenciasDirectas: nombresDirectosUnicos.size,
      totalPaquetesLockfile,
      scriptsCicloVidaAnalizados,
      licenciasDetectadas,
    },
    resumenHallazgos: {
      total: hallazgos.length,
      criticas,
      altas,
      medias,
      bajas,
    },
    conteoPorRegla,
    conteoPorCategoria,
    hallazgos,
  };
}

/**
 * Audita un directorio de proyecto (o archivo `package.json` directo) y su
 * `package-lock.json` asociado (automático o explícito vía `opciones.lockfile`).
 *
 * @param {string} rutaDirectorio
 * @param {object} [opciones]
 */
export function auditarDirectorioDependencias(rutaDirectorio, opciones = {}) {
  if (typeof rutaDirectorio !== 'string' || rutaDirectorio.trim() === '') {
    throw new TypeError('rutaDirectorio debe ser una cadena de ruta no vacía.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const rutaAbs = resolve(rutaDirectorio);
  if (!existsSync(rutaAbs)) {
    throw new Error(`La ruta especificada no existe: "${rutaDirectorio}".`);
  }

  const info = statSync(rutaAbs);
  const esDir = info.isDirectory();
  const directorioBase = esDir ? rutaAbs : dirname(rutaAbs);
  const rutaPackageJson = esDir ? join(rutaAbs, 'package.json') : rutaAbs;

  if (!existsSync(rutaPackageJson)) {
    throw new Error(`No se encontró package.json en "${rutaDirectorio}".`);
  }

  const contenidoPkg = readFileSync(rutaPackageJson, 'utf8');

  const lockfileExplicito = opciones.lockfile ?? opciones.rutaLockfile ?? null;
  let rutaLockfile = null;
  let contenidoLock = null;

  if (lockfileExplicito !== null && lockfileExplicito !== undefined) {
    if (typeof lockfileExplicito !== 'string' || lockfileExplicito.trim() === '') {
      throw new TypeError('opciones.lockfile debe ser una ruta no vacía.');
    }
    rutaLockfile = resolve(lockfileExplicito);
    if (!existsSync(rutaLockfile)) {
      throw new Error(`No se encontró el archivo lockfile especificado: "${lockfileExplicito}".`);
    }
    contenidoLock = readFileSync(rutaLockfile, 'utf8');
  } else {
    const lockPorDefecto = join(directorioBase, 'package-lock.json');
    if (existsSync(lockPorDefecto)) {
      rutaLockfile = lockPorDefecto;
      contenidoLock = readFileSync(rutaLockfile, 'utf8');
    }
  }

  const { lockfile: _omitLock, rutaLockfile: _omitRutaLock, ...opcionesAuditoria } = opciones;

  const reporte = auditarDependencias({
    packageJson: contenidoPkg,
    packageLock: contenidoLock,
    opciones: {
      ...opcionesAuditoria,
      origen: normalizarRutaPosix(rutaPackageJson),
      origenLockfile: rutaLockfile ? normalizarRutaPosix(rutaLockfile) : null,
    },
  });

  return {
    ...reporte,
    directorio: normalizarRutaPosix(directorioBase),
    rutaPackageJson: normalizarRutaPosix(rutaPackageJson),
    rutaLockfile: rutaLockfile ? normalizarRutaPosix(rutaLockfile) : null,
  };
}

/**
 * Evalúa la compuerta bloqueante CI de dependencias y supply chain.
 *
 * @param {object} entrada Reporte de `auditarDependencias` / `auditarDirectorioDependencias` o descriptor `{ directorio | packageJson }`
 * @param {object} [opciones]
 */
export function evaluarCompuertaDependencias(entrada, opciones = {}) {
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const puntajeMinimo = opciones.puntajeMinimo ?? opciones.minPuntaje ?? 80;
  const {
    maxCriticas = 0,
    maxAltas = 0,
    maxMedias = Infinity,
    maxBajas = Infinity,
    maxTotal = Infinity,
    maxTyposquatting = Infinity,
    maxLicenciasIncumplidas = Infinity,
    puntajeMinimo: _pm,
    minPuntaje: _mp,
    ...opcionesAuditoria
  } = opciones;

  if (
    typeof puntajeMinimo !== 'number' ||
    !Number.isFinite(puntajeMinimo) ||
    puntajeMinimo < 0 ||
    puntajeMinimo > 100
  ) {
    throw new RangeError(`puntajeMinimo debe estar entre 0 y 100 (recibido: ${puntajeMinimo}).`);
  }

  for (const [nombre, valor] of [
    ['maxCriticas', maxCriticas],
    ['maxAltas', maxAltas],
    ['maxMedias', maxMedias],
    ['maxBajas', maxBajas],
    ['maxTotal', maxTotal],
    ['maxTyposquatting', maxTyposquatting],
    ['maxLicenciasIncumplidas', maxLicenciasIncumplidas],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  let reporte;
  if (esObjetoPlano(entrada)) {
    const esReporteAuditado =
      typeof entrada.puntajeDependencias === 'number' &&
      esObjetoPlano(entrada.resumenHallazgos) &&
      Array.isArray(entrada.hallazgos);

    if (esReporteAuditado) {
      reporte = entrada;
    } else if (typeof entrada.directorio === 'string') {
      reporte = auditarDirectorioDependencias(entrada.directorio, opcionesAuditoria);
    } else if (typeof entrada.ruta === 'string') {
      reporte = auditarDirectorioDependencias(entrada.ruta, opcionesAuditoria);
    } else if (entrada.packageJson !== undefined) {
      reporte = auditarDependencias({
        packageJson: entrada.packageJson,
        packageLock: entrada.packageLock ?? null,
        opciones: opcionesAuditoria,
      });
    } else {
      throw new TypeError(
        'Objeto de entrada no reconocido para evaluarCompuertaDependencias: se esperaba un reporte auditado o { directorio | ruta | packageJson }.'
      );
    }
  } else {
    throw new TypeError(
      'Se requiere un reporte de auditoría de dependencias o descriptor válido para evaluarCompuertaDependencias.'
    );
  }

  const violaciones = [];

  if (reporte.puntajeDependencias < puntajeMinimo) {
    violaciones.push(
      `Puntaje de dependencias y supply chain (${reporte.puntajeDependencias}/100) inferior al mínimo requerido (${puntajeMinimo}/100).`
    );
  }
  if (reporte.resumenHallazgos.criticas > maxCriticas) {
    violaciones.push(
      `Hallazgos críticos (${reporte.resumenHallazgos.criticas}) superan máximo permitido (${maxCriticas}).`
    );
  }
  if (reporte.resumenHallazgos.altas > maxAltas) {
    violaciones.push(
      `Hallazgos altos (${reporte.resumenHallazgos.altas}) superan máximo permitido (${maxAltas}).`
    );
  }
  if (reporte.resumenHallazgos.medias > maxMedias) {
    violaciones.push(
      `Hallazgos medios (${reporte.resumenHallazgos.medias}) superan máximo permitido (${maxMedias}).`
    );
  }
  if (reporte.resumenHallazgos.bajas > maxBajas) {
    violaciones.push(
      `Hallazgos bajos (${reporte.resumenHallazgos.bajas}) superan máximo permitido (${maxBajas}).`
    );
  }
  if (reporte.resumenHallazgos.total > maxTotal) {
    violaciones.push(
      `Total de hallazgos (${reporte.resumenHallazgos.total}) supera máximo permitido (${maxTotal}).`
    );
  }

  const conteosRegla = reporte.conteoPorRegla ?? {};
  if ((conteosRegla.DEP006 ?? 0) > maxTyposquatting) {
    violaciones.push(
      `Posibles ataques de typosquatting DEP006 (${conteosRegla.DEP006}) superan máximo permitido (${maxTyposquatting}).`
    );
  }
  if ((conteosRegla.DEP004 ?? 0) > maxLicenciasIncumplidas) {
    violaciones.push(
      `Incumplimientos de licencias DEP004 (${conteosRegla.DEP004}) superan máximo permitido (${maxLicenciasIncumplidas}).`
    );
  }

  return {
    aprobada: violaciones.length === 0,
    puntaje: reporte.puntajeDependencias,
    puntajeMinimo,
    violaciones,
    umbrales: {
      puntajeMinimo,
      minPuntaje: puntajeMinimo,
      maxCriticas,
      maxAltas,
      maxMedias,
      maxBajas,
      maxTotal,
      maxTyposquatting,
      maxLicenciasIncumplidas,
    },
    reporte,
  };
}

/**
 * Formatea en Markdown un reporte de auditoría de dependencias y opcionalmente
 * el resultado de su compuerta CI (`evaluarCompuertaDependencias`).
 *
 * Admite tanto `formatearReporteDependenciasMarkdown(reporte, compuerta)` como
 * `formatearReporteDependenciasMarkdown(evaluacionCompuerta)`.
 *
 * @param {object} entrada
 * @param {object | null} [compuerta]
 * @returns {string}
 */
export function formatearReporteDependenciasMarkdown(entrada, compuerta = null) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError(
      'Se requiere un reporte o evaluación de compuerta de dependencias válido para formatear Markdown.'
    );
  }

  const esEvaluacionDirecta =
    compuerta === null && Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.reporte);

  const reporte = esEvaluacionDirecta ? entrada.reporte : entrada;
  const evaluacion = esEvaluacionDirecta ? entrada : compuerta;

  if (!esObjetoPlano(reporte) || !esObjetoPlano(reporte.resumenHallazgos)) {
    throw new TypeError('El objeto recibido no corresponde a un reporte válido de auditoría de dependencias.');
  }

  if (evaluacion !== null && (!esObjetoPlano(evaluacion) || typeof evaluacion.aprobada !== 'boolean')) {
    throw new TypeError('El segundo argumento compuerta debe ser una evaluación válida de evaluarCompuertaDependencias.');
  }

  const estado = evaluacion
    ? evaluacion.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.resumenHallazgos.criticas === 0 && reporte.resumenHallazgos.altas === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const proy = reporte.proyecto ?? {};
  const met = reporte.metricas ?? {};
  const reglas = reporte.conteoPorRegla ?? {};

  const lineas = [
    `## Auditoría de Dependencias y Supply Chain — **${estado}**`,
    '',
    `- **Proyecto:** \`${proy.nombre ?? '(sin-nombre)'}@${proy.version ?? '(sin-version)'}\` · **Licencia:** \`${proy.licencia ?? 'ausente'}\``,
  ];

  if (typeof reporte.directorio === 'string') {
    lineas.push(`- **Directorio:** \`${reporte.directorio}\``);
  }

  lineas.push(
    `- **Lockfile:** ${reporte.tieneLockfile ? `presente (v${reporte.lockfileVersion ?? '?'}, ${met.totalPaquetesLockfile ?? 0} paquetes)` : 'no proporcionado'}`,
    `- **Dependencias directas:** ${met.totalDependenciasDirectas ?? 0} (${met.totalDependencies ?? 0} prod · ${met.totalDevDependencies ?? 0} dev · ${met.totalOptionalDependencies ?? 0} opcionales · ${met.totalPeerDependencies ?? 0} peer)`,
    `- **Puntaje de Supply Chain:** ${reporte.puntajeDependencias}/100 (${reporte.clasificacion})`,
    `- **Hallazgos:** ${reporte.resumenHallazgos.total} (${reporte.resumenHallazgos.criticas} críticas · ${reporte.resumenHallazgos.altas} altas · ${reporte.resumenHallazgos.medias} medias · ${reporte.resumenHallazgos.bajas} bajas)`,
    `- **Por Regla:** DEP001=${reglas.DEP001 ?? 0} · DEP002=${reglas.DEP002 ?? 0} · DEP003=${reglas.DEP003 ?? 0} · DEP004=${reglas.DEP004 ?? 0} · DEP005=${reglas.DEP005 ?? 0} · DEP006=${reglas.DEP006 ?? 0}`
  );

  if (evaluacion && Array.isArray(evaluacion.violaciones) && evaluacion.violaciones.length > 0) {
    lineas.push('', '### Violaciones de Compuerta', '');
    for (const v of evaluacion.violaciones) {
      lineas.push(`- ${v}`);
    }
  }

  if (Array.isArray(reporte.hallazgos) && reporte.hallazgos.length > 0) {
    lineas.push(
      '',
      '### Hallazgos Detectados',
      '',
      '| Regla | Severidad | Paquete | Ubicación | Detalle |',
      '|---|---|---|---|---|'
    );
    for (const h of reporte.hallazgos.slice(0, 40)) {
      const paquete = String(h.paquete ?? '—').replaceAll('|', '\\|');
      const ubicacion = String(h.ubicacion ?? '—').replaceAll('|', '\\|');
      const detalle = String(h.detalle ?? '').replaceAll('|', '\\|');
      lineas.push(
        `| \`${h.regla}\` | ${h.severidad.toUpperCase()} | \`${paquete}\` | \`${ubicacion}\` | ${detalle} |`
      );
    }
    if (reporte.hallazgos.length > 40) {
      lineas.push('', `_Se muestran los primeros 40 de ${reporte.hallazgos.length} hallazgos totales._`);
    }
  } else {
    lineas.push('', '_No se detectaron riesgos de supply chain en el manifiesto analizado._');
  }

  return lineas.join('\n');
}

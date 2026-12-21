/**
 * Auditor de Resiliencia de Red, Timeouts, Backoff Jitter y Circuit-Breaker (14.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para auditar clientes HTTP (`fetch`, `axios`,
 * `http.request`, `https.request`, `got`, `ky`) y políticas JSON/JS de resiliencia,
 * detectar ausencia o exceso de timeouts / `AbortController`, bucles o políticas de
 * reintentos infinitos o desbordados, backoff fijo sin jitter (*thundering herd*),
 * reintentos inseguros sobre métodos no idempotentes (`POST`/`PATCH`) sin
 * `Idempotency-Key`, y ausencia de *circuit breaker* o *fallback*.
 */

export const REGLAS_RESILIENCIA_RED = Object.freeze({
  'cliente-sin-timeout': Object.freeze({
    id: 'cliente-sin-timeout',
    categoria: 'timeout',
    severidad: 'critica',
    penalizacion: 25,
    descripcion:
      'Llamada HTTP (fetch, axios, http.request, got, ky) o política de cliente sin timeout positivo ni AbortController/AbortSignal.timeout.',
    sugerencia:
      'Configurar un timeout explícito (> 0 ms) o adjuntar signal: AbortSignal.timeout(ms) / AbortController.',
  }),
  'timeout-excesivo': Object.freeze({
    id: 'timeout-excesivo',
    categoria: 'timeout',
    severidad: 'media',
    penalizacion: 10,
    descripcion:
      'Timeout HTTP configurado por encima del presupuesto recomendado (maxTimeoutMs), reteniendo sockets bajo degradación.',
    sugerencia:
      'Reducir el timeout al presupuesto SLO del endpoint (p. ej. <= 30000 ms) y usar flujos asíncronos para tareas largas.',
  }),
  'reintentos-infinitos': Object.freeze({
    id: 'reintentos-infinitos',
    categoria: 'reintentos',
    severidad: 'critica',
    penalizacion: 28,
    descripcion:
      'Bucle, recursión o política de reintentos sin cota superior finita (Infinity, while (true) sin límite o recursión sin guardia).',
    sugerencia:
      'Imponer un máximo estricto de reintentos (p. ej. 2–5) y abortar cuando se agote el presupuesto de intentos o tiempo.',
  }),
  'reintentos-excesivos': Object.freeze({
    id: 'reintentos-excesivos',
    categoria: 'reintentos',
    severidad: 'alta',
    penalizacion: 15,
    descripcion:
      'Cantidad de reintentos configurada por encima del máximo permitido (maxReintentos), amplificando la carga en fallos parciales.',
    sugerencia:
      'Limitar maxRetries a un rango seguro (<= 5) combinado con backoff exponencial y jitter.',
  }),
  'backoff-sin-jitter': Object.freeze({
    id: 'backoff-sin-jitter',
    categoria: 'backoff',
    severidad: 'alta',
    penalizacion: 18,
    descripcion:
      'Política o bucle de reintentos con espera fija o determinista sin jitter aleatorio (riesgo de efecto manada / thundering herd).',
    sugerencia:
      'Aplicar backoff exponencial con Full Jitter o Decorrelated Jitter para dispersar las oleadas de reintentos.',
  }),
  'reintento-no-idempotente': Object.freeze({
    id: 'reintento-no-idempotente',
    categoria: 'idempotencia',
    severidad: 'critica',
    penalizacion: 25,
    descripcion:
      'Reintento automático habilitado sobre método no idempotente (POST o PATCH) sin cabecera Idempotency-Key ni guardia explícita.',
    sugerencia:
      'Excluir POST/PATCH de los reintentos o inyectar una cabecera única Idempotency-Key por operación.',
  }),
  'circuit-breaker-ausente': Object.freeze({
    id: 'circuit-breaker-ausente',
    categoria: 'circuit-breaker',
    severidad: 'alta',
    penalizacion: 16,
    descripcion:
      'Cliente HTTP o política de reintentos sin patrón Circuit Breaker (umbral de fallos, apertura y recuperación half-open).',
    sugerencia:
      'Integrar un disyuntor (CircuitBreaker / opossum / cockatiel) con failureThreshold y resetTimeoutMs.',
  }),
  'fallback-ausente': Object.freeze({
    id: 'fallback-ausente',
    categoria: 'fallback',
    severidad: 'media',
    penalizacion: 12,
    descripcion:
      'Llamada HTTP o política de resiliencia sin manejo de fallo try/catch ni estrategia de degradación controlada (fallback).',
    sugerencia:
      'Capturar errores de transporte y devolver una respuesta degradada segura, caché local o error de dominio controlado.',
  }),
});

const PALABRAS_CLAVE_DESPUES_REGEX = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'new',
  'await',
  'yield',
  'else',
  'of',
  'do',
  'export',
  'default',
]);

const OPERADORES_MULTI = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '...',
  '**=',
  '<<=',
  '>>=',
  '&&=',
  '||=',
  '??=',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '++',
  '--',
  '**',
  '<<',
  '>>',
  '&&',
  '||',
  '??',
  '?.',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
];

const METODOS_CLIENTE_HTTP = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
  'request',
]);

const METODOS_HTTP_VALIDOS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

const METODOS_NO_IDEMPOTENTES = new Set(['POST', 'PATCH']);

const CLIENTES_FABRICA_HTTP = new Set(['axios', 'got', 'ky']);
const WRAPPERS_REINTENTO = new Set([
  'axiosRetry',
  'pRetry',
  'retry',
  'withRetry',
  'retryAsync',
  'reintentar',
  'ejecutarConReintentos',
]);

const CLAVES_TIMEOUT = new Set([
  'timeout',
  'timeoutms',
  'timeout_ms',
  'requesttimeout',
  'requesttimeoutms',
  'connecttimeout',
  'connecttimeoutms',
  'sockettimeout',
  'sockettimeoutms',
  'abortsignal',
  'signal',
]);

const CLAVES_REINTENTOS = new Set([
  'retries',
  'maxretries',
  'max_retries',
  'reintentos',
  'maxreintentos',
  'limit',
  'attempts',
  'maxattempts',
  'retrycount',
]);

const CLAVES_INDICADOR_RED = new Set([
  ...CLAVES_TIMEOUT,
  ...CLAVES_REINTENTOS,
  'retry',
  'retrypolicy',
  'retryconfig',
  'backoff',
  'backoffms',
  'backoffstrategy',
  'retrydelay',
  'retrydelayms',
  'delayms',
  'basedelayms',
  'maxdelayms',
  'mintimeout',
  'maxtimeout',
  'jitter',
  'jittermode',
  'randomize',
  'circuitbreaker',
  'circuit_breaker',
  'breaker',
  'failurethreshold',
  'resettimeoutms',
  'halfopenafterms',
  'fallback',
  'onfallback',
  'degradedresponse',
  'httpclient',
  'baseurl',
  'url',
  'endpoint',
  'endpoints',
  'clientes',
  'clients',
  'politicas',
  'policies',
  'method',
  'methods',
  'retrymethods',
  'idempotencykey',
  'requireidempotencykey',
]);

const PRIORIDAD_REGLAS = Object.freeze([
  'cliente-sin-timeout',
  'reintentos-infinitos',
  'reintento-no-idempotente',
  'backoff-sin-jitter',
  'circuit-breaker-ausente',
  'reintentos-excesivos',
  'fallback-ausente',
  'timeout-excesivo',
]);

const INDICE_PRIORIDAD_REGLA = new Map(PRIORIDAD_REGLAS.map((id, idx) => [id, idx]));

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function clasificarPuntajeResiliencia(puntaje) {
  if (puntaje >= 90) return 'EXCELENTE';
  if (puntaje >= 75) return 'ACEPTABLE';
  if (puntaje >= 50) return 'OBSERVADO';
  return 'CRITICO';
}

function esInicioIdentificador(ch) {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_' ||
    ch === '$' ||
    ch.charCodeAt(0) > 127
  );
}

function esParteIdentificador(ch) {
  return esInicioIdentificador(ch) || (ch >= '0' && ch <= '9');
}

function esDigito(ch) {
  return ch >= '0' && ch <= '9';
}

function puedeIniciarRegex(tokens) {
  if (tokens.length === 0) return true;
  const ultimo = tokens[tokens.length - 1];
  if (ultimo.tipo === 'ident') {
    return PALABRAS_CLAVE_DESPUES_REGEX.has(ultimo.valor);
  }
  if (ultimo.tipo === 'numero' || ultimo.tipo === 'cadena' || ultimo.tipo === 'regex') {
    return false;
  }
  if (ultimo.tipo === 'puntuacion') {
    return ![')', ']', '}', '++', '--'].includes(ultimo.valor);
  }
  return true;
}

/**
 * Tokenizador léxico ligero para código fuente JS/TS sin dependencias externas.
 * Omite comentarios y separa cadenas, plantillas interpoladas, regex y símbolos.
 *
 * @param {string} codigo
 */
function tokenizarCodigoFuente(codigo) {
  const tokens = [];
  const pilaPlantillas = [];
  let i = 0;
  let linea = 1;
  let columna = 1;
  let profundidadLlaves = 0;

  function avanzar(cantidad = 1) {
    for (let k = 0; k < cantidad && i < codigo.length; k += 1) {
      if (codigo[i] === '\n') {
        linea += 1;
        columna = 1;
      } else {
        columna += 1;
      }
      i += 1;
    }
  }

  function leerCadena(comilla) {
    const inicioLinea = linea;
    const inicioColumna = columna;
    avanzar(1);
    let valor = '';
    while (i < codigo.length) {
      const ch = codigo[i];
      if (ch === '\\') {
        avanzar(1);
        if (i < codigo.length) {
          valor += codigo[i];
          avanzar(1);
        }
        continue;
      }
      if (ch === comilla) {
        avanzar(1);
        break;
      }
      valor += ch;
      avanzar(1);
    }
    tokens.push({ tipo: 'cadena', valor, linea: inicioLinea, columna: inicioColumna });
  }

  function leerSegmentoPlantilla(esContinuacion) {
    const inicioLinea = linea;
    const inicioColumna = columna;
    if (!esContinuacion) avanzar(1);
    let valor = '';
    let encontroInterpolacion = false;

    while (i < codigo.length) {
      const ch = codigo[i];
      if (ch === '\\') {
        avanzar(1);
        if (i < codigo.length) {
          valor += codigo[i];
          avanzar(1);
        }
        continue;
      }
      if (ch === '$' && codigo[i + 1] === '{') {
        encontroInterpolacion = true;
        avanzar(2);
        profundidadLlaves += 1;
        pilaPlantillas.push(profundidadLlaves);
        tokens.push({
          tipo: esContinuacion ? 'plantilla_medio' : 'plantilla_inicio',
          valor,
          esPlantilla: true,
          linea: inicioLinea,
          columna: inicioColumna,
        });
        return;
      }
      if (ch === '`') {
        avanzar(1);
        tokens.push({
          tipo: esContinuacion ? 'plantilla_fin' : 'cadena',
          valor,
          esPlantilla: true,
          linea: inicioLinea,
          columna: inicioColumna,
        });
        return;
      }
      valor += ch;
      avanzar(1);
    }

    if (valor.length > 0 || !encontroInterpolacion) {
      tokens.push({
        tipo: esContinuacion ? 'plantilla_fin' : 'cadena',
        valor,
        esPlantilla: true,
        linea: inicioLinea,
        columna: inicioColumna,
      });
    }
  }

  function leerRegex() {
    const inicioLinea = linea;
    const inicioColumna = columna;
    let raw = '/';
    avanzar(1);
    let enClase = false;

    while (i < codigo.length) {
      const ch = codigo[i];
      if (ch === '\\') {
        raw += ch;
        avanzar(1);
        if (i < codigo.length) {
          raw += codigo[i];
          avanzar(1);
        }
        continue;
      }
      if (ch === '[' && !enClase) enClase = true;
      else if (ch === ']' && enClase) enClase = false;
      else if (ch === '/' && !enClase) {
        raw += '/';
        avanzar(1);
        while (i < codigo.length && /[a-z]/i.test(codigo[i])) {
          raw += codigo[i];
          avanzar(1);
        }
        break;
      } else if (ch === '\n' || ch === '\r') {
        break;
      }
      raw += ch;
      avanzar(1);
    }

    tokens.push({ tipo: 'regex', valor: raw, linea: inicioLinea, columna: inicioColumna });
  }

  while (i < codigo.length) {
    const ch = codigo[i];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      avanzar(1);
      continue;
    }

    if (ch === '/' && codigo[i + 1] === '/') {
      while (i < codigo.length && codigo[i] !== '\n') avanzar(1);
      continue;
    }

    if (ch === '/' && codigo[i + 1] === '*') {
      avanzar(2);
      while (i < codigo.length && !(codigo[i] === '*' && codigo[i + 1] === '/')) avanzar(1);
      avanzar(2);
      continue;
    }

    if (ch === "'" || ch === '"') {
      leerCadena(ch);
      continue;
    }

    if (ch === '`') {
      leerSegmentoPlantilla(false);
      continue;
    }

    if (ch === '/' && puedeIniciarRegex(tokens)) {
      leerRegex();
      continue;
    }

    if (esDigito(ch) || (ch === '.' && esDigito(codigo[i + 1] ?? ''))) {
      const inicioLinea = linea;
      const inicioColumna = columna;
      const inicio = i;
      while (i < codigo.length && /[0-9a-fA-FxXoObBnN._]/.test(codigo[i])) {
        if ((codigo[i] === 'e' || codigo[i] === 'E') && (codigo[i + 1] === '+' || codigo[i + 1] === '-')) {
          avanzar(2);
          continue;
        }
        avanzar(1);
      }
      tokens.push({
        tipo: 'numero',
        valor: codigo.slice(inicio, i),
        linea: inicioLinea,
        columna: inicioColumna,
      });
      continue;
    }

    if (esInicioIdentificador(ch)) {
      const inicioLinea = linea;
      const inicioColumna = columna;
      const inicio = i;
      while (i < codigo.length && esParteIdentificador(codigo[i])) avanzar(1);
      tokens.push({
        tipo: 'ident',
        valor: codigo.slice(inicio, i),
        linea: inicioLinea,
        columna: inicioColumna,
      });
      continue;
    }

    if (ch === '{') {
      profundidadLlaves += 1;
      tokens.push({ tipo: 'puntuacion', valor: '{', linea, columna });
      avanzar(1);
      continue;
    }

    if (ch === '}') {
      if (pilaPlantillas.length > 0 && pilaPlantillas[pilaPlantillas.length - 1] === profundidadLlaves) {
        pilaPlantillas.pop();
        profundidadLlaves = Math.max(0, profundidadLlaves - 1);
        avanzar(1);
        leerSegmentoPlantilla(true);
        continue;
      }
      profundidadLlaves = Math.max(0, profundidadLlaves - 1);
      tokens.push({ tipo: 'puntuacion', valor: '}', linea, columna });
      avanzar(1);
      continue;
    }

    let opMatch = null;
    for (const op of OPERADORES_MULTI) {
      if (codigo.startsWith(op, i)) {
        opMatch = op;
        break;
      }
    }
    if (opMatch) {
      tokens.push({ tipo: 'puntuacion', valor: opMatch, linea, columna });
      avanzar(opMatch.length);
      continue;
    }

    tokens.push({ tipo: 'puntuacion', valor: ch, linea, columna });
    avanzar(1);
  }

  return tokens;
}

function encontrarCierre(tokens, idxAbre, abre, cierre) {
  if (!tokens[idxAbre] || tokens[idxAbre].valor !== abre) return -1;
  let prof = 0;
  for (let i = idxAbre; i < tokens.length; i += 1) {
    if (tokens[i].valor === abre) prof += 1;
    else if (tokens[i].valor === cierre) {
      prof -= 1;
      if (prof === 0) return i;
    }
  }
  return -1;
}

function dividirArgumentos(tokens, idxAbreParen, idxCierraParen) {
  const args = [];
  let par = 0;
  let llave = 0;
  let corchete = 0;
  let inicio = idxAbreParen + 1;

  for (let i = idxAbreParen + 1; i < idxCierraParen; i += 1) {
    const v = tokens[i].valor;
    if (v === '(') par += 1;
    else if (v === ')') par = Math.max(0, par - 1);
    else if (v === '{') llave += 1;
    else if (v === '}') llave = Math.max(0, llave - 1);
    else if (v === '[') corchete += 1;
    else if (v === ']') corchete = Math.max(0, corchete - 1);
    else if (v === ',' && par === 0 && llave === 0 && corchete === 0) {
      if (inicio < i) args.push({ inicio, fin: i - 1 });
      inicio = i + 1;
    }
  }
  if (inicio < idxCierraParen) {
    args.push({ inicio, fin: idxCierraParen - 1 });
  }
  return args;
}

function extraerPropiedadesObjeto(tokens, idxAbreLlave, idxCierraLlave) {
  const props = new Map();
  if (idxAbreLlave < 0 || idxCierraLlave <= idxAbreLlave) return props;

  const entradas = dividirArgumentos(tokens, idxAbreLlave, idxCierraLlave);
  for (const ent of entradas) {
    const tk = tokens[ent.inicio];
    if (!tk) continue;
    if (tk.valor === '...') continue;

    let nombre = null;
    if (tk.tipo === 'ident' || tk.tipo === 'cadena') {
      nombre = tk.valor;
    } else {
      continue;
    }

    const sig = tokens[ent.inicio + 1];
    if (sig && sig.valor === ':' && ent.inicio + 2 <= ent.fin) {
      props.set(nombre.toLowerCase(), {
        claveOriginal: nombre,
        valorInicio: ent.inicio + 2,
        valorFin: ent.fin,
        esShorthand: false,
        linea: tk.linea,
        columna: tk.columna,
      });
    } else if (ent.inicio === ent.fin && tk.tipo === 'ident') {
      props.set(nombre.toLowerCase(), {
        claveOriginal: nombre,
        valorInicio: ent.inicio,
        valorFin: ent.fin,
        esShorthand: true,
        linea: tk.linea,
        columna: tk.columna,
      });
    }
  }

  return props;
}

function parsearLiteralNumeroToken(raw) {
  const limpio = raw.replace(/_/g, '');
  const n = Number(limpio);
  return Number.isNaN(n) ? null : n;
}

function evaluarNumeroEstatico(tokens, inicio, fin) {
  if (inicio > fin) return null;

  if (inicio === fin) {
    const tk = tokens[inicio];
    if (tk.tipo === 'numero') return parsearLiteralNumeroToken(tk.valor);
    if (tk.tipo === 'ident' && tk.valor === 'Infinity') return Infinity;
    return null;
  }

  if (inicio + 1 === fin && tokens[inicio].valor === '-') {
    const interno = evaluarNumeroEstatico(tokens, fin, fin);
    return interno !== null ? -interno : null;
  }

  if (tokens[inicio].valor === '(' && encontrarCierre(tokens, inicio, '(', ')') === fin) {
    return evaluarNumeroEstatico(tokens, inicio + 1, fin - 1);
  }

  // Evaluar expresiones aritméticas simples (p. ej. 5 * 1000 o 30 * 1000)
  for (const ops of [['+', '-'], ['*', '/'], ['**']]) {
    let par = 0;
    for (let i = fin; i >= inicio; i -= 1) {
      const v = tokens[i].valor;
      if (v === ')') par += 1;
      else if (v === '(') par -= 1;
      else if (par === 0 && ops.includes(v) && i > inicio && i < fin) {
        const izq = evaluarNumeroEstatico(tokens, inicio, i - 1);
        const der = evaluarNumeroEstatico(tokens, i + 1, fin);
        if (izq === null || der === null) return null;
        if (v === '+') return izq + der;
        if (v === '-') return izq - der;
        if (v === '*') return izq * der;
        if (v === '/') return der === 0 ? Infinity : izq / der;
        if (v === '**') return izq ** der;
      }
    }
  }

  return null;
}

function evaluarBooleanoONuloEstatico(tokens, inicio, fin) {
  if (inicio !== fin) return undefined;
  const tk = tokens[inicio];
  if (tk.tipo !== 'ident') return undefined;
  if (tk.valor === 'true') return true;
  if (tk.valor === 'false') return false;
  if (tk.valor === 'null') return null;
  if (tk.valor === 'undefined') return null;
  return undefined;
}

function evaluarCadenaEstatica(tokens, inicio, fin) {
  if (inicio !== fin) return null;
  const tk = tokens[inicio];
  return tk.tipo === 'cadena' ? tk.valor : null;
}

function evaluarArregloCadenasEstatico(tokens, inicio, fin) {
  if (tokens[inicio]?.valor !== '[' || tokens[fin]?.valor !== ']') return [];
  const partes = dividirArgumentos(tokens, inicio, fin);
  const salida = [];
  for (const p of partes) {
    const cad = evaluarCadenaEstatica(tokens, p.inicio, p.fin);
    if (cad !== null) salida.push(cad);
  }
  return salida;
}

function construirMapaObjetosLocales(tokens) {
  const objetosLocales = new Map();
  for (let i = 0; i < tokens.length - 4; i += 1) {
    const tk = tokens[i];
    if (
      tk.tipo === 'ident' &&
      (tk.valor === 'const' || tk.valor === 'let' || tk.valor === 'var') &&
      tokens[i + 1]?.tipo === 'ident' &&
      tokens[i + 2]?.valor === '=' &&
      tokens[i + 3]?.valor === '{'
    ) {
      const cierre = encontrarCierre(tokens, i + 3, '{', '}');
      if (cierre !== -1) {
        objetosLocales.set(tokens[i + 1].valor, {
          abre: i + 3,
          cierre,
          props: extraerPropiedadesObjeto(tokens, i + 3, cierre),
        });
      }
    }
  }
  return objetosLocales;
}

function construirMapaAbortSignals(tokens) {
  const controladores = new Map();
  const senales = new Map();

  for (let i = 0; i < tokens.length - 3; i += 1) {
    const tk = tokens[i];
    if (
      tk.tipo === 'ident' &&
      (tk.valor === 'const' || tk.valor === 'let' || tk.valor === 'var') &&
      tokens[i + 1]?.tipo === 'ident' &&
      tokens[i + 2]?.valor === '='
    ) {
      const nombreVar = tokens[i + 1].valor;
      // new AbortController()
      if (
        tokens[i + 3]?.valor === 'new' &&
        tokens[i + 4]?.valor === 'AbortController' &&
        tokens[i + 5]?.valor === '('
      ) {
        controladores.set(nombreVar, { linea: tk.linea, timeoutMs: null });
      }
      // AbortSignal.timeout(ms)
      if (
        tokens[i + 3]?.valor === 'AbortSignal' &&
        tokens[i + 4]?.valor === '.' &&
        tokens[i + 5]?.valor === 'timeout' &&
        tokens[i + 6]?.valor === '('
      ) {
        const cierre = encontrarCierre(tokens, i + 6, '(', ')');
        if (cierre !== -1) {
          const args = dividirArgumentos(tokens, i + 6, cierre);
          const ms = args[0] ? evaluarNumeroEstatico(tokens, args[0].inicio, args[0].fin) : null;
          senales.set(nombreVar, { linea: tk.linea, timeoutMs: ms });
        }
      }
      // const sig = controller.signal
      if (
        tokens[i + 3]?.tipo === 'ident' &&
        controladores.has(tokens[i + 3].valor) &&
        tokens[i + 4]?.valor === '.' &&
        tokens[i + 5]?.valor === 'signal'
      ) {
        const ctrl = controladores.get(tokens[i + 3].valor);
        senales.set(nombreVar, { linea: tk.linea, controlador: tokens[i + 3].valor, timeoutMs: ctrl.timeoutMs });
      }
    }

    // setTimeout(() => controller.abort(), ms)
    if (tk.tipo === 'ident' && tk.valor === 'setTimeout' && tokens[i + 1]?.valor === '(') {
      const cierre = encontrarCierre(tokens, i + 1, '(', ')');
      if (cierre !== -1) {
        const args = dividirArgumentos(tokens, i + 1, cierre);
        if (args.length >= 2) {
          const ms = evaluarNumeroEstatico(tokens, args[1].inicio, args[1].fin);
          for (let j = args[0].inicio; j <= args[0].fin - 2; j += 1) {
            if (
              tokens[j].tipo === 'ident' &&
              controladores.has(tokens[j].valor) &&
              tokens[j + 1]?.valor === '.' &&
              tokens[j + 2]?.valor === 'abort'
            ) {
              controladores.get(tokens[j].valor).timeoutMs = ms;
            }
          }
        }
      }
    }
  }

  // Sincronizar señales derivadas de controladores
  for (const [, info] of senales.entries()) {
    if (info.controlador && controladores.has(info.controlador)) {
      info.timeoutMs = controladores.get(info.controlador).timeoutMs;
    }
  }

  return { controladores, senales };
}

function inspeccionarTimeoutEnPropiedades(props, { controladores, senales }, tokens) {
  let tieneControlTimeout = false;
  let timeoutExplicito = null;
  let timeoutInvalido = false;
  let lineaHallazgo = null;
  let columnaHallazgo = null;

  for (const clave of [
    'timeout',
    'timeoutms',
    'timeout_ms',
    'requesttimeout',
    'requesttimeoutms',
    'connecttimeout',
    'connecttimeoutms',
    'sockettimeout',
    'sockettimeoutms',
  ]) {
    const prop = props.get(clave);
    if (!prop) continue;
    lineaHallazgo = prop.linea;
    columnaHallazgo = prop.columna;

    const boolONulo = evaluarBooleanoONuloEstatico(tokens, prop.valorInicio, prop.valorFin);
    if (boolONulo === false || boolONulo === null) {
      timeoutInvalido = true;
      break;
    }

    // got soporta timeout: { request: 3000 }
    if (tokens[prop.valorInicio]?.valor === '{') {
      const cierreSub = encontrarCierre(tokens, prop.valorInicio, '{', '}');
      if (cierreSub !== -1) {
        const subProps = extraerPropiedadesObjeto(tokens, prop.valorInicio, cierreSub);
        const subRes = inspeccionarTimeoutEnPropiedades(subProps, { controladores, senales }, tokens);
        if (subRes.timeoutInvalido) timeoutInvalido = true;
        if (subRes.tieneControlTimeout) {
          tieneControlTimeout = true;
          timeoutExplicito = subRes.timeoutExplicito;
        }
      }
      continue;
    }

    const ms = evaluarNumeroEstatico(tokens, prop.valorInicio, prop.valorFin);
    if (ms !== null) {
      if (!Number.isFinite(ms) || ms <= 0) {
        timeoutInvalido = true;
      } else {
        tieneControlTimeout = true;
        timeoutExplicito = timeoutExplicito === null ? ms : Math.max(timeoutExplicito, ms);
      }
    } else {
      // Expresión dinámica (p. ej. config.timeoutMs)
      tieneControlTimeout = true;
    }
  }

  const propSignal = props.get('signal') ?? props.get('abortsignal');
  if (propSignal) {
    const boolONulo = evaluarBooleanoONuloEstatico(tokens, propSignal.valorInicio, propSignal.valorFin);
    if (boolONulo === false || boolONulo === null) {
      if (!tieneControlTimeout) timeoutInvalido = true;
    } else {
      tieneControlTimeout = true;
      lineaHallazgo ??= propSignal.linea;
      columnaHallazgo ??= propSignal.columna;

      // Inline AbortSignal.timeout(ms)
      for (let j = propSignal.valorInicio; j <= propSignal.valorFin - 3; j += 1) {
        if (
          tokens[j].valor === 'AbortSignal' &&
          tokens[j + 1]?.valor === '.' &&
          tokens[j + 2]?.valor === 'timeout' &&
          tokens[j + 3]?.valor === '('
        ) {
          const cierre = encontrarCierre(tokens, j + 3, '(', ')');
          if (cierre !== -1 && cierre <= propSignal.valorFin) {
            const args = dividirArgumentos(tokens, j + 3, cierre);
            const ms = args[0] ? evaluarNumeroEstatico(tokens, args[0].inicio, args[0].fin) : null;
            if (ms !== null) {
              if (!Number.isFinite(ms) || ms <= 0) timeoutInvalido = true;
              else timeoutExplicito = timeoutExplicito === null ? ms : Math.max(timeoutExplicito, ms);
            }
          }
        }
      }

      // Variable controller.signal o signal
      const tk0 = tokens[propSignal.valorInicio];
      if (tk0?.tipo === 'ident') {
        if (senales.has(tk0.valor)) {
          const ms = senales.get(tk0.valor).timeoutMs;
          if (ms !== null && Number.isFinite(ms) && ms > 0) {
            timeoutExplicito = timeoutExplicito === null ? ms : Math.max(timeoutExplicito, ms);
          } else if (ms !== null && (!Number.isFinite(ms) || ms <= 0)) {
            timeoutInvalido = true;
          }
        } else if (
          controladores.has(tk0.valor) &&
          tokens[propSignal.valorInicio + 1]?.valor === '.' &&
          tokens[propSignal.valorInicio + 2]?.valor === 'signal'
        ) {
          const ms = controladores.get(tk0.valor).timeoutMs;
          if (ms !== null && Number.isFinite(ms) && ms > 0) {
            timeoutExplicito = timeoutExplicito === null ? ms : Math.max(timeoutExplicito, ms);
          } else if (ms !== null && (!Number.isFinite(ms) || ms <= 0)) {
            timeoutInvalido = true;
          }
        }
      }
    }
  }

  return {
    tieneControlTimeout: tieneControlTimeout && !timeoutInvalido,
    timeoutExplicito,
    timeoutInvalido,
    lineaHallazgo,
    columnaHallazgo,
  };
}

function inspeccionarMetodosEnPropiedades(props, tokens) {
  const metodos = new Set();
  for (const clave of ['method', 'methods', 'retrymethods', 'metodosreintento', 'retryonmethods']) {
    const p = props.get(clave);
    if (!p) continue;
    const cad = evaluarCadenaEstatica(tokens, p.valorInicio, p.valorFin);
    if (cad) {
      const m = cad.trim().toUpperCase();
      if (METODOS_HTTP_VALIDOS.has(m)) metodos.add(m);
    } else if (tokens[p.valorInicio]?.valor === '[') {
      for (const item of evaluarArregloCadenasEstatico(tokens, p.valorInicio, p.valorFin)) {
        const m = item.trim().toUpperCase();
        if (METODOS_HTTP_VALIDOS.has(m)) metodos.add(m);
      }
    }
  }
  return metodos;
}

function tieneIdempotencyKeyEnProps(props, tokens) {
  if (!props) return false;
  for (const clave of ['idempotencykey', 'requireidempotencykey', 'usaridempotencykey', 'idempotency']) {
    const p = props.get(clave);
    if (!p) continue;
    const boolVal = evaluarBooleanoONuloEstatico(tokens, p.valorInicio, p.valorFin);
    const cad = evaluarCadenaEstatica(tokens, p.valorInicio, p.valorFin);
    if (boolVal === true) return true;
    if (cad !== null && cad.trim().length > 0) return true;
    if (boolVal === undefined && cad === null) return true;
  }

  const propHeaders = props.get('headers');
  if (propHeaders && tokens[propHeaders.valorInicio]?.valor === '{') {
    const cierreH = encontrarCierre(tokens, propHeaders.valorInicio, '{', '}');
    if (cierreH !== -1) {
      const hProps = extraerPropiedadesObjeto(tokens, propHeaders.valorInicio, cierreH);
      for (const k of ['idempotency-key', 'x-idempotency-key', 'idempotency_key', 'idempotencykey']) {
        const hp = hProps.get(k);
        if (!hp) continue;
        const boolVal = evaluarBooleanoONuloEstatico(tokens, hp.valorInicio, hp.valorFin);
        const cad = evaluarCadenaEstatica(tokens, hp.valorInicio, hp.valorFin);
        if (boolVal === null || boolVal === false) continue;
        if (cad !== null && cad.trim() === '') continue;
        return true;
      }
    }
  }

  return false;
}

function rangoTieneIdempotencyKey(tokens, inicio, fin) {
  for (let i = Math.max(0, inicio); i <= Math.min(tokens.length - 1, fin); i += 1) {
    const tk = tokens[i];
    if (tk.tipo === 'cadena' && /^(?:x-)?idempotency[-_]?key$/i.test(tk.valor)) {
      return true;
    }
    if (tk.tipo === 'ident' && /^(?:idempotencyKey|requireIdempotencyKey|usarIdempotencyKey)$/i.test(tk.valor)) {
      return true;
    }
  }
  return false;
}

function identificarFuncionesConJitter(funciones, tokens) {
  const conJitter = new Set();
  for (const fn of funciones) {
    if (!fn.nombre) continue;
    if (rangoTieneJitter(tokens, fn.cuerpoInicio, fn.cuerpoFin, new Set())) {
      conJitter.add(fn.nombre);
    }
  }
  return conJitter;
}

function rangoTieneJitter(tokens, inicio, fin, funcionesConJitter) {
  for (let i = Math.max(0, inicio); i <= Math.min(tokens.length - 1, fin); i += 1) {
    const tk = tokens[i];
    if (
      tk.tipo === 'ident' &&
      tk.valor === 'Math' &&
      tokens[i + 1]?.valor === '.' &&
      tokens[i + 2]?.valor === 'random'
    ) {
      return true;
    }
    if (
      tk.tipo === 'ident' &&
      (tk.valor === 'randomInt' ||
        tk.valor === 'siguienteFloat' ||
        tk.valor === 'simularBackoffJitters' ||
        tk.valor === 'fullJitter' ||
        tk.valor === 'equalJitter' ||
        tk.valor === 'decorrelatedJitter' ||
        funcionesConJitter.has(tk.valor))
    ) {
      return true;
    }
    if (tk.tipo === 'ident' && (tk.valor === 'randomize' || tk.valor === 'jitter')) {
      if (tokens[i + 1]?.valor === ':' || tokens[i + 1]?.valor === '=') {
        const valBool = evaluarBooleanoONuloEstatico(tokens, i + 2, i + 2);
        const valCad = evaluarCadenaEstatica(tokens, i + 2, i + 2);
        const valNum = evaluarNumeroEstatico(tokens, i + 2, i + 2);
        if (valBool === false || valBool === null || valNum === 0) continue;
        if (valCad !== null && /^(?:none|ninguno|sin-jitter|false)$/i.test(valCad.trim())) continue;
        return true;
      }
      if (tokens[i + 1]?.valor === '(') return true;
      continue;
    }
    if (
      tk.tipo === 'cadena' &&
      /^(?:full-jitter|equal-jitter|decorrelated-jitter|exponential-jitter|full|equal|decorrelated)$/i.test(
        tk.valor.trim()
      )
    ) {
      return true;
    }
  }
  return false;
}

function inspeccionarBackoffSinJitterEnProps(props, tokens, funcionesConJitter) {
  const propJitter = props.get('jitter') ?? props.get('jittermode');
  const propRandomize = props.get('randomize');
  const propBackoff = props.get('backoff') ?? props.get('backoffstrategy') ?? props.get('strategy');
  const propDelay =
    props.get('retrydelay') ??
    props.get('retrydelayms') ??
    props.get('delayms') ??
    props.get('basedelayms') ??
    props.get('mintimeout') ??
    props.get('backoffms');

  let jitterExplicito = null;
  if (propJitter) {
    const b = evaluarBooleanoONuloEstatico(tokens, propJitter.valorInicio, propJitter.valorFin);
    const n = evaluarNumeroEstatico(tokens, propJitter.valorInicio, propJitter.valorFin);
    const c = evaluarCadenaEstatica(tokens, propJitter.valorInicio, propJitter.valorFin);
    if (b === false || b === null || n === 0 || (c !== null && /^(?:none|ninguno|sin-jitter|false)$/i.test(c.trim()))) {
      jitterExplicito = false;
    } else if (
      b === true ||
      (n !== null && n > 0) ||
      (c !== null && /^(?:full|equal|decorrelated|full-jitter|equal-jitter|decorrelated-jitter)$/i.test(c.trim())) ||
      rangoTieneJitter(tokens, propJitter.valorInicio, propJitter.valorFin, funcionesConJitter)
    ) {
      jitterExplicito = true;
    }
  }

  if (propRandomize) {
    const b = evaluarBooleanoONuloEstatico(tokens, propRandomize.valorInicio, propRandomize.valorFin);
    if (b === false) jitterExplicito = false;
    else if (b === true) jitterExplicito = true;
  }

  if (jitterExplicito === false) {
    return { sinJitter: true, linea: propJitter?.linea ?? propRandomize?.linea ?? 1, columna: propJitter?.columna ?? propRandomize?.columna ?? 1 };
  }

  if (propBackoff) {
    const c = evaluarCadenaEstatica(tokens, propBackoff.valorInicio, propBackoff.valorFin);
    if (c !== null) {
      const norm = c.trim().toLowerCase();
      if (['fixed', 'constant', 'fijo', 'linear', 'lineal'].includes(norm)) {
        return { sinJitter: true, linea: propBackoff.linea, columna: propBackoff.columna };
      }
      if (/jitter|decorrelated|random/.test(norm)) {
        return { sinJitter: false };
      }
      if (norm === 'exponential' || norm === 'exponencial') {
        if (jitterExplicito !== true) {
          return { sinJitter: true, linea: propBackoff.linea, columna: propBackoff.columna };
        }
      }
    }
  }

  if (propDelay) {
    const tieneJitterEnDelay = rangoTieneJitter(tokens, propDelay.valorInicio, propDelay.valorFin, funcionesConJitter);
    if (tieneJitterEnDelay) return { sinJitter: false };
    if (jitterExplicito !== true) {
      return { sinJitter: true, linea: propDelay.linea, columna: propDelay.columna };
    }
  }

  let tieneRetriesActivos = false;
  for (const k of CLAVES_REINTENTOS) {
    const p = props.get(k);
    if (!p) continue;
    const n = evaluarNumeroEstatico(tokens, p.valorInicio, p.valorFin);
    const b = evaluarBooleanoONuloEstatico(tokens, p.valorInicio, p.valorFin);
    if (b === true || (n !== null && n > 0)) {
      tieneRetriesActivos = true;
      break;
    }
  }

  if (tieneRetriesActivos && jitterExplicito !== true) {
    const primera = props.values().next().value;
    return { sinJitter: true, linea: primera?.linea ?? 1, columna: primera?.columna ?? 1 };
  }

  return { sinJitter: false };
}

function detectarCircuitBreakerEnTokens(tokens) {
  let tieneCircuitBreakerActivo = false;
  let tieneCircuitBreakerDeshabilitado = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const tk = tokens[i];
    if (tk.tipo !== 'ident') continue;

    if (/^(?:circuitBreaker|circuit_breaker|breaker)$/i.test(tk.valor) && tokens[i + 1]?.valor === ':') {
      const boolVal = evaluarBooleanoONuloEstatico(tokens, i + 2, i + 2);
      if (boolVal === false || boolVal === null) {
        tieneCircuitBreakerDeshabilitado = true;
        continue;
      }
      if (tokens[i + 2]?.valor === '{') {
        const cierre = encontrarCierre(tokens, i + 2, '{', '}');
        if (cierre !== -1) {
          const subProps = extraerPropiedadesObjeto(tokens, i + 2, cierre);
          const en = subProps.get('enabled') ?? subProps.get('activo');
          if (en && evaluarBooleanoONuloEstatico(tokens, en.valorInicio, en.valorFin) === false) {
            tieneCircuitBreakerDeshabilitado = true;
            continue;
          }
        }
      }
      tieneCircuitBreakerActivo = true;
      continue;
    }

    if (
      /^(?:CircuitBreaker|createCircuitBreaker|opossum|cockatiel|failureThreshold|errorThresholdPercentage|resetTimeoutMs|halfOpen|HALF_OPEN|disyuntor)$/i.test(
        tk.valor
      )
    ) {
      tieneCircuitBreakerActivo = true;
    }
  }

  return { tieneCircuitBreakerActivo, tieneCircuitBreakerDeshabilitado };
}

function calcularBloquesTryCatch(tokens) {
  const bloques = [];
  for (let i = 0; i < tokens.length - 1; i += 1) {
    if (tokens[i].tipo === 'ident' && tokens[i].valor === 'try' && tokens[i + 1]?.valor === '{') {
      const cierreTry = encontrarCierre(tokens, i + 1, '{', '}');
      if (cierreTry === -1) continue;
      if (tokens[cierreTry + 1]?.valor !== 'catch') continue;

      let cursor = cierreTry + 2;
      if (tokens[cursor]?.valor === '(') {
        const cierreParam = encontrarCierre(tokens, cursor, '(', ')');
        if (cierreParam === -1) continue;
        cursor = cierreParam + 1;
      }
      if (tokens[cursor]?.valor !== '{') continue;
      const cierreCatch = encontrarCierre(tokens, cursor, '{', '}');
      if (cierreCatch === -1) continue;

      const catchTokens = tokens.slice(cursor + 1, cierreCatch);
      const tieneReturn = catchTokens.some((t) => t.tipo === 'ident' && t.valor === 'return');
      const tieneFallbackCall = catchTokens.some(
        (t) => t.tipo === 'ident' && /(?:fallback|degrad|cache|default|recuperar|alternativa)/i.test(t.valor)
      );
      const soloThrow = catchTokens.length > 0 && !tieneReturn && !tieneFallbackCall && catchTokens.some((t) => t.valor === 'throw');

      bloques.push({
        tryInicio: i + 2,
        tryFin: cierreTry - 1,
        catchInicio: cursor + 1,
        catchFin: cierreCatch - 1,
        tieneFallbackEfectivo: catchTokens.length > 0 && !soloThrow,
      });
    }
  }
  return bloques;
}

function llamadaTieneFallback(llamada, tokens, bloquesTryCatch, archivoTieneFallbackGlobal) {
  if (archivoTieneFallbackGlobal) return true;

  // .catch(...) encadenado tras la llamada HTTP
  for (let j = llamada.tokenFin + 1; j < Math.min(tokens.length - 2, llamada.tokenFin + 12); j += 1) {
    if (tokens[j].valor === ';' || tokens[j].valor === '}') break;
    if (tokens[j].valor === '.' && tokens[j + 1]?.valor === 'catch' && tokens[j + 2]?.valor === '(') {
      return true;
    }
  }

  for (const b of bloquesTryCatch) {
    if (llamada.tokenInicio >= b.tryInicio && llamada.tokenFin <= b.tryFin && b.tieneFallbackEfectivo) {
      return true;
    }
  }

  return false;
}

function calcularRangosBloquesControl(tokens) {
  const bucles = [];
  const funciones = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tk = tokens[i];
    if (tk.tipo !== 'ident') continue;

    if ((tk.valor === 'while' || tk.valor === 'for') && tokens[i + 1]?.valor === '(') {
      const cierreCond = encontrarCierre(tokens, i + 1, '(', ')');
      if (cierreCond !== -1 && tokens[cierreCond + 1]?.valor === '{') {
        const cierreCuerpo = encontrarCierre(tokens, cierreCond + 1, '{', '}');
        if (cierreCuerpo !== -1) {
          bucles.push({
            tipo: tk.valor,
            linea: tk.linea,
            columna: tk.columna,
            condInicio: i + 2,
            condFin: cierreCond - 1,
            cuerpoInicio: cierreCond + 2,
            cuerpoFin: cierreCuerpo - 1,
            tokenFin: cierreCuerpo,
          });
        }
      }
    }

    if (tk.valor === 'do' && tokens[i + 1]?.valor === '{') {
      const cierreCuerpo = encontrarCierre(tokens, i + 1, '{', '}');
      if (
        cierreCuerpo !== -1 &&
        tokens[cierreCuerpo + 1]?.valor === 'while' &&
        tokens[cierreCuerpo + 2]?.valor === '('
      ) {
        const cierreCond = encontrarCierre(tokens, cierreCuerpo + 2, '(', ')');
        if (cierreCond !== -1) {
          bucles.push({
            tipo: 'do-while',
            linea: tk.linea,
            columna: tk.columna,
            condInicio: cierreCuerpo + 3,
            condFin: cierreCond - 1,
            cuerpoInicio: i + 2,
            cuerpoFin: cierreCuerpo - 1,
            tokenFin: cierreCond,
          });
        }
      }
    }

    if (tk.valor === 'function') {
      let nombre = null;
      let cursor = i + 1;
      if (tokens[cursor]?.tipo === 'ident') {
        nombre = tokens[cursor].valor;
        cursor += 1;
      }
      if (tokens[cursor]?.valor === '(') {
        const cierreParen = encontrarCierre(tokens, cursor, '(', ')');
        if (cierreParen !== -1) {
          let cuerpoAbre = cierreParen + 1;
          while (cuerpoAbre < tokens.length && tokens[cuerpoAbre].valor !== '{') {
            if (tokens[cuerpoAbre].valor === ';' || tokens[cuerpoAbre].valor === '=') {
              cuerpoAbre = -1;
              break;
            }
            cuerpoAbre += 1;
          }
          if (cuerpoAbre !== -1 && tokens[cuerpoAbre]?.valor === '{') {
            const cierreLlave = encontrarCierre(tokens, cuerpoAbre, '{', '}');
            if (cierreLlave !== -1) {
              funciones.push({
                nombre,
                linea: tk.linea,
                columna: tk.columna,
                paramsInicio: cursor + 1,
                paramsFin: cierreParen - 1,
                cuerpoInicio: cuerpoAbre + 1,
                cuerpoFin: cierreLlave - 1,
              });
            }
          }
        }
      }
    }

    // Arrow functions nombradas: const nombre = async (...) => { ... }
    if (
      (tk.valor === 'const' || tk.valor === 'let' || tk.valor === 'var') &&
      tokens[i + 1]?.tipo === 'ident' &&
      tokens[i + 2]?.valor === '='
    ) {
      const nombre = tokens[i + 1].valor;
      let cursor = i + 3;
      if (tokens[cursor]?.valor === 'async') cursor += 1;
      if (tokens[cursor]?.valor === '(') {
        const cierreParen = encontrarCierre(tokens, cursor, '(', ')');
        if (cierreParen !== -1 && tokens[cierreParen + 1]?.valor === '=>' && tokens[cierreParen + 2]?.valor === '{') {
          const cierreLlave = encontrarCierre(tokens, cierreParen + 2, '{', '}');
          if (cierreLlave !== -1) {
            funciones.push({
              nombre,
              linea: tk.linea,
              columna: tk.columna,
              paramsInicio: cursor + 1,
              paramsFin: cierreParen - 1,
              cuerpoInicio: cierreParen + 3,
              cuerpoFin: cierreLlave - 1,
            });
          }
        }
      }
    }
  }

  return { bucles, funciones };
}

function analizarCondicionBucleReintento(bucle, tokens, maxReintentosPermitidos) {
  const condTokens = tokens.slice(bucle.condInicio, bucle.condFin + 1);
  const cuerpoTokens = tokens.slice(bucle.cuerpoInicio, bucle.cuerpoFin + 1);

  if (bucle.tipo === 'while' || bucle.tipo === 'do-while') {
    const esWhileTrue =
      condTokens.length === 1 &&
      ((condTokens[0].tipo === 'ident' && condTokens[0].valor === 'true') ||
        (condTokens[0].tipo === 'numero' && Number(condTokens[0].valor) > 0));

    if (esWhileTrue) {
      // Comprobar si existe una cota finita por contador dentro del cuerpo
      let maxDetectado = null;
      let tieneCotaContador = false;
      for (let i = 0; i < cuerpoTokens.length - 2; i += 1) {
        const op = cuerpoTokens[i + 1]?.valor;
        if (
          cuerpoTokens[i].tipo === 'ident' &&
          (op === '>=' || op === '>' || op === '===' || op === '==') &&
          /(?:intento|attempt|retry|reintento|count|iter|i|n)/i.test(cuerpoTokens[i].valor)
        ) {
          const num = evaluarNumeroEstatico(cuerpoTokens, i + 2, i + 2);
          if (num !== null && Number.isFinite(num) && num >= 0) {
            tieneCotaContador = true;
            maxDetectado = op === '>' ? num + 1 : num;
            break;
          }
        }
      }
      if (!tieneCotaContador) {
        return { esInfinito: true, limiteExcesivo: null };
      }
      if (maxDetectado !== null && maxDetectado > maxReintentosPermitidos) {
        return { esInfinito: false, limiteExcesivo: maxDetectado };
      }
      return { esInfinito: false, limiteExcesivo: null };
    }
  }

  if (bucle.tipo === 'for') {
    // Buscar los dos ';' de nivel 0 en for (init; cond; step)
    const puntosComa = [];
    let par = 0;
    for (let i = bucle.condInicio; i <= bucle.condFin; i += 1) {
      if (tokens[i].valor === '(') par += 1;
      else if (tokens[i].valor === ')') par = Math.max(0, par - 1);
      else if (tokens[i].valor === ';' && par === 0) puntosComa.push(i);
    }
    if (puntosComa.length === 2) {
      const condParte = tokens.slice(puntosComa[0] + 1, puntosComa[1]);
      if (condParte.length === 0) {
        return { esInfinito: true, limiteExcesivo: null };
      }
      for (let i = 0; i < condParte.length - 1; i += 1) {
        if (condParte[i].valor === '<' || condParte[i].valor === '<=') {
          const lim = evaluarNumeroEstatico(condParte, i + 1, condParte.length - 1);
          if (lim === Infinity) return { esInfinito: true, limiteExcesivo: null };
          if (lim !== null && Number.isFinite(lim)) {
            const total = condParte[i].valor === '<=' ? lim + 1 : lim;
            if (total > maxReintentosPermitidos) {
              return { esInfinito: false, limiteExcesivo: total };
            }
          }
        }
      }
      return { esInfinito: false, limiteExcesivo: null };
    }
  }

  for (let i = 0; i < condTokens.length; i += 1) {
    if (condTokens[i].valor === 'Infinity') {
      return { esInfinito: true, limiteExcesivo: null };
    }
    if (condTokens[i].valor === '<' || condTokens[i].valor === '<=') {
      const lim = evaluarNumeroEstatico(condTokens, i + 1, condTokens.length - 1);
      if (lim !== null && Number.isFinite(lim)) {
        const total = condTokens[i].valor === '<=' ? lim + 1 : lim;
        if (total > maxReintentosPermitidos) {
          return { esInfinito: false, limiteExcesivo: total };
        }
      }
    }
  }

  return { esInfinito: false, limiteExcesivo: null };
}

function esFuncionRecursivaSinCota(fn, tokens) {
  if (!fn.nombre) return false;
  const cuerpo = tokens.slice(fn.cuerpoInicio, fn.cuerpoFin + 1);
  let llamaASiMisma = false;
  let tieneGuardiaCota = false;

  for (let i = 0; i < cuerpo.length - 1; i += 1) {
    if (cuerpo[i].tipo === 'ident' && cuerpo[i].valor === fn.nombre && cuerpo[i + 1]?.valor === '(') {
      llamaASiMisma = true;
    }
    if (
      cuerpo[i].tipo === 'ident' &&
      /(?:intento|attempt|retry|retries|reintento|restante|left|count|depth)/i.test(cuerpo[i].valor) &&
      ['<=', '<', '>=', '>', '===', '=='].includes(cuerpo[i + 1]?.valor)
    ) {
      tieneGuardiaCota = true;
    }
  }

  return llamaASiMisma && !tieneGuardiaCota;
}

function crearHallazgo(reglaId, { archivo, linea = 1, columna = 1, cliente = null, detalle }) {
  const meta = REGLAS_RESILIENCIA_RED[reglaId];
  return {
    regla: meta.id,
    categoria: meta.categoria,
    severidad: meta.severidad,
    penalizacion: meta.penalizacion,
    linea,
    columna,
    archivo,
    ...(cliente ? { cliente } : {}),
    detalle,
    sugerencia: meta.sugerencia,
  };
}

function tieneIndicadoresRedEnObjeto(obj) {
  if (Array.isArray(obj)) {
    return obj.some((el) => esObjetoPlano(el) && tieneIndicadoresRedEnObjeto(el));
  }
  if (!esObjetoPlano(obj)) return false;
  for (const [k, v] of Object.entries(obj)) {
    if (CLAVES_INDICADOR_RED.has(k.toLowerCase())) return true;
    if (esObjetoPlano(v) && tieneIndicadoresRedEnObjeto(v)) return true;
    if (Array.isArray(v) && v.some((item) => esObjetoPlano(item) && tieneIndicadoresRedEnObjeto(item))) {
      return true;
    }
  }
  return false;
}

function buscarClaveInsensible(obj, candidatos) {
  if (!esObjetoPlano(obj)) return undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (candidatos.includes(k.toLowerCase())) return { clave: k, valor: v };
  }
  return undefined;
}

function evaluarTimeoutPolitica(nodo, { archivo, cliente, maxTimeoutMs, candidatos }) {
  const hitTimeout = buscarClaveInsensible(nodo, [
    'timeout',
    'timeoutms',
    'timeout_ms',
    'requesttimeout',
    'requesttimeoutms',
    'connecttimeout',
    'connecttimeoutms',
    'sockettimeout',
  ]);
  const hitSignal = buscarClaveInsensible(nodo, ['signal', 'abortsignal']);

  if (hitTimeout) {
    const v = hitTimeout.valor;
    if (esObjetoPlano(v)) {
      evaluarTimeoutPolitica(v, { archivo, cliente, maxTimeoutMs, candidatos });
      return;
    }
    if (v === false || v === null || v === 0 || v === Infinity || v === 'Infinity' || (typeof v === 'number' && (!Number.isFinite(v) || v <= 0))) {
      candidatos.push(
        crearHallazgo('cliente-sin-timeout', {
          archivo,
          cliente,
          detalle: `Política "${cliente}" define ${hitTimeout.clave} inválido (${String(v)}), dejando la petición sin límite efectivo.`,
        })
      );
      return;
    }
    if (typeof v === 'number' && v > maxTimeoutMs) {
      candidatos.push(
        crearHallazgo('timeout-excesivo', {
          archivo,
          cliente,
          detalle: `Política "${cliente}" fija ${hitTimeout.clave}=${v} ms, por encima del límite recomendado (${maxTimeoutMs} ms).`,
        })
      );
    }
    return;
  }

  if (hitSignal && Boolean(hitSignal.valor)) {
    return;
  }

  candidatos.push(
    crearHallazgo('cliente-sin-timeout', {
      archivo,
      cliente,
      detalle: `Política "${cliente}" no declara timeout ni señal AbortSignal.`,
    })
  );
}

function evaluarReintentosPolitica(nodo, { archivo, cliente, maxReintentos, candidatos }) {
  const subRetry = buscarClaveInsensible(nodo, ['retry', 'retrypolicy', 'retryconfig']);
  const objetivo = subRetry && esObjetoPlano(subRetry.valor) ? subRetry.valor : nodo;
  if (subRetry && subRetry.valor === false) return { habilitado: false };

  const hitRetries = buscarClaveInsensible(objetivo, [...CLAVES_REINTENTOS]);
  const hitInfinito = buscarClaveInsensible(objetivo, ['infinite', 'infinitos', 'unbounded']);

  if (hitInfinito && hitInfinito.valor === true) {
    candidatos.push(
      crearHallazgo('reintentos-infinitos', {
        archivo,
        cliente,
        detalle: `Política "${cliente}" habilita reintentos sin cota (${hitInfinito.clave}=true).`,
      })
    );
    return { habilitado: true };
  }

  if (hitRetries) {
    const val = hitRetries.valor;
    if (val === Infinity || val === 'Infinity' || val === true || (typeof val === 'number' && val < 0)) {
      candidatos.push(
        crearHallazgo('reintentos-infinitos', {
          archivo,
          cliente,
          detalle: `Política "${cliente}" configura ${hitRetries.clave}=${String(val)} (reintentos infinitos).`,
        })
      );
      return { habilitado: true };
    }
    if (typeof val === 'number') {
      if (val === 0) return { habilitado: false };
      if (!Number.isFinite(val)) {
        candidatos.push(
          crearHallazgo('reintentos-infinitos', {
            archivo,
            cliente,
            detalle: `Política "${cliente}" configura ${hitRetries.clave} no finito.`,
          })
        );
        return { habilitado: true };
      }
      if (val > maxReintentos) {
        candidatos.push(
          crearHallazgo('reintentos-excesivos', {
            archivo,
            cliente,
            detalle: `Política "${cliente}" configura ${val} reintentos, superando el máximo recomendado (${maxReintentos}).`,
          })
        );
      }
      return { habilitado: true };
    }
  }

  return { habilitado: Boolean(subRetry && subRetry.valor === true) };
}

function extraerMetodosPolitica(nodo) {
  const metodos = new Set();
  const subRetry = buscarClaveInsensible(nodo, ['retry', 'retrypolicy', 'retryconfig']);
  for (const fuente of [nodo, subRetry && esObjetoPlano(subRetry.valor) ? subRetry.valor : null]) {
    if (!fuente) continue;
    const hit = buscarClaveInsensible(fuente, ['method', 'methods', 'retrymethods', 'metodosreintento', 'retryonmethods']);
    if (!hit) continue;
    if (typeof hit.valor === 'string') {
      const m = hit.valor.trim().toUpperCase();
      if (METODOS_HTTP_VALIDOS.has(m)) metodos.add(m);
    } else if (Array.isArray(hit.valor)) {
      for (const item of hit.valor) {
        if (typeof item === 'string') {
          const m = item.trim().toUpperCase();
          if (METODOS_HTTP_VALIDOS.has(m)) metodos.add(m);
        }
      }
    }
  }
  return metodos;
}

function politicaTieneIdempotencyKey(nodo) {
  const subRetry = buscarClaveInsensible(nodo, ['retry', 'retrypolicy', 'retryconfig']);
  for (const fuente of [nodo, subRetry && esObjetoPlano(subRetry.valor) ? subRetry.valor : null]) {
    if (!fuente) continue;
    const hitKey = buscarClaveInsensible(fuente, ['idempotencykey', 'requireidempotencykey', 'usaridempotencykey', 'idempotency']);
    if (hitKey && (hitKey.valor === true || (typeof hitKey.valor === 'string' && hitKey.valor.trim().length > 0))) {
      return true;
    }
    const hitHeaders = buscarClaveInsensible(fuente, ['headers', 'cabeceras']);
    if (hitHeaders && esObjetoPlano(hitHeaders.valor)) {
      for (const [k, v] of Object.entries(hitHeaders.valor)) {
        if (/^(?:x-)?idempotency[-_]?key$/i.test(k) && v !== false && v !== null && String(v).trim() !== '') {
          return true;
        }
      }
    } else if (hitHeaders && Array.isArray(hitHeaders.valor)) {
      for (const item of hitHeaders.valor) {
        if (typeof item === 'string' && /^(?:x-)?idempotency[-_]?key$/i.test(item.trim())) return true;
        if (esObjetoPlano(item) && typeof item.name === 'string' && /^(?:x-)?idempotency[-_]?key$/i.test(item.name.trim())) {
          return true;
        }
      }
    }
  }
  return false;
}

function evaluarBackoffJitterPolitica(nodo, retryInfo, { archivo, cliente, candidatos }) {
  const subRetry = buscarClaveInsensible(nodo, ['retry', 'retrypolicy', 'retryconfig']);
  const objetivo = subRetry && esObjetoPlano(subRetry.valor) ? subRetry.valor : nodo;
  const hitJitter = buscarClaveInsensible(objetivo, ['jitter', 'jittermode', 'randomize']) ?? buscarClaveInsensible(nodo, ['jitter', 'jittermode', 'randomize']);
  const hitBackoff = buscarClaveInsensible(objetivo, ['backoff', 'backoffstrategy', 'strategy']) ?? buscarClaveInsensible(nodo, ['backoff', 'backoffstrategy', 'strategy']);
  const hitDelay = buscarClaveInsensible(objetivo, ['retrydelay', 'retrydelayms', 'delayms', 'basedelayms', 'mintimeout', 'backoffms']);

  if (!retryInfo.habilitado && !hitBackoff && !hitDelay && !hitJitter) return;

  let jitterActivo = null;
  if (hitJitter) {
    const v = hitJitter.valor;
    if (v === false || v === null || v === 0 || (typeof v === 'string' && /^(?:none|ninguno|sin-jitter|false)$/i.test(v.trim()))) {
      jitterActivo = false;
    } else if (v === true || (typeof v === 'number' && v > 0) || (typeof v === 'string' && v.trim().length > 0)) {
      jitterActivo = true;
    }
  }

  if (jitterActivo === false) {
    candidatos.push(
      crearHallazgo('backoff-sin-jitter', {
        archivo,
        cliente,
        detalle: `Política "${cliente}" deshabilita jitter (${hitJitter.clave}=${String(hitJitter.valor)}), exponiendo a thundering herd.`,
      })
    );
    return;
  }

  if (hitBackoff && typeof hitBackoff.valor === 'string') {
    const norm = hitBackoff.valor.trim().toLowerCase();
    if (['fixed', 'constant', 'fijo', 'linear', 'lineal'].includes(norm)) {
      candidatos.push(
        crearHallazgo('backoff-sin-jitter', {
          archivo,
          cliente,
          detalle: `Política "${cliente}" utiliza backoff "${hitBackoff.valor}" sin dispersión aleatoria.`,
        })
      );
      return;
    }
    if (/jitter|decorrelated|random/.test(norm)) {
      return;
    }
  }

  if ((retryInfo.habilitado || hitBackoff || hitDelay) && jitterActivo !== true) {
    candidatos.push(
      crearHallazgo('backoff-sin-jitter', {
        archivo,
        cliente,
        detalle: `Política "${cliente}" configura reintentos/backoff sin jitter activo.`,
      })
    );
  }
}

function evaluarIdempotenciaPolitica(nodo, retryInfo, { archivo, cliente, candidatos }) {
  if (!retryInfo.habilitado) return;
  const metodos = extraerMetodosPolitica(nodo);
  const riesgosos = [...metodos].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
  if (riesgosos.length === 0) return;

  if (!politicaTieneIdempotencyKey(nodo)) {
    candidatos.push(
      crearHallazgo('reintento-no-idempotente', {
        archivo,
        cliente,
        detalle: `Política "${cliente}" reintenta método(s) no idempotente(s) (${riesgosos.join(', ')}) sin cabecera Idempotency-Key.`,
      })
    );
  }
}

function evaluarCircuitBreakerPolitica(nodo, { archivo, cliente, candidatos }) {
  const hitCb = buscarClaveInsensible(nodo, ['circuitbreaker', 'circuit_breaker', 'breaker']);
  if (!hitCb || hitCb.valor === false || hitCb.valor === null) {
    candidatos.push(
      crearHallazgo('circuit-breaker-ausente', {
        archivo,
        cliente,
        detalle: `Política "${cliente}" no habilita protección Circuit Breaker.`,
      })
    );
    return;
  }
  if (esObjetoPlano(hitCb.valor)) {
    const deshabilitado = hitCb.valor.enabled === false || hitCb.valor.activo === false;
    const tieneConfig =
      hitCb.valor.enabled === true ||
      hitCb.valor.activo === true ||
      typeof hitCb.valor.failureThreshold === 'number' ||
      typeof hitCb.valor.errorThresholdPercentage === 'number' ||
      typeof hitCb.valor.threshold === 'number' ||
      typeof hitCb.valor.resetTimeoutMs === 'number';
    if (deshabilitado || !tieneConfig) {
      candidatos.push(
        crearHallazgo('circuit-breaker-ausente', {
          archivo,
          cliente,
          detalle: `Política "${cliente}" declara Circuit Breaker deshabilitado o sin umbrales (failureThreshold / resetTimeoutMs).`,
        })
      );
    }
  }
}

function evaluarFallbackPolitica(nodo, { archivo, cliente, candidatos }) {
  const hitFb = buscarClaveInsensible(nodo, [
    'fallback',
    'onfallback',
    'degradedresponse',
    'valorfallback',
    'cachefallback',
    'manejoerror',
  ]);
  if (!hitFb || hitFb.valor === false || hitFb.valor === null || hitFb.valor === '') {
    candidatos.push(
      crearHallazgo('fallback-ausente', {
        archivo,
        cliente,
        detalle: `Política "${cliente}" carece de estrategia fallback o respuesta degradada controlada.`,
      })
    );
  }
}

function finalizarReporteResiliencia(hallazgosBrutos, { archivo, totalClientesDetectados, reglasDesactivadas }) {
  const desactivadas = new Set(reglasDesactivadas);
  const hallazgos = hallazgosBrutos
    .filter((h) => !desactivadas.has(h.regla))
    .sort(
      (a, b) =>
        a.linea - b.linea ||
        a.columna - b.columna ||
        (INDICE_PRIORIDAD_REGLA.get(a.regla) ?? 99) - (INDICE_PRIORIDAD_REGLA.get(b.regla) ?? 99)
    );

  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;
  const conteoPorRegla = {};
  const conteoPorCategoria = {
    timeout: 0,
    reintentos: 0,
    backoff: 0,
    idempotencia: 0,
    'circuit-breaker': 0,
    fallback: 0,
  };

  for (const h of hallazgos) {
    if (h.severidad === 'critica') criticas += 1;
    else if (h.severidad === 'alta') altas += 1;
    else if (h.severidad === 'media') medias += 1;
    else bajas += 1;
    penalizacionTotal += h.penalizacion;
    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
    conteoPorCategoria[h.categoria] = (conteoPorCategoria[h.categoria] ?? 0) + 1;
  }

  const puntajeResilienciaRed = Math.max(0, Math.min(100, 100 - penalizacionTotal));

  return {
    archivo,
    totalClientesDetectados,
    puntajeResilienciaRed,
    clasificacion: clasificarPuntajeResiliencia(puntajeResilienciaRed),
    resiliente: criticas === 0 && altas === 0,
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

/**
 * Audita una política estructurada (objeto o arreglo JSON) de clientes HTTP y resiliencia.
 *
 * @param {object | Array<object>} politica
 * @param {object} [opciones]
 */
export function auditarPoliticaResilienciaRed(politica, opciones = {}) {
  if (!esObjetoPlano(politica) && !Array.isArray(politica)) {
    throw new TypeError('Se esperaba un objeto o arreglo de configuración de resiliencia de red.');
  }

  const {
    archivo = 'politica-resiliencia.json',
    maxTimeoutMs = 30_000,
    maxReintentos = 5,
    reglasDesactivadas = [],
  } = opciones;

  if (typeof maxTimeoutMs !== 'number' || !Number.isFinite(maxTimeoutMs) || maxTimeoutMs <= 0) {
    throw new RangeError(`maxTimeoutMs debe ser un número positivo (recibido: ${maxTimeoutMs}).`);
  }
  if (!Number.isInteger(maxReintentos) || maxReintentos < 0) {
    throw new RangeError(`maxReintentos debe ser un entero >= 0 (recibido: ${maxReintentos}).`);
  }
  if (!Array.isArray(reglasDesactivadas)) {
    throw new TypeError('reglasDesactivadas debe ser un arreglo de IDs de regla.');
  }

  if (!tieneIndicadoresRedEnObjeto(politica)) {
    return finalizarReporteResiliencia([], {
      archivo,
      totalClientesDetectados: 0,
      reglasDesactivadas,
    });
  }

  const nodos = [];
  if (Array.isArray(politica)) {
    politica.forEach((item, idx) => {
      if (esObjetoPlano(item) && tieneIndicadoresRedEnObjeto(item)) {
        nodos.push({ nombre: item.nombre ?? item.name ?? item.url ?? `cliente[${idx}]`, datos: item });
      }
    });
  } else {
    const listaContenedora = buscarClaveInsensible(politica, ['clientes', 'clients', 'endpoints', 'politicas', 'policies']);
    if (listaContenedora && Array.isArray(listaContenedora.valor)) {
      listaContenedora.valor.forEach((item, idx) => {
        if (esObjetoPlano(item)) {
          nodos.push({
            nombre: item.nombre ?? item.name ?? item.url ?? item.endpoint ?? `${listaContenedora.clave}[${idx}]`,
            datos: item,
          });
        }
      });
    } else {
      nodos.push({
        nombre: politica.nombre ?? politica.name ?? politica.baseUrl ?? politica.url ?? 'cliente-http',
        datos: politica,
      });
    }
  }

  const candidatos = [];
  for (const nodo of nodos) {
    evaluarTimeoutPolitica(nodo.datos, {
      archivo,
      cliente: String(nodo.nombre),
      maxTimeoutMs,
      candidatos,
    });
    const retryInfo = evaluarReintentosPolitica(nodo.datos, {
      archivo,
      cliente: String(nodo.nombre),
      maxReintentos,
      candidatos,
    });
    evaluarBackoffJitterPolitica(nodo.datos, retryInfo, {
      archivo,
      cliente: String(nodo.nombre),
      candidatos,
    });
    evaluarIdempotenciaPolitica(nodo.datos, retryInfo, {
      archivo,
      cliente: String(nodo.nombre),
      candidatos,
    });
    evaluarCircuitBreakerPolitica(nodo.datos, {
      archivo,
      cliente: String(nodo.nombre),
      candidatos,
    });
    evaluarFallbackPolitica(nodo.datos, {
      archivo,
      cliente: String(nodo.nombre),
      candidatos,
    });
  }

  return finalizarReporteResiliencia(candidatos, {
    archivo,
    totalClientesDetectados: nodos.length,
    reglasDesactivadas,
  });
}

/**
 * Analiza código fuente JS/TS (o texto JSON de configuración) detectando fallas de
 * resiliencia de red en clientes HTTP y bucles/políticas de reintento.
 *
 * @param {string} codigo
 * @param {object} [opciones]
 * @param {string} [opciones.archivo='cliente-http.js']
 * @param {number} [opciones.maxTimeoutMs=30000]
 * @param {number} [opciones.maxReintentos=5]
 * @param {string[]} [opciones.reglasDesactivadas=[]]
 */
export function auditarCodigoResilienciaRed(codigo, opciones = {}) {
  if (typeof codigo !== 'string') {
    throw new TypeError('El código o política a auditar debe ser una cadena de texto.');
  }

  const {
    archivo = 'cliente-http.js',
    maxTimeoutMs = 30_000,
    maxReintentos = 5,
    reglasDesactivadas = [],
  } = opciones;

  if (typeof maxTimeoutMs !== 'number' || !Number.isFinite(maxTimeoutMs) || maxTimeoutMs <= 0) {
    throw new RangeError(`maxTimeoutMs debe ser un número positivo (recibido: ${maxTimeoutMs}).`);
  }
  if (!Number.isInteger(maxReintentos) || maxReintentos < 0) {
    throw new RangeError(`maxReintentos debe ser un entero >= 0 (recibido: ${maxReintentos}).`);
  }
  if (!Array.isArray(reglasDesactivadas)) {
    throw new TypeError('reglasDesactivadas debe ser un arreglo de IDs de regla.');
  }

  const trimmed = codigo.trim();
  if (trimmed === '') {
    return finalizarReporteResiliencia([], {
      archivo,
      totalClientesDetectados: 0,
      reglasDesactivadas,
    });
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (esObjetoPlano(parsed) || Array.isArray(parsed)) {
        return auditarPoliticaResilienciaRed(parsed, {
          archivo,
          maxTimeoutMs,
          maxReintentos,
          reglasDesactivadas,
        });
      }
    } catch {
      // No es JSON estricto: continuar como código JS/TS
    }
  }

  const tokens = tokenizarCodigoFuente(codigo);
  const objetosLocales = construirMapaObjetosLocales(tokens);
  const contextoAbort = construirMapaAbortSignals(tokens);
  const { bucles, funciones } = calcularRangosBloquesControl(tokens);
  const funcionesConJitter = identificarFuncionesConJitter(funciones, tokens);
  const bloquesTryCatch = calcularBloquesTryCatch(tokens);
  const { tieneCircuitBreakerActivo } = detectarCircuitBreakerEnTokens(tokens);
  const archivoTieneFallbackGlobal = tokens.some(
    (t) => t.tipo === 'ident' && /^(?:onFallback|fallbackFn|degradedResponse|cacheFallback)$/i.test(t.valor)
  );

  const instanciasCliente = new Map();
  const llamadasHttp = [];
  const iniciosOpcionesAuditadas = new Set();

  // 1. Detectar instancias configuradas: axios.create(...), got.extend(...), ky.create(...)
  for (let i = 0; i < tokens.length - 4; i += 1) {
    const tk = tokens[i];
    if (
      tk.tipo === 'ident' &&
      (tk.valor === 'const' || tk.valor === 'let' || tk.valor === 'var') &&
      tokens[i + 1]?.tipo === 'ident' &&
      tokens[i + 2]?.valor === '=' &&
      tokens[i + 3]?.tipo === 'ident' &&
      CLIENTES_FABRICA_HTTP.has(tokens[i + 3].valor) &&
      tokens[i + 4]?.valor === '.' &&
      (tokens[i + 5]?.valor === 'create' || tokens[i + 5]?.valor === 'extend') &&
      tokens[i + 6]?.valor === '('
    ) {
      const nombreInst = tokens[i + 1].valor;
      const cierre = encontrarCierre(tokens, i + 6, '(', ')');
      if (cierre !== -1) {
        const args = dividirArgumentos(tokens, i + 6, cierre);
        let timeoutInfo = { tieneControlTimeout: false, timeoutExplicito: null, timeoutInvalido: false };
        let tieneIdempotencyKeyInst = false;
        if (args[0] && tokens[args[0].inicio]?.valor === '{') {
          const cierreObj = encontrarCierre(tokens, args[0].inicio, '{', '}');
          if (cierreObj !== -1) {
            iniciosOpcionesAuditadas.add(args[0].inicio);
            const props = extraerPropiedadesObjeto(tokens, args[0].inicio, cierreObj);
            timeoutInfo = inspeccionarTimeoutEnPropiedades(props, contextoAbort, tokens);
            tieneIdempotencyKeyInst = tieneIdempotencyKeyEnProps(props, tokens);
          }
        }
        instanciasCliente.set(nombreInst, {
          fabrica: tokens[i + 3].valor,
          linea: tk.linea,
          columna: tk.columna,
          tieneIdempotencyKey: tieneIdempotencyKeyInst,
          ...timeoutInfo,
        });
      }
    }
  }

  const candidatos = [];
  let totalClientesDetectados = instanciasCliente.size;

  for (const [nombreInst, info] of instanciasCliente.entries()) {
    if (!info.tieneControlTimeout) {
      candidatos.push(
        crearHallazgo('cliente-sin-timeout', {
          archivo,
          linea: info.linea,
          columna: info.columna,
          cliente: `${info.fabrica}.create (${nombreInst})`,
          detalle: `Cliente "${nombreInst}" creado con ${info.fabrica} carece de timeout positivo o señal AbortSignal.`,
        })
      );
    } else if (info.timeoutExplicito !== null && info.timeoutExplicito > maxTimeoutMs) {
      candidatos.push(
        crearHallazgo('timeout-excesivo', {
          archivo,
          linea: info.linea,
          columna: info.columna,
          cliente: `${info.fabrica}.create (${nombreInst})`,
          detalle: `Cliente "${nombreInst}" configura timeout=${info.timeoutExplicito} ms (> ${maxTimeoutMs} ms).`,
        })
      );
    }
  }

  // 2. Detectar llamadas HTTP directas
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const tk = tokens[i];
    if (tk.tipo !== 'ident') continue;

    const prev = i > 0 ? tokens[i - 1] : null;
    const precedidoDePunto = prev?.valor === '.' || prev?.valor === '?.';

    let tipoCliente = null;
    let idxAbreParen = -1;
    let instanciaBase = null;
    let lineaCall = tk.linea;
    let colCall = tk.columna;

    if (
      tk.valor === 'fetch' &&
      tokens[i + 1]?.valor === '(' &&
      (!precedidoDePunto || (i >= 2 && (tokens[i - 2].valor === 'globalThis' || tokens[i - 2].valor === 'window')))
    ) {
      tipoCliente = 'fetch';
      idxAbreParen = i + 1;
    } else if (!precedidoDePunto && (tk.valor === 'axios' || tk.valor === 'got' || tk.valor === 'ky')) {
      if (tokens[i + 1]?.valor === '(') {
        tipoCliente = tk.valor;
        idxAbreParen = i + 1;
      } else if (
        tokens[i + 1]?.valor === '.' &&
        tokens[i + 2]?.tipo === 'ident' &&
        METODOS_CLIENTE_HTTP.has(tokens[i + 2].valor) &&
        tokens[i + 3]?.valor === '('
      ) {
        tipoCliente = `${tk.valor}.${tokens[i + 2].valor}`;
        idxAbreParen = i + 3;
      }
    } else if (!precedidoDePunto && (tk.valor === 'http' || tk.valor === 'https')) {
      if (
        tokens[i + 1]?.valor === '.' &&
        (tokens[i + 2]?.valor === 'request' || tokens[i + 2]?.valor === 'get') &&
        tokens[i + 3]?.valor === '('
      ) {
        tipoCliente = `${tk.valor}.${tokens[i + 2].valor}`;
        idxAbreParen = i + 3;
      }
    } else if (!precedidoDePunto && instanciasCliente.has(tk.valor)) {
      if (tokens[i + 1]?.valor === '(') {
        tipoCliente = tk.valor;
        instanciaBase = instanciasCliente.get(tk.valor);
        idxAbreParen = i + 1;
      } else if (
        tokens[i + 1]?.valor === '.' &&
        tokens[i + 2]?.tipo === 'ident' &&
        METODOS_CLIENTE_HTTP.has(tokens[i + 2].valor) &&
        tokens[i + 3]?.valor === '('
      ) {
        tipoCliente = `${tk.valor}.${tokens[i + 2].valor}`;
        instanciaBase = instanciasCliente.get(tk.valor);
        idxAbreParen = i + 3;
      }
    }

    if (!tipoCliente || idxAbreParen === -1) continue;
    const idxCierraParen = encontrarCierre(tokens, idxAbreParen, '(', ')');
    if (idxCierraParen === -1) continue;

    totalClientesDetectados += 1;
    const args = dividirArgumentos(tokens, idxAbreParen, idxCierraParen);

    // Localizar objeto de opciones entre argumentos o en objeto local referenciado
    let props = null;
    let opcionesEsParametroExterno = false;
    for (const arg of args) {
      if (tokens[arg.inicio]?.valor === '{') {
        const cierreObj = encontrarCierre(tokens, arg.inicio, '{', '}');
        if (cierreObj !== -1) {
          iniciosOpcionesAuditadas.add(arg.inicio);
          props = extraerPropiedadesObjeto(tokens, arg.inicio, cierreObj);
          break;
        }
      }
    }
    if (!props && args.length >= 2 && args[1].inicio === args[1].fin && tokens[args[1].inicio]?.tipo === 'ident') {
      const refLocal = objetosLocales.get(tokens[args[1].inicio].valor);
      if (refLocal) {
        iniciosOpcionesAuditadas.add(refLocal.abre);
        props = refLocal.props;
      } else {
        opcionesEsParametroExterno = true;
      }
    } else if (!props && args.length === 1 && args[0].inicio === args[0].fin && tokens[args[0].inicio]?.tipo === 'ident' && tipoCliente === 'axios') {
      const refLocal = objetosLocales.get(tokens[args[0].inicio].valor);
      if (refLocal) {
        iniciosOpcionesAuditadas.add(refLocal.abre);
        props = refLocal.props;
      } else {
        opcionesEsParametroExterno = true;
      }
    }

    // Para http.request / https.request verificar también .setTimeout() sobre el objeto devuelto
    let setTimeoutHttpMs = null;
    let tieneSetTimeoutHttp = false;
    if (tipoCliente.startsWith('http.') || tipoCliente.startsWith('https.')) {
      for (let j = idxCierraParen + 1; j < Math.min(tokens.length - 3, idxCierraParen + 60); j += 1) {
        if (tokens[j].valor === '.' && tokens[j + 1]?.valor === 'setTimeout' && tokens[j + 2]?.valor === '(') {
          tieneSetTimeoutHttp = true;
          const cierreSt = encontrarCierre(tokens, j + 2, '(', ')');
          if (cierreSt !== -1) {
            const stArgs = dividirArgumentos(tokens, j + 2, cierreSt);
            setTimeoutHttpMs = stArgs[0] ? evaluarNumeroEstatico(tokens, stArgs[0].inicio, stArgs[0].fin) : null;
          }
          break;
        }
      }
      // Si se asigna a `const req = http.request(...)`, buscar `req.setTimeout(...)`
      if (!tieneSetTimeoutHttp && i >= 2 && tokens[i - 1]?.valor === '=' && tokens[i - 2]?.tipo === 'ident') {
        const varReq = tokens[i - 2].valor;
        for (let j = idxCierraParen + 1; j < Math.min(tokens.length - 4, idxCierraParen + 80); j += 1) {
          if (
            tokens[j].tipo === 'ident' &&
            tokens[j].valor === varReq &&
            tokens[j + 1]?.valor === '.' &&
            tokens[j + 2]?.valor === 'setTimeout' &&
            tokens[j + 3]?.valor === '('
          ) {
            tieneSetTimeoutHttp = true;
            const cierreSt = encontrarCierre(tokens, j + 3, '(', ')');
            if (cierreSt !== -1) {
              const stArgs = dividirArgumentos(tokens, j + 3, cierreSt);
              setTimeoutHttpMs = stArgs[0] ? evaluarNumeroEstatico(tokens, stArgs[0].inicio, stArgs[0].fin) : null;
            }
            break;
          }
        }
      }
    }

    const timeoutRes = props
      ? inspeccionarTimeoutEnPropiedades(props, contextoAbort, tokens)
      : { tieneControlTimeout: false, timeoutExplicito: null, timeoutInvalido: false };

    const tieneTimeoutEfectivo =
      timeoutRes.tieneControlTimeout ||
      (tieneSetTimeoutHttp && (setTimeoutHttpMs === null || (Number.isFinite(setTimeoutHttpMs) && setTimeoutHttpMs > 0))) ||
      (instanciaBase?.tieneControlTimeout && !timeoutRes.timeoutInvalido) ||
      opcionesEsParametroExterno;

    const timeoutEfectivoMs =
      timeoutRes.timeoutExplicito ??
      (tieneSetTimeoutHttp ? setTimeoutHttpMs : null) ??
      instanciaBase?.timeoutExplicito ??
      null;

    if (!tieneTimeoutEfectivo) {
      candidatos.push(
        crearHallazgo('cliente-sin-timeout', {
          archivo,
          linea: lineaCall,
          columna: colCall,
          cliente: tipoCliente,
          detalle: `Llamada "${tipoCliente}" sin timeout explícito ni señal AbortController/AbortSignal.`,
        })
      );
    } else if (timeoutEfectivoMs !== null && timeoutEfectivoMs > maxTimeoutMs && !instanciaBase) {
      candidatos.push(
        crearHallazgo('timeout-excesivo', {
          archivo,
          linea: timeoutRes.lineaHallazgo ?? lineaCall,
          columna: timeoutRes.columnaHallazgo ?? colCall,
          cliente: tipoCliente,
          detalle: `Llamada "${tipoCliente}" configura timeout de ${timeoutEfectivoMs} ms (> ${maxTimeoutMs} ms).`,
        })
      );
    }

    const metodosCall = props ? inspeccionarMetodosEnPropiedades(props, tokens) : new Set();
    if (tipoCliente.includes('.')) {
      const sufijo = tipoCliente.split('.').at(-1).toUpperCase();
      if (METODOS_HTTP_VALIDOS.has(sufijo)) metodosCall.add(sufijo);
    }
    const tieneIdempotencyCall =
      (props ? tieneIdempotencyKeyEnProps(props, tokens) : false) || Boolean(instanciaBase?.tieneIdempotencyKey);

    if (props) {
      const propRetry = props.get('retry') ?? props.get('retrypolicy');
      if (propRetry && tokens[propRetry.valorInicio]?.valor === '{') {
        const cierreR = encontrarCierre(tokens, propRetry.valorInicio, '{', '}');
        if (cierreR !== -1) {
          const retryProps = extraerPropiedadesObjeto(tokens, propRetry.valorInicio, cierreR);
          for (const k of CLAVES_REINTENTOS) {
            const pr = retryProps.get(k);
            if (!pr) continue;
            const n = evaluarNumeroEstatico(tokens, pr.valorInicio, pr.valorFin);
            const b = evaluarBooleanoONuloEstatico(tokens, pr.valorInicio, pr.valorFin);
            if (b === true || n === Infinity || (n !== null && n < 0)) {
              candidatos.push(
                crearHallazgo('reintentos-infinitos', {
                  archivo,
                  linea: pr.linea,
                  columna: pr.columna,
                  cliente: tipoCliente,
                  detalle: `Opción retry de "${tipoCliente}" fija ${pr.claveOriginal} infinito o sin cota.`,
                })
              );
            } else if (n !== null && n > maxReintentos) {
              candidatos.push(
                crearHallazgo('reintentos-excesivos', {
                  archivo,
                  linea: pr.linea,
                  columna: pr.columna,
                  cliente: tipoCliente,
                  detalle: `Opción retry de "${tipoCliente}" fija ${pr.claveOriginal}=${n} (> ${maxReintentos}).`,
                })
              );
            }
          }
          const resBk = inspeccionarBackoffSinJitterEnProps(retryProps, tokens, funcionesConJitter);
          if (resBk.sinJitter) {
            candidatos.push(
              crearHallazgo('backoff-sin-jitter', {
                archivo,
                linea: resBk.linea,
                columna: resBk.columna,
                cliente: tipoCliente,
                detalle: `Opción retry de "${tipoCliente}" carece de backoff con jitter aleatorio.`,
              })
            );
          }
          const metRetry = inspeccionarMetodosEnPropiedades(retryProps, tokens);
          for (const m of metRetry) metodosCall.add(m);
          const noIdempRetry = [...metodosCall].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
          if (noIdempRetry.length > 0 && !tieneIdempotencyCall && !tieneIdempotencyKeyEnProps(retryProps, tokens)) {
            candidatos.push(
              crearHallazgo('reintento-no-idempotente', {
                archivo,
                linea: propRetry.linea,
                columna: propRetry.columna,
                cliente: tipoCliente,
                detalle: `Opción retry de "${tipoCliente}" reintenta ${noIdempRetry.join(', ')} sin Idempotency-Key.`,
              })
            );
          }
        }
      }
    }

    llamadasHttp.push({
      tipoCliente,
      linea: lineaCall,
      columna: colCall,
      tokenInicio: i,
      tokenFin: idxCierraParen,
      props,
      instanciaBase,
      metodos: metodosCall,
      tieneIdempotencyKey: tieneIdempotencyCall,
    });
  }

  let emitioCircuitBreakerArchivo = false;

  // 3. Detectar bucles de reintentos infinitos, excesivos, sin jitter y POST/PATCH inseguros
  for (const bucle of bucles) {
    const llamadasEnBucle = llamadasHttp.filter(
      (c) => c.tokenInicio >= bucle.cuerpoInicio && c.tokenFin <= bucle.cuerpoFin
    );
    if (llamadasEnBucle.length === 0) continue;

    const { esInfinito, limiteExcesivo } = analizarCondicionBucleReintento(bucle, tokens, maxReintentos);
    if (esInfinito) {
      candidatos.push(
        crearHallazgo('reintentos-infinitos', {
          archivo,
          linea: bucle.linea,
          columna: bucle.columna,
          cliente: `bucle-${bucle.tipo}`,
          detalle: `Bucle "${bucle.tipo}" con llamada HTTP carece de límite máximo finito de reintentos.`,
        })
      );
    } else if (limiteExcesivo !== null) {
      candidatos.push(
        crearHallazgo('reintentos-excesivos', {
          archivo,
          linea: bucle.linea,
          columna: bucle.columna,
          cliente: `bucle-${bucle.tipo}`,
          detalle: `Bucle "${bucle.tipo}" permite hasta ${limiteExcesivo} reintentos, superando maxReintentos (${maxReintentos}).`,
        })
      );
    }

    if (!rangoTieneJitter(tokens, bucle.cuerpoInicio, bucle.cuerpoFin, funcionesConJitter)) {
      candidatos.push(
        crearHallazgo('backoff-sin-jitter', {
          archivo,
          linea: bucle.linea,
          columna: bucle.columna,
          cliente: `bucle-${bucle.tipo}`,
          detalle: `Bucle de reintentos "${bucle.tipo}" carece de jitter aleatorio (riesgo de thundering herd).`,
        })
      );
    }

    const tieneIdemBucle = rangoTieneIdempotencyKey(tokens, bucle.cuerpoInicio, bucle.cuerpoFin);
    for (const c of llamadasEnBucle) {
      const noIdempotentes = [...c.metodos].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
      if (noIdempotentes.length > 0 && !c.tieneIdempotencyKey && !tieneIdemBucle) {
        candidatos.push(
          crearHallazgo('reintento-no-idempotente', {
            archivo,
            linea: c.linea,
            columna: c.columna,
            cliente: c.tipoCliente,
            detalle: `Reintento en "${c.tipoCliente}" (${noIdempotentes.join(', ')}) sin cabecera Idempotency-Key.`,
          })
        );
      }
    }
  }

  // 4. Detectar funciones recursivas de reintento sin guardia, jitter ni idempotencia
  for (const fn of funciones) {
    const llamadasEnFn = llamadasHttp.filter(
      (c) => c.tokenInicio >= fn.cuerpoInicio && c.tokenFin <= fn.cuerpoFin
    );
    if (llamadasEnFn.length === 0) continue;

    const esRecursiva =
      Boolean(fn.nombre) &&
      tokens
        .slice(fn.cuerpoInicio, fn.cuerpoFin)
        .some((t, idx, arr) => t.tipo === 'ident' && t.valor === fn.nombre && arr[idx + 1]?.valor === '(');

    if (!esRecursiva) continue;

    if (esFuncionRecursivaSinCota(fn, tokens)) {
      candidatos.push(
        crearHallazgo('reintentos-infinitos', {
          archivo,
          linea: fn.linea,
          columna: fn.columna,
          cliente: fn.nombre,
          detalle: `Función "${fn.nombre}" realiza reintento recursivo sobre llamada HTTP sin contador o cota máxima verificada.`,
        })
      );
    }

    if (!rangoTieneJitter(tokens, fn.cuerpoInicio, fn.cuerpoFin, funcionesConJitter)) {
      candidatos.push(
        crearHallazgo('backoff-sin-jitter', {
          archivo,
          linea: fn.linea,
          columna: fn.columna,
          cliente: fn.nombre,
          detalle: `Reintento recursivo en "${fn.nombre}" carece de backoff con jitter aleatorio.`,
        })
      );
    }

    const tieneIdemFn = rangoTieneIdempotencyKey(tokens, fn.cuerpoInicio, fn.cuerpoFin);
    for (const c of llamadasEnFn) {
      const noIdempotentes = [...c.metodos].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
      if (noIdempotentes.length > 0 && !c.tieneIdempotencyKey && !tieneIdemFn) {
        candidatos.push(
          crearHallazgo('reintento-no-idempotente', {
            archivo,
            linea: c.linea,
            columna: c.columna,
            cliente: c.tipoCliente,
            detalle: `Reintento recursivo sobre "${c.tipoCliente}" (${noIdempotentes.join(', ')}) sin cabecera Idempotency-Key.`,
          })
        );
      }
    }
  }

  // 5. Detectar wrappers de reintentos (axiosRetry, pRetry, retry, withRetry)
  const llamadasYaReportadasIdem = new Set();
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const tk = tokens[i];
    if (tk.tipo !== 'ident' || !WRAPPERS_REINTENTO.has(tk.valor) || tokens[i + 1]?.valor !== '(') continue;
    const cierre = encontrarCierre(tokens, i + 1, '(', ')');
    if (cierre === -1) continue;

    const llamadasEnWrapper = llamadasHttp.filter((c) => c.tokenInicio > i && c.tokenFin < cierre);
    const args = dividirArgumentos(tokens, i + 1, cierre);
    let tienePropsOpciones = false;
    let wrapperProtegeIdempotentes = false;

    for (const arg of args) {
      if (tokens[arg.inicio]?.valor !== '{') continue;
      const cierreObj = encontrarCierre(tokens, arg.inicio, '{', '}');
      if (cierreObj === -1) continue;
      tienePropsOpciones = true;
      iniciosOpcionesAuditadas.add(arg.inicio);
      const props = extraerPropiedadesObjeto(tokens, arg.inicio, cierreObj);

      for (const k of CLAVES_REINTENTOS) {
        const p = props.get(k);
        if (!p) continue;
        const boolVal = evaluarBooleanoONuloEstatico(tokens, p.valorInicio, p.valorFin);
        const num = evaluarNumeroEstatico(tokens, p.valorInicio, p.valorFin);
        if (boolVal === true || num === Infinity || (num !== null && num < 0)) {
          candidatos.push(
            crearHallazgo('reintentos-infinitos', {
              archivo,
              linea: p.linea,
              columna: p.columna,
              cliente: tk.valor,
              detalle: `Configuración "${tk.valor}" fija ${p.claveOriginal} sin cota superior finita.`,
            })
          );
        } else if (num !== null && num > maxReintentos) {
          candidatos.push(
            crearHallazgo('reintentos-excesivos', {
              archivo,
              linea: p.linea,
              columna: p.columna,
              cliente: tk.valor,
              detalle: `Configuración "${tk.valor}" fija ${p.claveOriginal}=${num} (> ${maxReintentos}).`,
            })
          );
        }
      }

      const resBackoff = inspeccionarBackoffSinJitterEnProps(props, tokens, funcionesConJitter);
      if (resBackoff.sinJitter && !rangoTieneJitter(tokens, i + 1, cierre, funcionesConJitter)) {
        candidatos.push(
          crearHallazgo('backoff-sin-jitter', {
            archivo,
            linea: resBackoff.linea,
            columna: resBackoff.columna,
            cliente: tk.valor,
            detalle: `Configuración "${tk.valor}" utiliza espera fija/determinista sin jitter aleatorio.`,
          })
        );
      }

      const metodosWrapper = inspeccionarMetodosEnPropiedades(props, tokens);
      const noIdempWrapper = [...metodosWrapper].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
      const tieneIdemWrapper = tieneIdempotencyKeyEnProps(props, tokens) || rangoTieneIdempotencyKey(tokens, i + 1, cierre);
      if (noIdempWrapper.length > 0 && !tieneIdemWrapper) {
        candidatos.push(
          crearHallazgo('reintento-no-idempotente', {
            archivo,
            linea: tk.linea,
            columna: tk.columna,
            cliente: tk.valor,
            detalle: `Política "${tk.valor}" habilita reintentos sobre ${noIdempWrapper.join(', ')} sin Idempotency-Key.`,
          })
        );
      }

      const propCond = props.get('retrycondition');
      if (propCond) {
        const segmento = tokens.slice(propCond.valorInicio, propCond.valorFin + 1).map((t) => t.valor).join('');
        if (/isIdempotent|isNetworkOrIdempotent/i.test(segmento)) {
          wrapperProtegeIdempotentes = true;
        }
      }
    }

    if (!tienePropsOpciones && !rangoTieneJitter(tokens, i + 1, cierre, funcionesConJitter)) {
      candidatos.push(
        crearHallazgo('backoff-sin-jitter', {
          archivo,
          linea: tk.linea,
          columna: tk.columna,
          cliente: tk.valor,
          detalle: `Llamada a "${tk.valor}" sin configuración explícita de backoff con jitter.`,
        })
      );
    }

    const tieneIdemAlcance = rangoTieneIdempotencyKey(tokens, i + 1, cierre);
    for (const c of llamadasEnWrapper) {
      const noIdemp = [...c.metodos].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
      if (noIdemp.length > 0 && !c.tieneIdempotencyKey && !tieneIdemAlcance && !wrapperProtegeIdempotentes) {
        llamadasYaReportadasIdem.add(c);
        candidatos.push(
          crearHallazgo('reintento-no-idempotente', {
            archivo,
            linea: c.linea,
            columna: c.columna,
            cliente: c.tipoCliente,
            detalle: `Llamada "${c.tipoCliente}" (${noIdemp.join(', ')}) dentro de "${tk.valor}" carece de Idempotency-Key.`,
          })
        );
      }
    }

    // Si es axiosRetry(instancia, ...), revisar si la instancia realiza .post/.patch sin Idempotency-Key
    if (tk.valor === 'axiosRetry' && args[0] && tokens[args[0].inicio]?.tipo === 'ident' && !wrapperProtegeIdempotentes) {
      const nombreCliente = tokens[args[0].inicio].valor;
      for (const c of llamadasHttp) {
        if (llamadasYaReportadasIdem.has(c)) continue;
        if (c.tipoCliente === nombreCliente || c.tipoCliente.startsWith(`${nombreCliente}.`)) {
          const noIdemp = [...c.metodos].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
          if (noIdemp.length > 0 && !c.tieneIdempotencyKey) {
            candidatos.push(
              crearHallazgo('reintento-no-idempotente', {
                archivo,
                linea: c.linea,
                columna: c.columna,
                cliente: c.tipoCliente,
                detalle: `Cliente "${nombreCliente}" con axiosRetry ejecuta ${noIdemp.join(', ')} sin Idempotency-Key.`,
              })
            );
          }
        }
      }
    }
  }

  // 6. Auditar objetos sueltos de política de red no visitados dentro de llamadas HTTP
  for (const [, objInfo] of objetosLocales.entries()) {
    if (iniciosOpcionesAuditadas.has(objInfo.abre)) continue;
    const claves = [...objInfo.props.keys()];
    const coincidencias = claves.filter((k) => CLAVES_INDICADOR_RED.has(k));
    if (coincidencias.length < 2) continue;

    totalClientesDetectados += 1;
    const primeraProp = objInfo.props.values().next().value;
    const timeoutRes = inspeccionarTimeoutEnPropiedades(objInfo.props, contextoAbort, tokens);
    if (!timeoutRes.tieneControlTimeout) {
      candidatos.push(
        crearHallazgo('cliente-sin-timeout', {
          archivo,
          linea: primeraProp?.linea ?? 1,
          columna: primeraProp?.columna ?? 1,
          cliente: 'politica-objeto',
          detalle: 'Objeto de política HTTP/reintento carece de timeout positivo o AbortSignal.',
        })
      );
    } else if (timeoutRes.timeoutExplicito !== null && timeoutRes.timeoutExplicito > maxTimeoutMs) {
      candidatos.push(
        crearHallazgo('timeout-excesivo', {
          archivo,
          linea: timeoutRes.lineaHallazgo ?? 1,
          columna: timeoutRes.columnaHallazgo ?? 1,
          cliente: 'politica-objeto',
          detalle: `Objeto de política HTTP fija timeout=${timeoutRes.timeoutExplicito} ms (> ${maxTimeoutMs} ms).`,
        })
      );
    }

    for (const k of CLAVES_REINTENTOS) {
      const p = objInfo.props.get(k);
      if (!p) continue;
      const num = evaluarNumeroEstatico(tokens, p.valorInicio, p.valorFin);
      const boolVal = evaluarBooleanoONuloEstatico(tokens, p.valorInicio, p.valorFin);
      if (boolVal === true || num === Infinity || (num !== null && num < 0)) {
        candidatos.push(
          crearHallazgo('reintentos-infinitos', {
            archivo,
            linea: p.linea,
            columna: p.columna,
            cliente: 'politica-objeto',
            detalle: `Objeto de política HTTP define ${p.claveOriginal} infinito o sin cota.`,
          })
        );
      } else if (num !== null && num > maxReintentos) {
        candidatos.push(
          crearHallazgo('reintentos-excesivos', {
            archivo,
            linea: p.linea,
            columna: p.columna,
            cliente: 'politica-objeto',
            detalle: `Objeto de política HTTP define ${p.claveOriginal}=${num} (> ${maxReintentos}).`,
          })
        );
      }
    }

    const resBackoffObj = inspeccionarBackoffSinJitterEnProps(objInfo.props, tokens, funcionesConJitter);
    if (resBackoffObj.sinJitter) {
      candidatos.push(
        crearHallazgo('backoff-sin-jitter', {
          archivo,
          linea: resBackoffObj.linea,
          columna: resBackoffObj.columna,
          cliente: 'politica-objeto',
          detalle: 'Objeto de política de reintentos carece de estrategia con jitter.',
        })
      );
    }

    const metodosObj = inspeccionarMetodosEnPropiedades(objInfo.props, tokens);
    const noIdempObj = [...metodosObj].filter((m) => METODOS_NO_IDEMPOTENTES.has(m));
    if (noIdempObj.length > 0 && !tieneIdempotencyKeyEnProps(objInfo.props, tokens)) {
      candidatos.push(
        crearHallazgo('reintento-no-idempotente', {
          archivo,
          linea: primeraProp?.linea ?? 1,
          columna: primeraProp?.columna ?? 1,
          cliente: 'politica-objeto',
          detalle: `Objeto de política reintenta ${noIdempObj.join(', ')} sin Idempotency-Key.`,
        })
      );
    }

    const propCb = objInfo.props.get('circuitbreaker') ?? objInfo.props.get('circuit_breaker') ?? objInfo.props.get('breaker');
    if (
      !propCb ||
      evaluarBooleanoONuloEstatico(tokens, propCb.valorInicio, propCb.valorFin) === false ||
      evaluarBooleanoONuloEstatico(tokens, propCb.valorInicio, propCb.valorFin) === null
    ) {
      if (!tieneCircuitBreakerActivo) {
        emitioCircuitBreakerArchivo = true;
        candidatos.push(
          crearHallazgo('circuit-breaker-ausente', {
            archivo,
            linea: propCb?.linea ?? primeraProp?.linea ?? 1,
            columna: propCb?.columna ?? primeraProp?.columna ?? 1,
            cliente: 'politica-objeto',
            detalle: 'Objeto de política de red no habilita Circuit Breaker.',
          })
        );
      }
    }

    const propFb = objInfo.props.get('fallback') ?? objInfo.props.get('onfallback') ?? objInfo.props.get('degradedresponse');
    if (
      !propFb ||
      evaluarBooleanoONuloEstatico(tokens, propFb.valorInicio, propFb.valorFin) === false ||
      evaluarBooleanoONuloEstatico(tokens, propFb.valorInicio, propFb.valorFin) === null
    ) {
      if (!archivoTieneFallbackGlobal) {
        candidatos.push(
          crearHallazgo('fallback-ausente', {
            archivo,
            linea: propFb?.linea ?? primeraProp?.linea ?? 1,
            columna: propFb?.columna ?? primeraProp?.columna ?? 1,
            cliente: 'politica-objeto',
            detalle: 'Objeto de política de red carece de estrategia fallback.',
          })
        );
      }
    }
  }

  // 7. Verificar Circuit Breaker global cuando el archivo realiza llamadas HTTP
  if (!tieneCircuitBreakerActivo && !emitioCircuitBreakerArchivo && (llamadasHttp.length > 0 || instanciasCliente.size > 0)) {
    const referencia = llamadasHttp[0] ?? instanciasCliente.values().next().value;
    candidatos.push(
      crearHallazgo('circuit-breaker-ausente', {
        archivo,
        linea: referencia?.linea ?? 1,
        columna: referencia?.columna ?? 1,
        cliente: referencia?.tipoCliente ?? referencia?.fabrica ?? 'modulo-http',
        detalle: 'Módulo con llamadas HTTP externas no implementa protección Circuit Breaker.',
      })
    );
  }

  // 8. Verificar manejo de fallo / fallback por cada llamada HTTP
  for (const c of llamadasHttp) {
    if (!llamadaTieneFallback(c, tokens, bloquesTryCatch, archivoTieneFallbackGlobal)) {
      candidatos.push(
        crearHallazgo('fallback-ausente', {
          archivo,
          linea: c.linea,
          columna: c.columna,
          cliente: c.tipoCliente,
          detalle: `Llamada "${c.tipoCliente}" sin bloque try/catch con recuperación ni estrategia fallback.`,
        })
      );
    }
  }

  return finalizarReporteResiliencia(candidatos, {
    archivo,
    totalClientesDetectados,
    reglasDesactivadas,
  });
}

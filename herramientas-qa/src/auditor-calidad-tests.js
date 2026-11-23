/**
 * Auditor de Calidad de Tests y Resiliencia a Mutación (9.º Pilar QA)
 *
 * Módulo puro sin dependencias externas que tokeniza archivos de prueba JS/TS,
 * reconstruye bloques de suites/casos y detecta antipatrones que degradan la
 * capacidad de detección de defectos (aserciones vacías, tautologías, pruebas
 * omitidas, .only, títulos duplicados y riesgos de flakiness no deterministas).
 */

export const REGLAS_CALIDAD_TESTS = Object.freeze({
  'prueba-sin-aserciones': Object.freeze({
    id: 'prueba-sin-aserciones',
    severidad: 'critica',
    penalizacion: 25,
    descripcion: 'Caso de prueba activo sin ninguna aserción efectiva (pasa siempre en verde).',
    sugerencia: 'Agregar aserciones específicas sobre el valor retornado, estado o excepción esperada.',
  }),
  'asercion-incompleta': Object.freeze({
    id: 'asercion-incompleta',
    severidad: 'critica',
    penalizacion: 22,
    descripcion: 'Llamada a expect(...) sin matcher encadenado que verifique un resultado.',
    sugerencia: 'Encadenar un matcher explícito como .toBe(), .toEqual() o .toThrow().',
  }),
  'tautologia-trivial': Object.freeze({
    id: 'tautologia-trivial',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Aserción tautológica (ej. expect(true).toBe(true), assert.ok(true), x === x).',
    sugerencia: 'Asertar contra el resultado calculado por el sistema bajo prueba, no contra constantes idénticas.',
  }),
  'prueba-exclusiva-only': Object.freeze({
    id: 'prueba-exclusiva-only',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Uso de .only / fit / fdescribe que silencia el resto de la suite en CI.',
    sugerencia: 'Eliminar el modificador exclusivo antes de integrar cambios al repositorio.',
  }),
  'prueba-omitida': Object.freeze({
    id: 'prueba-omitida',
    severidad: 'media',
    penalizacion: 12,
    descripcion: 'Prueba deshabilitada mediante .skip, .todo, xit, xtest o xdescribe.',
    sugerencia: 'Reparar y reactivar la prueba omitida o documentar un ticket de seguimiento acotado.',
  }),
  'titulo-duplicado': Object.freeze({
    id: 'titulo-duplicado',
    severidad: 'media',
    penalizacion: 12,
    descripcion: 'Dos o más pruebas comparten exactamente el mismo título dentro del mismo alcance.',
    sugerencia: 'Diferenciar los títulos describiendo la condición y expectativa única de cada caso.',
  }),
  'riesgo-flakiness-no-determinista': Object.freeze({
    id: 'riesgo-flakiness-no-determinista',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Uso de Math.random(), Date.now() o new Date() sin mock ni temporizadores falsos.',
    sugerencia: 'Inyectar semillas deterministas o usar mock.timers / useFakeTimers().',
  }),
  'archivo-sin-pruebas': Object.freeze({
    id: 'archivo-sin-pruebas',
    severidad: 'alta',
    penalizacion: 50,
    descripcion: 'El archivo de pruebas no declara ningún bloque it() o test() reconocible.',
    sugerencia: 'Agregar casos de prueba ejecutables o eliminar el archivo vacío.',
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

const SUITES_RAIZ = new Set(['describe', 'xdescribe', 'fdescribe', 'suite', 'context', 'xcontext']);
const PRUEBAS_RAIZ = new Set(['it', 'xit', 'fit', 'test', 'xtest', 'specify']);
const MODIFICADORES_BLOQUE = new Set([
  'skip',
  'only',
  'todo',
  'concurrent',
  'serial',
  'parallel',
  'describe',
  'each',
  'for',
]);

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
 * Tokenizador léxico ligero para código JS/TS sin dependencias externas.
 * Omite comentarios y separa literales de cadena, plantillas, regex y código real.
 *
 * @param {string} codigo
 * @returns {Array<{ tipo: string, valor: string, linea: number, columna: number, esPlantilla?: boolean }>}
 */
export function tokenizarCodigoTest(codigo) {
  if (typeof codigo !== 'string') {
    throw new TypeError('El codigo fuente de pruebas debe ser una cadena de texto');
  }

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
    if (!esContinuacion) {
      avanzar(1); // consume `
    }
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
      if (ch === '[' && !enClase) {
        enClase = true;
      } else if (ch === ']' && enClase) {
        enClase = false;
      } else if (ch === '/' && !enClase) {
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
      while (i < codigo.length && codigo[i] !== '\n') {
        avanzar(1);
      }
      continue;
    }

    if (ch === '/' && codigo[i + 1] === '*') {
      avanzar(2);
      while (i < codigo.length && !(codigo[i] === '*' && codigo[i + 1] === '/')) {
        avanzar(1);
      }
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
      while (i < codigo.length && esParteIdentificador(codigo[i])) {
        avanzar(1);
      }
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
        profundidadLlaves -= 1;
        avanzar(1);
        leerSegmentoPlantilla(true);
        continue;
      }
      profundidadLlaves = Math.max(0, profundidadLlaves - 1);
      tokens.push({ tipo: 'puntuacion', valor: '}', linea, columna });
      avanzar(1);
      continue;
    }

    const opMulti = OPERADORES_MULTI.find((op) => codigo.startsWith(op, i));
    if (opMulti) {
      tokens.push({ tipo: 'puntuacion', valor: opMulti, linea, columna });
      avanzar(opMulti.length);
      continue;
    }

    tokens.push({ tipo: 'puntuacion', valor: ch, linea, columna });
    avanzar(1);
  }

  return tokens;
}

function encontrarCierrePar(tokens, idxAbre, abre, cierra) {
  let profundidad = 0;
  for (let i = idxAbre; i < tokens.length; i += 1) {
    if (tokens[i].tipo === 'puntuacion') {
      if (tokens[i].valor === abre) profundidad += 1;
      else if (tokens[i].valor === cierra) {
        profundidad -= 1;
        if (profundidad === 0) return i;
      }
    }
  }
  return -1;
}

function dividirArgumentos(tokens, idxAbreParen, idxCierraParen) {
  const args = [];
  let pParen = 0;
  let pLlave = 0;
  let pCorchete = 0;
  let inicioActual = idxAbreParen + 1;

  for (let i = idxAbreParen + 1; i < idxCierraParen; i += 1) {
    const tk = tokens[i];
    if (tk.tipo === 'puntuacion') {
      if (tk.valor === '(') pParen += 1;
      else if (tk.valor === ')') pParen -= 1;
      else if (tk.valor === '{') pLlave += 1;
      else if (tk.valor === '}') pLlave -= 1;
      else if (tk.valor === '[') pCorchete += 1;
      else if (tk.valor === ']') pCorchete -= 1;
      else if (tk.valor === ',' && pParen === 0 && pLlave === 0 && pCorchete === 0) {
        if (inicioActual < i) {
          args.push({ inicio: inicioActual, fin: i - 1 });
        }
        inicioActual = i + 1;
      }
    }
  }

  if (inicioActual < idxCierraParen) {
    args.push({ inicio: inicioActual, fin: idxCierraParen - 1 });
  }
  return args;
}

function extraerTextoEstatico(tokens, inicio, fin) {
  if (inicio > fin) return null;
  if (inicio === fin && tokens[inicio]?.tipo === 'cadena') {
    return tokens[inicio].valor;
  }

  let acumulado = '';
  for (let i = inicio; i <= fin; i += 1) {
    const tk = tokens[i];
    if (tk.tipo === 'cadena') {
      acumulado += tk.valor;
    } else if (tk.tipo === 'puntuacion' && tk.valor === '+') {
      continue;
    } else {
      return null;
    }
  }
  return acumulado;
}

function tieneOpcionBooleanaVerdadera(tokens, inicio, fin, clave) {
  for (let i = inicio; i <= fin - 2; i += 1) {
    if (
      (tokens[i].tipo === 'ident' || tokens[i].tipo === 'cadena') &&
      tokens[i].valor === clave &&
      tokens[i + 1].tipo === 'puntuacion' &&
      tokens[i + 1].valor === ':' &&
      tokens[i + 2].tipo === 'ident' &&
      tokens[i + 2].valor === 'true'
    ) {
      return true;
    }
  }
  return false;
}

function extraerCuerpoCallback(tokens, inicio, fin) {
  let pParen = 0;
  let pLlave = 0;
  let pCorchete = 0;

  for (let i = inicio; i <= fin; i += 1) {
    const tk = tokens[i];
    if (tk.tipo === 'puntuacion') {
      if (tk.valor === '(') pParen += 1;
      else if (tk.valor === ')') pParen -= 1;
      else if (tk.valor === '{') pLlave += 1;
      else if (tk.valor === '}') pLlave -= 1;
      else if (tk.valor === '[') pCorchete += 1;
      else if (tk.valor === ']') pCorchete -= 1;

      if (tk.valor === '=>' && pParen === 0 && pLlave === 0 && pCorchete === 0) {
        const sig = tokens[i + 1];
        if (sig?.tipo === 'puntuacion' && sig.valor === '{') {
          const cierre = encontrarCierrePar(tokens, i + 1, '{', '}');
          if (cierre !== -1 && cierre <= fin) {
            return { esBloque: true, inicio: i + 2, fin: cierre - 1 };
          }
        }
        return { esBloque: false, inicio: i + 1, fin };
      }
    }

    if (tk.tipo === 'ident' && tk.valor === 'function' && pParen === 0 && pLlave === 0) {
      const idxAbreParen = tokens.findIndex(
        (t, pos) => pos > i && pos <= fin && t.tipo === 'puntuacion' && t.valor === '('
      );
      if (idxAbreParen !== -1) {
        const idxCierraParen = encontrarCierrePar(tokens, idxAbreParen, '(', ')');
        if (idxCierraParen !== -1) {
          let cursorLlave = idxCierraParen + 1;
          while (
            cursorLlave <= fin &&
            !(tokens[cursorLlave].tipo === 'puntuacion' && tokens[cursorLlave].valor === '{')
          ) {
            cursorLlave += 1;
          }
          if (cursorLlave <= fin) {
            const cierre = encontrarCierrePar(tokens, cursorLlave, '{', '}');
            if (cierre !== -1 && cierre <= fin) {
              return { esBloque: true, inicio: cursorLlave + 1, fin: cierre - 1 };
            }
          }
        }
      }
    }
  }

  return null;
}

function esInicioDeclaracionBloque(tokens, idx) {
  const tk = tokens[idx];
  if (!tk || tk.tipo !== 'ident') return false;
  if (!SUITES_RAIZ.has(tk.valor) && !PRUEBAS_RAIZ.has(tk.valor)) return false;

  if (idx > 0) {
    const prev = tokens[idx - 1];
    if (prev.tipo === 'puntuacion' && (prev.valor === '.' || prev.valor === '?.')) {
      return false;
    }
    if (prev.tipo === 'ident' && ['function', 'const', 'let', 'var'].includes(prev.valor)) {
      return false;
    }
  }
  return true;
}

function leerLlamadaBloque(tokens, idx) {
  const raiz = tokens[idx].valor;
  const modificadores = [];
  let cursor = idx + 1;

  while (cursor + 1 < tokens.length) {
    if (
      tokens[cursor].tipo === 'puntuacion' &&
      tokens[cursor].valor === '.' &&
      tokens[cursor + 1].tipo === 'ident' &&
      MODIFICADORES_BLOQUE.has(tokens[cursor + 1].valor)
    ) {
      const mod = tokens[cursor + 1].valor;
      modificadores.push(mod);
      cursor += 2;
      if ((mod === 'each' || mod === 'for') && tokens[cursor]?.valor === '(') {
        const cierreEach = encontrarCierrePar(tokens, cursor, '(', ')');
        if (cierreEach === -1) return null;
        cursor = cierreEach + 1;
      }
      continue;
    }
    break;
  }

  if (tokens[cursor]?.tipo !== 'puntuacion' || tokens[cursor].valor !== '(') {
    return null;
  }
  const idxCierraParen = encontrarCierrePar(tokens, cursor, '(', ')');
  if (idxCierraParen === -1) return null;

  const args = dividirArgumentos(tokens, cursor, idxCierraParen);
  if (args.length === 0) return null;

  const esSuite = SUITES_RAIZ.has(raiz) || modificadores.includes('describe');
  const esOnly = raiz.startsWith('f') || modificadores.includes('only');
  const esTodo =
    modificadores.includes('todo') ||
    (!esSuite && args.length === 1) ||
    (args[1] && tieneOpcionBooleanaVerdadera(tokens, args[1].inicio, args[1].fin, 'todo'));
  const esSkipped =
    raiz.startsWith('x') ||
    modificadores.includes('skip') ||
    esTodo ||
    (args[1] && tieneOpcionBooleanaVerdadera(tokens, args[1].inicio, args[1].fin, 'skip'));

  const titulo = extraerTextoEstatico(tokens, args[0].inicio, args[0].fin);
  let cuerpo = null;
  for (let a = args.length - 1; a >= 1; a -= 1) {
    cuerpo = extraerCuerpoCallback(tokens, args[a].inicio, args[a].fin);
    if (cuerpo) break;
  }

  return {
    raiz,
    modificadores,
    esSuite,
    esSkipped,
    esTodo,
    esOnly,
    titulo,
    lineaInicio: tokens[idx].linea,
    lineaFin: tokens[idxCierraParen].linea,
    idxCierraParen,
    cuerpo,
  };
}

/**
 * Extrae jerarquía de suites (`describe`/`suite`) y casos de prueba (`it`/`test`)
 * a partir de tokens JS/TS.
 *
 * @param {ReturnType<typeof tokenizarCodigoTest>} tokens
 */
export function extraerBloquesPruebas(tokens) {
  const suites = [];
  const pruebas = [];
  const pilaAlcance = [];

  function recorrer(inicio, fin) {
    let i = inicio;
    while (i <= fin) {
      if (esInicioDeclaracionBloque(tokens, i)) {
        const llamada = leerLlamadaBloque(tokens, i);
        if (llamada) {
          const alcanceActual = pilaAlcance.join(' › ');
          if (llamada.esSuite) {
            const nombreSuite = llamada.titulo ?? `(suite línea ${llamada.lineaInicio})`;
            suites.push({
              titulo: llamada.titulo,
              alcance: alcanceActual,
              lineaInicio: llamada.lineaInicio,
              lineaFin: llamada.lineaFin,
              esSkipped: llamada.esSkipped,
              esOnly: llamada.esOnly,
            });
            if (llamada.cuerpo) {
              pilaAlcance.push(nombreSuite);
              recorrer(llamada.cuerpo.inicio, llamada.cuerpo.fin);
              pilaAlcance.pop();
            }
            i = llamada.idxCierraParen + 1;
            continue;
          }

          pruebas.push({
            titulo: llamada.titulo,
            alcance: alcanceActual,
            lineaInicio: llamada.lineaInicio,
            lineaFin: llamada.lineaFin,
            esSkipped: llamada.esSkipped,
            esTodo: llamada.esTodo,
            esOnly: llamada.esOnly,
            cuerpoInicio: llamada.cuerpo ? llamada.cuerpo.inicio : -1,
            cuerpoFin: llamada.cuerpo ? llamada.cuerpo.fin : -2,
          });
          i = llamada.idxCierraParen + 1;
          continue;
        }
      }
      i += 1;
    }
  }

  recorrer(0, tokens.length - 1);
  return { suites, pruebas };
}

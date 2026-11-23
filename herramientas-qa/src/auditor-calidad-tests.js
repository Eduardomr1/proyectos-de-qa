/**
 * Auditor de Calidad de Tests y Resiliencia a Mutación (9.º Pilar QA)
 *
 * Módulo puro sin dependencias externas que tokeniza archivos de prueba JS/TS,
 * reconstruye bloques de suites/casos y detecta antipatrones que degradan la
 * capacidad de detección de defectos (aserciones vacías, tautologías, pruebas
 * omitidas, .only, títulos duplicados y riesgos de flakiness no deterministas).
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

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

  const esOpcionesObjeto =
    args[1] !== undefined &&
    tokens[args[1].inicio]?.tipo === 'puntuacion' &&
    tokens[args[1].inicio]?.valor === '{' &&
    tokens[args[1].fin]?.tipo === 'puntuacion' &&
    tokens[args[1].fin]?.valor === '}';

  const esSuite = SUITES_RAIZ.has(raiz) || modificadores.includes('describe');
  const esOnly = raiz.startsWith('f') || modificadores.includes('only');
  const esTodo =
    modificadores.includes('todo') ||
    (!esSuite && args.length === 1) ||
    (esOpcionesObjeto && tieneOpcionBooleanaVerdadera(tokens, args[1].inicio, args[1].fin, 'todo'));
  const esSkipped =
    raiz.startsWith('x') ||
    modificadores.includes('skip') ||
    esTodo ||
    (esOpcionesObjeto && tieneOpcionBooleanaVerdadera(tokens, args[1].inicio, args[1].fin, 'skip'));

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

const MATCHERS_IGUALDAD = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'eql',
  'equal',
  'deepEqual',
  'deepStrictEqual',
]);

const MATCHERS_CONSTANTES_BOOLEANAS = new Set([
  'toBeTruthy',
  'toBeFalsy',
  'toBeNull',
  'toBeUndefined',
  'toBeDefined',
]);

const METODOS_ASSERT_IGUALDAD = new Set([
  'equal',
  'strictEqual',
  'deepEqual',
  'deepStrictEqual',
]);

const METODOS_ASSERT_DESIGUALDAD = new Set([
  'notEqual',
  'notStrictEqual',
  'notDeepEqual',
  'notDeepStrictEqual',
]);

function recortarParentesisExternos(tokens, inicio, fin) {
  let a = inicio;
  let b = fin;
  while (
    a < b &&
    tokens[a]?.tipo === 'puntuacion' &&
    tokens[a]?.valor === '(' &&
    encontrarCierrePar(tokens, a, '(', ')') === b
  ) {
    a += 1;
    b -= 1;
  }
  return { inicio: a, fin: b };
}

function obtenerLiteralPrimitivo(tokens, rango) {
  const { inicio, fin } = recortarParentesisExternos(tokens, rango.inicio, rango.fin);
  if (inicio > fin) return { esLiteral: false };

  if (inicio === fin) {
    const tk = tokens[inicio];
    if (tk.tipo === 'numero') {
      return { esLiteral: true, valor: Number(tk.valor.replaceAll('_', '')), truthy: Number(tk.valor.replaceAll('_', '')) !== 0 };
    }
    if (tk.tipo === 'cadena') {
      return { esLiteral: true, valor: tk.valor, truthy: tk.valor.length > 0 };
    }
    if (tk.tipo === 'ident') {
      if (tk.valor === 'true') return { esLiteral: true, valor: true, truthy: true };
      if (tk.valor === 'false') return { esLiteral: true, valor: false, truthy: false };
      if (tk.valor === 'null') return { esLiteral: true, valor: null, truthy: false };
      if (tk.valor === 'undefined') return { esLiteral: true, valor: undefined, truthy: false };
    }
  }

  if (
    inicio + 1 === fin &&
    tokens[inicio].tipo === 'puntuacion' &&
    tokens[inicio].valor === '!' &&
    tokens[fin].tipo === 'ident'
  ) {
    if (tokens[fin].valor === 'false') return { esLiteral: true, valor: true, truthy: true };
    if (tokens[fin].valor === 'true') return { esLiteral: true, valor: false, truthy: false };
  }

  return { esLiteral: false };
}

function rangoContieneLlamada(tokens, rango) {
  for (let i = rango.inicio; i < rango.fin; i += 1) {
    const actual = tokens[i];
    const sig = tokens[i + 1];
    if (
      sig?.tipo === 'puntuacion' &&
      sig.valor === '(' &&
      (actual.tipo === 'ident' ||
        (actual.tipo === 'puntuacion' && (actual.valor === ')' || actual.valor === ']')))
    ) {
      return true;
    }
  }
  return false;
}

function tokensEstructuralmenteIguales(tokens, rangoA, rangoB) {
  const a = recortarParentesisExternos(tokens, rangoA.inicio, rangoA.fin);
  const b = recortarParentesisExternos(tokens, rangoB.inicio, rangoB.fin);
  const lenA = a.fin - a.inicio + 1;
  const lenB = b.fin - b.inicio + 1;
  if (lenA <= 0 || lenA !== lenB) return false;
  if (rangoContieneLlamada(tokens, a)) return false;

  for (let offset = 0; offset < lenA; offset += 1) {
    const ta = tokens[a.inicio + offset];
    const tb = tokens[b.inicio + offset];
    if (ta.tipo !== tb.tipo || ta.valor !== tb.valor) {
      return false;
    }
  }
  return true;
}

function crearHallazgo(reglaId, { archivo, linea, columna = 1, tituloPrueba = null, alcance = '', detalleExtra = '' }) {
  const regla = REGLAS_CALIDAD_TESTS[reglaId];
  return {
    regla: regla.id,
    severidad: regla.severidad,
    penalizacion: regla.penalizacion,
    archivo,
    linea,
    columna,
    tituloPrueba,
    alcance: alcance || null,
    detalle: detalleExtra ? `${regla.descripcion} ${detalleExtra}` : regla.descripcion,
    sugerencia: regla.sugerencia,
  };
}

function analizarAsercionesEnRango(
  tokens,
  inicio,
  fin,
  { archivo, tituloPrueba, alcance, helpersAsercion = new Set() }
) {
  let asercionesValidas = 0;
  let asercionesTotales = 0;
  let tautologias = 0;
  let incompletas = 0;
  const hallazgos = [];

  function registrarTautologia(linea, columna, detalleExtra) {
    tautologias += 1;
    hallazgos.push(
      crearHallazgo('tautologia-trivial', {
        archivo,
        linea,
        columna,
        tituloPrueba,
        alcance,
        detalleExtra,
      })
    );
  }

  let i = inicio;
  while (i <= fin) {
    const tk = tokens[i];
    const prev = i > inicio ? tokens[i - 1] : null;
    const precedidoDePunto = prev?.tipo === 'puntuacion' && (prev.valor === '.' || prev.valor === '?.');

    // 1. Llamadas expect(...) / expectTypeOf(...)
    if (
      tk.tipo === 'ident' &&
      (tk.valor === 'expect' || tk.valor === 'expectTypeOf') &&
      !precedidoDePunto &&
      tokens[i + 1]?.tipo === 'puntuacion' &&
      tokens[i + 1]?.valor === '('
    ) {
      const idxCierraTarget = encontrarCierrePar(tokens, i + 1, '(', ')');
      if (idxCierraTarget !== -1 && idxCierraTarget <= fin) {
        const rangoTarget = { inicio: i + 2, fin: idxCierraTarget - 1 };
        let cursor = idxCierraTarget + 1;
        let tieneNot = false;
        let matcherNombre = null;
        let idxAbreMatcher = -1;
        let idxCierraMatcher = -1;

        while (
          cursor + 1 <= fin &&
          tokens[cursor].tipo === 'puntuacion' &&
          (tokens[cursor].valor === '.' || tokens[cursor].valor === '?.') &&
          tokens[cursor + 1].tipo === 'ident'
        ) {
          const miembro = tokens[cursor + 1].valor;
          if (miembro === 'not') {
            tieneNot = !tieneNot;
            cursor += 2;
            continue;
          }
          if (miembro === 'resolves' || miembro === 'rejects') {
            cursor += 2;
            continue;
          }
          matcherNombre = miembro;
          cursor += 2;
          if (tokens[cursor]?.tipo === 'puntuacion' && tokens[cursor]?.valor === '(') {
            const cierreM = encontrarCierrePar(tokens, cursor, '(', ')');
            if (cierreM !== -1 && cierreM <= fin) {
              idxAbreMatcher = cursor;
              idxCierraMatcher = cierreM;
              cursor = cierreM + 1;
            }
          }
          break;
        }

        if (!matcherNombre) {
          incompletas += 1;
          hallazgos.push(
            crearHallazgo('asercion-incompleta', {
              archivo,
              linea: tk.linea,
              columna: tk.columna,
              tituloPrueba,
              alcance,
              detalleExtra: '(expect sin matcher encadenado).',
            })
          );
          i = idxCierraTarget + 1;
          continue;
        }

        asercionesTotales += 1;
        let esTautologia = false;

        if (MATCHERS_IGUALDAD.has(matcherNombre) && idxAbreMatcher !== -1) {
          const argsM = dividirArgumentos(tokens, idxAbreMatcher, idxCierraMatcher);
          if (argsM.length >= 1) {
            if (!tieneNot && tokensEstructuralmenteIguales(tokens, rangoTarget, argsM[0])) {
              esTautologia = true;
              registrarTautologia(
                tk.linea,
                tk.columna,
                `(expresiones idénticas en expect(...).${matcherNombre}(...)).`
              );
            } else if (tieneNot) {
              const litA = obtenerLiteralPrimitivo(tokens, rangoTarget);
              const litB = obtenerLiteralPrimitivo(tokens, argsM[0]);
              if (
                litA.esLiteral &&
                litB.esLiteral &&
                typeof litA.valor === 'boolean' &&
                typeof litB.valor === 'boolean' &&
                litA.valor !== litB.valor
              ) {
                esTautologia = true;
                registrarTautologia(
                  tk.linea,
                  tk.columna,
                  `(expect(${litA.valor}).not.${matcherNombre}(${litB.valor}) siempre se cumple).`
                );
              }
            }
          }
        } else if (MATCHERS_CONSTANTES_BOOLEANAS.has(matcherNombre) && !tieneNot) {
          const lit = obtenerLiteralPrimitivo(tokens, rangoTarget);
          if (lit.esLiteral) {
            const tautologiaBooleana =
              (matcherNombre === 'toBeTruthy' && lit.truthy) ||
              (matcherNombre === 'toBeFalsy' && !lit.truthy) ||
              (matcherNombre === 'toBeNull' && lit.valor === null) ||
              (matcherNombre === 'toBeUndefined' && lit.valor === undefined) ||
              matcherNombre === 'toBeDefined';
            if (tautologiaBooleana) {
              esTautologia = true;
              registrarTautologia(
                tk.linea,
                tk.columna,
                `(literal constante evaluado con .${matcherNombre}()).`
              );
            }
          }
        }

        if (!esTautologia) {
          asercionesValidas += 1;
        }
        i = cursor;
        continue;
      }
    }

    // 2. Llamadas assert(...) o assert.<metodo>(...) o t.assert.<metodo>(...)
    const esAssertValido =
      tk.tipo === 'ident' &&
      tk.valor === 'assert' &&
      (!precedidoDePunto ||
        (i - 2 >= inicio &&
          tokens[i - 2].tipo === 'ident' &&
          (tokens[i - 2].valor === 't' || tokens[i - 2].valor === 'mock')));

    if (esAssertValido) {
      if (tokens[i + 1]?.tipo === 'puntuacion' && tokens[i + 1]?.valor === '(') {
        const cierre = encontrarCierrePar(tokens, i + 1, '(', ')');
        if (cierre !== -1 && cierre <= fin) {
          asercionesTotales += 1;
          const args = dividirArgumentos(tokens, i + 1, cierre);
          const lit = args[0] ? obtenerLiteralPrimitivo(tokens, args[0]) : { esLiteral: false };
          if (lit.esLiteral && lit.truthy) {
            registrarTautologia(tk.linea, tk.columna, `(assert(${JSON.stringify(lit.valor)}) siempre es verdadero).`);
          } else {
            asercionesValidas += 1;
          }
          i = cierre + 1;
          continue;
        }
      } else if (
        tokens[i + 1]?.tipo === 'puntuacion' &&
        tokens[i + 1]?.valor === '.' &&
        tokens[i + 2]?.tipo === 'ident' &&
        tokens[i + 3]?.tipo === 'puntuacion' &&
        tokens[i + 3]?.valor === '('
      ) {
        const metodo = tokens[i + 2].valor;
        const cierre = encontrarCierrePar(tokens, i + 3, '(', ')');
        if (cierre !== -1 && cierre <= fin) {
          asercionesTotales += 1;
          const args = dividirArgumentos(tokens, i + 3, cierre);
          let esTautologia = false;

          if (metodo === 'ok' && args[0]) {
            const lit = obtenerLiteralPrimitivo(tokens, args[0]);
            if (lit.esLiteral && lit.truthy) {
              esTautologia = true;
              registrarTautologia(
                tk.linea,
                tk.columna,
                `(assert.ok(${JSON.stringify(lit.valor)}) siempre aprueba sin probar lógica real).`
              );
            }
          } else if (METODOS_ASSERT_IGUALDAD.has(metodo) && args.length >= 2) {
            if (tokensEstructuralmenteIguales(tokens, args[0], args[1])) {
              esTautologia = true;
              registrarTautologia(
                tk.linea,
                tk.columna,
                `(argumentos idénticos en assert.${metodo}(...)).`
              );
            }
          } else if (METODOS_ASSERT_DESIGUALDAD.has(metodo) && args.length >= 2) {
            const litA = obtenerLiteralPrimitivo(tokens, args[0]);
            const litB = obtenerLiteralPrimitivo(tokens, args[1]);
            if (litA.esLiteral && litB.esLiteral && !Object.is(litA.valor, litB.valor)) {
              esTautologia = true;
              registrarTautologia(
                tk.linea,
                tk.columna,
                `(literales constantes distintos en assert.${metodo}(...)).`
              );
            }
          }

          if (!esTautologia) {
            asercionesValidas += 1;
          }
          i = cierre + 1;
          continue;
        }
      }
    }

    // 3. Chai .should.
    if (
      tk.tipo === 'ident' &&
      tk.valor === 'should' &&
      precedidoDePunto &&
      tokens[i + 1]?.tipo === 'puntuacion' &&
      tokens[i + 1]?.valor === '.'
    ) {
      asercionesTotales += 1;
      asercionesValidas += 1;
    }

    // 4. Helpers locales del mismo archivo que ejecutan aserciones internamente
    if (
      tk.tipo === 'ident' &&
      !precedidoDePunto &&
      helpersAsercion.has(tk.valor) &&
      tokens[i + 1]?.tipo === 'puntuacion' &&
      tokens[i + 1]?.valor === '('
    ) {
      asercionesTotales += 1;
      asercionesValidas += 1;
    }

    i += 1;
  }

  return {
    asercionesTotales,
    asercionesValidas,
    tautologias,
    incompletas,
    hallazgos,
  };
}

function detectarHelpersAsercionLocales(tokens) {
  const helpers = new Set();

  for (let i = 0; i < tokens.length - 4; i += 1) {
    if (tokens[i].tipo === 'ident' && tokens[i].valor === 'function' && tokens[i + 1].tipo === 'ident') {
      const nombre = tokens[i + 1].valor;
      const idxAbreParen = tokens[i + 2]?.valor === '(' ? i + 2 : -1;
      if (idxAbreParen === -1) continue;
      const idxCierraParen = encontrarCierrePar(tokens, idxAbreParen, '(', ')');
      if (idxCierraParen === -1) continue;

      let cursor = idxCierraParen + 1;
      while (cursor < tokens.length && tokens[cursor].valor !== '{') {
        cursor += 1;
      }
      if (cursor >= tokens.length) continue;
      const cierreLlave = encontrarCierrePar(tokens, cursor, '{', '}');
      if (cierreLlave === -1) continue;

      const analisis = analizarAsercionesEnRango(tokens, cursor + 1, cierreLlave - 1, {
        archivo: '<helper>',
        tituloPrueba: nombre,
        alcance: '',
      });
      if (analisis.asercionesValidas > 0) {
        helpers.add(nombre);
      }
    }
  }

  return helpers;
}

function detectarMocksDeterministas(tokens) {
  let tieneMockRandom = false;
  let tieneMockReloj = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const tk = tokens[i];
    if (tk.tipo !== 'ident') continue;

    if (tk.valor === 'useFakeTimers' || tk.valor === 'setSystemTime') {
      tieneMockReloj = true;
    }
    if (
      tk.valor === 'mock' &&
      tokens[i + 1]?.valor === '.' &&
      tokens[i + 2]?.valor === 'timers'
    ) {
      tieneMockReloj = true;
    }

    if (
      (tk.valor === 'spyOn' || tk.valor === 'method' || tk.valor === 'defineProperty') &&
      tokens[i + 1]?.valor === '('
    ) {
      const cierre = encontrarCierrePar(tokens, i + 1, '(', ')');
      if (cierre !== -1) {
        const args = dividirArgumentos(tokens, i + 1, cierre);
        const arg0 = args[0] ? tokens[args[0].inicio]?.valor : '';
        const arg1 = args[1] ? extraerTextoEstatico(tokens, args[1].inicio, args[1].fin) : '';
        if (arg0 === 'Math' && arg1 === 'random') tieneMockRandom = true;
        if (arg0 === 'Date' && arg1 === 'now') tieneMockReloj = true;
      }
    }

    if (
      tk.valor === 'Math' &&
      tokens[i + 1]?.valor === '.' &&
      tokens[i + 2]?.valor === 'random' &&
      tokens[i + 3]?.valor === '='
    ) {
      tieneMockRandom = true;
    }

    if (
      tk.valor === 'Date' &&
      tokens[i + 1]?.valor === '.' &&
      tokens[i + 2]?.valor === 'now' &&
      tokens[i + 3]?.valor === '='
    ) {
      tieneMockReloj = true;
    }
  }

  return { tieneMockRandom, tieneMockReloj };
}

function detectarRiesgosFlakiness(tokens, archivo, pruebas) {
  const { tieneMockRandom, tieneMockReloj } = detectarMocksDeterministas(tokens);
  const hallazgos = [];

  function encontrarPruebaPorLinea(linea) {
    return pruebas.find((p) => linea >= p.lineaInicio && linea <= p.lineaFin) ?? null;
  }

  for (let i = 0; i < tokens.length - 2; i += 1) {
    const tk = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const precedidoDePunto = prev?.tipo === 'puntuacion' && (prev.valor === '.' || prev.valor === '?.');

    if (
      !tieneMockRandom &&
      !precedidoDePunto &&
      tk.tipo === 'ident' &&
      tk.valor === 'Math' &&
      tokens[i + 1]?.valor === '.' &&
      tokens[i + 2]?.valor === 'random' &&
      tokens[i + 3]?.valor === '('
    ) {
      const prueba = encontrarPruebaPorLinea(tk.linea);
      hallazgos.push(
        crearHallazgo('riesgo-flakiness-no-determinista', {
          archivo,
          linea: tk.linea,
          columna: tk.columna,
          tituloPrueba: prueba?.titulo ?? null,
          alcance: prueba?.alcance ?? '',
          detalleExtra: '(llamada a Math.random() sin mock determinista).',
        })
      );
    }

    if (
      !tieneMockReloj &&
      !precedidoDePunto &&
      tk.tipo === 'ident' &&
      tk.valor === 'Date' &&
      tokens[i + 1]?.valor === '.' &&
      tokens[i + 2]?.valor === 'now' &&
      tokens[i + 3]?.valor === '('
    ) {
      const prueba = encontrarPruebaPorLinea(tk.linea);
      hallazgos.push(
        crearHallazgo('riesgo-flakiness-no-determinista', {
          archivo,
          linea: tk.linea,
          columna: tk.columna,
          tituloPrueba: prueba?.titulo ?? null,
          alcance: prueba?.alcance ?? '',
          detalleExtra: '(llamada a Date.now() sin mock de reloj / fake timers).',
        })
      );
    }

    if (
      !tieneMockReloj &&
      tk.tipo === 'ident' &&
      tk.valor === 'new' &&
      tokens[i + 1]?.tipo === 'ident' &&
      tokens[i + 1]?.valor === 'Date' &&
      tokens[i + 2]?.valor === '(' &&
      tokens[i + 3]?.valor === ')'
    ) {
      const prueba = encontrarPruebaPorLinea(tk.linea);
      hallazgos.push(
        crearHallazgo('riesgo-flakiness-no-determinista', {
          archivo,
          linea: tk.linea,
          columna: tk.columna,
          tituloPrueba: prueba?.titulo ?? null,
          alcance: prueba?.alcance ?? '',
          detalleExtra: '(new Date() sin argumentos fijos ni fake timers).',
        })
      );
    }
  }

  return hallazgos;
}

function clasificarPuntajeResiliencia(puntaje) {
  if (puntaje >= 90) return 'EXCELENTE';
  if (puntaje >= 75) return 'BUENA';
  if (puntaje >= 50) return 'REGULAR';
  return 'DEFICIENTE';
}

function resumirConteos(hallazgos) {
  const conteoPorSeveridad = { critica: 0, alta: 0, media: 0, baja: 0 };
  const conteoPorRegla = {};

  for (const h of hallazgos) {
    conteoPorSeveridad[h.severidad] = (conteoPorSeveridad[h.severidad] ?? 0) + 1;
    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
  }

  return { conteoPorSeveridad, conteoPorRegla };
}

/**
 * Audita código fuente de un archivo de pruebas JS/TS detectando antipatrones de calidad
 * y calculando el puntaje de resiliencia (0-100) y resiliencia estimada a mutación.
 *
 * @param {string} codigo
 * @param {object} [opciones]
 * @param {string} [opciones.rutaArchivo='suite.test.js']
 * @param {string[]} [opciones.ignorarReglas=[]]
 */
export function auditarCodigoTests(codigo, opciones = {}) {
  const { rutaArchivo = 'suite.test.js', ignorarReglas = [] } = opciones;
  if (!Array.isArray(ignorarReglas)) {
    throw new TypeError('ignorarReglas debe ser un arreglo de identificadores de regla');
  }
  const reglasIgnoradas = new Set(ignorarReglas);

  const tokens = tokenizarCodigoTest(codigo);
  const { suites, pruebas } = extraerBloquesPruebas(tokens);
  const helpersAsercion = detectarHelpersAsercionLocales(tokens);

  const hallazgosBrutos = [];
  const titulosPorAlcance = new Map();

  for (const suite of suites) {
    if (suite.esSkipped) {
      hallazgosBrutos.push(
        crearHallazgo('prueba-omitida', {
          archivo: rutaArchivo,
          linea: suite.lineaInicio,
          tituloPrueba: suite.titulo,
          alcance: suite.alcance,
          detalleExtra: '(suite completa omitida).',
        })
      );
    }
    if (suite.esOnly) {
      hallazgosBrutos.push(
        crearHallazgo('prueba-exclusiva-only', {
          archivo: rutaArchivo,
          linea: suite.lineaInicio,
          tituloPrueba: suite.titulo,
          alcance: suite.alcance,
          detalleExtra: '(suite exclusiva .only/fdescribe).',
        })
      );
    }
  }

  let totalAserciones = 0;
  let asercionesEfectivas = 0;
  let pruebasEfectivas = 0;

  for (const prueba of pruebas) {
    if (prueba.titulo !== null) {
      const claveTitulo = prueba.titulo.trim();
      if (!titulosPorAlcance.has(prueba.alcance)) {
        titulosPorAlcance.set(prueba.alcance, new Map());
      }
      const mapaAlcance = titulosPorAlcance.get(prueba.alcance);
      if (mapaAlcance.has(claveTitulo)) {
        const lineaOriginal = mapaAlcance.get(claveTitulo);
        hallazgosBrutos.push(
          crearHallazgo('titulo-duplicado', {
            archivo: rutaArchivo,
            linea: prueba.lineaInicio,
            tituloPrueba: claveTitulo,
            alcance: prueba.alcance,
            detalleExtra: `(título "${claveTitulo}" repetido; definido previamente en la línea ${lineaOriginal}).`,
          })
        );
      } else {
        mapaAlcance.set(claveTitulo, prueba.lineaInicio);
      }
    }

    if (prueba.esOnly) {
      hallazgosBrutos.push(
        crearHallazgo('prueba-exclusiva-only', {
          archivo: rutaArchivo,
          linea: prueba.lineaInicio,
          tituloPrueba: prueba.titulo,
          alcance: prueba.alcance,
        })
      );
    }

    if (prueba.esSkipped) {
      hallazgosBrutos.push(
        crearHallazgo('prueba-omitida', {
          archivo: rutaArchivo,
          linea: prueba.lineaInicio,
          tituloPrueba: prueba.titulo,
          alcance: prueba.alcance,
        })
      );
      continue;
    }

    const analisisCuerpo =
      prueba.cuerpoInicio >= 0 && prueba.cuerpoFin >= prueba.cuerpoInicio
        ? analizarAsercionesEnRango(tokens, prueba.cuerpoInicio, prueba.cuerpoFin, {
            archivo: rutaArchivo,
            tituloPrueba: prueba.titulo,
            alcance: prueba.alcance,
            helpersAsercion,
          })
        : { asercionesTotales: 0, asercionesValidas: 0, tautologias: 0, incompletas: 0, hallazgos: [] };

    totalAserciones += analisisCuerpo.asercionesTotales;
    asercionesEfectivas += analisisCuerpo.asercionesValidas;
    hallazgosBrutos.push(...analisisCuerpo.hallazgos);

    if (analisisCuerpo.asercionesValidas === 0 && analisisCuerpo.incompletas === 0 && analisisCuerpo.tautologias === 0) {
      hallazgosBrutos.push(
        crearHallazgo('prueba-sin-aserciones', {
          archivo: rutaArchivo,
          linea: prueba.lineaInicio,
          tituloPrueba: prueba.titulo,
          alcance: prueba.alcance,
        })
      );
    } else if (analisisCuerpo.asercionesValidas > 0) {
      pruebasEfectivas += 1;
    }
  }

  hallazgosBrutos.push(...detectarRiesgosFlakiness(tokens, rutaArchivo, pruebas));

  if (pruebas.length === 0) {
    hallazgosBrutos.push(
      crearHallazgo('archivo-sin-pruebas', {
        archivo: rutaArchivo,
        linea: 1,
      })
    );
  }

  const hallazgos = hallazgosBrutos
    .filter((h) => !reglasIgnoradas.has(h.regla))
    .sort((a, b) => a.linea - b.linea || a.columna - b.columna);

  const pruebasOmitidas = pruebas.filter((p) => p.esSkipped).length;
  const pruebasExclusivas =
    pruebas.filter((p) => p.esOnly).length + suites.filter((s) => s.esOnly).length;
  const pruebasActivas = pruebas.length - pruebasOmitidas;

  let puntajeResiliencia = 0;
  let resilienciaMutacionEstimadaPorc = 0;

  if (pruebas.length > 0) {
    const descuento = hallazgos.reduce((acc, h) => acc + (h.penalizacion ?? 10), 0);
    puntajeResiliencia = Math.max(0, 100 - descuento);
    if (pruebasActivas > 0 && asercionesEfectivas === 0) {
      puntajeResiliencia = Math.min(puntajeResiliencia, 40);
    }

    const baseMutacion = (pruebasEfectivas / pruebas.length) * 100;
    const castigoTautologias =
      hallazgos.filter((h) => h.regla === 'tautologia-trivial').length * 15;
    const castigoFlaky =
      hallazgos.filter((h) => h.regla === 'riesgo-flakiness-no-determinista').length * 8;
    const castigoOnly =
      hallazgos.filter((h) => h.regla === 'prueba-exclusiva-only').length * 15;
    resilienciaMutacionEstimadaPorc = Number(
      Math.max(
        0,
        Math.min(100, baseMutacion - castigoTautologias - castigoFlaky - castigoOnly)
      ).toFixed(2)
    );
  }

  const { conteoPorSeveridad, conteoPorRegla } = resumirConteos(hallazgos);

  return {
    archivo: rutaArchivo,
    totalSuites: suites.length,
    totalPruebas: pruebas.length,
    pruebasActivas,
    pruebasOmitidas,
    pruebasExclusivas,
    totalAserciones,
    asercionesEfectivas,
    promedioAsercionesPorPrueba:
      pruebasActivas > 0 ? Number((asercionesEfectivas / pruebasActivas).toFixed(2)) : 0,
    conteoPorSeveridad,
    conteoPorRegla,
    hallazgos,
    puntajeResiliencia,
    clasificacion: clasificarPuntajeResiliencia(puntajeResiliencia),
    resilienciaMutacionEstimadaPorc,
  };
}

const DIRECTORIOS_IGNORADOS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
]);

const PATRON_ARCHIVO_TEST_DEFECTO = /\.(?:test|spec)\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/i;

function normalizarRutaPosix(ruta) {
  return String(ruta).replaceAll('\\', '/');
}

function consolidarReportesArchivos(reportes, origen = {}) {
  const totalArchivos = reportes.length;
  const totalSuites = reportes.reduce((acc, r) => acc + r.totalSuites, 0);
  const totalPruebas = reportes.reduce((acc, r) => acc + r.totalPruebas, 0);
  const pruebasActivas = reportes.reduce((acc, r) => acc + r.pruebasActivas, 0);
  const pruebasOmitidas = reportes.reduce((acc, r) => acc + r.pruebasOmitidas, 0);
  const pruebasExclusivas = reportes.reduce((acc, r) => acc + r.pruebasExclusivas, 0);
  const totalAserciones = reportes.reduce((acc, r) => acc + r.totalAserciones, 0);
  const asercionesEfectivas = reportes.reduce((acc, r) => acc + r.asercionesEfectivas, 0);

  const hallazgos = reportes.flatMap((r) => r.hallazgos);
  const { conteoPorSeveridad, conteoPorRegla } = resumirConteos(hallazgos);

  let puntajeResiliencia = 0;
  let resilienciaMutacionEstimadaPorc = 0;

  if (totalArchivos > 0) {
    let sumaPesos = 0;
    let sumaPuntajePonderado = 0;
    let sumaMutacionPonderada = 0;

    for (const r of reportes) {
      const peso = Math.max(1, r.totalPruebas);
      sumaPesos += peso;
      sumaPuntajePonderado += r.puntajeResiliencia * peso;
      sumaMutacionPonderada += r.resilienciaMutacionEstimadaPorc * peso;
    }

    puntajeResiliencia = Math.round(sumaPuntajePonderado / sumaPesos);
    resilienciaMutacionEstimadaPorc = Number((sumaMutacionPonderada / sumaPesos).toFixed(2));
  }

  const archivosOrdenados = [...reportes].sort(
    (a, b) => a.puntajeResiliencia - b.puntajeResiliencia || a.archivo.localeCompare(b.archivo)
  );

  return {
    ...origen,
    totalArchivos,
    totalSuites,
    totalPruebas,
    pruebasActivas,
    pruebasOmitidas,
    pruebasExclusivas,
    totalAserciones,
    asercionesEfectivas,
    promedioAsercionesPorPrueba:
      pruebasActivas > 0 ? Number((asercionesEfectivas / pruebasActivas).toFixed(2)) : 0,
    conteoPorSeveridad,
    conteoPorRegla,
    hallazgos,
    puntajeResiliencia,
    clasificacion: clasificarPuntajeResiliencia(puntajeResiliencia),
    resilienciaMutacionEstimadaPorc,
    archivos: archivosOrdenados,
  };
}

/**
 * Lee y audita un archivo individual de pruebas JS/TS desde el sistema de archivos.
 *
 * @param {string} rutaArchivo
 * @param {object} [opciones]
 */
export function auditarArchivoTests(rutaArchivo, opciones = {}) {
  if (typeof rutaArchivo !== 'string' || rutaArchivo.trim() === '') {
    throw new TypeError('Se requiere una ruta de archivo de pruebas válida');
  }
  const rutaAbsoluta = resolve(rutaArchivo);
  const contenido = readFileSync(rutaAbsoluta, 'utf8');
  return auditarCodigoTests(contenido, {
    ...opciones,
    rutaArchivo: opciones.rutaArchivo ?? normalizarRutaPosix(rutaArchivo),
  });
}

/**
 * Recorre recursivamente un directorio buscando archivos `.test.*` / `.spec.*`
 * y consolida su puntaje de resiliencia, métricas de aserciones y hallazgos.
 *
 * @param {string} rutaDirectorio
 * @param {object} [opciones]
 * @param {RegExp} [opciones.patronArchivo]
 * @param {string[]} [opciones.ignorarReglas]
 */
export function auditarDirectorioTests(rutaDirectorio, opciones = {}) {
  if (typeof rutaDirectorio !== 'string' || rutaDirectorio.trim() === '') {
    throw new TypeError('Se requiere una ruta de directorio válida');
  }

  const { patronArchivo = PATRON_ARCHIVO_TEST_DEFECTO, ignorarReglas = [] } = opciones;
  if (!(patronArchivo instanceof RegExp)) {
    throw new TypeError('patronArchivo debe ser una instancia de RegExp');
  }

  const raizAbsoluta = resolve(rutaDirectorio);
  const info = statSync(raizAbsoluta);
  if (!info.isDirectory()) {
    throw new RangeError(`La ruta especificada no es un directorio: "${rutaDirectorio}"`);
  }

  const archivosEncontrados = [];

  function explorar(dirActual) {
    const entradas = readdirSync(dirActual, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entrada of entradas) {
      if (entrada.isDirectory()) {
        if (DIRECTORIOS_IGNORADOS.has(entrada.name)) continue;
        explorar(join(dirActual, entrada.name));
      } else if (entrada.isFile() && patronArchivo.test(entrada.name)) {
        archivosEncontrados.push(join(dirActual, entrada.name));
      }
    }
  }

  explorar(raizAbsoluta);

  const reportes = archivosEncontrados.map((rutaAbs) => {
    const rel = normalizarRutaPosix(relative(raizAbsoluta, rutaAbs));
    return auditarArchivoTests(rutaAbs, {
      rutaArchivo: rel,
      ignorarReglas,
    });
  });

  return consolidarReportesArchivos(reportes, {
    directorio: normalizarRutaPosix(rutaDirectorio),
  });
}

function normalizarEntradaCompuerta(entrada, opciones) {
  if (typeof entrada === 'string') {
    const rep = auditarCodigoTests(entrada, {
      rutaArchivo: opciones.rutaArchivo,
      ignorarReglas: opciones.ignorarReglas,
    });
    return consolidarReportesArchivos([rep]);
  }

  if (Array.isArray(entrada)) {
    return consolidarReportesArchivos(entrada);
  }

  if (entrada && typeof entrada === 'object') {
    if (Array.isArray(entrada.archivos)) {
      return entrada;
    }
    if (typeof entrada.puntajeResiliencia === 'number' && Array.isArray(entrada.hallazgos)) {
      return consolidarReportesArchivos([entrada]);
    }
  }

  throw new TypeError(
    'La entrada para evaluarCompuertaCalidadTests debe ser código fuente, reporte de archivo o reporte de directorio.'
  );
}

/**
 * Evalúa la compuerta de calidad CI sobre pruebas automatizadas verificando
 * puntaje mínimo de resiliencia y límites máximos por severidad/antipatrón.
 *
 * @param {string | ReturnType<typeof auditarCodigoTests> | ReturnType<typeof auditarDirectorioTests> | Array<ReturnType<typeof auditarCodigoTests>>} entrada
 * @param {object} [opciones]
 * @param {number} [opciones.minPuntaje=80]
 * @param {number} [opciones.maxCriticas=0]
 * @param {number} [opciones.maxAltas=0]
 * @param {number} [opciones.maxOmitidas=Infinity]
 * @param {number} [opciones.maxExclusivasOnly=0]
 * @param {number} [opciones.maxFlakiness=Infinity]
 */
export function evaluarCompuertaCalidadTests(entrada, opciones = {}) {
  const {
    minPuntaje = 80,
    maxCriticas = 0,
    maxAltas = 0,
    maxOmitidas = Infinity,
    maxExclusivasOnly = 0,
    maxFlakiness = Infinity,
  } = opciones;

  if (typeof minPuntaje !== 'number' || !Number.isFinite(minPuntaje) || minPuntaje < 0 || minPuntaje > 100) {
    throw new RangeError(`minPuntaje debe estar entre 0 y 100 (recibido: ${minPuntaje})`);
  }
  for (const [nombre, valor] of [
    ['maxCriticas', maxCriticas],
    ['maxAltas', maxAltas],
    ['maxOmitidas', maxOmitidas],
    ['maxExclusivasOnly', maxExclusivasOnly],
    ['maxFlakiness', maxFlakiness],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número no negativo (recibido: ${valor})`);
    }
  }

  const consolidado = normalizarEntradaCompuerta(entrada, opciones);
  const infracciones = [];

  if (consolidado.totalArchivos === 0 || consolidado.totalPruebas === 0) {
    infracciones.push('No se encontraron casos de prueba ejecutables para evaluar.');
  } else {
    if (consolidado.puntajeResiliencia < minPuntaje) {
      infracciones.push(
        `Puntaje de resiliencia (${consolidado.puntajeResiliencia}/100) inferior al mínimo requerido (${minPuntaje}/100).`
      );
    }
    if (consolidado.conteoPorSeveridad.critica > maxCriticas) {
      infracciones.push(
        `Hallazgos críticos (${consolidado.conteoPorSeveridad.critica}) superan el máximo permitido (${maxCriticas}).`
      );
    }
    if (consolidado.conteoPorSeveridad.alta > maxAltas) {
      infracciones.push(
        `Hallazgos de severidad alta (${consolidado.conteoPorSeveridad.alta}) superan el máximo permitido (${maxAltas}).`
      );
    }
    if (consolidado.pruebasOmitidas > maxOmitidas) {
      infracciones.push(
        `Pruebas omitidas (.skip/.todo/xit: ${consolidado.pruebasOmitidas}) superan el límite (${maxOmitidas}).`
      );
    }
    if (consolidado.pruebasExclusivas > maxExclusivasOnly) {
      infracciones.push(
        `Pruebas exclusivas (.only/fit: ${consolidado.pruebasExclusivas}) superan el límite permitido (${maxExclusivasOnly}).`
      );
    }
    const conteoFlaky = consolidado.conteoPorRegla['riesgo-flakiness-no-determinista'] ?? 0;
    if (conteoFlaky > maxFlakiness) {
      infracciones.push(
        `Riesgos de flakiness no determinista (${conteoFlaky}) superan el máximo permitido (${maxFlakiness}).`
      );
    }
  }

  return {
    aprobada: infracciones.length === 0,
    puntajeResiliencia: consolidado.puntajeResiliencia,
    clasificacion: consolidado.clasificacion,
    infracciones,
    umbrales: {
      minPuntaje,
      maxCriticas,
      maxAltas,
      maxOmitidas,
      maxExclusivasOnly,
      maxFlakiness,
    },
    resumen: {
      totalArchivos: consolidado.totalArchivos,
      totalSuites: consolidado.totalSuites,
      totalPruebas: consolidado.totalPruebas,
      pruebasActivas: consolidado.pruebasActivas,
      pruebasOmitidas: consolidado.pruebasOmitidas,
      pruebasExclusivas: consolidado.pruebasExclusivas,
      totalAserciones: consolidado.totalAserciones,
      asercionesEfectivas: consolidado.asercionesEfectivas,
      promedioAsercionesPorPrueba: consolidado.promedioAsercionesPorPrueba,
      totalHallazgos: consolidado.hallazgos.length,
      conteoPorSeveridad: consolidado.conteoPorSeveridad,
      conteoPorRegla: consolidado.conteoPorRegla,
      resilienciaMutacionEstimadaPorc: consolidado.resilienciaMutacionEstimadaPorc,
    },
    hallazgos: consolidado.hallazgos,
    archivos: consolidado.archivos,
  };
}

/**
 * Formatea un resumen ejecutivo en Markdown para comentarios de PR o CI
 * a partir de una evaluación de compuerta o un reporte directo de auditoría.
 *
 * @param {ReturnType<typeof evaluarCompuertaCalidadTests> | ReturnType<typeof auditarCodigoTests> | ReturnType<typeof auditarDirectorioTests>} resultado
 * @returns {string}
 */
export function formatearResumenCalidadTestsMarkdown(resultado) {
  if (!resultado || typeof resultado !== 'object') {
    throw new TypeError('Se requiere un objeto de resultado válido para formatear Markdown');
  }

  const esCompuerta = Object.hasOwn(resultado, 'aprobada') && resultado.resumen;
  const resumen = esCompuerta
    ? resultado.resumen
    : {
        totalArchivos: resultado.totalArchivos ?? 1,
        totalSuites: resultado.totalSuites ?? 0,
        totalPruebas: resultado.totalPruebas ?? 0,
        pruebasActivas: resultado.pruebasActivas ?? 0,
        pruebasOmitidas: resultado.pruebasOmitidas ?? 0,
        pruebasExclusivas: resultado.pruebasExclusivas ?? 0,
        totalAserciones: resultado.totalAserciones ?? 0,
        asercionesEfectivas: resultado.asercionesEfectivas ?? 0,
        promedioAsercionesPorPrueba: resultado.promedioAsercionesPorPrueba ?? 0,
        totalHallazgos: Array.isArray(resultado.hallazgos) ? resultado.hallazgos.length : 0,
        conteoPorSeveridad: resultado.conteoPorSeveridad ?? { critica: 0, alta: 0, media: 0, baja: 0 },
        conteoPorRegla: resultado.conteoPorRegla ?? {},
        resilienciaMutacionEstimadaPorc: resultado.resilienciaMutacionEstimadaPorc ?? 0,
      };

  const titulo = esCompuerta
    ? `## Compuerta de Calidad de Tests QA: ${resultado.aprobada ? 'APROBADA' : 'RECHAZADA'}`
    : '## Reporte de Calidad de Tests QA';

  const filas = [
    titulo,
    '',
    '| Indicador | Valor |',
    '|---|---:|',
    `| **Puntaje de Resiliencia** | **${resultado.puntajeResiliencia}/100** (${resultado.clasificacion}) |`,
    `| **Resiliencia a Mutación Estimada** | **${resumen.resilienciaMutacionEstimadaPorc}%** |`,
    `| **Archivos Auditados** | ${resumen.totalArchivos} |`,
    `| **Pruebas** | ${resumen.totalPruebas} (${resumen.pruebasActivas} activas / ${resumen.pruebasOmitidas} omitidas / ${resumen.pruebasExclusivas} .only) |`,
    `| **Aserciones Efectivas** | ${resumen.asercionesEfectivas}/${resumen.totalAserciones} (${resumen.promedioAsercionesPorPrueba}/prueba) |`,
    `| **Hallazgos** | ${resumen.totalHallazgos} (${resumen.conteoPorSeveridad.critica} críticas, ${resumen.conteoPorSeveridad.alta} altas, ${resumen.conteoPorSeveridad.media} medias) |`,
  ];

  const hallazgos = Array.isArray(resultado.hallazgos) ? resultado.hallazgos : [];
  if (hallazgos.length > 0) {
    filas.push(
      '',
      '### Hallazgos Detectados',
      '',
      '| Ubicación | Regla | Severidad | Prueba | Detalle |',
      '|---|---|---|---|---|'
    );
    for (const h of hallazgos.slice(0, 25)) {
      const ubicacion = `${h.archivo}:${h.linea}`;
      const prueba = h.tituloPrueba ? `\`${h.tituloPrueba.replaceAll('|', '\\|')}\`` : '—';
      const detalle = h.detalle.replaceAll('|', '\\|');
      filas.push(`| \`${ubicacion}\` | \`${h.regla}\` | ${h.severidad.toUpperCase()} | ${prueba} | ${detalle} |`);
    }
    if (hallazgos.length > 25) {
      filas.push('', `_Se muestran los primeros 25 de ${hallazgos.length} hallazgos totales._`);
    }
  }

  if (esCompuerta && Array.isArray(resultado.infracciones) && resultado.infracciones.length > 0) {
    filas.push('', '### Infracciones de Compuerta');
    for (const inf of resultado.infracciones) {
      filas.push(`- ${inf}`);
    }
  }

  return filas.join('\n');
}

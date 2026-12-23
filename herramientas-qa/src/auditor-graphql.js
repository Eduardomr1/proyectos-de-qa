/**
 * Auditor de Contratos GraphQL SDL y Seguridad de Consultas (17.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para Node.js 22 (ESM) que implementa:
 *  - Lexer y parser ligero de GraphQL SDL (`type`, `input`, `enum`, `interface`,
 *    `union`, `scalar`, `schema`, `directive`, `extend`, argumentos, listas,
 *    non-null `!`, directivas `@...` y descripciones `"""..."""` / `"..."`).
 *  - Auditoría de esquemas SDL y consultas GraphQL bajo el catálogo inmutable
 *    `REGLAS_GRAPHQL` (`GQL-001`–`GQL-007`): paginación en listas, autorización
 *    en mutaciones y campos sensibles, `@deprecated` sin `reason`, profundidad
 *    máxima / abuso de aliases / fragmentos recursivos, introspección en
 *    producción (`__schema`/`__type`), detector determinista de *breaking changes*
 *    entre esquemas SDL y documentación pública.
 *  - Compuerta de calidad CI (`evaluarCompuertaGraphql`) y reporte Markdown
 *    (`formatearReporteGraphqlMarkdown`) para Pull Requests.
 */

export const REGLAS_GRAPHQL = Object.freeze({
  'GQL-001': Object.freeze({
    id: 'GQL-001',
    nombre: 'lista-sin-paginacion',
    categoria: 'rendimiento',
    severidad: 'alto',
    penalizacion: 15,
    descripcion:
      'Campo de lista ([Tipo]) en Query o tipo objeto sin argumentos de paginación (first, limit, take, pageSize o after), exponiendo riesgo de DoS por payload sin cota.',
    sugerencia:
      'Agregar argumentos de paginación acotados (por ejemplo `first: Int = 20, after: String` o `limit: Int = 50`) o adoptar el patrón Relay Connection.',
  }),
  'GQL-002': Object.freeze({
    id: 'GQL-002',
    nombre: 'operacion-o-campo-sensible-sin-autorizacion',
    categoria: 'seguridad',
    severidad: 'critico',
    penalizacion: 25,
    descripcion:
      'Mutación o campo sensible (password, token, secret, ssn, creditCard, admin*, delete*) declarado sin directiva de autorización (@auth, @requiresRole, @hasScope o @authenticated).',
    sugerencia:
      'Proteger la mutación, el campo sensible o el tipo contenedor con una directiva explícita de autorización como `@auth`, `@requiresRole`, `@hasScope` o `@authenticated`.',
  }),
  'GQL-003': Object.freeze({
    id: 'GQL-003',
    nombre: 'deprecated-sin-razon',
    categoria: 'mantenibilidad',
    severidad: 'medio',
    penalizacion: 8,
    descripcion:
      'Uso de la directiva @deprecated sin argumento `reason` explícito y no vacío que guíe la migración de clientes.',
    sugerencia:
      'Especificar siempre `@deprecated(reason: "Usar campo alternativo X antes de vY")` con instrucciones concretas de migración.',
  }),
  'GQL-004': Object.freeze({
    id: 'GQL-004',
    nombre: 'consulta-profundidad-o-aliases-excesivos',
    categoria: 'seguridad',
    severidad: 'alto',
    penalizacion: 15,
    descripcion:
      'Documento de consulta GraphQL con profundidad de anidación superior al límite permitido, abuso de aliases (alias batching) o ciclos en fragmentos recursivos (riesgo de DoS).',
    sugerencia:
      'Aplicar validación de profundidad máxima, límite de aliases por operación y prohibir ciclos de fragmentos antes de ejecutar consultas en el servidor GraphQL.',
  }),
  'GQL-005': Object.freeze({
    id: 'GQL-005',
    nombre: 'introspeccion-en-produccion',
    categoria: 'seguridad',
    severidad: 'alto',
    penalizacion: 15,
    descripcion:
      'Consulta de introspección (`__schema` o `__type`) detectada cuando la introspección en producción está deshabilitada (`permitirIntrospeccion: false`).',
    sugerencia:
      'Deshabilitar la introspección GraphQL en entornos productivos o restringirla a clientes internos autenticados.',
  }),
  'GQL-006': Object.freeze({
    id: 'GQL-006',
    nombre: 'cambio-destructivo-esquema',
    categoria: 'compatibilidad',
    severidad: 'critico',
    penalizacion: 25,
    descripcion:
      'Cambio destructivo (breaking change) entre el esquema SDL base y el candidato: eliminación de tipo, campo, argumento o valor enum, cambio incompatible de tipo o nuevo argumento obligatorio (!).',
    sugerencia:
      'Evolucionar el contrato de forma aditiva: marcar elementos obsoletos con `@deprecated(reason: "...")`, mantener valores por defecto en nuevos argumentos y versionar cambios incompatibles.',
  }),
  'GQL-007': Object.freeze({
    id: 'GQL-007',
    nombre: 'sin-descripcion-documental',
    categoria: 'documentacion',
    severidad: 'bajo',
    penalizacion: 3,
    descripcion:
      'Tipo o mutación declarada sin bloque de descripción (`"""..."""`) en un esquema GraphQL público.',
    sugerencia:
      'Documentar cada tipo y mutación con bloques `"""..."""` claros para consumidores, herramientas de introspección y contratos de QA.',
  }),
});

export const ARGUMENTOS_PAGINACION_DEFECTO = Object.freeze([
  'first',
  'limit',
  'take',
  'pageSize',
  'after',
]);

export const DIRECTIVAS_AUTORIZACION_DEFECTO = Object.freeze([
  'auth',
  'requiresRole',
  'hasScope',
  'authenticated',
]);

const ORDEN_SEVERIDAD = Object.freeze({
  critico: 4,
  alto: 3,
  medio: 2,
  bajo: 1,
});

const PATRONES_CAMPOS_SENSIBLES_DEFECTO = Object.freeze([
  { etiqueta: 'password', regex: /password/i },
  { etiqueta: 'token', regex: /token/i },
  { etiqueta: 'secret', regex: /secret/i },
  { etiqueta: 'ssn', regex: /(?:^|_)ssn(?:$|_)/i },
  { etiqueta: 'ssn', regex: /Ssn|SSN|^ssn[A-Z0-9]/ },
  { etiqueta: 'creditCard', regex: /credit_?card/i },
  { etiqueta: 'admin*', regex: /^admin/i },
  { etiqueta: 'delete*', regex: /^delete/i },
]);

const PALABRAS_CLAVE_SDL = new Set([
  'type',
  'interface',
  'input',
  'enum',
  'union',
  'scalar',
  'schema',
  'directive',
  'extend',
]);

const PUNCTUADORES_SIMPLES = new Set(['!', '$', '&', '(', ')', ':', '=', '@', '[', ']', '{', '|', '}']);

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function clasificarPuntajeGraphql(puntaje) {
  if (puntaje >= 90) return 'excelente';
  if (puntaje >= 80) return 'buena';
  if (puntaje >= 60) return 'aceptable';
  if (puntaje >= 40) return 'debil';
  return 'critica';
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

function crearConteoReglasVacio() {
  return {
    'GQL-001': 0,
    'GQL-002': 0,
    'GQL-003': 0,
    'GQL-004': 0,
    'GQL-005': 0,
    'GQL-006': 0,
    'GQL-007': 0,
  };
}

function construirResumenHallazgos(hallazgos) {
  const conteoPorRegla = crearConteoReglasVacio();
  let criticos = 0;
  let altos = 0;
  let medios = 0;
  let bajos = 0;
  let penalizacionTotal = 0;

  for (const h of hallazgos) {
    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
    penalizacionTotal += h.penalizacion;
    if (h.severidad === 'critico') criticos += 1;
    else if (h.severidad === 'alto') altos += 1;
    else if (h.severidad === 'medio') medios += 1;
    else bajos += 1;
  }

  const puntajeGraphql = Math.max(0, Math.min(100, Math.round(100 - penalizacionTotal)));
  return {
    puntajeGraphql,
    clasificacion: clasificarPuntajeGraphql(puntajeGraphql),
    seguro: criticos === 0 && altos === 0,
    resumenHallazgos: {
      total: hallazgos.length,
      criticos,
      altos,
      medios,
      bajos,
    },
    conteoPorRegla,
  };
}

function ordenarHallazgos(hallazgos) {
  return [...hallazgos].sort((a, b) => {
    const diffSev = (ORDEN_SEVERIDAD[b.severidad] ?? 0) - (ORDEN_SEVERIDAD[a.severidad] ?? 0);
    if (diffSev !== 0) return diffSev;
    const diffRegla = a.regla.localeCompare(b.regla);
    if (diffRegla !== 0) return diffRegla;
    const diffUbi = String(a.ubicacion).localeCompare(String(b.ubicacion));
    if (diffUbi !== 0) return diffUbi;
    return (a.linea ?? 0) - (b.linea ?? 0);
  });
}

function crearHallazgo(reglaId, { ubicacion, detalle, evidencia = null, linea = null, sugerencia = null }) {
  const def = REGLAS_GRAPHQL[reglaId];
  return {
    regla: def.id,
    nombreRegla: def.nombre,
    categoria: def.categoria,
    severidad: def.severidad,
    penalizacion: def.penalizacion,
    ubicacion,
    linea,
    detalle,
    evidencia,
    sugerencia: sugerencia ?? def.sugerencia,
  };
}

// ============================================================================
// Lexer GraphQL (especificación June 2018 / October 2021, 0 dependencias)
// ============================================================================

function limpiarBloqueDescripcion(raw) {
  const lineas = raw.replace(/\r\n?/g, '\n').split('\n');
  let indentComun = Infinity;
  for (let i = 1; i < lineas.length; i += 1) {
    const linea = lineas[i];
    const match = /^[ \t]*/.exec(linea);
    const indent = match ? match[0].length : 0;
    if (indent < linea.length && indent < indentComun) {
      indentComun = indent;
    }
  }
  if (Number.isFinite(indentComun) && indentComun > 0) {
    for (let i = 1; i < lineas.length; i += 1) {
      lineas[i] = lineas[i].slice(indentComun);
    }
  }
  while (lineas.length > 0 && /^[ \t]*$/.test(lineas[0])) {
    lineas.shift();
  }
  while (lineas.length > 0 && /^[ \t]*$/.test(lineas[lineas.length - 1])) {
    lineas.pop();
  }
  return lineas.join('\n');
}

function tokenizarGraphql(fuente) {
  const tokens = [];
  const len = fuente.length;
  let pos = 0;
  let linea = 1;
  let columna = 1;

  const avanzar = (n = 1) => {
    for (let i = 0; i < n; i += 1) {
      if (fuente[pos] === '\r') {
        if (fuente[pos + 1] === '\n') {
          pos += 1;
        }
        linea += 1;
        columna = 1;
      } else if (fuente[pos] === '\n') {
        linea += 1;
        columna = 1;
      } else {
        columna += 1;
      }
      pos += 1;
    }
  };

  while (pos < len) {
    const ch = fuente[pos];

    // Espacios, BOM y comas (insignificantes en GraphQL)
    if (ch === ' ' || ch === '\t' || ch === ',' || ch === '\uFEFF') {
      pos += 1;
      columna += 1;
      continue;
    }

    if (ch === '\r') {
      pos += fuente[pos + 1] === '\n' ? 2 : 1;
      linea += 1;
      columna = 1;
      continue;
    }

    if (ch === '\n') {
      pos += 1;
      linea += 1;
      columna = 1;
      continue;
    }

    // Comentarios de línea `# ...`
    if (ch === '#') {
      while (pos < len && fuente[pos] !== '\n' && fuente[pos] !== '\r') {
        pos += 1;
        columna += 1;
      }
      continue;
    }

    const lineaInicio = linea;
    const colInicio = columna;

    // Operador spread `...`
    if (ch === '.') {
      if (fuente[pos + 1] === '.' && fuente[pos + 2] === '.') {
        tokens.push({ tipo: 'SPREAD', valor: '...', linea: lineaInicio, columna: colInicio });
        pos += 3;
        columna += 3;
        continue;
      }
      throw new SyntaxError(`Carácter inesperado "." en línea ${lineaInicio}, columna ${colInicio}.`);
    }

    // Punctuadores simples
    if (PUNCTUADORES_SIMPLES.has(ch)) {
      tokens.push({ tipo: 'PUNCT', valor: ch, linea: lineaInicio, columna: colInicio });
      pos += 1;
      columna += 1;
      continue;
    }

    // Cadenas y bloques de descripción `"""..."""`
    if (ch === '"') {
      if (fuente[pos + 1] === '"' && fuente[pos + 2] === '"') {
        pos += 3;
        columna += 3;
        let contenido = '';
        let cerrado = false;
        while (pos < len) {
          if (
            fuente[pos] === '\\' &&
            fuente[pos + 1] === '"' &&
            fuente[pos + 2] === '"' &&
            fuente[pos + 3] === '"'
          ) {
            contenido += '"""';
            pos += 4;
            columna += 4;
            continue;
          }
          if (fuente[pos] === '"' && fuente[pos + 1] === '"' && fuente[pos + 2] === '"') {
            pos += 3;
            columna += 3;
            cerrado = true;
            break;
          }
          const c = fuente[pos];
          if (c === '\r') {
            contenido += '\n';
            pos += fuente[pos + 1] === '\n' ? 2 : 1;
            linea += 1;
            columna = 1;
          } else if (c === '\n') {
            contenido += '\n';
            pos += 1;
            linea += 1;
            columna = 1;
          } else {
            contenido += c;
            pos += 1;
            columna += 1;
          }
        }
        if (!cerrado) {
          throw new SyntaxError(
            `Bloque de cadena sin cerrar iniciado en línea ${lineaInicio}, columna ${colInicio}.`
          );
        }
        tokens.push({
          tipo: 'BLOCK_STRING',
          valor: limpiarBloqueDescripcion(contenido),
          linea: lineaInicio,
          columna: colInicio,
        });
        continue;
      }

      // Cadena de una sola línea `"..."`
      pos += 1;
      columna += 1;
      let contenido = '';
      let cerrado = false;
      while (pos < len) {
        const c = fuente[pos];
        if (c === '"') {
          pos += 1;
          columna += 1;
          cerrado = true;
          break;
        }
        if (c === '\n' || c === '\r') {
          throw new SyntaxError(
            `Salto de línea no permitido dentro de cadena en línea ${lineaInicio}, columna ${colInicio}.`
          );
        }
        if (c === '\\') {
          const siguiente = fuente[pos + 1];
          if (siguiente === undefined) break;
          if (siguiente === '"') contenido += '"';
          else if (siguiente === '\\') contenido += '\\';
          else if (siguiente === '/') contenido += '/';
          else if (siguiente === 'b') contenido += '\b';
          else if (siguiente === 'f') contenido += '\f';
          else if (siguiente === 'n') contenido += '\n';
          else if (siguiente === 'r') contenido += '\r';
          else if (siguiente === 't') contenido += '\t';
          else if (siguiente === 'u') {
            const hex = fuente.slice(pos + 2, pos + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new SyntaxError(`Escape unicode inválido "\\u${hex}" en línea ${linea}, columna ${columna}.`);
            }
            contenido += String.fromCharCode(Number.parseInt(hex, 16));
            pos += 6;
            columna += 6;
            continue;
          } else {
            contenido += siguiente;
          }
          pos += 2;
          columna += 2;
          continue;
        }
        contenido += c;
        pos += 1;
        columna += 1;
      }
      if (!cerrado) {
        throw new SyntaxError(`Cadena sin cerrar iniciada en línea ${lineaInicio}, columna ${colInicio}.`);
      }
      tokens.push({ tipo: 'STRING', valor: contenido, linea: lineaInicio, columna: colInicio });
      continue;
    }

    // Números (Int / Float)
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const sub = fuente.slice(pos);
      const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(sub);
      if (!match) {
        throw new SyntaxError(`Número inválido en línea ${lineaInicio}, columna ${colInicio}.`);
      }
      tokens.push({ tipo: 'NUMBER', valor: match[0], linea: lineaInicio, columna: colInicio });
      avanzar(match[0].length);
      continue;
    }

    // Nombres / identificadores
    if (/[_A-Za-z]/.test(ch)) {
      let fin = pos + 1;
      while (fin < len && /[_0-9A-Za-z]/.test(fuente[fin])) {
        fin += 1;
      }
      const valor = fuente.slice(pos, fin);
      tokens.push({ tipo: 'NAME', valor, linea: lineaInicio, columna: colInicio });
      columna += fin - pos;
      pos = fin;
      continue;
    }

    throw new SyntaxError(`Carácter no reconocido "${ch}" en línea ${lineaInicio}, columna ${colInicio}.`);
  }

  tokens.push({ tipo: 'EOF', valor: '', linea, columna });
  return tokens;
}

// ============================================================================
// Primitivas compartidas de parsing (valores, directivas y referencias de tipo)
// ============================================================================

function crearCursor(tokens) {
  let idx = 0;

  const actual = () => tokens[idx];
  const mirar = (desplazamiento = 1) => tokens[Math.min(idx + desplazamiento, tokens.length - 1)];
  const consumir = () => {
    const tok = tokens[idx];
    if (idx < tokens.length - 1) idx += 1;
    return tok;
  };
  const esPunct = (simbolo) => actual().tipo === 'PUNCT' && actual().valor === simbolo;
  const esNombre = (valor) =>
    actual().tipo === 'NAME' && (valor === undefined || actual().valor === valor);

  const esperarPunct = (simbolo) => {
    const tok = actual();
    if (tok.tipo !== 'PUNCT' || tok.valor !== simbolo) {
      throw new SyntaxError(
        `Se esperaba "${simbolo}" pero se encontró "${tok.valor || tok.tipo}" en línea ${tok.linea}, columna ${tok.columna}.`
      );
    }
    return consumir();
  };

  const esperarNombre = (valorEsperado = undefined) => {
    const tok = actual();
    if (tok.tipo !== 'NAME' || (valorEsperado !== undefined && tok.valor !== valorEsperado)) {
      const desc = valorEsperado ? `"${valorEsperado}"` : 'un identificador';
      throw new SyntaxError(
        `Se esperaba ${desc} pero se encontró "${tok.valor || tok.tipo}" en línea ${tok.linea}, columna ${tok.columna}.`
      );
    }
    return consumir();
  };

  const leerDescripcionOpcional = () => {
    const tok = actual();
    if (tok.tipo === 'BLOCK_STRING' || tok.tipo === 'STRING') {
      consumir();
      return {
        descripcion: tok.valor,
        tipoDescripcion: tok.tipo === 'BLOCK_STRING' ? 'bloque' : 'linea',
      };
    }
    return { descripcion: null, tipoDescripcion: null };
  };

  const parsearValor = () => {
    const tok = actual();
    if (tok.tipo === 'PUNCT' && tok.valor === '$') {
      consumir();
      const nombre = esperarNombre().valor;
      return { tipoValor: 'Variable', valor: `$${nombre}`, crudo: `$${nombre}`, linea: tok.linea };
    }
    if (tok.tipo === 'STRING' || tok.tipo === 'BLOCK_STRING') {
      consumir();
      return {
        tipoValor: tok.tipo === 'BLOCK_STRING' ? 'BlockString' : 'String',
        valor: tok.valor,
        crudo: JSON.stringify(tok.valor),
        linea: tok.linea,
      };
    }
    if (tok.tipo === 'NUMBER') {
      consumir();
      const esFloat = /[.eE]/.test(tok.valor);
      return {
        tipoValor: esFloat ? 'Float' : 'Int',
        valor: Number(tok.valor),
        crudo: tok.valor,
        linea: tok.linea,
      };
    }
    if (tok.tipo === 'NAME') {
      consumir();
      if (tok.valor === 'true' || tok.valor === 'false') {
        return { tipoValor: 'Boolean', valor: tok.valor === 'true', crudo: tok.valor, linea: tok.linea };
      }
      if (tok.valor === 'null') {
        return { tipoValor: 'Null', valor: null, crudo: 'null', linea: tok.linea };
      }
      return { tipoValor: 'Enum', valor: tok.valor, crudo: tok.valor, linea: tok.linea };
    }
    if (tok.tipo === 'PUNCT' && tok.valor === '[') {
      consumir();
      const elementos = [];
      while (!esPunct(']') && actual().tipo !== 'EOF') {
        elementos.push(parsearValor());
      }
      esperarPunct(']');
      return {
        tipoValor: 'List',
        valor: elementos.map((e) => e.valor),
        crudo: `[${elementos.map((e) => e.crudo).join(', ')}]`,
        linea: tok.linea,
      };
    }
    if (tok.tipo === 'PUNCT' && tok.valor === '{') {
      consumir();
      const obj = {};
      const pares = [];
      while (!esPunct('}') && actual().tipo !== 'EOF') {
        const clave = esperarNombre().valor;
        esperarPunct(':');
        const val = parsearValor();
        obj[clave] = val.valor;
        pares.push(`${clave}: ${val.crudo}`);
      }
      esperarPunct('}');
      return {
        tipoValor: 'Object',
        valor: obj,
        crudo: `{ ${pares.join(', ')} }`,
        linea: tok.linea,
      };
    }
    throw new SyntaxError(
      `Valor inesperado "${tok.valor || tok.tipo}" en línea ${tok.linea}, columna ${tok.columna}.`
    );
  };

  const parsearDirectivas = () => {
    const directivas = [];
    while (esPunct('@')) {
      const arroba = consumir();
      const nombre = esperarNombre().valor;
      const argumentos = {};
      if (esPunct('(')) {
        consumir();
        while (!esPunct(')') && actual().tipo !== 'EOF') {
          const argNombre = esperarNombre().valor;
          esperarPunct(':');
          argumentos[argNombre] = parsearValor();
        }
        esperarPunct(')');
      }
      directivas.push({ nombre, argumentos, linea: arroba.linea });
    }
    return directivas;
  };

  const parsearTipoRef = () => {
    let nodo;
    if (esPunct('[')) {
      consumir();
      const elemento = parsearTipoRef();
      esperarPunct(']');
      nodo = {
        kind: 'ListType',
        elemento,
        texto: `[${elemento.texto}]`,
        esLista: true,
        noNulo: false,
        tipoBase: elemento.tipoBase,
      };
    } else {
      const nombre = esperarNombre().valor;
      nodo = {
        kind: 'NamedType',
        nombre,
        texto: nombre,
        esLista: false,
        noNulo: false,
        tipoBase: nombre,
      };
    }

    if (esPunct('!')) {
      consumir();
      return {
        kind: 'NonNullType',
        interno: nodo,
        texto: `${nodo.texto}!`,
        esLista: nodo.esLista,
        noNulo: true,
        tipoBase: nodo.tipoBase,
      };
    }

    return nodo;
  };

  return {
    actual,
    mirar,
    consumir,
    esPunct,
    esNombre,
    esperarPunct,
    esperarNombre,
    leerDescripcionOpcional,
    parsearValor,
    parsearDirectivas,
    parsearTipoRef,
  };
}

// ============================================================================
// Parser SDL GraphQL (`parsearEsquemaGraphql`)
// ============================================================================

function parsearArgumentosDefinicion(cursor) {
  const argumentos = [];
  if (!cursor.esPunct('(')) return argumentos;
  cursor.consumir();
  while (!cursor.esPunct(')') && cursor.actual().tipo !== 'EOF') {
    const { descripcion, tipoDescripcion } = cursor.leerDescripcionOpcional();
    const tokNombre = cursor.esperarNombre();
    cursor.esperarPunct(':');
    const tipo = cursor.parsearTipoRef();
    let valorPorDefecto = null;
    if (cursor.esPunct('=')) {
      cursor.consumir();
      valorPorDefecto = cursor.parsearValor();
    }
    const directivas = cursor.parsearDirectivas();
    argumentos.push({
      nombre: tokNombre.valor,
      tipo,
      valorPorDefecto,
      tieneValorPorDefecto: valorPorDefecto !== null,
      obligatorio: tipo.noNulo && valorPorDefecto === null,
      descripcion,
      tipoDescripcion,
      directivas,
      linea: tokNombre.linea,
    });
  }
  cursor.esperarPunct(')');
  return argumentos;
}

function parsearBloqueCampos(cursor, esInput = false) {
  const campos = [];
  if (!cursor.esPunct('{')) return campos;
  cursor.consumir();
  while (!cursor.esPunct('}') && cursor.actual().tipo !== 'EOF') {
    const { descripcion, tipoDescripcion } = cursor.leerDescripcionOpcional();
    const tokNombre = cursor.esperarNombre();
    const argumentos = esInput ? [] : parsearArgumentosDefinicion(cursor);
    cursor.esperarPunct(':');
    const tipo = cursor.parsearTipoRef();
    let valorPorDefecto = null;
    if (esInput && cursor.esPunct('=')) {
      cursor.consumir();
      valorPorDefecto = cursor.parsearValor();
    }
    const directivas = cursor.parsearDirectivas();
    campos.push({
      nombre: tokNombre.valor,
      tipo,
      argumentos,
      ...(esInput
        ? {
            valorPorDefecto,
            tieneValorPorDefecto: valorPorDefecto !== null,
            obligatorio: tipo.noNulo && valorPorDefecto === null,
          }
        : {}),
      descripcion,
      tipoDescripcion,
      directivas,
      linea: tokNombre.linea,
    });
  }
  cursor.esperarPunct('}');
  return campos;
}

function parsearBloqueEnum(cursor) {
  const valores = [];
  if (!cursor.esPunct('{')) return valores;
  cursor.consumir();
  while (!cursor.esPunct('}') && cursor.actual().tipo !== 'EOF') {
    const { descripcion, tipoDescripcion } = cursor.leerDescripcionOpcional();
    const tokValor = cursor.esperarNombre();
    if (tokValor.valor === 'true' || tokValor.valor === 'false' || tokValor.valor === 'null') {
      throw new SyntaxError(
        `Valor de enum inválido "${tokValor.valor}" en línea ${tokValor.linea}, columna ${tokValor.columna}.`
      );
    }
    const directivas = cursor.parsearDirectivas();
    valores.push({
      nombre: tokValor.valor,
      descripcion,
      tipoDescripcion,
      directivas,
      linea: tokValor.linea,
    });
  }
  cursor.esperarPunct('}');
  return valores;
}

function parsearInterfacesImplementadas(cursor) {
  const interfaces = [];
  if (!cursor.esNombre('implements')) return interfaces;
  cursor.consumir();
  if (cursor.esPunct('&')) cursor.consumir();
  interfaces.push(cursor.esperarNombre().valor);
  while (
    cursor.esPunct('&') ||
    (cursor.actual().tipo === 'NAME' && !PALABRAS_CLAVE_SDL.has(cursor.actual().valor))
  ) {
    if (cursor.esPunct('&')) {
      cursor.consumir();
    }
    interfaces.push(cursor.esperarNombre().valor);
  }
  return interfaces;
}

/**
 * Parsea un documento GraphQL SDL (Schema Definition Language) sin dependencias
 * externas, devolviendo un AST estructurado de tipos, inputs, enums, interfaces,
 * unions, scalars, directivas, argumentos y bloques de descripción.
 *
 * @param {string} sdl
 * @returns {object}
 */
export function parsearEsquemaGraphql(sdl) {
  if (typeof sdl !== 'string' || sdl.trim() === '') {
    throw new TypeError('El esquema GraphQL SDL debe ser una cadena no vacía.');
  }

  const tokens = tokenizarGraphql(sdl);
  const cursor = crearCursor(tokens);

  const tipos = {};
  const directivasPersonalizadas = [];
  const operacionesRaiz = {
    query: 'Query',
    mutation: 'Mutation',
    subscription: 'Subscription',
  };
  let schemaDirectivas = [];

  function registrarOMezclarTipo(definicion, esExtension) {
    const existente = tipos[definicion.nombre];
    if (existente && esExtension) {
      existente.directivas.push(...definicion.directivas);
      if (definicion.interfaces.length > 0) {
        for (const iface of definicion.interfaces) {
          if (!existente.interfaces.includes(iface)) existente.interfaces.push(iface);
        }
      }
      if (definicion.campos.length > 0) {
        existente.campos.push(...definicion.campos);
      }
      if (definicion.valores.length > 0) {
        existente.valores.push(...definicion.valores);
      }
      if (definicion.miembros.length > 0) {
        for (const m of definicion.miembros) {
          if (!existente.miembros.includes(m)) existente.miembros.push(m);
        }
      }
      return;
    }
    tipos[definicion.nombre] = definicion;
  }

  while (cursor.actual().tipo !== 'EOF') {
    const { descripcion, tipoDescripcion } = cursor.leerDescripcionOpcional();
    if (cursor.actual().tipo === 'EOF') {
      throw new SyntaxError('Descripción huérfana al final del esquema GraphQL SDL.');
    }

    let esExtension = false;
    if (cursor.esNombre('extend')) {
      esExtension = true;
      cursor.consumir();
    }

    const tokPalabra = cursor.esperarNombre();
    const categoria = tokPalabra.valor;

    if (categoria === 'schema') {
      const directivas = cursor.parsearDirectivas();
      schemaDirectivas = schemaDirectivas.concat(directivas);
      if (cursor.esPunct('{')) {
        cursor.consumir();
        while (!cursor.esPunct('}') && cursor.actual().tipo !== 'EOF') {
          const op = cursor.esperarNombre().valor;
          if (op !== 'query' && op !== 'mutation' && op !== 'subscription') {
            throw new SyntaxError(`Operación raíz desconocida "${op}" en bloque schema.`);
          }
          cursor.esperarPunct(':');
          operacionesRaiz[op] = cursor.esperarNombre().valor;
        }
        cursor.esperarPunct('}');
      }
      continue;
    }

    if (categoria === 'directive') {
      cursor.esperarPunct('@');
      const nombre = cursor.esperarNombre().valor;
      const argumentos = parsearArgumentosDefinicion(cursor);
      let repeatable = false;
      if (cursor.esNombre('repeatable')) {
        repeatable = true;
        cursor.consumir();
      }
      cursor.esperarNombre('on');
      if (cursor.esPunct('|')) cursor.consumir();
      const ubicaciones = [cursor.esperarNombre().valor];
      while (cursor.esPunct('|')) {
        cursor.consumir();
        ubicaciones.push(cursor.esperarNombre().valor);
      }
      directivasPersonalizadas.push({
        nombre,
        argumentos,
        repeatable,
        ubicaciones,
        descripcion,
        tipoDescripcion,
        linea: tokPalabra.linea,
      });
      continue;
    }

    if (categoria === 'type' || categoria === 'interface') {
      const tokNombre = cursor.esperarNombre();
      const interfaces = parsearInterfacesImplementadas(cursor);
      const directivas = cursor.parsearDirectivas();
      const campos = parsearBloqueCampos(cursor, false);
      registrarOMezclarTipo(
        {
          nombre: tokNombre.valor,
          categoria,
          descripcion,
          tipoDescripcion,
          interfaces,
          directivas,
          campos,
          valores: [],
          miembros: [],
          esExtension,
          linea: tokNombre.linea,
        },
        esExtension
      );
      continue;
    }

    if (categoria === 'input') {
      const tokNombre = cursor.esperarNombre();
      const directivas = cursor.parsearDirectivas();
      const campos = parsearBloqueCampos(cursor, true);
      registrarOMezclarTipo(
        {
          nombre: tokNombre.valor,
          categoria: 'input',
          descripcion,
          tipoDescripcion,
          interfaces: [],
          directivas,
          campos,
          valores: [],
          miembros: [],
          esExtension,
          linea: tokNombre.linea,
        },
        esExtension
      );
      continue;
    }

    if (categoria === 'enum') {
      const tokNombre = cursor.esperarNombre();
      const directivas = cursor.parsearDirectivas();
      const valores = parsearBloqueEnum(cursor);
      registrarOMezclarTipo(
        {
          nombre: tokNombre.valor,
          categoria: 'enum',
          descripcion,
          tipoDescripcion,
          interfaces: [],
          directivas,
          campos: [],
          valores,
          miembros: [],
          esExtension,
          linea: tokNombre.linea,
        },
        esExtension
      );
      continue;
    }

    if (categoria === 'union') {
      const tokNombre = cursor.esperarNombre();
      const directivas = cursor.parsearDirectivas();
      const miembros = [];
      if (cursor.esPunct('=')) {
        cursor.consumir();
        if (cursor.esPunct('|')) cursor.consumir();
        miembros.push(cursor.esperarNombre().valor);
        while (cursor.esPunct('|')) {
          cursor.consumir();
          miembros.push(cursor.esperarNombre().valor);
        }
      }
      registrarOMezclarTipo(
        {
          nombre: tokNombre.valor,
          categoria: 'union',
          descripcion,
          tipoDescripcion,
          interfaces: [],
          directivas,
          campos: [],
          valores: [],
          miembros,
          esExtension,
          linea: tokNombre.linea,
        },
        esExtension
      );
      continue;
    }

    if (categoria === 'scalar') {
      const tokNombre = cursor.esperarNombre();
      const directivas = cursor.parsearDirectivas();
      registrarOMezclarTipo(
        {
          nombre: tokNombre.valor,
          categoria: 'scalar',
          descripcion,
          tipoDescripcion,
          interfaces: [],
          directivas,
          campos: [],
          valores: [],
          miembros: [],
          esExtension,
          linea: tokNombre.linea,
        },
        esExtension
      );
      continue;
    }

    throw new SyntaxError(
      `Definición SDL no reconocida "${categoria}" en línea ${tokPalabra.linea}, columna ${tokPalabra.columna}.`
    );
  }

  const listaTipos = Object.values(tipos);
  const porCategoria = { type: 0, input: 0, enum: 0, interface: 0, union: 0, scalar: 0 };
  let totalCampos = 0;
  let totalMutaciones = 0;

  for (const t of listaTipos) {
    if (Object.hasOwn(porCategoria, t.categoria)) {
      porCategoria[t.categoria] += 1;
    }
    totalCampos += t.campos.length;
    if (t.categoria === 'type' && t.nombre === operacionesRaiz.mutation) {
      totalMutaciones += t.campos.length;
    }
  }

  return {
    tipos,
    listaTipos,
    directivasPersonalizadas,
    operacionesRaiz,
    schemaDirectivas,
    estadisticas: {
      totalTipos: listaTipos.length,
      porCategoria,
      totalCampos,
      totalMutaciones,
      totalEnums: porCategoria.enum,
    },
  };
}

function asegurarEsquemaParseado(entrada, nombreParametro = 'sdl') {
  if (esObjetoPlano(entrada) && esObjetoPlano(entrada.tipos) && Array.isArray(entrada.listaTipos)) {
    return entrada;
  }
  if (typeof entrada === 'string') {
    return parsearEsquemaGraphql(entrada);
  }
  throw new TypeError(`${nombreParametro} debe ser una cadena GraphQL SDL o un esquema parseado.`);
}

// ============================================================================
// Auditoría de Esquema SDL (`auditarEsquemaGraphql`)
// ============================================================================

function tieneDirectivaAutorizacion(directivas, setDirectivasAuth) {
  if (!Array.isArray(directivas)) return false;
  return directivas.some((d) => setDirectivasAuth.has(d.nombre.toLowerCase()));
}

function detectarPatronSensible(nombreCampo, patronesExtra = []) {
  for (const patron of PATRONES_CAMPOS_SENSIBLES_DEFECTO) {
    if (patron.regex.test(nombreCampo)) {
      return patron.etiqueta;
    }
  }
  for (const extra of patronesExtra) {
    if (extra instanceof RegExp && extra.test(nombreCampo)) {
      return extra.source;
    }
    if (typeof extra === 'string' && extra.trim() !== '') {
      const limpio = extra.trim();
      if (limpio.endsWith('*')) {
        if (nombreCampo.toLowerCase().startsWith(limpio.slice(0, -1).toLowerCase())) {
          return limpio;
        }
      } else if (nombreCampo.toLowerCase().includes(limpio.toLowerCase())) {
        return limpio;
      }
    }
  }
  return null;
}

function auditarDirectivasDeprecated(directivas, ubicacion, hallazgos, reglaActiva) {
  if (!reglaActiva('GQL-003') || !Array.isArray(directivas)) return;
  for (const dir of directivas) {
    if (dir.nombre !== 'deprecated') continue;
    const argReason = dir.argumentos?.reason;
    const razonValida =
      argReason &&
      (argReason.tipoValor === 'String' || argReason.tipoValor === 'BlockString') &&
      typeof argReason.valor === 'string' &&
      argReason.valor.trim() !== '';
    if (!razonValida) {
      hallazgos.push(
        crearHallazgo('GQL-003', {
          ubicacion,
          linea: dir.linea,
          detalle: `Directiva @deprecated en "${ubicacion}" sin argumento \`reason\` explícito y no vacío.`,
          evidencia: '@deprecated',
        })
      );
    }
  }
}

/**
 * Audita un esquema GraphQL SDL contra las reglas de contrato y seguridad
 * (`GQL-001`, `GQL-002`, `GQL-003`, `GQL-007`) y opcionalmente integra
 * detección de *breaking changes* (`GQL-006` si se provee `opciones.esquemaBase`)
 * y auditoría de consultas (`GQL-004`/`GQL-005` si se provee `opciones.consulta`).
 *
 * @param {string | object} sdl
 * @param {object} [opciones]
 * @returns {object}
 */
export function auditarEsquemaGraphql(sdl, opciones = {}) {
  const esquema = asegurarEsquemaParseado(sdl, 'sdl');
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const esquemaPublico = opciones.esquemaPublico !== false;
  const ignorarTiposConexion = opciones.ignorarTiposConexion !== false;

  const argsPaginacion =
    opciones.argumentosPaginacion !== undefined
      ? normalizarListaStrings(opciones.argumentosPaginacion, 'argumentosPaginacion')
      : ARGUMENTOS_PAGINACION_DEFECTO;
  const setArgsPaginacion = new Set(argsPaginacion.map((a) => a.toLowerCase()));

  const directivasAuth =
    opciones.directivasAutorizacion !== undefined
      ? normalizarListaStrings(opciones.directivasAutorizacion, 'directivasAutorizacion')
      : DIRECTIVAS_AUTORIZACION_DEFECTO;
  const setDirectivasAuth = new Set(directivasAuth.map((d) => d.toLowerCase()));

  const mutacionesPublicas = new Set(
    normalizarListaStrings(opciones.mutacionesPublicas, 'mutacionesPublicas')
  );
  const patronesSensiblesExtra = Array.isArray(opciones.patronesCamposSensibles)
    ? opciones.patronesCamposSensibles
    : [];

  const reglasDesactivadas = new Set(
    normalizarListaStrings(opciones.reglasDesactivadas, 'reglasDesactivadas').map((r) => r.toUpperCase())
  );
  const reglaActiva = (id) => !reglasDesactivadas.has(id);

  const hallazgos = [];
  const nombreMutation = esquema.operacionesRaiz.mutation;
  const nombreSubscription = esquema.operacionesRaiz.subscription;

  for (const tipo of esquema.listaTipos) {
    const tipoTieneAuth = tieneDirectivaAutorizacion(tipo.directivas, setDirectivasAuth);
    const esMutation = tipo.categoria === 'type' && tipo.nombre === nombreMutation;
    const esSubscription = tipo.categoria === 'type' && tipo.nombre === nombreSubscription;

    // GQL-007: tipos sin bloque de descripción en esquemas públicos
    if (esquemaPublico && reglaActiva('GQL-007')) {
      if (!tipo.descripcion || tipo.descripcion.trim() === '') {
        hallazgos.push(
          crearHallazgo('GQL-007', {
            ubicacion: tipo.nombre,
            linea: tipo.linea,
            detalle: `El ${tipo.categoria} "${tipo.nombre}" carece de descripción (\`"""..."""\`) en esquema público.`,
            evidencia: `${tipo.categoria} ${tipo.nombre}`,
          })
        );
      }
    }

    // Enum values: GQL-003 (@deprecated sin reason)
    if (tipo.categoria === 'enum') {
      for (const val of tipo.valores) {
        auditarDirectivasDeprecated(val.directivas, `${tipo.nombre}.${val.nombre}`, hallazgos, reglaActiva);
      }
      continue;
    }

    // Campos de type, interface e input
    for (const campo of tipo.campos) {
      const ubicacionCampo = `${tipo.nombre}.${campo.nombre}`;

      // GQL-003 en campo y en argumentos del campo
      auditarDirectivasDeprecated(campo.directivas, ubicacionCampo, hallazgos, reglaActiva);
      for (const arg of campo.argumentos) {
        auditarDirectivasDeprecated(
          arg.directivas,
          `${ubicacionCampo}(${arg.nombre})`,
          hallazgos,
          reglaActiva
        );
      }

      if (tipo.categoria === 'input') {
        continue;
      }

      // GQL-001: listas sin paginación en Query y tipos objeto (excluyendo Mutation/Subscription)
      if (
        reglaActiva('GQL-001') &&
        tipo.categoria === 'type' &&
        !esMutation &&
        !esSubscription &&
        campo.tipo.esLista
      ) {
        const esCampoConexion =
          ignorarTiposConexion &&
          tipo.nombre.endsWith('Connection') &&
          (campo.nombre === 'edges' || campo.nombre === 'nodes');

        if (!esCampoConexion) {
          const tienePaginacion = campo.argumentos.some((arg) =>
            setArgsPaginacion.has(arg.nombre.toLowerCase())
          );
          if (!tienePaginacion) {
            hallazgos.push(
              crearHallazgo('GQL-001', {
                ubicacion: ubicacionCampo,
                linea: campo.linea,
                detalle: `El campo de lista "${ubicacionCampo}: ${campo.tipo.texto}" no declara argumentos de paginación (${argsPaginacion.join(', ')}).`,
                evidencia: `${campo.nombre}: ${campo.tipo.texto}`,
              })
            );
          }
        }
      }

      // GQL-002: mutaciones o campos sensibles sin directiva de autorización
      if (reglaActiva('GQL-002')) {
        const requiereAuthPorMutacion = esMutation && !mutacionesPublicas.has(campo.nombre);
        const patronSensible = detectarPatronSensible(campo.nombre, patronesSensiblesExtra);
        const campoTieneAuth = tieneDirectivaAutorizacion(campo.directivas, setDirectivasAuth);

        if ((requiereAuthPorMutacion || patronSensible !== null) && !tipoTieneAuth && !campoTieneAuth) {
          let detalle;
          if (requiereAuthPorMutacion && patronSensible !== null) {
            detalle = `La mutación sensible "${ubicacionCampo}" (patrón "${patronSensible}") no declara directiva de autorización (${directivasAuth.map((d) => `@${d}`).join(', ')}).`;
          } else if (requiereAuthPorMutacion) {
            detalle = `La mutación "${ubicacionCampo}" no declara directiva de autorización (${directivasAuth.map((d) => `@${d}`).join(', ')}).`;
          } else {
            detalle = `El campo sensible "${ubicacionCampo}" (patrón "${patronSensible}") se expone sin directiva de autorización (${directivasAuth.map((d) => `@${d}`).join(', ')}).`;
          }
          hallazgos.push(
            crearHallazgo('GQL-002', {
              ubicacion: ubicacionCampo,
              linea: campo.linea,
              detalle,
              evidencia: `${campo.nombre}: ${campo.tipo.texto}`,
            })
          );
        }
      }

      // GQL-007: mutaciones sin bloque de descripción
      if (esquemaPublico && reglaActiva('GQL-007') && esMutation) {
        if (!campo.descripcion || campo.descripcion.trim() === '') {
          hallazgos.push(
            crearHallazgo('GQL-007', {
              ubicacion: ubicacionCampo,
              linea: campo.linea,
              detalle: `La mutación "${ubicacionCampo}" carece de descripción (\`"""..."""\`) en esquema público.`,
              evidencia: `${campo.nombre}: ${campo.tipo.texto}`,
            })
          );
        }
      }
    }
  }

  let comparacion = null;
  if (opciones.esquemaBase !== undefined && opciones.esquemaBase !== null) {
    comparacion = compararEsquemasGraphql(opciones.esquemaBase, esquema);
    if (reglaActiva('GQL-006')) {
      hallazgos.push(...comparacion.cambiosDestructivos);
    }
  }

  let auditoriaConsulta = null;
  if (opciones.consulta !== undefined && opciones.consulta !== null) {
    auditoriaConsulta = auditarConsultaGraphql(opciones.consulta, {
      profundidadMaxima: opciones.profundidadMaxima,
      maxAliases: opciones.maxAliases,
      permitirIntrospeccion: opciones.permitirIntrospeccion,
      reglasDesactivadas: [...reglasDesactivadas],
    });
    hallazgos.push(...auditoriaConsulta.hallazgos);
  }

  const ordenados = ordenarHallazgos(hallazgos);
  const resumen = construirResumenHallazgos(ordenados);

  return {
    esquema: {
      ...esquema.estadisticas,
      operacionesRaiz: { ...esquema.operacionesRaiz },
    },
    ...resumen,
    hallazgos: ordenados,
    ...(comparacion ? { comparacion } : {}),
    ...(auditoriaConsulta ? { auditoriaConsulta } : {}),
  };
}

// ============================================================================
// Parser y Auditor de Consultas GraphQL (`auditarConsultaGraphql`)
// ============================================================================

function parsearSeleccionSet(cursor) {
  cursor.esperarPunct('{');
  const selecciones = [];

  while (!cursor.esPunct('}') && cursor.actual().tipo !== 'EOF') {
    if (cursor.actual().tipo === 'SPREAD') {
      const tokSpread = cursor.consumir();
      if (cursor.esNombre('on')) {
        cursor.consumir();
        const condicionTipo = cursor.esperarNombre().valor;
        const directivas = cursor.parsearDirectivas();
        const subSelecciones = parsearSeleccionSet(cursor);
        selecciones.push({
          kind: 'InlineFragment',
          condicionTipo,
          directivas,
          selecciones: subSelecciones,
          linea: tokSpread.linea,
        });
      } else if (cursor.esPunct('@') || cursor.esPunct('{')) {
        const directivas = cursor.parsearDirectivas();
        const subSelecciones = parsearSeleccionSet(cursor);
        selecciones.push({
          kind: 'InlineFragment',
          condicionTipo: null,
          directivas,
          selecciones: subSelecciones,
          linea: tokSpread.linea,
        });
      } else {
        const nombreFragmento = cursor.esperarNombre().valor;
        const directivas = cursor.parsearDirectivas();
        selecciones.push({
          kind: 'FragmentSpread',
          nombre: nombreFragmento,
          directivas,
          linea: tokSpread.linea,
        });
      }
      continue;
    }

    const tokPrimero = cursor.esperarNombre();
    let alias = null;
    let nombre = tokPrimero.valor;
    if (cursor.esPunct(':')) {
      cursor.consumir();
      alias = tokPrimero.valor;
      nombre = cursor.esperarNombre().valor;
    }

    const argumentos = {};
    if (cursor.esPunct('(')) {
      cursor.consumir();
      while (!cursor.esPunct(')') && cursor.actual().tipo !== 'EOF') {
        const argNombre = cursor.esperarNombre().valor;
        cursor.esperarPunct(':');
        argumentos[argNombre] = cursor.parsearValor();
      }
      cursor.esperarPunct(')');
    }

    const directivas = cursor.parsearDirectivas();
    const subSelecciones = cursor.esPunct('{') ? parsearSeleccionSet(cursor) : [];

    selecciones.push({
      kind: 'Field',
      alias,
      nombre,
      argumentos,
      directivas,
      selecciones: subSelecciones,
      linea: tokPrimero.linea,
    });
  }

  cursor.esperarPunct('}');
  return selecciones;
}

function parsearDefinicionesVariables(cursor) {
  const variables = [];
  if (!cursor.esPunct('(')) return variables;
  cursor.consumir();
  while (!cursor.esPunct(')') && cursor.actual().tipo !== 'EOF') {
    cursor.esperarPunct('$');
    const tokNombre = cursor.esperarNombre();
    cursor.esperarPunct(':');
    const tipo = cursor.parsearTipoRef();
    let valorPorDefecto = null;
    if (cursor.esPunct('=')) {
      cursor.consumir();
      valorPorDefecto = cursor.parsearValor();
    }
    const directivas = cursor.parsearDirectivas();
    variables.push({
      nombre: tokNombre.valor,
      tipo,
      valorPorDefecto,
      directivas,
      linea: tokNombre.linea,
    });
  }
  cursor.esperarPunct(')');
  return variables;
}

function parsearDocumentoConsulta(consulta) {
  const tokens = tokenizarGraphql(consulta);
  const cursor = crearCursor(tokens);
  const operaciones = [];
  const fragmentos = new Map();

  while (cursor.actual().tipo !== 'EOF') {
    // Shorthand query `{ ... }`
    if (cursor.esPunct('{')) {
      const linea = cursor.actual().linea;
      const selecciones = parsearSeleccionSet(cursor);
      operaciones.push({
        tipo: 'query',
        nombre: null,
        variables: [],
        directivas: [],
        selecciones,
        linea,
      });
      continue;
    }

    const tokPalabra = cursor.esperarNombre();
    const palabra = tokPalabra.valor;

    if (palabra === 'query' || palabra === 'mutation' || palabra === 'subscription') {
      const nombre = cursor.actual().tipo === 'NAME' ? cursor.consumir().valor : null;
      const variables = parsearDefinicionesVariables(cursor);
      const directivas = cursor.parsearDirectivas();
      const selecciones = parsearSeleccionSet(cursor);
      operaciones.push({
        tipo: palabra,
        nombre,
        variables,
        directivas,
        selecciones,
        linea: tokPalabra.linea,
      });
      continue;
    }

    if (palabra === 'fragment') {
      const tokNombre = cursor.esperarNombre();
      if (tokNombre.valor === 'on') {
        throw new SyntaxError(
          `Nombre de fragmento inválido "on" en línea ${tokNombre.linea}, columna ${tokNombre.columna}.`
        );
      }
      cursor.esperarNombre('on');
      const condicionTipo = cursor.esperarNombre().valor;
      const directivas = cursor.parsearDirectivas();
      const selecciones = parsearSeleccionSet(cursor);
      fragmentos.set(tokNombre.valor, {
        nombre: tokNombre.valor,
        condicionTipo,
        directivas,
        selecciones,
        linea: tokNombre.linea,
      });
      continue;
    }

    throw new SyntaxError(
      `Operación o definición GraphQL no reconocida "${palabra}" en línea ${tokPalabra.linea}, columna ${tokPalabra.columna}.`
    );
  }

  return { operaciones, fragmentos };
}

/**
 * Audita un documento de consulta GraphQL en busca de profundidad excesiva,
 * abuso de aliases (alias batching), ciclos en fragmentos recursivos (`GQL-004`)
 * e introspección prohibida (`__schema`/`__type`, `GQL-005`).
 *
 * @param {string} consulta
 * @param {object} [opciones]
 * @returns {object}
 */
export function auditarConsultaGraphql(consulta, opciones = {}) {
  if (typeof consulta !== 'string' || consulta.trim() === '') {
    throw new TypeError('La consulta GraphQL debe ser una cadena no vacía.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const profundidadMaxima = opciones.profundidadMaxima ?? 6;
  const maxAliases = opciones.maxAliases ?? 10;
  const permitirIntrospeccion = opciones.permitirIntrospeccion === true;

  if (
    typeof profundidadMaxima !== 'number' ||
    !Number.isInteger(profundidadMaxima) ||
    profundidadMaxima < 1
  ) {
    throw new RangeError(
      `profundidadMaxima debe ser un entero >= 1 (recibido: ${profundidadMaxima}).`
    );
  }
  if (typeof maxAliases !== 'number' || !Number.isInteger(maxAliases) || maxAliases < 0) {
    throw new RangeError(`maxAliases debe ser un entero >= 0 (recibido: ${maxAliases}).`);
  }

  const reglasDesactivadas = new Set(
    normalizarListaStrings(opciones.reglasDesactivadas, 'reglasDesactivadas').map((r) => r.toUpperCase())
  );
  const reglaActiva = (id) => !reglasDesactivadas.has(id);

  const documento = parsearDocumentoConsulta(consulta);
  const hallazgos = [];
  const fragmentosRecursivos = [];
  const ciclosRegistrados = new Set();
  const camposIntrospeccion = [];
  const introspeccionRegistrada = new Set();
  const fragmentosVisitadosPorOperacion = new Set();

  function registrarCiclo(nombreFragmento, pila, linea) {
    const inicio = pila.indexOf(nombreFragmento);
    const ciclo = [...pila.slice(inicio), nombreFragmento];
    const clave = ciclo.join('->');
    if (ciclosRegistrados.has(clave)) return;
    ciclosRegistrados.add(clave);
    fragmentosRecursivos.push({ fragmento: nombreFragmento, ciclo, linea });
    if (reglaActiva('GQL-004')) {
      hallazgos.push(
        crearHallazgo('GQL-004', {
          ubicacion: `fragment ${nombreFragmento}`,
          linea,
          detalle: `Fragmento recursivo cíclico detectado (${ciclo.join(' -> ')}), generando profundidad potencialmente infinita.`,
          evidencia: ciclo.join(' -> '),
        })
      );
    }
  }

  function registrarIntrospeccion(campo, alias, contexto, linea) {
    const clave = `${linea}:${alias ?? ''}:${campo}`;
    if (introspeccionRegistrada.has(clave)) return;
    introspeccionRegistrada.add(clave);
    camposIntrospeccion.push({ campo, alias, contexto, linea });
    if (!permitirIntrospeccion && reglaActiva('GQL-005')) {
      hallazgos.push(
        crearHallazgo('GQL-005', {
          ubicacion: `${contexto}.${alias ? `${alias}:${campo}` : campo}`,
          linea,
          detalle: `Campo de introspección "${campo}" detectado en "${contexto}" con introspección deshabilitada en producción.`,
          evidencia: alias ? `${alias}: ${campo}` : campo,
        })
      );
    }
  }

  function analizarSelecciones(selecciones, profundidadBase, pilaFragmentos, contexto, desdeOperacion) {
    let maxProfundidad = profundidadBase;
    let aliases = 0;

    for (const sel of selecciones) {
      if (sel.kind === 'Field') {
        const profActual = profundidadBase + 1;
        if (profActual > maxProfundidad) maxProfundidad = profActual;
        if (sel.alias !== null) {
          aliases += 1;
        }
        if (sel.nombre === '__schema' || sel.nombre === '__type') {
          registrarIntrospeccion(sel.nombre, sel.alias, contexto, sel.linea);
        }
        if (sel.selecciones.length > 0) {
          const sub = analizarSelecciones(
            sel.selecciones,
            profActual,
            pilaFragmentos,
            contexto,
            desdeOperacion
          );
          if (sub.maxProfundidad > maxProfundidad) maxProfundidad = sub.maxProfundidad;
          aliases += sub.aliases;
        }
      } else if (sel.kind === 'InlineFragment') {
        const sub = analizarSelecciones(
          sel.selecciones,
          profundidadBase,
          pilaFragmentos,
          contexto,
          desdeOperacion
        );
        if (sub.maxProfundidad > maxProfundidad) maxProfundidad = sub.maxProfundidad;
        aliases += sub.aliases;
      } else if (sel.kind === 'FragmentSpread') {
        if (pilaFragmentos.includes(sel.nombre)) {
          registrarCiclo(sel.nombre, pilaFragmentos, sel.linea);
          continue;
        }
        const frag = documento.fragmentos.get(sel.nombre);
        if (frag) {
          if (desdeOperacion) fragmentosVisitadosPorOperacion.add(sel.nombre);
          const nuevaPila = [...pilaFragmentos, sel.nombre];
          const sub = analizarSelecciones(
            frag.selecciones,
            profundidadBase,
            nuevaPila,
            contexto,
            desdeOperacion
          );
          if (sub.maxProfundidad > maxProfundidad) maxProfundidad = sub.maxProfundidad;
          aliases += sub.aliases;
        }
      }
    }

    return { maxProfundidad, aliases };
  }

  const resumenOperaciones = [];
  let profundidadMaximaDetectada = 0;
  let totalAliases = 0;

  for (let i = 0; i < documento.operaciones.length; i += 1) {
    const op = documento.operaciones[i];
    const etiquetaOp = op.nombre ? `${op.tipo} ${op.nombre}` : `${op.tipo}#${i + 1}`;
    const analisis = analizarSelecciones(op.selecciones, 0, [], etiquetaOp, true);

    resumenOperaciones.push({
      tipo: op.tipo,
      nombre: op.nombre ?? `(anonima#${i + 1})`,
      profundidad: analisis.maxProfundidad,
      aliases: analisis.aliases,
      linea: op.linea,
    });

    if (analisis.maxProfundidad > profundidadMaximaDetectada) {
      profundidadMaximaDetectada = analisis.maxProfundidad;
    }
    totalAliases += analisis.aliases;

    if (reglaActiva('GQL-004') && analisis.maxProfundidad > profundidadMaxima) {
      hallazgos.push(
        crearHallazgo('GQL-004', {
          ubicacion: etiquetaOp,
          linea: op.linea,
          detalle: `La operación "${etiquetaOp}" alcanza profundidad ${analisis.maxProfundidad}, superando el máximo permitido (${profundidadMaxima}).`,
          evidencia: `profundidad=${analisis.maxProfundidad} > max=${profundidadMaxima}`,
        })
      );
    }

    if (reglaActiva('GQL-004') && analisis.aliases > maxAliases) {
      hallazgos.push(
        crearHallazgo('GQL-004', {
          ubicacion: etiquetaOp,
          linea: op.linea,
          detalle: `La operación "${etiquetaOp}" declara ${analisis.aliases} aliases, superando el máximo permitido (${maxAliases}, riesgo de alias batching).`,
          evidencia: `aliases=${analisis.aliases} > max=${maxAliases}`,
        })
      );
    }
  }

  // Verificar también fragmentos no referenciados por ninguna operación
  for (const frag of documento.fragmentos.values()) {
    if (fragmentosVisitadosPorOperacion.has(frag.nombre)) continue;
    const contextoFrag = `fragment ${frag.nombre}`;
    const subFrag = analizarSelecciones(frag.selecciones, 0, [frag.nombre], contextoFrag, false);
    if (documento.operaciones.length === 0) {
      if (subFrag.maxProfundidad > profundidadMaximaDetectada) {
        profundidadMaximaDetectada = subFrag.maxProfundidad;
      }
      totalAliases += subFrag.aliases;
    }
  }

  // Si hay múltiples operaciones cuya suma agregada excede maxAliases sin que una sola lo haya disparado
  if (
    reglaActiva('GQL-004') &&
    totalAliases > maxAliases &&
    !hallazgos.some((h) => h.regla === 'GQL-004' && /aliases/.test(h.detalle))
  ) {
    hallazgos.push(
      crearHallazgo('GQL-004', {
        ubicacion: 'documento',
        linea: 1,
        detalle: `El documento acumula ${totalAliases} aliases, superando el máximo permitido (${maxAliases}).`,
        evidencia: `aliases=${totalAliases} > max=${maxAliases}`,
      })
    );
  }

  const ordenados = ordenarHallazgos(hallazgos);
  const resumen = construirResumenHallazgos(ordenados);

  return {
    operaciones: resumenOperaciones,
    fragmentos: [...documento.fragmentos.keys()],
    metricas: {
      totalOperaciones: documento.operaciones.length,
      totalFragmentos: documento.fragmentos.size,
      profundidadMaximaDetectada,
      profundidadMaximaPermitida: profundidadMaxima,
      totalAliases,
      maxAliasesPermitidos: maxAliases,
      totalFragmentosRecursivos: fragmentosRecursivos.length,
      totalCamposIntrospeccion: camposIntrospeccion.length,
    },
    fragmentosRecursivos,
    camposIntrospeccion,
    ...resumen,
    hallazgos: ordenados,
  };
}

// ============================================================================
// Comparador Determinista de Esquemas SDL (`compararEsquemasGraphql`)
// ============================================================================

/**
 * Compatibilidad covariante para tipos de retorno (salida):
 * pasar de nullable a non-null es compatible; pasar de non-null a nullable es destructivo.
 */
function esTipoSalidaCompatible(tipoBase, tipoCand) {
  if (tipoBase.kind === 'NonNullType') {
    if (tipoCand.kind !== 'NonNullType') return false;
    return esTipoSalidaCompatible(tipoBase.interno, tipoCand.interno);
  }
  if (tipoCand.kind === 'NonNullType') {
    return esTipoSalidaCompatible(tipoBase, tipoCand.interno);
  }
  if (tipoBase.kind === 'ListType' && tipoCand.kind === 'ListType') {
    return esTipoSalidaCompatible(tipoBase.elemento, tipoCand.elemento);
  }
  if (tipoBase.kind === 'NamedType' && tipoCand.kind === 'NamedType') {
    return tipoBase.nombre === tipoCand.nombre;
  }
  return false;
}

/**
 * Compatibilidad contravariante para tipos de entrada (argumentos y campos `input`):
 * pasar de non-null a nullable es compatible; pasar de nullable a non-null es destructivo.
 */
function esTipoEntradaCompatible(tipoBase, tipoCand) {
  if (tipoCand.kind === 'NonNullType') {
    if (tipoBase.kind !== 'NonNullType') return false;
    return esTipoEntradaCompatible(tipoBase.interno, tipoCand.interno);
  }
  if (tipoBase.kind === 'NonNullType') {
    return esTipoEntradaCompatible(tipoBase.interno, tipoCand);
  }
  if (tipoBase.kind === 'ListType' && tipoCand.kind === 'ListType') {
    return esTipoEntradaCompatible(tipoBase.elemento, tipoCand.elemento);
  }
  if (tipoBase.kind === 'NamedType' && tipoCand.kind === 'NamedType') {
    return tipoBase.nombre === tipoCand.nombre;
  }
  return false;
}

function crearBreakingChange(tipoCambio, ubicacion, detalle, evidencia = null, linea = null) {
  return {
    ...crearHallazgo('GQL-006', { ubicacion, detalle, evidencia, linea }),
    tipo: tipoCambio,
  };
}

/**
 * Compara de forma determinista un esquema GraphQL SDL base contra un esquema
 * candidato para detectar cambios destructivos (*breaking changes* — `GQL-006`)
 * y cambios compatibles (no rupturistas).
 *
 * @param {string | object} sdlBase
 * @param {string | object} sdlCandidato
 * @returns {object}
 */
export function compararEsquemasGraphql(sdlBase, sdlCandidato) {
  const base = asegurarEsquemaParseado(sdlBase, 'sdlBase');
  const candidato = asegurarEsquemaParseado(sdlCandidato, 'sdlCandidato');

  const cambiosDestructivos = [];
  const cambiosNoRupturistas = [];

  for (const tipoBase of base.listaTipos) {
    const tipoCand = candidato.tipos[tipoBase.nombre];

    if (!tipoCand) {
      cambiosDestructivos.push(
        crearBreakingChange(
          'tipo-eliminado',
          tipoBase.nombre,
          `El ${tipoBase.categoria} "${tipoBase.nombre}" fue eliminado del esquema candidato.`,
          `${tipoBase.categoria} ${tipoBase.nombre}`,
          tipoBase.linea
        )
      );
      continue;
    }

    if (tipoBase.categoria !== tipoCand.categoria) {
      cambiosDestructivos.push(
        crearBreakingChange(
          'categoria-tipo-cambiada',
          tipoBase.nombre,
          `El tipo "${tipoBase.nombre}" cambió de categoría de "${tipoBase.categoria}" a "${tipoCand.categoria}".`,
          `${tipoBase.categoria} -> ${tipoCand.categoria}`,
          tipoCand.linea
        )
      );
      continue;
    }

    // Enums: eliminación o adición de valores
    if (tipoBase.categoria === 'enum') {
      const valsBase = new Map(tipoBase.valores.map((v) => [v.nombre, v]));
      const valsCand = new Map(tipoCand.valores.map((v) => [v.nombre, v]));

      for (const [nombreVal, vBase] of valsBase.entries()) {
        if (!valsCand.has(nombreVal)) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'valor-enum-eliminado',
              `${tipoBase.nombre}.${nombreVal}`,
              `El valor "${nombreVal}" del enum "${tipoBase.nombre}" fue eliminado.`,
              `${tipoBase.nombre}.${nombreVal}`,
              vBase.linea
            )
          );
        }
      }
      for (const nombreVal of valsCand.keys()) {
        if (!valsBase.has(nombreVal)) {
          cambiosNoRupturistas.push({
            tipo: 'valor-enum-agregado',
            ubicacion: `${tipoBase.nombre}.${nombreVal}`,
            detalle: `Se agregó el valor "${nombreVal}" al enum "${tipoBase.nombre}".`,
          });
        }
      }
      continue;
    }

    // Unions: eliminación o adición de miembros
    if (tipoBase.categoria === 'union') {
      const setBase = new Set(tipoBase.miembros);
      const setCand = new Set(tipoCand.miembros);
      for (const m of setBase) {
        if (!setCand.has(m)) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'miembro-union-eliminado',
              `${tipoBase.nombre}.${m}`,
              `El miembro "${m}" fue eliminado de la unión "${tipoBase.nombre}".`,
              `${tipoBase.nombre} - ${m}`,
              tipoCand.linea
            )
          );
        }
      }
      for (const m of setCand) {
        if (!setBase.has(m)) {
          cambiosNoRupturistas.push({
            tipo: 'miembro-union-agregado',
            ubicacion: `${tipoBase.nombre}.${m}`,
            detalle: `Se agregó el miembro "${m}" a la unión "${tipoBase.nombre}".`,
          });
        }
      }
      continue;
    }

    // Interfaces implementadas por type / interface
    if (tipoBase.categoria === 'type' || tipoBase.categoria === 'interface') {
      const ifacesCand = new Set(tipoCand.interfaces);
      for (const iface of tipoBase.interfaces) {
        if (!ifacesCand.has(iface)) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'interfaz-eliminada',
              tipoBase.nombre,
              `"${tipoBase.nombre}" dejó de implementar la interfaz "${iface}".`,
              `${tipoBase.nombre} implements ${iface}`,
              tipoCand.linea
            )
          );
        }
      }
    }

    // Inputs: campos eliminados, nuevos obligatorios o cambio de tipo incompatible
    if (tipoBase.categoria === 'input') {
      const camposBase = new Map(tipoBase.campos.map((c) => [c.nombre, c]));
      const camposCand = new Map(tipoCand.campos.map((c) => [c.nombre, c]));

      for (const [nombreCampo, cBase] of camposBase.entries()) {
        const cCand = camposCand.get(nombreCampo);
        const ubic = `${tipoBase.nombre}.${nombreCampo}`;
        if (!cCand) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'campo-eliminado',
              ubic,
              `El campo de entrada "${ubic}" fue eliminado.`,
              `${nombreCampo}: ${cBase.tipo.texto}`,
              cBase.linea
            )
          );
          continue;
        }
        if (cCand.obligatorio && !cBase.obligatorio) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'campo-input-ahora-obligatorio',
              ubic,
              `El campo de entrada "${ubic}" pasó a ser obligatorio sin valor por defecto (${cBase.tipo.texto} -> ${cCand.tipo.texto}).`,
              `${cBase.tipo.texto} -> ${cCand.tipo.texto}`,
              cCand.linea
            )
          );
        } else if (!esTipoEntradaCompatible(cBase.tipo, cCand.tipo)) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'tipo-campo-input-incompatible',
              ubic,
              `El campo de entrada "${ubic}" cambió de tipo de manera incompatible (${cBase.tipo.texto} -> ${cCand.tipo.texto}).`,
              `${cBase.tipo.texto} -> ${cCand.tipo.texto}`,
              cCand.linea
            )
          );
        }
      }

      for (const [nombreCampo, cCand] of camposCand.entries()) {
        if (camposBase.has(nombreCampo)) continue;
        const ubic = `${tipoBase.nombre}.${nombreCampo}`;
        if (cCand.obligatorio) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'nuevo-campo-input-obligatorio',
              ubic,
              `Se agregó el campo de entrada obligatorio "${ubic}: ${cCand.tipo.texto}" sin valor por defecto.`,
              `${nombreCampo}: ${cCand.tipo.texto}`,
              cCand.linea
            )
          );
        } else {
          cambiosNoRupturistas.push({
            tipo: 'campo-input-agregado',
            ubicacion: ubic,
            detalle: `Se agregó el campo de entrada opcional "${ubic}: ${cCand.tipo.texto}".`,
          });
        }
      }
      continue;
    }

    // Object types & interfaces: campos, tipos de retorno y argumentos
    if (tipoBase.categoria === 'type' || tipoBase.categoria === 'interface') {
      const camposBase = new Map(tipoBase.campos.map((c) => [c.nombre, c]));
      const camposCand = new Map(tipoCand.campos.map((c) => [c.nombre, c]));

      for (const [nombreCampo, cBase] of camposBase.entries()) {
        const cCand = camposCand.get(nombreCampo);
        const ubic = `${tipoBase.nombre}.${nombreCampo}`;

        if (!cCand) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'campo-eliminado',
              ubic,
              `El campo "${ubic}" fue eliminado de "${tipoBase.nombre}".`,
              `${nombreCampo}: ${cBase.tipo.texto}`,
              cBase.linea
            )
          );
          continue;
        }

        if (!esTipoSalidaCompatible(cBase.tipo, cCand.tipo)) {
          cambiosDestructivos.push(
            crearBreakingChange(
              'tipo-retorno-incompatible',
              ubic,
              `El tipo de retorno de "${ubic}" cambió de manera incompatible (${cBase.tipo.texto} -> ${cCand.tipo.texto}).`,
              `${cBase.tipo.texto} -> ${cCand.tipo.texto}`,
              cCand.linea
            )
          );
        } else if (cBase.tipo.texto !== cCand.tipo.texto) {
          cambiosNoRupturistas.push({
            tipo: 'tipo-retorno-estrechado-compatible',
            ubicacion: ubic,
            detalle: `El tipo de retorno de "${ubic}" se estrechó de forma compatible (${cBase.tipo.texto} -> ${cCand.tipo.texto}).`,
          });
        }

        const argsBase = new Map(cBase.argumentos.map((a) => [a.nombre, a]));
        const argsCand = new Map(cCand.argumentos.map((a) => [a.nombre, a]));

        for (const [nombreArg, aBase] of argsBase.entries()) {
          const aCand = argsCand.get(nombreArg);
          const ubicArg = `${ubic}(${nombreArg})`;
          if (!aCand) {
            cambiosDestructivos.push(
              crearBreakingChange(
                'argumento-eliminado',
                ubicArg,
                `El argumento "${nombreArg}" del campo "${ubic}" fue eliminado.`,
                `${nombreArg}: ${aBase.tipo.texto}`,
                aBase.linea
              )
            );
            continue;
          }

          if (aCand.obligatorio && !aBase.obligatorio) {
            cambiosDestructivos.push(
              crearBreakingChange(
                'argumento-ahora-obligatorio',
                ubicArg,
                `El argumento "${nombreArg}" en "${ubic}" pasó a ser obligatorio (${aBase.tipo.texto} -> ${aCand.tipo.texto}).`,
                `${aBase.tipo.texto} -> ${aCand.tipo.texto}`,
                aCand.linea
              )
            );
          } else if (!esTipoEntradaCompatible(aBase.tipo, aCand.tipo)) {
            cambiosDestructivos.push(
              crearBreakingChange(
                'tipo-argumento-incompatible',
                ubicArg,
                `El tipo del argumento "${nombreArg}" en "${ubic}" cambió de forma incompatible (${aBase.tipo.texto} -> ${aCand.tipo.texto}).`,
                `${aBase.tipo.texto} -> ${aCand.tipo.texto}`,
                aCand.linea
              )
            );
          }
        }

        for (const [nombreArg, aCand] of argsCand.entries()) {
          if (argsBase.has(nombreArg)) continue;
          const ubicArg = `${ubic}(${nombreArg})`;
          if (aCand.obligatorio) {
            cambiosDestructivos.push(
              crearBreakingChange(
                'nuevo-argumento-obligatorio',
                ubicArg,
                `Se agregó el argumento obligatorio "${nombreArg}: ${aCand.tipo.texto}" sin valor por defecto en el campo existente "${ubic}".`,
                `${nombreArg}: ${aCand.tipo.texto}`,
                aCand.linea
              )
            );
          } else {
            cambiosNoRupturistas.push({
              tipo: 'argumento-opcional-agregado',
              ubicacion: ubicArg,
              detalle: `Se agregó el argumento opcional "${nombreArg}: ${aCand.tipo.texto}" en "${ubic}".`,
            });
          }
        }
      }

      for (const [nombreCampo, cCand] of camposCand.entries()) {
        if (!camposBase.has(nombreCampo)) {
          cambiosNoRupturistas.push({
            tipo: 'campo-agregado',
            ubicacion: `${tipoBase.nombre}.${nombreCampo}`,
            detalle: `Se agregó el campo "${tipoBase.nombre}.${nombreCampo}: ${cCand.tipo.texto}".`,
          });
        }
      }
    }
  }

  for (const tipoCand of candidato.listaTipos) {
    if (!Object.hasOwn(base.tipos, tipoCand.nombre)) {
      cambiosNoRupturistas.push({
        tipo: 'tipo-agregado',
        ubicacion: tipoCand.nombre,
        detalle: `Se agregó el ${tipoCand.categoria} "${tipoCand.nombre}".`,
      });
    }
  }

  const ordenadosDestructivos = ordenarHallazgos(cambiosDestructivos);
  cambiosNoRupturistas.sort(
    (a, b) => a.ubicacion.localeCompare(b.ubicacion) || a.tipo.localeCompare(b.tipo)
  );
  const resumen = construirResumenHallazgos(ordenadosDestructivos);

  return {
    compatible: ordenadosDestructivos.length === 0,
    totalCambiosDestructivos: ordenadosDestructivos.length,
    totalCambiosNoRupturistas: cambiosNoRupturistas.length,
    cambiosDestructivos: ordenadosDestructivos,
    cambiosNoRupturistas,
    ...resumen,
    hallazgos: ordenadosDestructivos,
  };
}

// ============================================================================
// Compuerta CI (`evaluarCompuertaGraphql`) y Reporte Markdown
// ============================================================================

/**
 * Evalúa la compuerta bloqueante CI para un resultado de auditoría GraphQL
 * (`auditarEsquemaGraphql`, `auditarConsultaGraphql` o `compararEsquemasGraphql`).
 *
 * @param {object} resultado
 * @param {object} [umbrales]
 * @returns {object}
 */
export function evaluarCompuertaGraphql(resultado, umbrales = {}) {
  if (
    !esObjetoPlano(resultado) ||
    typeof resultado.puntajeGraphql !== 'number' ||
    !esObjetoPlano(resultado.resumenHallazgos) ||
    !Array.isArray(resultado.hallazgos)
  ) {
    throw new TypeError(
      'Se requiere un resultado válido de auditarEsquemaGraphql, auditarConsultaGraphql o compararEsquemasGraphql.'
    );
  }
  if (!esObjetoPlano(umbrales)) {
    throw new TypeError('umbrales debe ser un objeto plano.');
  }

  const puntajeMinimo = umbrales.puntajeMinimo ?? umbrales.minPuntaje ?? 80;
  const maxCriticos = umbrales.maxCriticos ?? umbrales.maxCriticas ?? 0;
  const maxAltos = umbrales.maxAltos ?? umbrales.maxAltas ?? 0;
  const maxMedios = umbrales.maxMedios ?? umbrales.maxMedias ?? Infinity;
  const maxBajos = umbrales.maxBajos ?? umbrales.maxBajas ?? Infinity;
  const maxTotal = umbrales.maxTotal ?? Infinity;
  const maxBreakingChanges =
    umbrales.maxBreakingChanges ?? umbrales.maxCambiosDestructivos ?? 0;

  if (
    typeof puntajeMinimo !== 'number' ||
    !Number.isFinite(puntajeMinimo) ||
    puntajeMinimo < 0 ||
    puntajeMinimo > 100
  ) {
    throw new RangeError(`puntajeMinimo debe estar entre 0 y 100 (recibido: ${puntajeMinimo}).`);
  }

  for (const [nombre, valor] of [
    ['maxCriticos', maxCriticos],
    ['maxAltos', maxAltos],
    ['maxMedios', maxMedios],
    ['maxBajos', maxBajos],
    ['maxTotal', maxTotal],
    ['maxBreakingChanges', maxBreakingChanges],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  const violaciones = [];
  const res = resultado.resumenHallazgos;

  if (resultado.puntajeGraphql < puntajeMinimo) {
    violaciones.push(
      `Puntaje GraphQL (${resultado.puntajeGraphql}/100) inferior al mínimo requerido (${puntajeMinimo}/100).`
    );
  }
  if (res.criticos > maxCriticos) {
    violaciones.push(
      `Hallazgos críticos (${res.criticos}) superan el máximo permitido (${maxCriticos}).`
    );
  }
  if (res.altos > maxAltos) {
    violaciones.push(`Hallazgos altos (${res.altos}) superan el máximo permitido (${maxAltos}).`);
  }
  if (res.medios > maxMedios) {
    violaciones.push(`Hallazgos medios (${res.medios}) superan el máximo permitido (${maxMedios}).`);
  }
  if (res.bajos > maxBajos) {
    violaciones.push(`Hallazgos bajos (${res.bajos}) superan el máximo permitido (${maxBajos}).`);
  }
  if (res.total > maxTotal) {
    violaciones.push(`Total de hallazgos (${res.total}) supera el máximo permitido (${maxTotal}).`);
  }

  const breakingCount =
    resultado.comparacion?.totalCambiosDestructivos ??
    (typeof resultado.totalCambiosDestructivos === 'number'
      ? resultado.totalCambiosDestructivos
      : resultado.conteoPorRegla?.['GQL-006'] ?? 0);

  if (breakingCount > maxBreakingChanges) {
    violaciones.push(
      `Cambios destructivos GQL-006 (${breakingCount}) superan el máximo permitido (${maxBreakingChanges}).`
    );
  }

  return {
    aprobada: violaciones.length === 0,
    puntaje: resultado.puntajeGraphql,
    puntajeMinimo,
    violaciones,
    umbrales: {
      puntajeMinimo,
      maxCriticos,
      maxAltos,
      maxMedios,
      maxBajos,
      maxTotal,
      maxBreakingChanges,
    },
    resultado,
  };
}

/**
 * Formatea un reporte de auditoría GraphQL (y opcionalmente su evaluación de
 * compuerta CI) en Markdown listo para Pull Requests.
 *
 * Admite tanto `formatearReporteGraphqlMarkdown(resultado, compuerta)` como
 * `formatearReporteGraphqlMarkdown(compuerta)`.
 *
 * @param {object} entrada
 * @param {object | null} [compuerta]
 * @returns {string}
 */
export function formatearReporteGraphqlMarkdown(entrada, compuerta = null) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError(
      'Se requiere un resultado o evaluación de compuerta GraphQL válido para formatear Markdown.'
    );
  }

  const esCompuertaDirecta =
    compuerta === null && Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.resultado);

  const resultado = esCompuertaDirecta ? entrada.resultado : entrada;
  const evaluacion = esCompuertaDirecta ? entrada : compuerta;

  if (!esObjetoPlano(resultado) || !esObjetoPlano(resultado.resumenHallazgos)) {
    throw new TypeError('El objeto recibido no corresponde a un resultado válido de auditoría GraphQL.');
  }

  if (evaluacion !== null && (!esObjetoPlano(evaluacion) || typeof evaluacion.aprobada !== 'boolean')) {
    throw new TypeError('El segundo argumento compuerta debe ser una evaluación válida de evaluarCompuertaGraphql.');
  }

  const estado = evaluacion
    ? evaluacion.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : resultado.resumenHallazgos.criticos === 0 && resultado.resumenHallazgos.altos === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const reglas = resultado.conteoPorRegla ?? {};
  const res = resultado.resumenHallazgos;

  const lineas = [`## Auditoría GraphQL SDL y Consultas — **${estado}**`, ''];

  if (esObjetoPlano(resultado.esquema)) {
    const e = resultado.esquema;
    lineas.push(
      `- **Esquema SDL:** ${e.totalTipos} tipos · ${e.totalCampos} campos · ${e.totalMutaciones} mutaciones · ${e.totalEnums} enums`
    );
  }

  const consultaInfo = resultado.auditoriaConsulta ?? (esObjetoPlano(resultado.metricas) ? resultado : null);
  if (consultaInfo && esObjetoPlano(consultaInfo.metricas)) {
    const m = consultaInfo.metricas;
    lineas.push(
      `- **Consultas analizadas:** ${m.totalOperaciones} operación(es) · Profundidad máx.: ${m.profundidadMaximaDetectada}/${m.profundidadMaximaPermitida} · Aliases: ${m.totalAliases}/${m.maxAliasesPermitidos} · Introspección: ${m.totalCamposIntrospeccion} · Ciclos: ${m.totalFragmentosRecursivos}`
    );
  }

  const comparacion = resultado.comparacion ?? (typeof resultado.compatible === 'boolean' ? resultado : null);
  if (comparacion) {
    lineas.push(
      `- **Compatibilidad de contrato:** ${comparacion.compatible ? 'Compatible' : `${comparacion.totalCambiosDestructivos} cambio(s) destructivo(s)`} · Cambios aditivos: ${comparacion.totalCambiosNoRupturistas}`
    );
  }

  lineas.push(
    `- **Puntaje GraphQL:** ${resultado.puntajeGraphql}/100 (${resultado.clasificacion})`,
    `- **Hallazgos:** ${res.total} (${res.criticos} críticos · ${res.altos} altos · ${res.medios} medios · ${res.bajos} bajos)`,
    `- **Por Regla:** GQL-001=${reglas['GQL-001'] ?? 0} · GQL-002=${reglas['GQL-002'] ?? 0} · GQL-003=${reglas['GQL-003'] ?? 0} · GQL-004=${reglas['GQL-004'] ?? 0} · GQL-005=${reglas['GQL-005'] ?? 0} · GQL-006=${reglas['GQL-006'] ?? 0} · GQL-007=${reglas['GQL-007'] ?? 0}`
  );

  if (evaluacion && Array.isArray(evaluacion.violaciones) && evaluacion.violaciones.length > 0) {
    lineas.push('', '### Violaciones de Compuerta', '');
    for (const v of evaluacion.violaciones) {
      lineas.push(`- ${v}`);
    }
  }

  if (comparacion && Array.isArray(comparacion.cambiosDestructivos) && comparacion.cambiosDestructivos.length > 0) {
    lineas.push(
      '',
      '### Cambios Destructivos (Breaking Changes)',
      '',
      '| Tipo | Ubicación | Detalle |',
      '|---|---|---|'
    );
    for (const c of comparacion.cambiosDestructivos) {
      const ubic = String(c.ubicacion ?? '—').replaceAll('|', '\\|');
      const det = String(c.detalle ?? '').replaceAll('|', '\\|');
      lineas.push(`| \`${c.tipo}\` | \`${ubic}\` | ${det} |`);
    }
  }

  if (Array.isArray(resultado.hallazgos) && resultado.hallazgos.length > 0) {
    lineas.push(
      '',
      '### Hallazgos Detectados',
      '',
      '| Regla | Severidad | Ubicación | Detalle |',
      '|---|---|---|---|'
    );
    for (const h of resultado.hallazgos.slice(0, 50)) {
      const ubic = String(h.ubicacion ?? '—').replaceAll('|', '\\|');
      const det = String(h.detalle ?? '').replaceAll('|', '\\|');
      lineas.push(`| \`${h.regla}\` | ${h.severidad.toUpperCase()} | \`${ubic}\` | ${det} |`);
    }
    if (resultado.hallazgos.length > 50) {
      lineas.push('', `_Se muestran los primeros 50 de ${resultado.hallazgos.length} hallazgos totales._`);
    }
  } else {
    lineas.push('', '_No se detectaron incumplimientos ni riesgos de seguridad GraphQL._');
  }

  return lineas.join('\n');
}

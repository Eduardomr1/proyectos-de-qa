import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';

/**
 * Auditor Estático de Migraciones SQL y Seguridad DDL (17.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para analizar scripts y directorios
 * de migraciones SQL (PostgreSQL, MySQL, SQLite o genérico) mediante un lexer
 * consciente de comillas, identificadores, cadenas dollar-quoted (`$$...$$`) y
 * comentarios (`--`, `/* ... *\/`).
 *
 * Detecta operaciones destructivas irreversibles (SQL001), columnas NOT NULL
 * sin DEFAULT (SQL002), creación de índices bloqueantes sin CONCURRENTLY
 * (SQL003), cambios de tipo bloqueantes ALTER/MODIFY COLUMN (SQL004), UPDATE o
 * DELETE sin WHERE de nivel superior (SQL005), higiene transaccional / falta
 * de rollback / secuencia de versiones (SQL006) y credenciales embebidas en
 * texto plano en DDL/DCL (SQL007), con soporte de supresiones en línea
 * (`-- qa-sql-ignore: SQL003`), compuerta CI bloqueante y reporte Markdown.
 */

export const REGLAS_SQL_MIGRACIONES = Object.freeze({
  SQL001: Object.freeze({
    id: 'SQL001',
    nombre: 'operacion-destructiva-irreversible',
    categoria: 'integridad-datos',
    severidad: 'critica',
    penalizacion: 30,
    descripcion:
      'Operación destructiva irreversible (DROP TABLE, DROP SCHEMA, DROP DATABASE, TRUNCATE TABLE o DROP COLUMN) sin directiva de supresión controlada o fuera de bloque DOWN.',
    sugerencia:
      'Aplicar el patrón expand-and-contract en despliegues separados, respaldar los datos previamente o documentar una supresión controlada (-- qa-sql-ignore: SQL001) tras revisión DBA.',
  }),
  SQL002: Object.freeze({
    id: 'SQL002',
    nombre: 'add-column-not-null-sin-default',
    categoria: 'bloqueo-ddl',
    severidad: 'alta',
    penalizacion: 20,
    descripcion:
      'ALTER TABLE ... ADD COLUMN ... NOT NULL sin cláusula DEFAULT, lo cual bloquea la tabla completa y falla si existen filas previas en producción.',
    sugerencia:
      'Especificar una cláusula DEFAULT segura o dividir el cambio en fases: añadir la columna como nullable, ejecutar backfill por lotes y finalmente imponer NOT NULL.',
  }),
  SQL003: Object.freeze({
    id: 'SQL003',
    nombre: 'create-index-sin-concurrently',
    categoria: 'bloqueo-ddl',
    severidad: 'alta',
    penalizacion: 18,
    descripcion:
      'CREATE [UNIQUE] INDEX sin cláusula CONCURRENTLY, bloqueando escrituras en producción en PostgreSQL durante la construcción del índice.',
    sugerencia:
      'Utilizar CREATE [UNIQUE] INDEX CONCURRENTLY fuera de un bloque BEGIN/COMMIT en PostgreSQL, o configurar explícitamente el motor destino (mysql/sqlite).',
  }),
  SQL004: Object.freeze({
    id: 'SQL004',
    nombre: 'alter-column-type-bloqueante',
    categoria: 'bloqueo-ddl',
    severidad: 'alta',
    penalizacion: 18,
    descripcion:
      'ALTER TABLE ... ALTER COLUMN ... TYPE o MODIFY COLUMN, que puede provocar reescritura completa de la tabla bajo bloqueo ACCESS EXCLUSIVE.',
    sugerencia:
      'Migrar el tipo de dato sin bloqueo mediante expand-and-contract: crear columna nueva, migrar valores en lotes y conmutar lecturas antes de retirar la columna original.',
  }),
  SQL005: Object.freeze({
    id: 'SQL005',
    nombre: 'update-o-delete-sin-where',
    categoria: 'integridad-datos',
    severidad: 'critica',
    penalizacion: 30,
    descripcion:
      'Sentencia UPDATE o DELETE FROM sin cláusula WHERE de nivel superior, con riesgo crítico de corrupción o borrado masivo en migración de datos.',
    sugerencia:
      'Incluir siempre una cláusula WHERE acotada y verificada en sentencias UPDATE y DELETE FROM, o procesar los registros por lotes con filtros explícitos.',
  }),
  SQL006: Object.freeze({
    id: 'SQL006',
    nombre: 'higiene-transaccional-y-rollback',
    categoria: 'transaccionalidad',
    severidad: 'media',
    penalizacion: 12,
    descripcion:
      'Migración con múltiples sentencias DDL/DML fuera de bloque transaccional (BEGIN/COMMIT), sin sección de reversión (-- DOWN / -- migrate:down / -- +goose Down) cuando requerirRollback es true, o con secuencia de versiones inconsistente.',
    sugerencia:
      'Envolver múltiples cambios DDL/DML en un bloque BEGIN; ... COMMIT;, incluir una sección de rollback -- DOWN ejecutable cuando se exija reversibilidad y mantener prefijos numéricos secuenciales.',
  }),
  SQL007: Object.freeze({
    id: 'SQL007',
    nombre: 'credenciales-en-texto-plano',
    categoria: 'seguridad-dcl',
    severidad: 'critica',
    penalizacion: 35,
    descripcion:
      'Credenciales o contraseñas embebidas en texto plano en sentencias DDL/DCL (CREATE USER ... IDENTIFIED BY, ALTER USER ... WITH PASSWORD, GRANT ... IDENTIFIED BY).',
    sugerencia:
      'Eliminar contraseñas literales de los archivos SQL y gestionar credenciales mediante un gestor de secretos, autenticación IAM o variables inyectadas en despliegue.',
  }),
});

const MOTORES_SOPORTADOS = Object.freeze(['postgres', 'mysql', 'sqlite', 'generico']);

const ORDEN_SEVERIDAD = Object.freeze({
  ninguna: 0,
  baja: 1,
  media: 2,
  alta: 3,
  critica: 4,
});

const SEVERIDADES_MAXIMAS_VALIDAS = Object.freeze(['ninguna', 'baja', 'media', 'alta', 'critica']);

const DIRECTORIOS_IGNORADOS_DEFECTO = Object.freeze([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
]);

const COMANDOS_DDL_DML = new Set([
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'REPLACE',
]);

const PATRON_MARCADOR_UP =
  /^(?:[=\-*#\s]*)(?:(?:\+goose|\+migrate)\s+up|migrate\s*:\s*up|@?up)(?:[=\-*#\s]*)$/i;

const PATRON_MARCADOR_DOWN =
  /^(?:[=\-*#\s]*)(?:(?:\+goose|\+migrate)\s+down|migrate\s*:\s*down|@?down)(?:[=\-*#\s]*)$/i;

const PATRON_SUPRESION = /\bqa-sql-ignore(-file)?\s*:\s*([^\n*]*)/gi;

const PATRONES_CREDENCIAL_DDL = Object.freeze([
  Object.freeze({
    etiqueta: 'CREATE/ALTER USER|ROLE ... PASSWORD',
    regex:
      /\b(?:CREATE|ALTER)\s+(?:USER|ROLE)\b[\s\S]*?\b(?:WITH\s+)?(?:(?:ENCRYPTED|UNENCRYPTED)\s+)?PASSWORD\s+'([^']+)'/i,
  }),
  Object.freeze({
    etiqueta: 'CREATE/ALTER USER ... IDENTIFIED BY',
    regex:
      /\b(?:CREATE|ALTER)\s+USER\b[\s\S]*?\bIDENTIFIED\s+(?:WITH\s+\S+\s+)?BY\s+'([^']+)'/i,
  }),
  Object.freeze({
    etiqueta: 'GRANT ... IDENTIFIED BY',
    regex: /\bGRANT\b[\s\S]*?\bIDENTIFIED\s+BY\s+'([^']+)'/i,
  }),
  Object.freeze({
    etiqueta: 'SET PASSWORD',
    regex: /\bSET\s+PASSWORD\b[\s\S]*?=\s*(?:PASSWORD\s*\(\s*)?'([^']+)'/i,
  }),
]);

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarRutaPosix(ruta) {
  return String(ruta).replaceAll('\\', '/');
}

function clasificarPuntajeSql(puntaje) {
  if (puntaje >= 90) return 'excelente';
  if (puntaje >= 75) return 'bueno';
  if (puntaje >= 60) return 'aceptable';
  if (puntaje >= 40) return 'riesgoso';
  return 'critico';
}

function validarMotor(motor) {
  if (typeof motor !== 'string') {
    throw new TypeError(
      `opciones.motor debe ser una cadena válida (${MOTORES_SOPORTADOS.join(' | ')}).`
    );
  }
  const normalizado = motor.trim().toLowerCase();
  if (!MOTORES_SOPORTADOS.includes(normalizado)) {
    throw new RangeError(
      `Motor SQL no soportado "${motor}". Valores válidos: ${MOTORES_SOPORTADOS.join(', ')}.`
    );
  }
  return normalizado;
}

function normalizarReglasDesactivadas(lista) {
  if (lista === undefined || lista === null) return new Set();
  if (!Array.isArray(lista)) {
    throw new TypeError('opciones.reglasDesactivadas debe ser un arreglo de IDs de regla.');
  }
  const resultado = new Set();
  for (const item of lista) {
    if (typeof item !== 'string') {
      throw new TypeError('Cada elemento de opciones.reglasDesactivadas debe ser una cadena.');
    }
    const limpio = item.trim().toUpperCase();
    if (limpio) resultado.add(limpio);
  }
  return resultado;
}

function extraerSupresionesComentario(contenidoComentario) {
  const locales = new Set();
  const archivo = new Set();
  PATRON_SUPRESION.lastIndex = 0;

  let coincidencia;
  while ((coincidencia = PATRON_SUPRESION.exec(contenidoComentario)) !== null) {
    const esArchivo = Boolean(coincidencia[1]);
    const listaCruda = coincidencia[2] ?? '';
    // Detener si aparece una nota explicativa separada por "--" o "("
    const segmentoReglas = listaCruda.split(/\s*(?:--|\(|\[|\|)/)[0] ?? '';

    const destino = esArchivo ? archivo : locales;
    if (/(?:^|[\s,])(\*|all|todas)(?=$|[\s,;])/i.test(segmentoReglas)) {
      destino.add('*');
      if (esArchivo) {
        archivo.add('*');
      }
      continue;
    }

    const ids = segmentoReglas.match(/\bSQL\d{3}\b/gi) ?? [];
    for (const id of ids) {
      const idMayus = id.toUpperCase();
      destino.add(idMayus);
      // SQL006 es regla a nivel de migración/archivo: permitir supresión con qa-sql-ignore: SQL006
      if (idMayus === 'SQL006') {
        archivo.add('SQL006');
      }
    }
  }

  return { locales, archivo };
}

function detectarMarcadorBloque(contenidoComentario) {
  const limpio = contenidoComentario.trim();
  if (!limpio) return null;
  if (PATRON_MARCADOR_DOWN.test(limpio)) return 'down';
  if (PATRON_MARCADOR_UP.test(limpio)) return 'up';
  return null;
}

function detectarEtiquetaDollarQuote(texto, inicio) {
  if (texto[inicio] !== '$') return null;
  let j = inicio + 1;
  if (j < texto.length && texto[j] === '$') {
    return '$$';
  }
  if (j >= texto.length || !/[A-Za-z_]/.test(texto[j])) {
    return null;
  }
  j += 1;
  while (j < texto.length && /[A-Za-z0-9_]/.test(texto[j])) {
    j += 1;
  }
  if (j < texto.length && texto[j] === '$') {
    return texto.slice(inicio, j + 1);
  }
  return null;
}

function esCaracterIdentificador(ch) {
  return Boolean(ch) && /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Analizador léxico y divisor de sentencias SQL consciente de comillas simples,
 * identificadores entre comillas dobles/backticks, cadenas dollar-quoted de
 * PostgreSQL (`$$...$$` / `$tag$...$tag$`), comentarios de línea (`--`) y
 * comentarios de bloque anidados (`/* ... *\/`).
 *
 * @param {string} contenidoSql
 */
function analizarSentenciasSqlInterno(contenidoSql) {
  if (typeof contenidoSql !== 'string') {
    throw new TypeError('contenidoSql debe ser una cadena de texto.');
  }

  const texto = contenidoSql.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const len = texto.length;

  let i = 0;
  let lineaActual = 1;
  let bloqueActual = 'up';
  let tieneBloqueDown = false;
  let lineaMarcadorDown = null;

  const supresionesArchivo = new Set();
  const sentencias = [];

  let bufferCrudo = '';
  let bufferSinComentarios = '';
  let bufferSinCadenas = '';
  let lineaInicio = null;
  let bloqueInicio = 'up';
  let supresionesPendientes = new Set();
  let supresionesSentencia = new Set();

  const copiarSet = (origen, destino) => {
    for (const item of origen) destino.add(item);
  };

  const iniciarSentenciaSiHaceFalta = () => {
    if (lineaInicio === null) {
      lineaInicio = lineaActual;
      bloqueInicio = bloqueActual;
      supresionesSentencia = new Set(supresionesPendientes);
      supresionesPendientes = new Set();
    }
  };

  const emitirSentencia = () => {
    if (lineaInicio === null) return null;
    const sqlTrim = bufferCrudo.trim();
    const sqlSinComentariosTrim = bufferSinComentarios.trim();
    const sqlSinCadenasTrim = bufferSinCadenas.trim();

    let emitida = null;
    if (sqlTrim.length > 0 && sqlSinComentariosTrim.length > 0) {
      emitida = {
        indice: sentencias.length + 1,
        linea: lineaInicio,
        sql: sqlTrim,
        bloque: bloqueInicio,
        sqlSinComentarios: sqlSinComentariosTrim,
        sqlSinCadenas: sqlSinCadenasTrim,
        supresiones: new Set(supresionesSentencia),
      };
      sentencias.push(emitida);
    }

    bufferCrudo = '';
    bufferSinComentarios = '';
    bufferSinCadenas = '';
    lineaInicio = null;
    bloqueInicio = bloqueActual;
    supresionesSentencia = new Set();
    return emitida;
  };

  const consumirComentarioLinea = () => {
    const inicioContenido = i + 2;
    let j = inicioContenido;
    while (j < len && texto[j] !== '\n') {
      j += 1;
    }
    const contenido = texto.slice(inicioContenido, j);
    const crudo = texto.slice(i, j);
    i = j;
    return { contenido, crudo };
  };

  const consumirComentarioBloque = () => {
    const inicioCrudo = i;
    let j = i + 2;
    let profundidad = 1;
    let saltos = 0;

    while (j < len && profundidad > 0) {
      if (texto[j] === '/' && texto[j + 1] === '*') {
        profundidad += 1;
        j += 2;
        continue;
      }
      if (texto[j] === '*' && texto[j + 1] === '/') {
        profundidad -= 1;
        j += 2;
        continue;
      }
      if (texto[j] === '\n') {
        saltos += 1;
      }
      j += 1;
    }

    const crudo = texto.slice(inicioCrudo, j);
    const contenido = crudo.slice(2, profundidad === 0 ? crudo.length - 2 : crudo.length);
    lineaActual += saltos;
    i = j;
    return { contenido, crudo, saltos };
  };

  const consumirComentariosMismaLineaTrasPuntoYComa = (sentenciaEmitida) => {
    while (i < len) {
      let k = i;
      while (k < len && (texto[k] === ' ' || texto[k] === '\t')) {
        k += 1;
      }
      if (k < len && texto[k] === '-' && texto[k + 1] === '-') {
        i = k;
        const { contenido } = consumirComentarioLinea();
        const { locales, archivo } = extraerSupresionesComentario(contenido);
        copiarSet(archivo, supresionesArchivo);
        if (sentenciaEmitida) {
          copiarSet(locales, sentenciaEmitida.supresiones);
        }
        const marcador = detectarMarcadorBloque(contenido);
        if (marcador) {
          bloqueActual = marcador;
          if (marcador === 'down') {
            tieneBloqueDown = true;
            if (lineaMarcadorDown === null) lineaMarcadorDown = lineaActual;
          }
        }
        break;
      }
      if (k < len && texto[k] === '/' && texto[k + 1] === '*') {
        i = k;
        const { contenido, saltos } = consumirComentarioBloque();
        const { locales, archivo } = extraerSupresionesComentario(contenido);
        copiarSet(archivo, supresionesArchivo);
        if (sentenciaEmitida) {
          copiarSet(locales, sentenciaEmitida.supresiones);
        }
        const marcador = detectarMarcadorBloque(contenido);
        if (marcador) {
          bloqueActual = marcador;
          if (marcador === 'down') {
            tieneBloqueDown = true;
            if (lineaMarcadorDown === null) lineaMarcadorDown = lineaActual;
          }
        }
        if (saltos > 0) break;
        continue;
      }
      break;
    }
  };

  while (i < len) {
    const ch = texto[i];
    const sig = texto[i + 1];

    // Comentario de línea --
    if (ch === '-' && sig === '-') {
      const { contenido, crudo } = consumirComentarioLinea();
      const marcador = detectarMarcadorBloque(contenido);
      const { locales, archivo } = extraerSupresionesComentario(contenido);
      copiarSet(archivo, supresionesArchivo);

      if (marcador) {
        emitirSentencia();
        bloqueActual = marcador;
        supresionesPendientes = new Set();
        if (marcador === 'down') {
          tieneBloqueDown = true;
          if (lineaMarcadorDown === null) lineaMarcadorDown = lineaActual;
        }
      } else if (lineaInicio !== null) {
        bufferCrudo += crudo;
        bufferSinComentarios += ' ';
        bufferSinCadenas += ' ';
        copiarSet(locales, supresionesSentencia);
      } else {
        copiarSet(locales, supresionesPendientes);
      }
      continue;
    }

    // Comentario de bloque /* ... */ (soporta anidamiento estilo PostgreSQL)
    if (ch === '/' && sig === '*') {
      const { contenido, crudo } = consumirComentarioBloque();
      const marcador = detectarMarcadorBloque(contenido);
      const { locales, archivo } = extraerSupresionesComentario(contenido);
      copiarSet(archivo, supresionesArchivo);

      if (marcador) {
        emitirSentencia();
        bloqueActual = marcador;
        supresionesPendientes = new Set();
        if (marcador === 'down') {
          tieneBloqueDown = true;
          if (lineaMarcadorDown === null) lineaMarcadorDown = lineaActual;
        }
      } else if (lineaInicio !== null) {
        bufferCrudo += crudo;
        bufferSinComentarios += ' ';
        bufferSinCadenas += ' ';
        copiarSet(locales, supresionesSentencia);
      } else {
        copiarSet(locales, supresionesPendientes);
      }
      continue;
    }

    // Cadena dollar-quoted de PostgreSQL: $$...$$ o $tag$...$tag$
    if (ch === '$') {
      const etiqueta = detectarEtiquetaDollarQuote(texto, i);
      if (etiqueta) {
        iniciarSentenciaSiHaceFalta();
        const inicioCrudo = i;
        i += etiqueta.length;
        const cierre = texto.indexOf(etiqueta, i);
        const fin = cierre === -1 ? len : cierre + etiqueta.length;
        const segmento = texto.slice(inicioCrudo, fin);
        for (let p = inicioCrudo; p < fin; p += 1) {
          if (texto[p] === '\n') lineaActual += 1;
        }
        i = fin;
        bufferCrudo += segmento;
        bufferSinComentarios += segmento;
        bufferSinCadenas += '$$ $$';
        continue;
      }
    }

    // Cadena literal entre comillas simples '...' (con soporte '' y E'...' con \')
    if (ch === "'") {
      const charAnterior = i > 0 ? texto[i - 1] : '';
      const charPrevAnterior = i > 1 ? texto[i - 2] : '';
      const esEscapeString =
        (charAnterior === 'E' || charAnterior === 'e') && !esCaracterIdentificador(charPrevAnterior);

      iniciarSentenciaSiHaceFalta();
      const inicioCrudo = i;
      i += 1;
      while (i < len) {
        const c = texto[i];
        if (c === '\n') {
          lineaActual += 1;
          i += 1;
          continue;
        }
        if (c === "'" && texto[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (esEscapeString && c === '\\' && i + 1 < len) {
          if (texto[i + 1] === '\n') lineaActual += 1;
          i += 2;
          continue;
        }
        if (c === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      const segmento = texto.slice(inicioCrudo, i);
      bufferCrudo += segmento;
      bufferSinComentarios += segmento;
      bufferSinCadenas += "''";
      continue;
    }

    // Identificador entre comillas dobles "..." o backticks `...`
    if (ch === '"' || ch === '`') {
      const delim = ch;
      iniciarSentenciaSiHaceFalta();
      const inicioCrudo = i;
      i += 1;
      while (i < len) {
        const c = texto[i];
        if (c === '\n') {
          lineaActual += 1;
          i += 1;
          continue;
        }
        if (c === delim && texto[i + 1] === delim) {
          i += 2;
          continue;
        }
        if (c === delim) {
          i += 1;
          break;
        }
        i += 1;
      }
      const segmento = texto.slice(inicioCrudo, i);
      bufferCrudo += segmento;
      bufferSinComentarios += segmento;
      bufferSinCadenas += segmento;
      continue;
    }

    // Separador de sentencias ;
    if (ch === ';') {
      i += 1;
      const emitida = emitirSentencia();
      consumirComentariosMismaLineaTrasPuntoYComa(emitida);
      continue;
    }

    // Espacios en blanco
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\v') {
      if (ch === '\n') lineaActual += 1;
      if (lineaInicio !== null) {
        bufferCrudo += ch;
        bufferSinComentarios += ch;
        bufferSinCadenas += ch;
      }
      i += 1;
      continue;
    }

    // Cualquier otro carácter SQL
    iniciarSentenciaSiHaceFalta();
    bufferCrudo += ch;
    bufferSinComentarios += ch;
    bufferSinCadenas += ch;
    i += 1;
  }

  // Emitir sentencia final si no terminó en ';'
  emitirSentencia();

  return {
    sentencias,
    tieneBloqueDown,
    lineaMarcadorDown,
    supresionesArchivo,
  };
}

/**
 * Divide un script SQL en sentencias individuales respetando comillas,
 * identificadores escapados, cadenas dollar-quoted (`$$...$$`) y comentarios,
 * detectando secciones `-- UP` / `-- DOWN` (`-- migrate:down`, `-- +goose Down`).
 *
 * @param {string} contenidoSql
 * @returns {Array<{ indice: number, linea: number, sql: string, bloque: 'up' | 'down' }>}
 */
export function dividirSentenciasSql(contenidoSql) {
  const { sentencias } = analizarSentenciasSqlInterno(contenidoSql);
  return sentencias.map(({ indice, linea, sql, bloque }) => ({
    indice,
    linea,
    sql,
    bloque,
  }));
}

/**
 * Desenvuelve encabezados `WITH [RECURSIVE] cte AS (...), ...` para obtener la
 * sentencia principal de nivel superior (p. ej. `UPDATE`, `DELETE`, `INSERT`).
 */
function desenvolverCteInicial(sqlSinCadenas) {
  let texto = sqlSinCadenas.trim();
  if (!/^WITH\b/i.test(texto)) {
    return texto;
  }

  // Avanzar más allá de WITH [RECURSIVE]
  let idx = texto.replace(/^WITH(?:\s+RECURSIVE)?\s+/i, '').length;
  idx = texto.length - idx;
  const len = texto.length;

  while (idx < len) {
    // Buscar el cuerpo entre paréntesis de cada CTE
    let encontroParen = false;
    while (idx < len) {
      if (texto[idx] === '(') {
        let depth = 1;
        idx += 1;
        while (idx < len && depth > 0) {
          if (texto[idx] === '(') depth += 1;
          else if (texto[idx] === ')') depth -= 1;
          idx += 1;
        }
        // Si tras la lista de columnas opcional viene AS (...), consumir también ese cuerpo
        const restante = texto.slice(idx);
        const matchAs = /^\s*AS\s*(?:(?:NOT\s+)?MATERIALIZED\s*)?\(/i.exec(restante);
        if (matchAs) {
          idx += matchAs[0].length;
          let depthAs = 1;
          while (idx < len && depthAs > 0) {
            if (texto[idx] === '(') depthAs += 1;
            else if (texto[idx] === ')') depthAs -= 1;
            idx += 1;
          }
        }
        encontroParen = true;
        break;
      }
      idx += 1;
    }

    if (!encontroParen) return texto;

    // Omitir espacios después del cierre del CTE
    while (idx < len && /\s/.test(texto[idx])) idx += 1;

    // Si hay otra CTE separada por coma, continuar
    if (texto[idx] === ',') {
      idx += 1;
      continue;
    }

    return texto.slice(idx).trim();
  }

  return texto;
}

function obtenerPalabraClaveInicial(sqlSinCadenas) {
  const sinCte = desenvolverCteInicial(sqlSinCadenas);
  const match = /^([A-Za-z]+)/.exec(sinCte);
  return match ? match[1].toUpperCase() : '';
}

function dividirPorComasNivelSuperior(texto) {
  const partes = [];
  let inicio = 0;
  let profundidad = 0;
  let enComillaDoble = false;
  let enBacktick = false;

  for (let i = 0; i < texto.length; i += 1) {
    const ch = texto[i];
    if (enComillaDoble) {
      if (ch === '"' && texto[i + 1] === '"') {
        i += 1;
      } else if (ch === '"') {
        enComillaDoble = false;
      }
      continue;
    }
    if (enBacktick) {
      if (ch === '`' && texto[i + 1] === '`') {
        i += 1;
      } else if (ch === '`') {
        enBacktick = false;
      }
      continue;
    }
    if (ch === '"') {
      enComillaDoble = true;
    } else if (ch === '`') {
      enBacktick = true;
    } else if (ch === '(') {
      profundidad += 1;
    } else if (ch === ')') {
      profundidad = Math.max(0, profundidad - 1);
    } else if (ch === ',' && profundidad === 0) {
      const trozo = texto.slice(inicio, i).trim();
      if (trozo) partes.push(trozo);
      inicio = i + 1;
    }
  }

  const ultimo = texto.slice(inicio).trim();
  if (ultimo) partes.push(ultimo);
  return partes;
}

function tienePalabraClaveNivelSuperior(sqlSinCadenas, palabraClave) {
  const objetivo = palabraClave.toUpperCase();
  let profundidad = 0;
  let enComillaDoble = false;
  let enBacktick = false;
  let i = 0;
  const len = sqlSinCadenas.length;

  while (i < len) {
    const ch = sqlSinCadenas[i];
    if (enComillaDoble) {
      if (ch === '"' && sqlSinCadenas[i + 1] === '"') i += 2;
      else {
        if (ch === '"') enComillaDoble = false;
        i += 1;
      }
      continue;
    }
    if (enBacktick) {
      if (ch === '`' && sqlSinCadenas[i + 1] === '`') i += 2;
      else {
        if (ch === '`') enBacktick = false;
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      enComillaDoble = true;
      i += 1;
      continue;
    }
    if (ch === '`') {
      enBacktick = true;
      i += 1;
      continue;
    }
    if (ch === '(') {
      profundidad += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      profundidad = Math.max(0, profundidad - 1);
      i += 1;
      continue;
    }

    if (profundidad === 0 && /[A-Za-z_]/.test(ch)) {
      const inicio = i;
      while (i < len && /[A-Za-z0-9_$]/.test(sqlSinCadenas[i])) {
        i += 1;
      }
      const token = sqlSinCadenas.slice(inicio, i).toUpperCase();
      if (token === objetivo) {
        return true;
      }
      continue;
    }
    i += 1;
  }

  return false;
}

function extraerAccionesAlterTable(sqlSinCadenas) {
  const match =
    /^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:(?:"[^"]+"|`[^`]+`|[\w$]+)\.)?(?:"[^"]+"|`[^`]+`|[\w$]+))\s+([\s\S]+)$/i.exec(
      sqlSinCadenas
    );
  if (!match) return null;
  return {
    tabla: match[1],
    acciones: dividirPorComasNivelSuperior(match[2]),
  };
}

function colapsarContenidoParentesis(texto) {
  let resultado = '';
  let profundidad = 0;
  for (let i = 0; i < texto.length; i += 1) {
    const ch = texto[i];
    if (ch === '(') {
      if (profundidad === 0) resultado += '(';
      profundidad += 1;
    } else if (ch === ')') {
      profundidad = Math.max(0, profundidad - 1);
      if (profundidad === 0) resultado += ')';
    } else if (profundidad === 0) {
      resultado += ch;
    }
  }
  return resultado;
}

function redactarFragmentoSql(sql, ocultarCredenciales = false) {
  let texto = sql.replace(/\s+/g, ' ').trim();
  if (ocultarCredenciales) {
    texto = texto.replace(
      /\b(PASSWORD\s+|IDENTIFIED\s+(?:WITH\s+\S+\s+)?BY\s+|=\s*(?:PASSWORD\s*\(\s*)?)'[^']*'/gi,
      "$1'***'"
    );
  }
  if (texto.length > 140) {
    return `${texto.slice(0, 137)}...`;
  }
  return texto;
}

function esInicioTransaccion(sqlSinCadenas) {
  return /^\s*(?:BEGIN(?:\s+(?:TRANSACTION|WORK|DEFERRED|IMMEDIATE|EXCLUSIVE))?|START\s+TRANSACTION)\b/i.test(
    sqlSinCadenas
  );
}

function esFinTransaccion(sqlSinCadenas) {
  return /^\s*(?:COMMIT(?:\s+(?:TRANSACTION|WORK))?|END(?:\s+(?:TRANSACTION|WORK))?)\b/i.test(
    sqlSinCadenas
  );
}

function esRollbackTransaccion(sqlSinCadenas) {
  return /^\s*ROLLBACK(?:\s+(?:TRANSACTION|WORK))?\s*$/i.test(sqlSinCadenas);
}

function esSentenciaConcurrently(sqlSinCadenas) {
  return /^\s*(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX|REINDEX\s+\w+)\s+CONCURRENTLY\b/i.test(
    sqlSinCadenas
  );
}

function ordenarHallazgos(hallazgos) {
  hallazgos.sort((a, b) => {
    const diffSev = (ORDEN_SEVERIDAD[b.severidad] ?? 0) - (ORDEN_SEVERIDAD[a.severidad] ?? 0);
    if (diffSev !== 0) return diffSev;
    const diffArchivo = String(a.archivo ?? '').localeCompare(String(b.archivo ?? ''));
    if (diffArchivo !== 0) return diffArchivo;
    const diffLinea = (a.linea ?? 0) - (b.linea ?? 0);
    if (diffLinea !== 0) return diffLinea;
    return a.regla.localeCompare(b.regla);
  });
}

function resumirHallazgos(hallazgos) {
  const conteoPorRegla = {
    SQL001: 0,
    SQL002: 0,
    SQL003: 0,
    SQL004: 0,
    SQL005: 0,
    SQL006: 0,
    SQL007: 0,
  };
  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;

  for (const h of hallazgos) {
    if (Object.hasOwn(conteoPorRegla, h.regla)) {
      conteoPorRegla[h.regla] += 1;
    }
    penalizacionTotal += h.penalizacion;
    if (h.severidad === 'critica') criticas += 1;
    else if (h.severidad === 'alta') altas += 1;
    else if (h.severidad === 'media') medias += 1;
    else bajas += 1;
  }

  const puntajeSql = Math.max(0, Math.min(100, Math.round(100 - penalizacionTotal)));
  return {
    puntajeSql,
    clasificacion: clasificarPuntajeSql(puntajeSql),
    resumenHallazgos: {
      total: hallazgos.length,
      criticas,
      altas,
      medias,
      bajas,
    },
    conteoPorRegla,
  };
}

/**
 * Audita una migración SQL individual (desde texto `sql` en memoria o desde un
 * archivo en disco `archivo`) aplicando las reglas `SQL001`–`SQL007`.
 *
 * @param {{ sql?: string, archivo?: string, opciones?: object }} entrada
 */
export function auditarSqlMigracion(entrada) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError(
      'auditarSqlMigracion requiere un objeto { sql, archivo, opciones }.'
    );
  }

  const { sql: sqlEntrada, archivo: archivoEntrada, opciones = {} } = entrada;
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  let contenidoSql;
  let nombreArchivo;

  if (sqlEntrada !== undefined && sqlEntrada !== null) {
    if (typeof sqlEntrada !== 'string') {
      throw new TypeError('entrada.sql debe ser una cadena de texto.');
    }
    contenidoSql = sqlEntrada;
    if (archivoEntrada !== undefined && archivoEntrada !== null) {
      if (typeof archivoEntrada !== 'string' || archivoEntrada.trim() === '') {
        throw new TypeError('entrada.archivo debe ser una cadena no vacía.');
      }
      nombreArchivo = normalizarRutaPosix(archivoEntrada);
    } else {
      nombreArchivo = '<memoria>';
    }
  } else if (archivoEntrada !== undefined && archivoEntrada !== null) {
    if (typeof archivoEntrada !== 'string' || archivoEntrada.trim() === '') {
      throw new TypeError('entrada.archivo debe ser una ruta de archivo no vacía.');
    }
    const rutaAbs = resolve(archivoEntrada);
    if (!existsSync(rutaAbs)) {
      throw new Error(`No se encontró el archivo SQL especificado: "${archivoEntrada}".`);
    }
    const info = statSync(rutaAbs);
    if (!info.isFile()) {
      throw new Error(`La ruta especificada no corresponde a un archivo: "${archivoEntrada}".`);
    }
    contenidoSql = readFileSync(rutaAbs, 'utf8');
    nombreArchivo = normalizarRutaPosix(archivoEntrada);
  } else {
    throw new TypeError('Se requiere proporcionar al menos entrada.sql o entrada.archivo.');
  }

  const motor = validarMotor(opciones.motor ?? 'postgres');
  const requerirRollback = Boolean(opciones.requerirRollback ?? false);
  const reglasDesactivadas = normalizarReglasDesactivadas(opciones.reglasDesactivadas);

  const { sentencias, tieneBloqueDown, lineaMarcadorDown, supresionesArchivo } =
    analizarSentenciasSqlInterno(contenidoSql);

  const hallazgos = [];
  let supresionesAplicadas = 0;

  const estaSuprimida = (reglaId, supresionesLocales = null) => {
    if (supresionesArchivo.has('*') || supresionesArchivo.has(reglaId)) return true;
    if (supresionesLocales && (supresionesLocales.has('*') || supresionesLocales.has(reglaId))) {
      return true;
    }
    return false;
  };

  const registrar = ({
    regla,
    linea,
    indiceSentencia = null,
    bloque = 'up',
    detalle,
    fragmento = '',
    supresionesLocales = null,
    subtipo = null,
  }) => {
    if (reglasDesactivadas.has(regla)) return;
    if (estaSuprimida(regla, supresionesLocales)) {
      supresionesAplicadas += 1;
      return;
    }
    const meta = REGLAS_SQL_MIGRACIONES[regla];
    hallazgos.push({
      regla: meta.id,
      nombre: meta.nombre,
      categoria: meta.categoria,
      severidad: meta.severidad,
      penalizacion: meta.penalizacion,
      archivo: nombreArchivo,
      linea,
      indiceSentencia,
      bloque,
      ...(subtipo ? { subtipo } : {}),
      detalle,
      sugerencia: meta.sugerencia,
      fragmento,
    });
  };

  const sentenciasUp = sentencias.filter((s) => s.bloque !== 'down');
  const sentenciasDown = sentencias.filter((s) => s.bloque === 'down');

  for (const sentencia of sentencias) {
    const { indice, linea, sql, bloque, sqlSinComentarios, sqlSinCadenas, supresiones } = sentencia;
    const alterInfo = extraerAccionesAlterTable(sqlSinCadenas);

    // SQL001 — Operación destructiva irreversible (fuera de bloque DOWN)
    if (bloque !== 'down') {
      if (/^\s*DROP\s+(?:TEMPORARY\s+)?TABLE\b/i.test(sqlSinCadenas)) {
        registrar({
          regla: 'SQL001',
          linea,
          indiceSentencia: indice,
          bloque,
          subtipo: 'drop-table',
          detalle: 'Sentencia destructiva DROP TABLE detectada fuera de bloque DOWN.',
          fragmento: redactarFragmentoSql(sql),
          supresionesLocales: supresiones,
        });
      } else if (/^\s*DROP\s+SCHEMA\b/i.test(sqlSinCadenas)) {
        registrar({
          regla: 'SQL001',
          linea,
          indiceSentencia: indice,
          bloque,
          subtipo: 'drop-schema',
          detalle: 'Sentencia destructiva DROP SCHEMA detectada fuera de bloque DOWN.',
          fragmento: redactarFragmentoSql(sql),
          supresionesLocales: supresiones,
        });
      } else if (/^\s*DROP\s+DATABASE\b/i.test(sqlSinCadenas)) {
        registrar({
          regla: 'SQL001',
          linea,
          indiceSentencia: indice,
          bloque,
          subtipo: 'drop-database',
          detalle: 'Sentencia destructiva DROP DATABASE detectada fuera de bloque DOWN.',
          fragmento: redactarFragmentoSql(sql),
          supresionesLocales: supresiones,
        });
      } else if (
        /^\s*TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?(?:(?:"[^"]+"|`[^`]+`|[\w$]+)\.)?(?:"[^"]+"|`[^`]+`|[\w$]+)/i.test(
          sqlSinCadenas
        )
      ) {
        registrar({
          regla: 'SQL001',
          linea,
          indiceSentencia: indice,
          bloque,
          subtipo: 'truncate-table',
          detalle: 'Sentencia destructiva TRUNCATE TABLE detectada fuera de bloque DOWN.',
          fragmento: redactarFragmentoSql(sql),
          supresionesLocales: supresiones,
        });
      }

      if (alterInfo) {
        for (const accion of alterInfo.acciones) {
          if (/^DROP\s+COLUMN\b/i.test(accion)) {
            registrar({
              regla: 'SQL001',
              linea,
              indiceSentencia: indice,
              bloque,
              subtipo: 'drop-column',
              detalle: `Operación destructiva DROP COLUMN en tabla ${alterInfo.tabla} fuera de bloque DOWN.`,
              fragmento: redactarFragmentoSql(sql),
              supresionesLocales: supresiones,
            });
          }
        }
      }
    }

    // SQL002 & SQL004 — Acciones bloqueantes en ALTER TABLE
    if (alterInfo) {
      for (const accion of alterInfo.acciones) {
        // SQL002: ADD [COLUMN] ... NOT NULL sin DEFAULT
        const esAddColumna =
          /^ADD\s+COLUMN\b/i.test(accion) ||
          (/^ADD\s+/i.test(accion) &&
            !/^ADD\s+(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|INDEX|KEY|FULLTEXT|SPATIAL|PARTITION|PERIOD|EXCLUDE)\b/i.test(
              accion
            ));

        const accionNivelSuperior = colapsarContenidoParentesis(accion);
        if (
          esAddColumna &&
          /\bNOT\s+NULL\b/i.test(accionNivelSuperior) &&
          !/\bDEFAULT\b/i.test(accionNivelSuperior) &&
          !/\bGENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\b/i.test(accionNivelSuperior)
        ) {
          registrar({
            regla: 'SQL002',
            linea,
            indiceSentencia: indice,
            bloque,
            subtipo: 'add-column-not-null',
            detalle: `ALTER TABLE ${alterInfo.tabla} añade una columna NOT NULL sin cláusula DEFAULT.`,
            fragmento: redactarFragmentoSql(sql),
            supresionesLocales: supresiones,
          });
        }

        // SQL004: ALTER [COLUMN] col [SET DATA] TYPE ... o MODIFY [COLUMN] ...
        if (
          /^ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|`[^`]+`|\S+)\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(accion) ||
          /^MODIFY\s+(?:COLUMN\s+)?(?:"[^"]+"|`[^`]+`|\S+)\b/i.test(accion)
        ) {
          registrar({
            regla: 'SQL004',
            linea,
            indiceSentencia: indice,
            bloque,
            subtipo: /^MODIFY\b/i.test(accion) ? 'modify-column' : 'alter-column-type',
            detalle: `Cambio potencialmente bloqueante de tipo/definición de columna en tabla ${alterInfo.tabla} (riesgo de bloqueo ACCESS EXCLUSIVE).`,
            fragmento: redactarFragmentoSql(sql),
            supresionesLocales: supresiones,
          });
        }
      }
    }

    // SQL003 — CREATE [UNIQUE] INDEX sin CONCURRENTLY (postgres / generico)
    if (
      (motor === 'postgres' || motor === 'generico') &&
      /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sqlSinCadenas) &&
      !/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(sqlSinCadenas)
    ) {
      registrar({
        regla: 'SQL003',
        linea,
        indiceSentencia: indice,
        bloque,
        subtipo: 'index-sin-concurrently',
        detalle: `CREATE INDEX sin CONCURRENTLY en motor "${motor}" bloquea escrituras en producción.`,
        fragmento: redactarFragmentoSql(sql),
        supresionesLocales: supresiones,
      });
    }

    // SQL005 — UPDATE o DELETE FROM sin cláusula WHERE de nivel superior
    const sinCte = desenvolverCteInicial(sqlSinCadenas);
    const esUpdate = /^UPDATE\b/i.test(sinCte);
    const esDelete = /^DELETE\b/i.test(sinCte);
    if ((esUpdate || esDelete) && !tienePalabraClaveNivelSuperior(sinCte, 'WHERE')) {
      registrar({
        regla: 'SQL005',
        linea,
        indiceSentencia: indice,
        bloque,
        subtipo: esUpdate ? 'update-sin-where' : 'delete-sin-where',
        detalle: `Sentencia ${esUpdate ? 'UPDATE' : 'DELETE FROM'} sin cláusula WHERE de nivel superior.`,
        fragmento: redactarFragmentoSql(sql),
        supresionesLocales: supresiones,
      });
    }

    // SQL007 — Credenciales o contraseñas embebidas en texto plano en DDL/DCL
    const esSentenciaDclCredenciales =
      /^\s*(?:(?:CREATE|ALTER)\s+(?:USER|ROLE)|GRANT|SET\s+PASSWORD)\b/i.test(sqlSinCadenas);
    if (esSentenciaDclCredenciales) {
      for (const patron of PATRONES_CREDENCIAL_DDL) {
        if (patron.regex.test(sqlSinComentarios)) {
          registrar({
            regla: 'SQL007',
            linea,
            indiceSentencia: indice,
            bloque,
            subtipo: 'credencial-ddl',
            detalle: `Contraseña literal embebida en texto plano detectada en sentencia ${patron.etiqueta}.`,
            fragmento: redactarFragmentoSql(sql, true),
            supresionesLocales: supresiones,
          });
          break;
        }
      }
    }
  }

  // SQL006 (parte A) — Múltiples sentencias DDL/DML fuera de bloque transaccional BEGIN/COMMIT
  let enTransaccion = false;
  let tieneTransaccion = false;
  let pendientesEnTx = [];
  const ddlDmlFueraTransaccion = [];

  for (const sentencia of sentenciasUp) {
    const { sqlSinCadenas } = sentencia;
    if (esInicioTransaccion(sqlSinCadenas)) {
      if (enTransaccion && pendientesEnTx.length > 0) {
        ddlDmlFueraTransaccion.push(...pendientesEnTx);
        pendientesEnTx = [];
      }
      enTransaccion = true;
      continue;
    }
    if (esFinTransaccion(sqlSinCadenas)) {
      if (enTransaccion) {
        tieneTransaccion = true;
      }
      enTransaccion = false;
      pendientesEnTx = [];
      continue;
    }
    if (esRollbackTransaccion(sqlSinCadenas)) {
      enTransaccion = false;
      pendientesEnTx = [];
      continue;
    }

    const comando = obtenerPalabraClaveInicial(sqlSinCadenas);
    if (COMANDOS_DDL_DML.has(comando) && !esSentenciaConcurrently(sqlSinCadenas)) {
      if (enTransaccion) {
        pendientesEnTx.push(sentencia);
      } else {
        ddlDmlFueraTransaccion.push(sentencia);
      }
    }
  }

  // Si hubo un BEGIN sin COMMIT, sus sentencias no quedaron envueltas en una transacción completa
  if (enTransaccion && pendientesEnTx.length > 0) {
    ddlDmlFueraTransaccion.push(...pendientesEnTx);
  }

  if (ddlDmlFueraTransaccion.length >= 2) {
    const primera = ddlDmlFueraTransaccion[0];
    registrar({
      regla: 'SQL006',
      linea: primera.linea,
      indiceSentencia: primera.indice,
      bloque: primera.bloque,
      subtipo: 'sin-transaccion',
      detalle: `Se detectaron ${ddlDmlFueraTransaccion.length} sentencias DDL/DML fuera de un bloque transaccional BEGIN/COMMIT.`,
      fragmento: redactarFragmentoSql(primera.sql),
      supresionesLocales: primera.supresiones,
    });
  }

  // SQL006 (parte B) — Sección de reversión obligatoria cuando requerirRollback es true
  if (requerirRollback && sentenciasUp.length > 0 && (!tieneBloqueDown || sentenciasDown.length === 0)) {
    registrar({
      regla: 'SQL006',
      linea: lineaMarcadorDown ?? 1,
      indiceSentencia: null,
      bloque: 'down',
      subtipo: tieneBloqueDown ? 'rollback-vacio' : 'sin-rollback',
      detalle: tieneBloqueDown
        ? 'Se declaró marcador de sección DOWN pero no contiene sentencias SQL de reversión.'
        : 'La migración carece de sección de reversión (-- DOWN / -- migrate:down / -- +goose Down) con requerirRollback activo.',
      fragmento: '',
    });
  }

  ordenarHallazgos(hallazgos);
  const { puntajeSql, clasificacion, resumenHallazgos, conteoPorRegla } = resumirHallazgos(hallazgos);

  return {
    archivo: nombreArchivo,
    motor,
    requerirRollback,
    puntajeSql,
    clasificacion,
    seguro: resumenHallazgos.criticas === 0 && resumenHallazgos.altas === 0,
    metricas: {
      totalSentencias: sentencias.length,
      sentenciasUp: sentenciasUp.length,
      sentenciasDown: sentenciasDown.length,
      tieneBloqueDown,
      tieneTransaccion,
      sentenciasDdlDmlFueraTransaccion: ddlDmlFueraTransaccion.length,
      supresionesAplicadas,
    },
    resumenHallazgos,
    conteoPorRegla,
    hallazgos,
  };
}

function recolectarArchivosSqlRecursivo(dirAbs, raizAbs, directoriosIgnorados, acumulador) {
  const entradas = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'en')
  );

  for (const entrada of entradas) {
    const rutaCompleta = join(dirAbs, entrada.name);
    if (entrada.isDirectory()) {
      if (directoriosIgnorados.has(entrada.name)) continue;
      recolectarArchivosSqlRecursivo(rutaCompleta, raizAbs, directoriosIgnorados, acumulador);
    } else if (entrada.isFile() && entrada.name.toLowerCase().endsWith('.sql')) {
      acumulador.push({
        rutaAbs: rutaCompleta,
        rutaRelativa: normalizarRutaPosix(relative(raizAbs, rutaCompleta)),
      });
    }
  }
}

function extraerPrefijoVersion(nombreArchivo) {
  const base = basename(nombreArchivo);
  const match = /^(?:[vV])?(\d+)(?:[_\-.]|$)/.exec(base);
  if (!match) return null;
  const digitos = match[1];
  return {
    prefijoCrudo: digitos,
    numero: Number.parseInt(digitos, 10),
    esTimestamp: digitos.length >= 8,
  };
}

function verificarSecuenciaMigraciones(rutasRelativas) {
  const problemas = [];
  const ordenDetectado = [];
  const vistosPorNumero = new Map();

  let previo = null;
  for (const rutaRelativa of rutasRelativas) {
    const info = extraerPrefijoVersion(rutaRelativa);
    if (!info) {
      problemas.push({
        tipo: 'sin-prefijo-version',
        archivo: rutaRelativa,
        detalle: `El archivo "${rutaRelativa}" no cuenta con un prefijo numérico de versión (ej. 001_init.sql o V1__init.sql).`,
      });
      continue;
    }

    ordenDetectado.push({
      archivo: rutaRelativa,
      prefijo: info.prefijoCrudo,
      version: info.numero,
    });

    if (vistosPorNumero.has(info.numero)) {
      const anterior = vistosPorNumero.get(info.numero);
      problemas.push({
        tipo: 'version-duplicada',
        archivo: rutaRelativa,
        version: info.numero,
        detalle: `Prefijo de versión duplicado (${info.numero}) entre "${anterior}" y "${rutaRelativa}".`,
      });
    } else {
      vistosPorNumero.set(info.numero, rutaRelativa);
    }

    if (previo !== null) {
      if (info.numero < previo.numero) {
        problemas.push({
          tipo: 'orden-lexicografico-inconsistente',
          archivo: rutaRelativa,
          version: info.numero,
          detalle: `Desorden secuencial detectado: "${rutaRelativa}" (v${info.numero}) aparece después de "${previo.archivo}" (v${previo.numero}); use relleno con ceros consistente.`,
        });
      } else if (!info.esTimestamp && !previo.esTimestamp && info.numero > previo.numero + 1) {
        problemas.push({
          tipo: 'salto-secuencia',
          archivo: rutaRelativa,
          version: info.numero,
          detalle: `Salto en secuencia de versiones entre "${previo.archivo}" (v${previo.numero}) y "${rutaRelativa}" (v${info.numero}).`,
        });
      }
    }

    previo = { ...info, archivo: rutaRelativa };
  }

  return {
    verificada: true,
    valida: problemas.length === 0,
    ordenDetectado,
    problemas,
  };
}

/**
 * Escanea de forma determinista y ordenada todos los archivos `.sql` de un
 * directorio, ejecutando la auditoría en cada migración y opcionalmente
 * validando el orden secuencial de prefijos de versión (`verificarSecuencia`).
 *
 * @param {string} rutaDirectorio
 * @param {object} [opciones]
 */
export function auditarDirectorioSql(rutaDirectorio, opciones = {}) {
  if (typeof rutaDirectorio !== 'string' || rutaDirectorio.trim() === '') {
    throw new TypeError('rutaDirectorio debe ser una ruta de directorio no vacía.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const rutaAbs = resolve(rutaDirectorio);
  if (!existsSync(rutaAbs)) {
    throw new Error(`El directorio especificado no existe: "${rutaDirectorio}".`);
  }
  const info = statSync(rutaAbs);
  if (!info.isDirectory()) {
    throw new Error(`La ruta especificada no es un directorio: "${rutaDirectorio}".`);
  }

  const motor = validarMotor(opciones.motor ?? 'postgres');
  const requerirRollback = Boolean(opciones.requerirRollback ?? false);
  const verificarSecuencia = Boolean(opciones.verificarSecuencia ?? false);
  const recursivo = opciones.recursivo !== false;
  const reglasDesactivadas = normalizarReglasDesactivadas(opciones.reglasDesactivadas);

  const dirsIgnorados = new Set([
    ...DIRECTORIOS_IGNORADOS_DEFECTO,
    ...(Array.isArray(opciones.directoriosIgnorados) ? opciones.directoriosIgnorados : []),
  ]);

  let archivosEncontrados = [];
  if (recursivo) {
    recolectarArchivosSqlRecursivo(rutaAbs, rutaAbs, dirsIgnorados, archivosEncontrados);
  } else {
    archivosEncontrados = readdirSync(rutaAbs, { withFileTypes: true })
      .filter((ent) => ent.isFile() && ent.name.toLowerCase().endsWith('.sql'))
      .map((ent) => ({
        rutaAbs: join(rutaAbs, ent.name),
        rutaRelativa: normalizarRutaPosix(ent.name),
      }));
  }

  archivosEncontrados.sort((a, b) => a.rutaRelativa.localeCompare(b.rutaRelativa, 'en'));

  const reportesArchivo = [];
  const hallazgosTotales = [];
  let totalSentencias = 0;
  let sentenciasUp = 0;
  let sentenciasDown = 0;
  let supresionesAplicadas = 0;
  let archivosConHallazgos = 0;

  for (const item of archivosEncontrados) {
    const contenido = readFileSync(item.rutaAbs, 'utf8');
    const reporteArchivo = auditarSqlMigracion({
      sql: contenido,
      archivo: item.rutaRelativa,
      opciones: {
        motor,
        requerirRollback,
        reglasDesactivadas: [...reglasDesactivadas],
      },
    });
    reportesArchivo.push(reporteArchivo);
    hallazgosTotales.push(...reporteArchivo.hallazgos);
    totalSentencias += reporteArchivo.metricas.totalSentencias;
    sentenciasUp += reporteArchivo.metricas.sentenciasUp;
    sentenciasDown += reporteArchivo.metricas.sentenciasDown;
    supresionesAplicadas += reporteArchivo.metricas.supresionesAplicadas;
    if (reporteArchivo.hallazgos.length > 0) {
      archivosConHallazgos += 1;
    }
  }

  const secuencia = verificarSecuencia
    ? verificarSecuenciaMigraciones(archivosEncontrados.map((a) => a.rutaRelativa))
    : {
        verificada: false,
        valida: true,
        ordenDetectado: [],
        problemas: [],
      };

  if (verificarSecuencia && !reglasDesactivadas.has('SQL006')) {
    const meta = REGLAS_SQL_MIGRACIONES.SQL006;
    for (const problema of secuencia.problemas) {
      hallazgosTotales.push({
        regla: meta.id,
        nombre: meta.nombre,
        categoria: meta.categoria,
        severidad: meta.severidad,
        penalizacion: meta.penalizacion,
        archivo: problema.archivo,
        linea: 1,
        indiceSentencia: null,
        bloque: 'up',
        subtipo: problema.tipo,
        detalle: problema.detalle,
        sugerencia: meta.sugerencia,
        fragmento: '',
      });
    }
  }

  ordenarHallazgos(hallazgosTotales);
  const { puntajeSql, clasificacion, resumenHallazgos, conteoPorRegla } =
    resumirHallazgos(hallazgosTotales);

  return {
    directorio: normalizarRutaPosix(rutaAbs),
    motor,
    requerirRollback,
    verificarSecuencia,
    archivosAuditados: reportesArchivo.length,
    archivos: reportesArchivo,
    secuencia,
    puntajeSql,
    clasificacion,
    seguro: resumenHallazgos.criticas === 0 && resumenHallazgos.altas === 0,
    metricas: {
      totalArchivos: reportesArchivo.length,
      archivosConHallazgos,
      totalSentencias,
      sentenciasUp,
      sentenciasDown,
      supresionesAplicadas,
    },
    resumenHallazgos,
    conteoPorRegla,
    hallazgos: hallazgosTotales,
  };
}

/**
 * Evalúa la compuerta CI bloqueante para un reporte de auditoría SQL
 * (`auditarSqlMigracion` o `auditarDirectorioSql`).
 *
 * @param {object} reporte
 * @param {object} [opciones]
 */
export function evaluarCompuertaSqlMigraciones(reporte, opciones = {}) {
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }
  if (
    !esObjetoPlano(reporte) ||
    typeof reporte.puntajeSql !== 'number' ||
    !esObjetoPlano(reporte.resumenHallazgos) ||
    !Array.isArray(reporte.hallazgos)
  ) {
    throw new TypeError(
      'Se requiere un reporte válido de auditarSqlMigracion o auditarDirectorioSql.'
    );
  }

  const puntajeMinimo = opciones.puntajeMinimo ?? opciones.minPuntaje ?? 80;
  const maxHallazgosCriticos =
    opciones.maxHallazgosCriticos ?? opciones.maxCriticos ?? opciones.maxCriticas ?? 0;
  const maxHallazgosAltos =
    opciones.maxHallazgosAltos ?? opciones.maxAltos ?? opciones.maxAltas ?? 0;
  const maxHallazgosMedios =
    opciones.maxHallazgosMedios ?? opciones.maxMedios ?? opciones.maxMedias ?? Infinity;
  const maxHallazgosBajos =
    opciones.maxHallazgosBajos ?? opciones.maxBajos ?? opciones.maxBajas ?? Infinity;
  const severidadMaximaRaw = opciones.severidadMaxima ?? null;

  if (
    typeof puntajeMinimo !== 'number' ||
    !Number.isFinite(puntajeMinimo) ||
    puntajeMinimo < 0 ||
    puntajeMinimo > 100
  ) {
    throw new RangeError(`puntajeMinimo debe estar entre 0 y 100 (recibido: ${puntajeMinimo}).`);
  }

  for (const [nombre, valor] of [
    ['maxHallazgosCriticos', maxHallazgosCriticos],
    ['maxHallazgosAltos', maxHallazgosAltos],
    ['maxHallazgosMedios', maxHallazgosMedios],
    ['maxHallazgosBajos', maxHallazgosBajos],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  let severidadMaxima = null;
  if (severidadMaximaRaw !== null && severidadMaximaRaw !== undefined) {
    if (typeof severidadMaximaRaw !== 'string') {
      throw new TypeError(
        `severidadMaxima debe ser una cadena válida (${SEVERIDADES_MAXIMAS_VALIDAS.join(' | ')}) o null.`
      );
    }
    const sevNorm = severidadMaximaRaw.trim().toLowerCase();
    if (!SEVERIDADES_MAXIMAS_VALIDAS.includes(sevNorm)) {
      throw new RangeError(
        `severidadMaxima inválida "${severidadMaximaRaw}". Valores válidos: ${SEVERIDADES_MAXIMAS_VALIDAS.join(', ')}.`
      );
    }
    severidadMaxima = sevNorm;
  }

  const violaciones = [];

  if (reporte.puntajeSql < puntajeMinimo) {
    violaciones.push(
      `Puntaje de seguridad SQL (${reporte.puntajeSql}/100) inferior al mínimo requerido (${puntajeMinimo}/100).`
    );
  }
  if (reporte.resumenHallazgos.criticas > maxHallazgosCriticos) {
    violaciones.push(
      `Hallazgos críticos (${reporte.resumenHallazgos.criticas}) superan máximo permitido (${maxHallazgosCriticos}).`
    );
  }
  if (reporte.resumenHallazgos.altas > maxHallazgosAltos) {
    violaciones.push(
      `Hallazgos altos (${reporte.resumenHallazgos.altas}) superan máximo permitido (${maxHallazgosAltos}).`
    );
  }
  if (reporte.resumenHallazgos.medias > maxHallazgosMedios) {
    violaciones.push(
      `Hallazgos medios (${reporte.resumenHallazgos.medias}) superan máximo permitido (${maxHallazgosMedios}).`
    );
  }
  if (reporte.resumenHallazgos.bajas > maxHallazgosBajos) {
    violaciones.push(
      `Hallazgos bajos (${reporte.resumenHallazgos.bajas}) superan máximo permitido (${maxHallazgosBajos}).`
    );
  }

  if (severidadMaxima !== null) {
    const rangoMaximoPermitido = ORDEN_SEVERIDAD[severidadMaxima];
    const excedentes = reporte.hallazgos.filter(
      (h) => (ORDEN_SEVERIDAD[h.severidad] ?? 0) > rangoMaximoPermitido
    );
    if (excedentes.length > 0) {
      violaciones.push(
        `Se detectaron ${excedentes.length} hallazgos por encima de la severidad máxima permitida (${severidadMaxima}).`
      );
    }
  }

  return {
    aprobada: violaciones.length === 0,
    puntaje: reporte.puntajeSql,
    puntajeMinimo,
    violaciones,
    umbrales: {
      puntajeMinimo,
      maxHallazgosCriticos,
      maxHallazgosAltos,
      maxHallazgosMedios,
      maxHallazgosBajos,
      severidadMaxima,
    },
    reporte,
  };
}

/**
 * Formatea en Markdown ejecutivo un reporte de auditoría de migraciones SQL y,
 * opcionalmente, el resultado de su compuerta CI (`evaluarCompuertaSqlMigraciones`).
 *
 * Admite tanto `formatearReporteSqlMigracionesMarkdown(reporte, compuerta)` como
 * `formatearReporteSqlMigracionesMarkdown(evaluacionCompuerta)`.
 *
 * @param {object} entrada
 * @param {object | null} [compuerta]
 * @returns {string}
 */
export function formatearReporteSqlMigracionesMarkdown(entrada, compuerta = null) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError(
      'Se requiere un reporte o evaluación de compuerta SQL válido para formatear Markdown.'
    );
  }

  const esEvaluacionDirecta =
    compuerta === null && Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.reporte);

  const reporte = esEvaluacionDirecta ? entrada.reporte : entrada;
  const evaluacion = esEvaluacionDirecta ? entrada : compuerta;

  if (!esObjetoPlano(reporte) || !esObjetoPlano(reporte.resumenHallazgos)) {
    throw new TypeError('El objeto recibido no corresponde a un reporte válido de auditoría SQL.');
  }

  if (evaluacion !== null && (!esObjetoPlano(evaluacion) || typeof evaluacion.aprobada !== 'boolean')) {
    throw new TypeError(
      'El segundo argumento compuerta debe ser una evaluación válida de evaluarCompuertaSqlMigraciones.'
    );
  }

  const estado = evaluacion
    ? evaluacion.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.resumenHallazgos.criticas === 0 && reporte.resumenHallazgos.altas === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const met = reporte.metricas ?? {};
  const reglas = reporte.conteoPorRegla ?? {};

  const lineas = [`## Auditoría Estática de Migraciones SQL — **${estado}**`, ''];

  if (typeof reporte.directorio === 'string') {
    lineas.push(`- **Directorio:** \`${reporte.directorio}\``);
    lineas.push(
      `- **Archivos SQL auditados:** ${reporte.archivosAuditados ?? 0} (${met.archivosConHallazgos ?? 0} con hallazgos)`
    );
  } else {
    lineas.push(`- **Archivo:** \`${reporte.archivo ?? '<memoria>'}\``);
  }

  lineas.push(
    `- **Motor SQL:** \`${reporte.motor ?? 'postgres'}\` · **Rollback requerido:** ${reporte.requerirRollback ? 'sí' : 'no'}`,
    `- **Sentencias analizadas:** ${met.totalSentencias ?? 0} (${met.sentenciasUp ?? 0} UP · ${met.sentenciasDown ?? 0} DOWN · ${met.supresionesAplicadas ?? 0} supresiones)`,
    `- **Puntaje SQL:** ${reporte.puntajeSql}/100 (${reporte.clasificacion})`,
    `- **Hallazgos:** ${reporte.resumenHallazgos.total} (${reporte.resumenHallazgos.criticas} críticas · ${reporte.resumenHallazgos.altas} altas · ${reporte.resumenHallazgos.medias} medias · ${reporte.resumenHallazgos.bajas} bajas)`,
    `- **Por Regla:** SQL001=${reglas.SQL001 ?? 0} · SQL002=${reglas.SQL002 ?? 0} · SQL003=${reglas.SQL003 ?? 0} · SQL004=${reglas.SQL004 ?? 0} · SQL005=${reglas.SQL005 ?? 0} · SQL006=${reglas.SQL006 ?? 0} · SQL007=${reglas.SQL007 ?? 0}`
  );

  if (reporte.secuencia && reporte.secuencia.verificada) {
    lineas.push(
      `- **Secuencia de versiones:** ${reporte.secuencia.valida ? 'válida' : `${reporte.secuencia.problemas.length} inconsistencia(s)`}`
    );
  }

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
      '| Regla | Severidad | Archivo | Línea | Bloque | Detalle |',
      '|---|---|---|---|---|---|'
    );
    for (const h of reporte.hallazgos.slice(0, 40)) {
      const archivo = String(h.archivo ?? '—').replaceAll('|', '\\|');
      const detalle = String(h.detalle ?? '').replaceAll('|', '\\|');
      lineas.push(
        `| \`${h.regla}\` | ${h.severidad.toUpperCase()} | \`${archivo}\` | ${h.linea ?? '—'} | \`${h.bloque ?? 'up'}\` | ${detalle} |`
      );
    }
    if (reporte.hallazgos.length > 40) {
      lineas.push(
        '',
        `_Se muestran los primeros 40 de ${reporte.hallazgos.length} hallazgos totales._`
      );
    }
  } else {
    lineas.push('', '_No se detectaron riesgos DDL/DML en las migraciones SQL analizadas._');
  }

  return lineas.join('\n');
}

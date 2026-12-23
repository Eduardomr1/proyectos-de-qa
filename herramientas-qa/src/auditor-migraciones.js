import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

/**
 * Auditor de Seguridad y Confiabilidad de Migraciones SQL/Esquema (17.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para auditar migraciones SQL y scripts
 * JS/TS (Knex, TypeORM, Prisma SQL, Goose, dbmate, Flyway) detectando DDL
 * destructivo irreversible (`DROP TABLE`, `TRUNCATE`, `DROP COLUMN`, `DELETE`/
 * `UPDATE` sin `WHERE`), bloqueos prolongados de tabla (`CREATE/DROP INDEX` sin
 * `CONCURRENTLY`, `ADD COLUMN ... NOT NULL` sin `DEFAULT`, `ADD CONSTRAINT` sin
 * `NOT VALID`), ausencia de sección de rollback (`-- down` / `down()`), cambios
 * destructivos o estrechamiento de tipo en `ALTER COLUMN` / `SET NOT NULL`,
 * operaciones no idempotentes o uso inválido de `CONCURRENTLY` dentro de
 * transacciones `BEGIN/COMMIT`, e higiene/seguridad de migraciones (colisiones de
 * versión, privilegios excesivos, credenciales embebidas y `INSERT ... SELECT *`),
 * con compuerta CI y reporte ejecutivo Markdown.
 */

export const REGLAS_MIGRACIONES = Object.freeze({
  MIG001: Object.freeze({
    id: 'MIG001',
    nombre: 'ddl-destructivo-irreversible',
    categoria: 'integridad-datos',
    severidad: 'critica',
    penalizacion: 25,
    descripcion:
      'Operación DDL/DML destructiva e irreversible en la fase UP (DROP TABLE, DROP SCHEMA, DROP DATABASE, TRUNCATE, ALTER TABLE ... DROP COLUMN o DELETE/UPDATE sin cláusula WHERE).',
    sugerencia:
      'Aplicar el patrón expand-and-contract en fases separadas, respaldar datos antes de eliminar columnas/tablas y exigir siempre cláusula WHERE en sentencias DELETE/UPDATE.',
  }),
  MIG002: Object.freeze({
    id: 'MIG002',
    nombre: 'bloqueo-tabla-largo',
    categoria: 'bloqueos',
    severidad: 'alta',
    penalizacion: 18,
    descripcion:
      'Operación que adquiere bloqueos prolongados sobre tablas en producción: CREATE/DROP/REINDEX sin CONCURRENTLY, VACUUM FULL, ADD COLUMN NOT NULL sin DEFAULT o ADD CONSTRAINT sin NOT VALID.',
    sugerencia:
      'Usar CREATE/DROP INDEX CONCURRENTLY fuera de transacciones, añadir columnas nullable o con DEFAULT antes de imponer NOT NULL, y validar restricciones en dos pasos (NOT VALID + VALIDATE CONSTRAINT).',
  }),
  MIG003: Object.freeze({
    id: 'MIG003',
    nombre: 'rollback-ausente-o-incompleto',
    categoria: 'reversibilidad',
    severidad: 'alta',
    penalizacion: 16,
    descripcion:
      'La migración carece de sección o función de reversión ejecutable (-- down, -- +goose Down, -- migrate:down o down()) para revertir el cambio ante un fallo en despliegue.',
    sugerencia:
      'Definir explícitamente la sección de rollback (-- down o export async function down) con sentencias idempotentes que reviertan de forma segura la fase UP.',
  }),
  MIG004: Object.freeze({
    id: 'MIG004',
    nombre: 'estrechamiento-tipo-alter-column',
    categoria: 'compatibilidad-esquema',
    severidad: 'alta',
    penalizacion: 16,
    descripcion:
      'Cambio de tipo con posible truncamiento/pérdida de precisión en ALTER/MODIFY COLUMN (p. ej. TEXT -> VARCHAR, BIGINT -> INT, TIMESTAMP -> DATE) o imposición directa de SET NOT NULL sin validación previa.',
    sugerencia:
      'Crear una columna nueva con el tipo destino, migrar y verificar los datos por lotes (backfill), o añadir CHECK (... IS NOT NULL) NOT VALID antes de aplicar SET NOT NULL.',
  }),
  MIG005: Object.freeze({
    id: 'MIG005',
    nombre: 'operacion-no-idempotente-o-transaccional',
    categoria: 'confiabilidad',
    severidad: 'media',
    penalizacion: 10,
    descripcion:
      'DDL sin guardias de idempotencia (IF NOT EXISTS / IF EXISTS), renombrado directo (RENAME TABLE/COLUMN) incompatible con despliegues zero-downtime, o uso de CONCURRENTLY dentro de un bloque BEGIN/COMMIT.',
    sugerencia:
      'Añadir IF NOT EXISTS / IF EXISTS según corresponda, evitar RENAME directo en caliente y ejecutar operaciones CONCURRENTLY fuera de bloques transaccionales explícitos.',
  }),
  MIG006: Object.freeze({
    id: 'MIG006',
    nombre: 'higiene-y-seguridad-migracion',
    categoria: 'seguridad-esquema',
    severidad: 'alta',
    penalizacion: 14,
    descripcion:
      'Riesgo de higiene o seguridad en migraciones: colisión de prefijos de versión en directorio, archivo vacío, privilegios excesivos (GRANT ALL / SUPERUSER / BYPASSRLS), credenciales literales o INSERT INTO ... SELECT *.',
    sugerencia:
      'Garantizar prefijos de versión únicos y monotónicos, evitar privilegios globales o contraseñas en texto plano en SQL y enumerar columnas explícitas en INSERT ... SELECT.',
  }),
});

const ORDEN_SEVERIDAD = Object.freeze({
  critica: 4,
  alta: 3,
  media: 2,
  baja: 1,
});

const PRIORIDAD_REGLAS = Object.freeze([
  'MIG001',
  'MIG002',
  'MIG003',
  'MIG004',
  'MIG005',
  'MIG006',
]);

const INDICE_PRIORIDAD_REGLA = new Map(PRIORIDAD_REGLAS.map((id, idx) => [id, idx]));

const DIRECTORIOS_IGNORADOS_DEFECTO = Object.freeze(
  new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'coverage', '.next'])
);

const EXTENSIONES_MIGRACION_DEFECTO = Object.freeze(['.sql', '.js', '.mjs', '.cjs', '.ts']);

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarRutaPosix(ruta) {
  return String(ruta).replaceAll('\\', '/');
}

function clasificarPuntajeMigraciones(puntaje) {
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
  const salida = [];
  for (const item of valor) {
    if (typeof item !== 'string') {
      throw new TypeError(`Todos los elementos de ${nombreOpcion} deben ser cadenas.`);
    }
    const limpio = item.trim();
    if (limpio !== '') salida.push(limpio);
  }
  return salida;
}

function esBufferBinario(buffer) {
  const limite = Math.min(buffer.length, 4096);
  for (let i = 0; i < limite; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function extraerSupresionesPorLinea(codigo) {
  const lineas = codigo.split(/\r?\n/);
  const supresionesLinea = new Map();
  let supresionArchivo = null;

  const regexArchivo =
    /(?:migraciones-ignore-file|qa-ignore-file\s*:\s*migraciones)(?:\s*:\s*([a-zA-Z0-9_,-]+))?/i;
  const regexLinea =
    /(?:migraciones-ignore|qa-ignore\s*:\s*migraciones)(?:\s*:\s*([a-zA-Z0-9_,-]+))?/i;

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas[i];
    const matchFile = regexArchivo.exec(linea);
    if (matchFile) {
      if (!matchFile[1]) {
        supresionArchivo = 'todas';
      } else if (supresionArchivo !== 'todas') {
        supresionArchivo ??= new Set();
        for (const r of matchFile[1]
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)) {
          supresionArchivo.add(r);
        }
      }
      continue;
    }

    const match = regexLinea.exec(linea);
    if (!match) continue;

    const reglas = match[1]
      ? new Set(
          match[1]
            .split(',')
            .map((r) => r.trim().toUpperCase())
            .filter(Boolean)
        )
      : 'todas';

    const lineaActual = i + 1;
    const soloComentario = /^\s*(?:--|\/\/|\/\*|\*)/.test(linea);
    const destino = soloComentario && i + 1 < lineas.length ? lineaActual + 1 : lineaActual;

    const previo = supresionesLinea.get(destino);
    if (previo === 'todas' || reglas === 'todas') {
      supresionesLinea.set(destino, 'todas');
    } else if (previo instanceof Set) {
      for (const r of reglas) previo.add(r);
    } else {
      supresionesLinea.set(destino, reglas);
    }
  }

  return { supresionesLinea, supresionArchivo };
}

function estaSuprimido(supresiones, linea, reglaId) {
  if (!supresiones) return false;
  const { supresionesLinea, supresionArchivo } = supresiones;
  if (supresionArchivo === 'todas') return true;
  if (supresionArchivo instanceof Set && supresionArchivo.has(reglaId)) return true;

  const entrada = supresionesLinea.get(linea);
  if (!entrada) return false;
  if (entrada === 'todas') return true;
  return entrada.has(reglaId);
}

/**
 * Recorre texto SQL preservando saltos de línea, enmascarando comentarios y literales
 * de cadena (`'...'` y `$$...$$`) y detectando marcadores de sección UP/DOWN.
 */
function escanearSqlSanitizado(codigo, lineaInicial = 1) {
  const salida = [];
  const marcadores = [];
  let i = 0;
  let linea = lineaInicial;

  const emitirEspacio = (ch) => {
    if (ch === '\n') {
      salida.push('\n');
      linea += 1;
    } else {
      salida.push(' ');
    }
  };

  while (i < codigo.length) {
    const ch = codigo[i];
    const sig = codigo[i + 1] ?? '';

    // Comentario SQL `-- ...`
    if (ch === '-' && sig === '-') {
      const inicioLinea = linea;
      let textoComentario = '';
      i += 2;
      salida.push('  ');
      while (i < codigo.length && codigo[i] !== '\n') {
        textoComentario += codigo[i];
        salida.push(' ');
        i += 1;
      }
      const limpio = textoComentario.trim().toLowerCase();
      if (
        /^(?:\+?goose\s+down|migrate:down|@?down(?:\b|\s*:)|rollback(?:\b|\s*:)|===+\s*down\s*===+|---+\s*down\s*---+|\[down\])$/.test(
          limpio
        )
      ) {
        marcadores.push({ tipo: 'down', linea: inicioLinea });
      } else if (
        /^(?:\+?goose\s+up|migrate:up|@?up(?:\b|\s*:)|===+\s*up\s*===+|---+\s*up\s*---+|\[up\])$/.test(
          limpio
        )
      ) {
        marcadores.push({ tipo: 'up', linea: inicioLinea });
      }
      continue;
    }

    // Comentario de bloque `/* ... */`
    if (ch === '/' && sig === '*') {
      const inicioLinea = linea;
      let textoComentario = '';
      i += 2;
      salida.push('  ');
      while (i < codigo.length && !(codigo[i] === '*' && codigo[i + 1] === '/')) {
        textoComentario += codigo[i];
        emitirEspacio(codigo[i]);
        i += 1;
      }
      if (i < codigo.length) {
        i += 2;
        salida.push('  ');
      }
      const limpio = textoComentario.trim().toLowerCase();
      if (/^(?:down|migrate:down|@down|rollback)$/.test(limpio)) {
        marcadores.push({ tipo: 'down', linea: inicioLinea });
      } else if (/^(?:up|migrate:up|@up)$/.test(limpio)) {
        marcadores.push({ tipo: 'up', linea: inicioLinea });
      }
      continue;
    }

    // Cadena SQL `'...'`
    if (ch === "'") {
      salida.push("'");
      i += 1;
      while (i < codigo.length) {
        const c = codigo[i];
        if (c === "'" && codigo[i + 1] === "'") {
          salida.push('  ');
          i += 2;
          continue;
        }
        if (c === '\\' && i + 1 < codigo.length) {
          emitirEspacio(c);
          i += 1;
          emitirEspacio(codigo[i]);
          i += 1;
          continue;
        }
        if (c === "'") {
          salida.push("'");
          i += 1;
          break;
        }
        emitirEspacio(c);
        i += 1;
      }
      continue;
    }

    // Dollar-quoted PostgreSQL `$$...$$` o `$tag$...$tag$`
    if (ch === '$') {
      const resto = codigo.slice(i);
      const matchTag = /^(\$[a-zA-Z_][a-zA-Z0-9_]*\$|\$\$)/.exec(resto);
      if (matchTag) {
        const tag = matchTag[1];
        salida.push(tag);
        i += tag.length;
        const cierreIdx = codigo.indexOf(tag, i);
        if (cierreIdx !== -1) {
          while (i < cierreIdx) {
            emitirEspacio(codigo[i]);
            i += 1;
          }
          salida.push(tag);
          i += tag.length;
        } else {
          while (i < codigo.length) {
            emitirEspacio(codigo[i]);
            i += 1;
          }
        }
        continue;
      }
    }

    if (ch === '\n') {
      linea += 1;
    }
    salida.push(ch);
    i += 1;
  }

  return { sanitizado: salida.join(''), marcadores };
}

function dividirSentenciasSqlConLinea(textoSanitizado, lineaBase = 1) {
  const sentencias = [];
  let buffer = '';
  let lineaActual = lineaBase;
  let lineaInicioSentencia = null;
  let profundidadParen = 0;

  for (let i = 0; i < textoSanitizado.length; i += 1) {
    const ch = textoSanitizado[i];
    if (ch === '(') profundidadParen += 1;
    else if (ch === ')') profundidadParen = Math.max(0, profundidadParen - 1);

    if (ch === ';' && profundidadParen === 0) {
      const texto = buffer.trim();
      if (texto !== '') {
        sentencias.push({
          texto,
          normalizado: texto.replace(/\s+/g, ' ').trim(),
          linea: lineaInicioSentencia ?? lineaActual,
        });
      }
      buffer = '';
      lineaInicioSentencia = null;
      continue;
    }

    if (lineaInicioSentencia === null && !/\s/.test(ch)) {
      lineaInicioSentencia = lineaActual;
    }
    buffer += ch;
    if (ch === '\n') lineaActual += 1;
  }

  const cola = buffer.trim();
  if (cola !== '') {
    sentencias.push({
      texto: cola,
      normalizado: cola.replace(/\s+/g, ' ').trim(),
      linea: lineaInicioSentencia ?? lineaActual,
    });
  }

  return sentencias;
}

function dividirClausulasPorComa(cuerpo) {
  const partes = [];
  let inicio = 0;
  let prof = 0;

  for (let i = 0; i < cuerpo.length; i += 1) {
    const ch = cuerpo[i];
    if (ch === '(') prof += 1;
    else if (ch === ')') prof = Math.max(0, prof - 1);
    else if (ch === ',' && prof === 0) {
      const seg = cuerpo.slice(inicio, i).trim();
      if (seg) partes.push(seg);
      inicio = i + 1;
    }
  }
  const ultimo = cuerpo.slice(inicio).trim();
  if (ultimo) partes.push(ultimo);
  return partes;
}

function extraerNombreTabla(normalizado, regex) {
  const m = regex.exec(normalizado);
  if (!m) return null;
  return m[1].replace(/["`[\]]/g, '');
}

function esTipoDestinoEstrecho(tipoDestinoRaw) {
  const tipo = tipoDestinoRaw.trim().toUpperCase().replace(/\s+/g, ' ');
  if (
    /^(?:BIGINT|INT8|TEXT|JSONB|JSON|DOUBLE PRECISION|FLOAT8|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE|UUID)\b/.test(
      tipo
    )
  ) {
    return false;
  }
  if (/^(?:SMALLINT|INT2|TINYINT|MEDIUMINT|INT|INT4|INTEGER|DATE|BOOLEAN|BOOL|REAL|FLOAT4)\b/.test(tipo)) {
    return true;
  }
  if (/^(?:VARCHAR|CHARACTER VARYING|NVARCHAR|CHAR|CHARACTER|NCHAR)\s*\(\s*\d+\s*\)/.test(tipo)) {
    return true;
  }
  if (/^(?:NUMERIC|DECIMAL)\s*\(\s*\d+\s*(?:,\s*\d+\s*)?\)/.test(tipo)) {
    return true;
  }
  return false;
}

function auditarListaSentenciasSql({ sentencias, fase, origen, registrarHallazgo }) {
  let enTransaccion = false;

  for (const sent of sentencias) {
    const sql = sent.normalizado;
    const linea = sent.linea;

    if (/^(?:BEGIN(?:\s+(?:TRANSACTION|WORK|IMMEDIATE|EXCLUSIVE))?|START\s+TRANSACTION)\b/i.test(sql)) {
      enTransaccion = true;
      continue;
    }
    if (/^(?:COMMIT(?:\s+TRANSACTION|\s+WORK)?|ROLLBACK(?:\s+TRANSACTION|\s+WORK)?|END(?:\s+TRANSACTION|\s+WORK)?)\b/i.test(sql)) {
      enTransaccion = false;
      continue;
    }

    if (fase === 'down') {
      if (
        /^\s*DROP\s+(?:TABLE|INDEX)\b/i.test(sql) &&
        !/\bIF\s+EXISTS\b/i.test(sql)
      ) {
        registrarHallazgo({
          regla: 'MIG005',
          severidad: 'media',
          penalizacion: 10,
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'Sentencia DROP en sección DOWN carece de IF EXISTS y fallará en reintentos.',
          evidencia: sql.slice(0, 140),
        });
      }
      if (/\bALTER\s+TABLE\b/i.test(sql) && /\bDROP\s+COLUMN\b/i.test(sql) && !/\bIF\s+EXISTS\b/i.test(sql)) {
        registrarHallazgo({
          regla: 'MIG005',
          severidad: 'media',
          penalizacion: 10,
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'DROP COLUMN en sección DOWN carece de IF EXISTS para reversión idempotente.',
          evidencia: sql.slice(0, 140),
        });
      }
      continue;
    }

    // --- FASE UP ---

    // MIG001: DDL/DML destructivo irreversible
    if (/^\s*DROP\s+(?:TABLE|SCHEMA|DATABASE)\b/i.test(sql)) {
      const tabla = extraerNombreTabla(
        sql,
        /^\s*DROP\s+(?:TABLE|SCHEMA|DATABASE)\s+(?:IF\s+EXISTS\s+)?([^\s(;]+)/i
      );
      registrarHallazgo({
        regla: 'MIG001',
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: `Operación destructiva DROP detectada sobre "${tabla ?? 'objeto'}" en la fase UP.`,
        evidencia: sql.slice(0, 140),
      });
    }

    if (/^\s*TRUNCATE\b/i.test(sql)) {
      const tabla = extraerNombreTabla(sql, /^\s*TRUNCATE\s+(?:TABLE\s+)?([^\s(;]+)/i);
      registrarHallazgo({
        regla: 'MIG001',
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: `Operación destructiva TRUNCATE sobre "${tabla ?? 'tabla'}" elimina todos los registros de forma irreversible.`,
        evidencia: sql.slice(0, 140),
      });
    }

    if (/^\s*DELETE\s+FROM\b/i.test(sql) && !/\bWHERE\b/i.test(sql)) {
      const tabla = extraerNombreTabla(sql, /^\s*DELETE\s+FROM\s+([^\s(;]+)/i);
      registrarHallazgo({
        regla: 'MIG001',
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: `Sentencia DELETE FROM "${tabla ?? 'tabla'}" sin cláusula WHERE borrará toda la tabla.`,
        evidencia: sql.slice(0, 140),
      });
    }

    if (/^\s*UPDATE\b/i.test(sql) && /\bSET\b/i.test(sql) && !/\bWHERE\b/i.test(sql)) {
      const tabla = extraerNombreTabla(sql, /^\s*UPDATE\s+([^\s(;]+)/i);
      registrarHallazgo({
        regla: 'MIG001',
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: `Sentencia UPDATE sobre "${tabla ?? 'tabla'}" sin cláusula WHERE sobrescribirá todos los registros.`,
        evidencia: sql.slice(0, 140),
      });
    }

    // MIG002: Creación / borrado de índices sin CONCURRENTLY y bloqueos globales
    if (/^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql)) {
      const esConcurrente = /\bCONCURRENTLY\b/i.test(sql) || /\bLOCK\s*=\s*NONE\b/i.test(sql);
      if (!esConcurrente) {
        registrarHallazgo({
          regla: 'MIG002',
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle:
            'CREATE INDEX sin CONCURRENTLY (ni LOCK=NONE) bloquea escrituras durante toda la construcción del índice.',
          evidencia: sql.slice(0, 140),
        });
      } else if (enTransaccion) {
        registrarHallazgo({
          regla: 'MIG005',
          severidad: 'alta',
          penalizacion: 15,
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle:
            'CREATE INDEX CONCURRENTLY ejecutado dentro de un bloque BEGIN/COMMIT falla en tiempo de ejecución en PostgreSQL.',
          evidencia: sql.slice(0, 140),
        });
      }

      if (!/\bIF\s+NOT\s+EXISTS\b/i.test(sql)) {
        registrarHallazgo({
          regla: 'MIG005',
          severidad: 'media',
          penalizacion: 10,
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'CREATE INDEX sin IF NOT EXISTS puede fallar ante reejecuciones parciales.',
          evidencia: sql.slice(0, 140),
        });
      }
    }

    if (/^\s*DROP\s+INDEX\b/i.test(sql)) {
      const esConcurrente = /\bCONCURRENTLY\b/i.test(sql);
      if (!esConcurrente) {
        registrarHallazgo({
          regla: 'MIG002',
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'DROP INDEX sin CONCURRENTLY adquiere bloqueo ACCESS EXCLUSIVE sobre la tabla.',
          evidencia: sql.slice(0, 140),
        });
      } else if (enTransaccion) {
        registrarHallazgo({
          regla: 'MIG005',
          severidad: 'alta',
          penalizacion: 15,
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'DROP INDEX CONCURRENTLY dentro de BEGIN/COMMIT falla en PostgreSQL.',
          evidencia: sql.slice(0, 140),
        });
      }
    }

    if (/^\s*REINDEX\b/i.test(sql)) {
      if (!/\bCONCURRENTLY\b/i.test(sql)) {
        registrarHallazgo({
          regla: 'MIG002',
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'REINDEX sin CONCURRENTLY bloquea la tabla o índice completo.',
          evidencia: sql.slice(0, 140),
        });
      } else if (enTransaccion) {
        registrarHallazgo({
          regla: 'MIG005',
          severidad: 'alta',
          penalizacion: 15,
          linea,
          ubicacion: `${origen}:${linea}`,
          detalle: 'REINDEX CONCURRENTLY no puede ejecutarse dentro de un bloque BEGIN/COMMIT.',
          evidencia: sql.slice(0, 140),
        });
      }
    }

    if (/^\s*VACUUM\s+FULL\b/i.test(sql) || /^\s*CLUSTER\b/i.test(sql)) {
      registrarHallazgo({
        regla: 'MIG002',
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: 'VACUUM FULL / CLUSTER reescribe físicamente la tabla bajo bloqueo exclusivo completo.',
        evidencia: sql.slice(0, 140),
      });
    }

    // MIG005: CREATE TABLE sin IF NOT EXISTS
    if (/^\s*CREATE\s+(?:UNLOGGED\s+)?TABLE\b/i.test(sql) && !/\bIF\s+NOT\s+EXISTS\b/i.test(sql)) {
      registrarHallazgo({
        regla: 'MIG005',
        severidad: 'media',
        penalizacion: 10,
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: 'CREATE TABLE sin IF NOT EXISTS no es idempotente.',
        evidencia: sql.slice(0, 140),
      });
    }

    // Inspección de cláusulas ALTER TABLE ...
    const matchAlter = /^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([^\s(;]+)\s+([\s\S]+)$/i.exec(
      sql
    );
    if (matchAlter) {
      const nombreTabla = matchAlter[1].replace(/["`[\]]/g, '');
      const clausulas = dividirClausulasPorComa(matchAlter[2]);

      for (const clausula of clausulas) {
        // MIG001: DROP COLUMN
        if (
          /^\s*DROP\s+(?:COLUMN\s+(?:IF\s+EXISTS\s+)?|(?!CONSTRAINT\b|DEFAULT\b|INDEX\b|KEY\b|PRIMARY\b|FOREIGN\b|CHECK\b|TRIGGER\b|POLICY\b|RULE\b)[a-zA-Z_"`[])/i.test(
            clausula
          )
        ) {
          registrarHallazgo({
            regla: 'MIG001',
            linea,
            ubicacion: `${origen}:${linea}`,
            detalle: `ALTER TABLE "${nombreTabla}" ejecuta DROP COLUMN de forma irreversible en la fase UP.`,
            evidencia: clausula.slice(0, 140),
          });
        }

        // MIG002 & MIG005: ADD COLUMN
        if (/^\s*ADD\s+(?:COLUMN\s+)?(?!CONSTRAINT\b|PRIMARY\b|FOREIGN\b|UNIQUE\b|CHECK\b|EXCLUDE\b|INDEX\b|KEY\b)/i.test(clausula)) {
          if (
            /\bNOT\s+NULL\b/i.test(clausula) &&
            !/\bDEFAULT\b/i.test(clausula) &&
            !/\bGENERATED\b/i.test(clausula) &&
            !/\bIDENTITY\b/i.test(clausula) &&
            !/\bSERIAL\b/i.test(clausula)
          ) {
            registrarHallazgo({
              regla: 'MIG002',
              linea,
              ubicacion: `${origen}:${linea}`,
              detalle: `ALTER TABLE "${nombreTabla}" añade columna NOT NULL sin DEFAULT, fallando o bloqueando tablas pobladas.`,
              evidencia: clausula.slice(0, 140),
            });
          }

          if (!/\bIF\s+NOT\s+EXISTS\b/i.test(clausula)) {
            registrarHallazgo({
              regla: 'MIG005',
              severidad: 'media',
              penalizacion: 10,
              linea,
              ubicacion: `${origen}:${linea}`,
              detalle: `ADD COLUMN en "${nombreTabla}" carece de IF NOT EXISTS para reejecución segura.`,
              evidencia: clausula.slice(0, 140),
            });
          }
        }

        // MIG002: ADD CONSTRAINT sin NOT VALID / USING INDEX
        if (
          /^\s*ADD\s+(?:CONSTRAINT\s+[^\s]+\s+)?(?:FOREIGN\s+KEY|CHECK|UNIQUE|PRIMARY\s+KEY|EXCLUDE)\b/i.test(
            clausula
          ) &&
          !/\bNOT\s+VALID\b/i.test(clausula) &&
          !/\bUSING\s+INDEX\b/i.test(clausula)
        ) {
          registrarHallazgo({
            regla: 'MIG002',
            linea,
            ubicacion: `${origen}:${linea}`,
            detalle: `ADD CONSTRAINT en "${nombreTabla}" sin NOT VALID ni USING INDEX escanea y bloquea toda la tabla.`,
            evidencia: clausula.slice(0, 140),
          });
        }

        // MIG004: ALTER COLUMN TYPE / MODIFY COLUMN estrechamiento de tipo
        const matchTipo =
          /^\s*(?:ALTER\s+(?:COLUMN\s+)?|MODIFY\s+(?:COLUMN\s+)?)([^\s]+)\s+(?:(?:SET\s+DATA\s+)?TYPE\s+([\s\S]+)$|([A-Za-z_][A-Za-z0-9_]*(?:\s+PRECISION|\s+VARYING)?(?:\s*\([^)]+\))?))/i.exec(
            clausula
          );
        if (matchTipo && !/^\s*ALTER\s+(?:COLUMN\s+)?[^\s]+\s+SET\s+(?:DEFAULT|NOT\s+NULL|STATISTICS|STORAGE)\b/i.test(clausula) && !/^\s*ALTER\s+(?:COLUMN\s+)?[^\s]+\s+DROP\s+(?:DEFAULT|NOT\s+NULL)\b/i.test(clausula)) {
          const col = matchTipo[1].replace(/["`[\]]/g, '');
          const tipoRaw = (matchTipo[2] ?? matchTipo[3] ?? '').replace(/\s+(?:USING|COLLATE|NOT\s+NULL|NULL|DEFAULT)\b[\s\S]*$/i, '').trim();
          if (tipoRaw && esTipoDestinoEstrecho(tipoRaw)) {
            registrarHallazgo({
              regla: 'MIG004',
              linea,
              ubicacion: `${origen}:${linea}`,
              detalle: `Cambio de tipo potencialmente destructivo/estrechamiento en "${nombreTabla}.${col}" hacia "${tipoRaw}".`,
              evidencia: clausula.slice(0, 140),
            });
          }
        }

        // MIG004: ALTER COLUMN ... SET NOT NULL directo
        if (/^\s*ALTER\s+(?:COLUMN\s+)?([^\s]+)\s+SET\s+NOT\s+NULL\b/i.test(clausula)) {
          const mCol = /^\s*ALTER\s+(?:COLUMN\s+)?([^\s]+)/i.exec(clausula);
          const col = mCol ? mCol[1].replace(/["`[\]]/g, '') : 'columna';
          registrarHallazgo({
            regla: 'MIG004',
            linea,
            ubicacion: `${origen}:${linea}`,
            detalle: `ALTER COLUMN "${nombreTabla}.${col}" SET NOT NULL directo adquiere ACCESS EXCLUSIVE y falla si existen nulos sin backfill previo.`,
            evidencia: clausula.slice(0, 140),
          });
        }

        // MIG005: RENAME COLUMN / RENAME TO
        if (/^\s*RENAME\s+(?:COLUMN\b|TO\b)/i.test(clausula)) {
          registrarHallazgo({
            regla: 'MIG005',
            severidad: 'media',
            penalizacion: 10,
            linea,
            ubicacion: `${origen}:${linea}`,
            detalle: `RENAME en "${nombreTabla}" rompe instancias activas de la versión previa durante despliegues zero-downtime.`,
            evidencia: clausula.slice(0, 140),
          });
        }
      }
    }

    // MIG006: Privilegios excesivos y SELECT * en INSERT
    if (/\bGRANT\s+ALL\b|\bSUPERUSER\b|\bBYPASSRLS\b/i.test(sql)) {
      registrarHallazgo({
        regla: 'MIG006',
        severidad: 'alta',
        penalizacion: 15,
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: 'Privilegios excesivos en migración (GRANT ALL / SUPERUSER / BYPASSRLS).',
        evidencia: sql.slice(0, 140),
      });
    }

    if (/^\s*INSERT\s+INTO\b[\s\S]*\bSELECT\s+\*\s+FROM\b/i.test(sql)) {
      registrarHallazgo({
        regla: 'MIG006',
        severidad: 'media',
        penalizacion: 10,
        linea,
        ubicacion: `${origen}:${linea}`,
        detalle: 'INSERT INTO ... SELECT * acopla la migración al orden físico de columnas.',
        evidencia: sql.slice(0, 140),
      });
    }
  }
}

function esMigracionJs(contenido, archivo) {
  const ext = extname(archivo).toLowerCase();
  if (ext === '.sql') return false;
  if (['.js', '.mjs', '.cjs', '.ts'].includes(ext)) return true;
  return /\b(?:exports\.(?:up|down)|export\s+(?:async\s+)?function\s+(?:up|down)|module\.exports\s*=\s*\{)/m.test(
    contenido
  );
}

function encontrarCierreLlaveJs(codigo, idxAbre) {
  let prof = 0;
  let i = idxAbre;
  while (i < codigo.length) {
    const ch = codigo[i];
    const sig = codigo[i + 1] ?? '';
    if (ch === '/' && sig === '/') {
      while (i < codigo.length && codigo[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && sig === '*') {
      i += 2;
      while (i < codigo.length && !(codigo[i] === '*' && codigo[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const comilla = ch;
      i += 1;
      while (i < codigo.length) {
        if (codigo[i] === '\\') {
          i += 2;
          continue;
        }
        if (codigo[i] === comilla) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '{') prof += 1;
    else if (ch === '}') {
      prof -= 1;
      if (prof === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function extraerBloqueFuncionJs(codigo, nombre) {
  const regex = new RegExp(
    `(?:export\\s+(?:async\\s+)?function\\s+${nombre}\\s*\\([^)]*\\)|exports\\.${nombre}\\s*=\\s*(?:async\\s+)?function\\s*(?:\\w+)?\\s*\\([^)]*\\)|exports\\.${nombre}\\s*=\\s*(?:async\\s+)?\\([^)]*\\)\\s*=>|(?:async\\s+)?${nombre}\\s*\\([^)]*\\)|${nombre}\\s*:\\s*(?:async\\s+)?(?:function\\s*\\([^)]*\\)|\\([^)]*\\)\\s*=>))\\s*\\{`,
    'g'
  );
  const match = regex.exec(codigo);
  if (!match) return null;
  const idxAbre = match.index + match[0].length - 1;
  const idxCierre = encontrarCierreLlaveJs(codigo, idxAbre);
  if (idxCierre === -1) return null;

  const cuerpo = codigo.slice(idxAbre + 1, idxCierre);
  const lineaInicio = codigo.slice(0, idxAbre).split(/\r?\n/).length;
  return { cuerpo, lineaInicio };
}

function extraerSqlEmbebidoJs(bloqueCuerpo, lineaBase) {
  const fragmentos = [];
  const regexRaw =
    /\b(?:raw|query|execute|unsafe)\s*\(\s*(`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g;
  let m;
  while ((m = regexRaw.exec(bloqueCuerpo)) !== null) {
    const literal = m[1];
    const texto = literal.slice(1, -1);
    const linea = lineaBase + bloqueCuerpo.slice(0, m.index).split(/\r?\n/).length - 1;
    fragmentos.push({ texto, linea });
  }
  return fragmentos;
}

function bloqueJsTieneSentenciasReales(cuerpo) {
  const sinComentarios = cuerpo
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim();
  return sinComentarios.length > 0;
}

function auditarMigracionJs(contenido, { origen, exigirRollback, registrarHallazgo }) {
  const bloqueUp = extraerBloqueFuncionJs(contenido, 'up');
  const bloqueDown = extraerBloqueFuncionJs(contenido, 'down');

  const tieneRollback = Boolean(bloqueDown && bloqueJsTieneSentenciasReales(bloqueDown.cuerpo));
  if (exigirRollback && !tieneRollback) {
    registrarHallazgo({
      regla: 'MIG003',
      linea: 1,
      ubicacion: `${origen}:1`,
      detalle:
        'La migración JS/TS no define una función down() con sentencias ejecutables de reversión.',
      evidencia: bloqueDown ? 'down() vacío' : 'sin export/método down()',
    });
  }

  const cuerpoObjetivo = bloqueUp ? bloqueUp.cuerpo : contenido;
  const lineaBaseObjetivo = bloqueUp ? bloqueUp.lineaInicio : 1;

  if (!bloqueJsTieneSentenciasReales(cuerpoObjetivo) && !tieneRollback) {
    registrarHallazgo({
      regla: 'MIG006',
      severidad: 'media',
      penalizacion: 12,
      linea: 1,
      ubicacion: `${origen}:1`,
      detalle: 'El archivo de migración no contiene sentencias ejecutables.',
      evidencia: null,
    });
  }

  // Auditar SQL embebido en .raw(...) / .query(...) / .execute(...)
  let totalSentenciasUp = 0;
  let totalSentenciasDown = 0;

  for (const frag of extraerSqlEmbebidoJs(cuerpoObjetivo, lineaBaseObjetivo)) {
    const { sanitizado } = escanearSqlSanitizado(frag.texto, frag.linea);
    const sentencias = dividirSentenciasSqlConLinea(sanitizado, frag.linea);
    totalSentenciasUp += sentencias.length;
    auditarListaSentenciasSql({ sentencias, fase: 'up', origen, registrarHallazgo });
  }

  if (bloqueDown) {
    for (const frag of extraerSqlEmbebidoJs(bloqueDown.cuerpo, bloqueDown.lineaInicio)) {
      const { sanitizado } = escanearSqlSanitizado(frag.texto, frag.linea);
      const sentencias = dividirSentenciasSqlConLinea(sanitizado, frag.linea);
      totalSentenciasDown += sentencias.length;
      auditarListaSentenciasSql({ sentencias, fase: 'down', origen, registrarHallazgo });
    }
  }

  // Auditar llamadas de schema builder en fase UP
  const lineasUp = cuerpoObjetivo.split(/\r?\n/);
  for (let idx = 0; idx < lineasUp.length; idx += 1) {
    const lineaTxt = lineasUp[idx];
    const lineaNum = lineaBaseObjetivo + idx;
    if (/^\s*(?:\/\/|\/\*|\*)/.test(lineaTxt)) continue;

    if (/\.(?:dropTable|dropTableIfExists|dropColumn|dropColumns|truncate)\s*\(/.test(lineaTxt)) {
      totalSentenciasUp += 1;
      registrarHallazgo({
        regla: 'MIG001',
        linea: lineaNum,
        ubicacion: `${origen}:${lineaNum}`,
        detalle: 'Llamada destructiva del schema builder (.dropTable/.dropColumn/.truncate) en fase UP.',
        evidencia: lineaTxt.trim().slice(0, 140),
      });
    }
    if (/\.(?:renameTable|renameColumn)\s*\(/.test(lineaTxt)) {
      totalSentenciasUp += 1;
      registrarHallazgo({
        regla: 'MIG005',
        severidad: 'media',
        penalizacion: 10,
        linea: lineaNum,
        ubicacion: `${origen}:${lineaNum}`,
        detalle: 'Renombrado (.renameTable/.renameColumn) rompe compatibilidad zero-downtime.',
        evidencia: lineaTxt.trim().slice(0, 140),
      });
    }
    if (/\.createTable\s*\(/.test(lineaTxt)) {
      totalSentenciasUp += 1;
      registrarHallazgo({
        regla: 'MIG005',
        severidad: 'media',
        penalizacion: 10,
        linea: lineaNum,
        ubicacion: `${origen}:${lineaNum}`,
        detalle: 'Uso de .createTable() sin guardia IfNotExists.',
        evidencia: lineaTxt.trim().slice(0, 140),
      });
    }
  }

  return {
    tipo: 'js',
    tieneRollback,
    totalSentenciasUp,
    totalSentenciasDown,
  };
}

function crearConteosVacios() {
  return {
    conteoPorRegla: {
      MIG001: 0,
      MIG002: 0,
      MIG003: 0,
      MIG004: 0,
      MIG005: 0,
      MIG006: 0,
    },
    conteoPorCategoria: {
      'integridad-datos': 0,
      bloqueos: 0,
      reversibilidad: 0,
      'compatibilidad-esquema': 0,
      confiabilidad: 0,
      'seguridad-esquema': 0,
    },
  };
}

function finalizarHallazgos(hallazgosBrutos) {
  const hallazgos = [...hallazgosBrutos].sort(
    (a, b) =>
      (ORDEN_SEVERIDAD[b.severidad] ?? 0) - (ORDEN_SEVERIDAD[a.severidad] ?? 0) ||
      a.archivo.localeCompare(b.archivo) ||
      a.linea - b.linea ||
      (INDICE_PRIORIDAD_REGLA.get(a.regla) ?? 99) - (INDICE_PRIORIDAD_REGLA.get(b.regla) ?? 99)
  );

  const { conteoPorRegla, conteoPorCategoria } = crearConteosVacios();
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

  const puntajeMigraciones = Math.max(0, Math.min(100, 100 - penalizacionTotal));
  return {
    puntajeMigraciones,
    clasificacion: clasificarPuntajeMigraciones(puntajeMigraciones),
    seguro: criticas === 0 && altas === 0,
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
 * Audita el contenido de una migración SQL o JS/TS contra las reglas `MIG001`–`MIG006`.
 *
 * @param {string} contenido
 * @param {object} [opciones]
 * @param {string} [opciones.archivo='migracion.sql']
 * @param {boolean} [opciones.exigirRollback=true]
 * @param {string[]} [opciones.reglasDesactivadas=[]]
 * @param {boolean} [opciones.respetarSupresiones=true]
 */
export function auditarMigracion(contenido, opciones = {}) {
  if (typeof contenido !== 'string') {
    throw new TypeError('El contenido de la migración debe ser una cadena de texto.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const archivo =
    typeof opciones.archivo === 'string' && opciones.archivo.trim() !== ''
      ? normalizarRutaPosix(opciones.archivo.trim())
      : 'migracion.sql';
  const exigirRollback = opciones.exigirRollback ?? true;
  if (typeof exigirRollback !== 'boolean') {
    throw new TypeError('exigirRollback debe ser un booleano.');
  }
  const respetarSupresiones = opciones.respetarSupresiones ?? true;
  if (typeof respetarSupresiones !== 'boolean') {
    throw new TypeError('respetarSupresiones debe ser un booleano.');
  }

  const reglasDesactivadas = new Set(
    normalizarListaStrings(opciones.reglasDesactivadas, 'reglasDesactivadas').map((r) => r.toUpperCase())
  );
  const supresiones = respetarSupresiones ? extraerSupresionesPorLinea(contenido) : null;

  const hallazgosBrutos = [];
  function registrarHallazgo({ regla, severidad, penalizacion, linea = 1, ubicacion, detalle, evidencia }) {
    if (reglasDesactivadas.has(regla)) return;
    if (estaSuprimido(supresiones, linea, regla)) return;
    const def = REGLAS_MIGRACIONES[regla];
    hallazgosBrutos.push({
      regla,
      nombreRegla: def.nombre,
      categoria: def.categoria,
      severidad: severidad ?? def.severidad,
      penalizacion: penalizacion ?? def.penalizacion,
      archivo,
      linea,
      ubicacion: ubicacion ?? `${archivo}:${linea}`,
      detalle,
      evidencia: evidencia ?? null,
      sugerencia: def.sugerencia,
    });
  }

  const lineasTotales = contenido.length === 0 ? 0 : contenido.split(/\r?\n/).length;

  if (esMigracionJs(contenido, archivo)) {
    const resJs = auditarMigracionJs(contenido, {
      origen: archivo,
      exigirRollback,
      registrarHallazgo,
    });
    const resumen = finalizarHallazgos(hallazgosBrutos);
    return {
      archivo,
      tipo: resJs.tipo,
      tieneRollback: resJs.tieneRollback,
      exigirRollback,
      ...resumen,
      metricas: {
        totalSentenciasUp: resJs.totalSentenciasUp,
        totalSentenciasDown: resJs.totalSentenciasDown,
        lineasTotales,
        archivosAuditados: 1,
      },
    };
  }

  // Detección de credenciales literales antes de enmascarar cadenas `'...'`
  const lineasCrudas = contenido.split(/\r?\n/);
  for (let idx = 0; idx < lineasCrudas.length; idx += 1) {
    const l = lineasCrudas[idx];
    if (/^\s*--/.test(l)) continue;
    if (/\b(?:IDENTIFIED\s+BY|WITH\s+(?:ENCRYPTED\s+)?PASSWORD)\s+['"][^'"]+['"]/i.test(l)) {
      registrarHallazgo({
        regla: 'MIG006',
        severidad: 'critica',
        penalizacion: 22,
        linea: idx + 1,
        ubicacion: `${archivo}:${idx + 1}`,
        detalle: 'Credencial o contraseña literal embebida en sentencia SQL de migración.',
        evidencia: l.trim().replace(/(['"])[^'"]+\1/g, '$1[REDACTADO]$1').slice(0, 140),
      });
    }
  }

  const { sanitizado, marcadores } = escanearSqlSanitizado(contenido, 1);
  const marcadorDown = marcadores.find((m) => m.tipo === 'down') ?? null;

  let textoUp = sanitizado;
  let textoDown = '';
  let lineaBaseDown = 1;

  if (marcadorDown) {
    const lineasSan = sanitizado.split('\n');
    textoUp = lineasSan.slice(0, marcadorDown.linea - 1).join('\n');
    textoDown = lineasSan.slice(marcadorDown.linea).join('\n');
    lineaBaseDown = marcadorDown.linea + 1;
  }

  const sentenciasUp = dividirSentenciasSqlConLinea(textoUp, 1);
  const sentenciasDown = marcadorDown ? dividirSentenciasSqlConLinea(textoDown, lineaBaseDown) : [];
  const tieneRollback = Boolean(marcadorDown && sentenciasDown.length > 0);

  if (sentenciasUp.length === 0 && sentenciasDown.length === 0) {
    registrarHallazgo({
      regla: 'MIG006',
      severidad: 'media',
      penalizacion: 12,
      linea: 1,
      ubicacion: `${archivo}:1`,
      detalle: 'El archivo de migración SQL está vacío o no contiene sentencias ejecutables.',
      evidencia: null,
    });
  } else if (exigirRollback && !tieneRollback) {
    registrarHallazgo({
      regla: 'MIG003',
      linea: marcadorDown ? marcadorDown.linea : 1,
      ubicacion: `${archivo}:${marcadorDown ? marcadorDown.linea : 1}`,
      detalle: marcadorDown
        ? 'Se declaró marcador -- down pero la sección de rollback no contiene sentencias ejecutables.'
        : 'La migración SQL carece de sección de reversión (-- down / -- +goose Down / -- migrate:down).',
      evidencia: marcadorDown ? '-- down (vacío)' : 'sin sección -- down',
    });
  }

  auditarListaSentenciasSql({ sentencias: sentenciasUp, fase: 'up', origen: archivo, registrarHallazgo });
  if (sentenciasDown.length > 0) {
    auditarListaSentenciasSql({
      sentencias: sentenciasDown,
      fase: 'down',
      origen: archivo,
      registrarHallazgo,
    });
  }

  const resumen = finalizarHallazgos(hallazgosBrutos);
  return {
    archivo,
    tipo: 'sql',
    tieneRollback,
    exigirRollback,
    ...resumen,
    metricas: {
      totalSentenciasUp: sentenciasUp.length,
      totalSentenciasDown: sentenciasDown.length,
      lineasTotales,
      archivosAuditados: 1,
    },
  };
}

/**
 * Lee y audita un archivo individual de migración desde disco.
 *
 * @param {string} rutaArchivo
 * @param {object} [opciones]
 */
export function auditarArchivoMigracion(rutaArchivo, opciones = {}) {
  if (typeof rutaArchivo !== 'string' || rutaArchivo.trim() === '') {
    throw new TypeError('rutaArchivo debe ser una cadena de ruta no vacía.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const rutaAbs = resolve(rutaArchivo);
  if (!existsSyncOrStat(rutaAbs)) {
    throw new Error(`No se encontró el archivo de migración: "${rutaArchivo}".`);
  }
  const info = statSync(rutaAbs);
  if (!info.isFile()) {
    throw new RangeError(`La ruta especificada no es un archivo regular: "${rutaArchivo}".`);
  }

  const buffer = readFileSync(rutaAbs);
  const nombreArchivo = opciones.archivo ?? normalizarRutaPosix(rutaArchivo);
  if (esBufferBinario(buffer)) {
    return {
      archivo: nombreArchivo,
      omitidoPorBinario: true,
      tipo: 'binario',
      tieneRollback: false,
      exigirRollback: opciones.exigirRollback ?? true,
      ...finalizarHallazgos([]),
      metricas: {
        totalSentenciasUp: 0,
        totalSentenciasDown: 0,
        lineasTotales: 0,
        archivosAuditados: 0,
      },
    };
  }

  return auditarMigracion(buffer.toString('utf8'), {
    ...opciones,
    archivo: nombreArchivo,
  });
}

function existsSyncOrStat(rutaAbs) {
  try {
    statSync(rutaAbs);
    return true;
  } catch {
    return false;
  }
}

function extraerPrefijoVersionArchivo(nombreArchivo) {
  const base = basename(nombreArchivo);
  const match = /^(?:[Vv])?(\d{1,14})(?:__|[_.-])/.exec(base);
  return match ? match[1] : null;
}

/**
 * Audita recursivamente un directorio de migraciones (`.sql`, `.js`, `.mjs`, `.cjs`, `.ts`),
 * detectando también colisiones de prefijos de versión (`MIG006`).
 *
 * @param {string} rutaDirectorio
 * @param {object} [opciones]
 */
export function auditarDirectorioMigraciones(rutaDirectorio, opciones = {}) {
  if (typeof rutaDirectorio !== 'string' || rutaDirectorio.trim() === '') {
    throw new TypeError('rutaDirectorio debe ser una cadena de ruta no vacía.');
  }
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }

  const {
    directoriosIgnorados = [],
    extensionesIncluidas = EXTENSIONES_MIGRACION_DEFECTO,
    ...opcionesAuditoria
  } = opciones;

  const dirsIgnorados = new Set([
    ...DIRECTORIOS_IGNORADOS_DEFECTO,
    ...normalizarListaStrings(directoriosIgnorados, 'directoriosIgnorados'),
  ]);
  const exts = new Set(
    normalizarListaStrings(extensionesIncluidas, 'extensionesIncluidas').map((e) =>
      e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`
    )
  );

  const raizAbs = resolve(rutaDirectorio);
  if (!existsSyncOrStat(raizAbs)) {
    throw new Error(`El directorio especificado no existe: "${rutaDirectorio}".`);
  }
  const infoRaiz = statSync(raizAbs);
  if (!infoRaiz.isDirectory()) {
    throw new RangeError(`La ruta especificada no es un directorio: "${rutaDirectorio}".`);
  }

  const archivos = [];
  function explorar(dirActual) {
    const entradas = readdirSync(dirActual, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const ent of entradas) {
      const rutaAbs = join(dirActual, ent.name);
      if (ent.isDirectory()) {
        if (!dirsIgnorados.has(ent.name)) explorar(rutaAbs);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = extname(ent.name).toLowerCase();
      if (exts.has(ext)) {
        archivos.push({
          rutaAbs,
          relPosix: normalizarRutaPosix(relative(raizAbs, rutaAbs)),
        });
      }
    }
  }
  explorar(raizAbs);

  const reportes = [];
  const hallazgosTotales = [];
  const versionesVistas = new Map();
  const reglasDesactivadas = new Set(
    normalizarListaStrings(opcionesAuditoria.reglasDesactivadas, 'reglasDesactivadas').map((r) =>
      r.toUpperCase()
    )
  );

  let totalSentenciasUp = 0;
  let totalSentenciasDown = 0;
  let lineasTotales = 0;

  for (const item of archivos) {
    const rep = auditarArchivoMigracion(item.rutaAbs, {
      ...opcionesAuditoria,
      archivo: item.relPosix,
    });
    if (rep.omitidoPorBinario) continue;

    reportes.push(rep);
    hallazgosTotales.push(...rep.hallazgos);
    totalSentenciasUp += rep.metricas.totalSentenciasUp;
    totalSentenciasDown += rep.metricas.totalSentenciasDown;
    lineasTotales += rep.metricas.lineasTotales;

    const prefijo = extraerPrefijoVersionArchivo(item.relPosix);
    if (prefijo !== null && !reglasDesactivadas.has('MIG006')) {
      if (versionesVistas.has(prefijo)) {
        const previo = versionesVistas.get(prefijo);
        hallazgosTotales.push({
          regla: 'MIG006',
          nombreRegla: REGLAS_MIGRACIONES.MIG006.nombre,
          categoria: REGLAS_MIGRACIONES.MIG006.categoria,
          severidad: 'alta',
          penalizacion: 15,
          archivo: item.relPosix,
          linea: 1,
          ubicacion: `${item.relPosix}:1`,
          detalle: `Colisión de prefijo de versión "${prefijo}" entre "${item.relPosix}" y "${previo}".`,
          evidencia: `${prefijo} (${previo} vs ${item.relPosix})`,
          sugerencia: REGLAS_MIGRACIONES.MIG006.sugerencia,
        });
      } else {
        versionesVistas.set(prefijo, item.relPosix);
      }
    }
  }

  const resumen = finalizarHallazgos(hallazgosTotales);
  return {
    directorio: normalizarRutaPosix(rutaDirectorio),
    exigirRollback: opcionesAuditoria.exigirRollback ?? true,
    ...resumen,
    metricas: {
      totalSentenciasUp,
      totalSentenciasDown,
      lineasTotales,
      archivosAuditados: reportes.length,
    },
    archivos: reportes.map((r) => ({
      archivo: r.archivo,
      tipo: r.tipo,
      tieneRollback: r.tieneRollback,
      puntajeMigraciones: r.puntajeMigraciones,
      resumenHallazgos: r.resumenHallazgos,
    })),
  };
}

/**
 * Evalúa la compuerta bloqueante CI de seguridad y confiabilidad de migraciones.
 *
 * @param {string | object} entrada SQL/JS crudo, reporte ya auditado o descriptor `{ contenido | archivo | directorio }`
 * @param {object} [opciones]
 */
export function evaluarCompuertaMigraciones(entrada, opciones = {}) {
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
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  let reporte;
  if (typeof entrada === 'string') {
    reporte = auditarMigracion(entrada, opcionesAuditoria);
  } else if (esObjetoPlano(entrada)) {
    const esReporteAuditado =
      typeof entrada.puntajeMigraciones === 'number' &&
      esObjetoPlano(entrada.resumenHallazgos) &&
      Array.isArray(entrada.hallazgos);

    if (esReporteAuditado) {
      reporte = entrada;
    } else if (typeof entrada.directorio === 'string') {
      reporte = auditarDirectorioMigraciones(entrada.directorio, opcionesAuditoria);
    } else if (typeof entrada.archivo === 'string') {
      reporte = auditarArchivoMigracion(entrada.archivo, opcionesAuditoria);
    } else if (typeof entrada.contenido === 'string') {
      reporte = auditarMigracion(entrada.contenido, opcionesAuditoria);
    } else if (typeof entrada.sql === 'string') {
      reporte = auditarMigracion(entrada.sql, opcionesAuditoria);
    } else {
      throw new TypeError(
        'Objeto de entrada no reconocido para evaluarCompuertaMigraciones: se esperaba reporte auditado o { contenido | sql | archivo | directorio }.'
      );
    }
  } else {
    throw new TypeError(
      'Se requiere texto SQL/JS, reporte auditado o descriptor válido para evaluarCompuertaMigraciones.'
    );
  }

  const violaciones = [];

  if (reporte.puntajeMigraciones < puntajeMinimo) {
    violaciones.push(
      `Puntaje de migraciones (${reporte.puntajeMigraciones}/100) inferior al mínimo requerido (${puntajeMinimo}/100).`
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

  return {
    aprobada: violaciones.length === 0,
    puntaje: reporte.puntajeMigraciones,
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
    },
    reporte,
  };
}

/**
 * Formatea en Markdown un reporte de auditoría de migraciones y opcionalmente el resultado
 * de su compuerta CI (`evaluarCompuertaMigraciones`).
 *
 * Admite tanto `formatearReporteMigracionesMarkdown(reporte, compuerta)` como
 * `formatearReporteMigracionesMarkdown(evaluacionCompuerta)` o `(reporte)`.
 *
 * @param {object} entrada
 * @param {object | null} [compuerta]
 * @returns {string}
 */
export function formatearReporteMigracionesMarkdown(entrada, compuerta = null) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError(
      'Se requiere un reporte o evaluación de compuerta de migraciones válido para formatear Markdown.'
    );
  }

  const esEvaluacionDirecta =
    compuerta === null && Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.reporte);

  const reporte = esEvaluacionDirecta ? entrada.reporte : entrada;
  const evaluacion = esEvaluacionDirecta ? entrada : compuerta;

  if (!esObjetoPlano(reporte) || !esObjetoPlano(reporte.resumenHallazgos)) {
    throw new TypeError('El objeto recibido no corresponde a un reporte válido de migraciones.');
  }

  if (evaluacion !== null && (!esObjetoPlano(evaluacion) || typeof evaluacion.aprobada !== 'boolean')) {
    throw new TypeError(
      'El segundo argumento compuerta debe ser una evaluación válida de evaluarCompuertaMigraciones.'
    );
  }

  const estado = evaluacion
    ? evaluacion.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.resumenHallazgos.criticas === 0 && reporte.resumenHallazgos.altas === 0
      ? 'SEGURA'
      : 'CON RIESGOS';

  const met = reporte.metricas ?? {};
  const reglas = reporte.conteoPorRegla ?? {};

  const lineas = [`## Auditoría de Migraciones SQL/Esquema — **${estado}**`, ''];

  if (typeof reporte.directorio === 'string') {
    lineas.push(`- **Directorio:** \`${reporte.directorio}\` (${met.archivosAuditados ?? 0} archivo(s))`);
  } else {
    lineas.push(
      `- **Archivo:** \`${reporte.archivo ?? 'migracion.sql'}\` · **Rollback:** ${reporte.tieneRollback ? 'presente' : 'ausente'}`
    );
  }

  lineas.push(
    `- **Sentencias:** ${met.totalSentenciasUp ?? 0} UP · ${met.totalSentenciasDown ?? 0} DOWN`,
    `- **Puntaje de Migraciones:** ${reporte.puntajeMigraciones}/100 (${reporte.clasificacion})`,
    `- **Hallazgos:** ${reporte.resumenHallazgos.total} (${reporte.resumenHallazgos.criticas} críticas · ${reporte.resumenHallazgos.altas} altas · ${reporte.resumenHallazgos.medias} medias · ${reporte.resumenHallazgos.bajas} bajas)`,
    `- **Por Regla:** MIG001=${reglas.MIG001 ?? 0} · MIG002=${reglas.MIG002 ?? 0} · MIG003=${reglas.MIG003 ?? 0} · MIG004=${reglas.MIG004 ?? 0} · MIG005=${reglas.MIG005 ?? 0} · MIG006=${reglas.MIG006 ?? 0}`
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
      '| Regla | Severidad | Ubicación | Detalle |',
      '|---|---|---|---|'
    );
    for (const h of reporte.hallazgos.slice(0, 40)) {
      const ubicacion = String(h.ubicacion ?? '—').replaceAll('|', '\\|');
      const detalle = String(h.detalle ?? '').replaceAll('|', '\\|');
      lineas.push(`| \`${h.regla}\` | ${h.severidad.toUpperCase()} | \`${ubicacion}\` | ${detalle} |`);
    }
    if (reporte.hallazgos.length > 40) {
      lineas.push('', `_Se muestran los primeros 40 de ${reporte.hallazgos.length} hallazgos totales._`);
    }
  } else {
    lineas.push('', '_No se detectaron riesgos en las migraciones analizadas._');
  }

  return lineas.join('\n');
}

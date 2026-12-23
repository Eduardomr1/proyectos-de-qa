import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGLAS_SQL_MIGRACIONES,
  dividirSentenciasSql,
  auditarSqlMigracion,
  auditarDirectorioSql,
  evaluarCompuertaSqlMigraciones,
  formatearReporteSqlMigracionesMarkdown,
} from '../src/index.js';

const RUTA_CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function correrCli(argumentos) {
  try {
    const stdout = execFileSync(process.execPath, [RUTA_CLI, ...argumentos], {
      encoding: 'utf8',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

describe('auditor-sql-migraciones · Catálogo inmutable y validación de entradas', () => {
  it('expone catálogo congelado REGLAS_SQL_MIGRACIONES (SQL001-SQL007) y rechaza entradas inválidas', () => {
    assert.ok(Object.isFrozen(REGLAS_SQL_MIGRACIONES));
    assert.deepEqual(Object.keys(REGLAS_SQL_MIGRACIONES), [
      'SQL001',
      'SQL002',
      'SQL003',
      'SQL004',
      'SQL005',
      'SQL006',
      'SQL007',
    ]);

    for (const regla of Object.values(REGLAS_SQL_MIGRACIONES)) {
      assert.ok(Object.isFrozen(regla));
      assert.equal(typeof regla.id, 'string');
      assert.equal(typeof regla.nombre, 'string');
      assert.equal(typeof regla.categoria, 'string');
      assert.equal(typeof regla.severidad, 'string');
      assert.equal(typeof regla.penalizacion, 'number');
      assert.equal(typeof regla.descripcion, 'string');
      assert.equal(typeof regla.sugerencia, 'string');
    }

    assert.equal(REGLAS_SQL_MIGRACIONES.SQL001.severidad, 'critica');
    assert.equal(REGLAS_SQL_MIGRACIONES.SQL002.severidad, 'alta');
    assert.equal(REGLAS_SQL_MIGRACIONES.SQL003.severidad, 'alta');
    assert.equal(REGLAS_SQL_MIGRACIONES.SQL004.severidad, 'alta');
    assert.equal(REGLAS_SQL_MIGRACIONES.SQL005.severidad, 'critica');
    assert.equal(REGLAS_SQL_MIGRACIONES.SQL006.severidad, 'media');
    assert.equal(REGLAS_SQL_MIGRACIONES.SQL007.severidad, 'critica');

    assert.throws(() => dividirSentenciasSql(null), TypeError);
    assert.throws(() => auditarSqlMigracion(null), TypeError);
    assert.throws(() => auditarSqlMigracion({}), TypeError);
    assert.throws(
      () => auditarSqlMigracion({ sql: 'SELECT 1;', opciones: { motor: 'oracle' } }),
      RangeError
    );
    assert.throws(
      () => auditarSqlMigracion({ archivo: 'no-existe-migracion-9999.sql' }),
      Error
    );
    assert.throws(() => auditarDirectorioSql(''), TypeError);
    assert.throws(() => auditarDirectorioSql('directorio-inexistente-sql-9999'), Error);
    assert.throws(() => evaluarCompuertaSqlMigraciones(null), TypeError);
    assert.throws(
      () =>
        evaluarCompuertaSqlMigraciones(auditarSqlMigracion({ sql: 'SELECT 1;' }), {
          puntajeMinimo: 120,
        }),
      RangeError
    );
    assert.throws(
      () =>
        evaluarCompuertaSqlMigraciones(auditarSqlMigracion({ sql: 'SELECT 1;' }), {
          severidadMaxima: 'extrema',
        }),
      RangeError
    );
    assert.throws(() => formatearReporteSqlMigracionesMarkdown(null), TypeError);
  });
});

describe('auditor-sql-migraciones · dividirSentenciasSql (comillas, comentarios y bloques UP/DOWN)', () => {
  it('divide sentencias respetando cadenas, comillas escapadas, dollar-quotes y comentarios anidados', () => {
    const sql = [
      '-- +goose Up',
      '/* comentario con ; y /* bloque anidado ; */ fin */',
      "INSERT INTO logs (mensaje) VALUES ('hola; ''mundo''; -- no es comentario');",
      'CREATE FUNCTION fn_ping() RETURNS void AS $$',
      'BEGIN',
      "  PERFORM 'interno; no dividir';",
      'END;',
      '$$ LANGUAGE plpgsql;',
      '-- +goose Down',
      'DROP FUNCTION IF EXISTS fn_ping();',
      'DELETE FROM logs WHERE id = 1',
    ].join('\n');

    const sentencias = dividirSentenciasSql(sql);
    assert.equal(sentencias.length, 4);

    assert.deepEqual(
      sentencias.map((s) => ({ indice: s.indice, linea: s.linea, bloque: s.bloque })),
      [
        { indice: 1, linea: 3, bloque: 'up' },
        { indice: 2, linea: 4, bloque: 'up' },
        { indice: 3, linea: 10, bloque: 'down' },
        { indice: 4, linea: 11, bloque: 'down' },
      ]
    );
    assert.ok(sentencias[0].sql.includes("'hola; ''mundo''; -- no es comentario'"));
    assert.ok(sentencias[1].sql.includes("PERFORM 'interno; no dividir';"));
    assert.equal(sentencias[2].sql, 'DROP FUNCTION IF EXISTS fn_ping()');
    assert.equal(sentencias[3].sql, 'DELETE FROM logs WHERE id = 1');
  });

  it('reconoce marcadores -- UP / -- DOWN y -- migrate:down sin confundir comentarios comunes', () => {
    const sql = [
      '-- update de catalogo inicial',
      'CREATE TABLE tareas (id INT PRIMARY KEY);',
      '-- migrate:down',
      'DROP TABLE IF EXISTS tareas;',
    ].join('\n');

    const sentencias = dividirSentenciasSql(sql);
    assert.equal(sentencias.length, 2);
    assert.equal(sentencias[0].bloque, 'up');
    assert.equal(sentencias[1].bloque, 'down');
  });
});

describe('auditor-sql-migraciones · Reglas SQL001 a SQL007 y supresiones', () => {
  it('SQL001: detecta operaciones destructivas en UP, las permite en DOWN y respeta supresión controlada', () => {
    const sqlDestructivo = `
      BEGIN;
      DROP TABLE sesiones_legacy;
      DROP SCHEMA reportes_v1;
      DROP DATABASE pruebas_tmp;
      TRUNCATE TABLE auditoria_eventos;
      ALTER TABLE usuarios DROP COLUMN telefono_antiguo;
      COMMIT;
    `;
    const reporte = auditarSqlMigracion({ sql: sqlDestructivo, archivo: '001_destructivo.sql' });
    assert.equal(reporte.conteoPorRegla.SQL001, 5);
    assert.equal(reporte.resumenHallazgos.criticas, 5);

    const sqlConDownYSupresion = `
      -- UP
      BEGIN;
      CREATE TABLE sesiones (id SERIAL PRIMARY KEY);
      -- qa-sql-ignore: SQL001
      DROP TABLE temporal_obsoleta;
      /* qa-sql-ignore: SQL001 */
      ALTER TABLE sesiones DROP COLUMN col_tmp;
      COMMIT;

      -- DOWN
      DROP TABLE IF EXISTS sesiones;
      ALTER TABLE usuarios DROP COLUMN IF EXISTS extra;
    `;
    const reporteSeguro = auditarSqlMigracion({ sql: sqlConDownYSupresion });
    assert.equal(reporteSeguro.conteoPorRegla.SQL001, 0);
    assert.equal(reporteSeguro.metricas.supresionesAplicadas, 2);
    assert.equal(reporteSeguro.puntajeSql, 100);
  });

  it('SQL002: detecta ADD COLUMN NOT NULL sin DEFAULT y evita falsos positivos con DEFAULT o CHECK', () => {
    const sql = `
      BEGIN;
      ALTER TABLE "public"."usuarios"
        ADD COLUMN telefono VARCHAR(20) NOT NULL DEFAULT '',
        ADD COLUMN documento VARCHAR(30) NOT NULL,
        ADD COLUMN notas TEXT CHECK (notas IS NOT NULL),
        ADD CONSTRAINT chk_doc CHECK (documento IS NOT NULL);
      ALTER TABLE pedidos ADD estado VARCHAR(20) NOT NULL;
      COMMIT;
    `;

    const reporte = auditarSqlMigracion({ sql });
    assert.equal(reporte.conteoPorRegla.SQL002, 2);
    assert.equal(reporte.resumenHallazgos.altas, 2);
    assert.ok(reporte.hallazgos.every((h) => h.regla === 'SQL002'));
  });

  it('SQL003: exige CONCURRENTLY en postgres y generico, pero omite la regla en mysql y sqlite', () => {
    const sqlBloqueante = `
      CREATE INDEX idx_usuarios_email ON usuarios (email);
      CREATE UNIQUE INDEX idx_usuarios_slug ON usuarios (slug);
    `;
    const repPg = auditarSqlMigracion({ sql: sqlBloqueante, opciones: { motor: 'postgres' } });
    assert.equal(repPg.conteoPorRegla.SQL003, 2);

    const repGenerico = auditarSqlMigracion({ sql: sqlBloqueante, opciones: { motor: 'generico' } });
    assert.equal(repGenerico.conteoPorRegla.SQL003, 2);

    const repMysql = auditarSqlMigracion({
      sql: 'BEGIN;\n' + sqlBloqueante + '\nCOMMIT;',
      opciones: { motor: 'mysql' },
    });
    assert.equal(repMysql.conteoPorRegla.SQL003, 0);
    assert.equal(repMysql.puntajeSql, 100);

    const repSqlite = auditarSqlMigracion({
      sql: 'BEGIN;\n' + sqlBloqueante + '\nCOMMIT;',
      opciones: { motor: 'sqlite' },
    });
    assert.equal(repSqlite.conteoPorRegla.SQL003, 0);
    assert.equal(repSqlite.puntajeSql, 100);

    const sqlConcurrent = `
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_usuarios_email ON usuarios (email);
      CREATE UNIQUE INDEX CONCURRENTLY idx_usuarios_slug ON usuarios (slug);
    `;
    const repOk = auditarSqlMigracion({ sql: sqlConcurrent, opciones: { motor: 'postgres' } });
    assert.equal(repOk.conteoPorRegla.SQL003, 0);
    assert.equal(repOk.conteoPorRegla.SQL006, 0);
    assert.equal(repOk.puntajeSql, 100);
  });

  it('SQL004: detecta ALTER COLUMN ... TYPE, SET DATA TYPE y MODIFY COLUMN sin afectar SET DEFAULT', () => {
    const sql = `
      BEGIN;
      ALTER TABLE pagos ALTER COLUMN monto TYPE NUMERIC(14, 2);
      ALTER TABLE pagos ALTER COLUMN codigo SET DATA TYPE VARCHAR(64);
      ALTER TABLE pagos MODIFY COLUMN descripcion TEXT NOT NULL;
      ALTER TABLE pagos ALTER COLUMN estado SET DEFAULT 'pendiente';
      ALTER TABLE pagos ALTER COLUMN nota DROP NOT NULL;
      COMMIT;
    `;

    const reporte = auditarSqlMigracion({ sql });
    assert.equal(reporte.conteoPorRegla.SQL004, 3);
    assert.equal(reporte.resumenHallazgos.total, 3);
  });

  it('SQL005: detecta UPDATE y DELETE sin WHERE de nivel superior incluso con subconsultas o CTEs', () => {
    const sql = `
      BEGIN;
      UPDATE usuarios SET activo = false;
      UPDATE usuarios SET rol = (SELECT nombre FROM roles WHERE id = 1);
      DELETE FROM sesiones;
      WITH expiradas AS (SELECT id FROM tokens WHERE expira < NOW())
      DELETE FROM tokens;
      UPDATE usuarios SET activo = true WHERE id = 10;
      DELETE FROM sesiones WHERE expirada = true;
      CREATE TABLE hijos (
        id INT PRIMARY KEY,
        padre_id INT REFERENCES padres(id) ON DELETE CASCADE ON UPDATE CASCADE
      );
      COMMIT;
    `;

    const reporte = auditarSqlMigracion({ sql });
    assert.equal(reporte.conteoPorRegla.SQL005, 4);
    assert.equal(reporte.resumenHallazgos.criticas, 4);
  });

  it('SQL006: detecta múltiples DDL/DML fuera de BEGIN/COMMIT y ausencia de rollback cuando requerirRollback es true', () => {
    const sqlSinTxNiRollback = `
      CREATE TABLE proyectos (id SERIAL PRIMARY KEY);
      ALTER TABLE proyectos ADD COLUMN nombre TEXT DEFAULT '';
    `;
    const repAmbas = auditarSqlMigracion({
      sql: sqlSinTxNiRollback,
      opciones: { requerirRollback: true },
    });
    assert.equal(repAmbas.conteoPorRegla.SQL006, 2);
    assert.equal(repAmbas.resumenHallazgos.medias, 2);

    // BEGIN sin COMMIT tampoco cuenta como bloque transaccional cerrado
    const sqlBeginSinCommit = `
      BEGIN;
      CREATE TABLE a (id INT);
      CREATE TABLE b (id INT);
    `;
    const repSinCommit = auditarSqlMigracion({ sql: sqlBeginSinCommit });
    assert.equal(repSinCommit.conteoPorRegla.SQL006, 1);

    // Con BEGIN/COMMIT y -- DOWN ejecutable aprueba al 100
    const sqlLimpio = `
      -- UP
      BEGIN;
      CREATE TABLE proyectos (id SERIAL PRIMARY KEY);
      ALTER TABLE proyectos ADD COLUMN nombre TEXT NOT NULL DEFAULT '';
      COMMIT;

      -- DOWN
      DROP TABLE IF EXISTS proyectos;
    `;
    const repLimpio = auditarSqlMigracion({
      sql: sqlLimpio,
      opciones: { requerirRollback: true },
    });
    assert.equal(repLimpio.conteoPorRegla.SQL006, 0);
    assert.equal(repLimpio.puntajeSql, 100);
    assert.equal(repLimpio.metricas.tieneTransaccion, true);
    assert.equal(repLimpio.metricas.tieneBloqueDown, true);

    // Supresión en archivo para SQL006
    const sqlSuprimido = `
      -- qa-sql-ignore: SQL006
      CREATE TABLE uno (id INT);
      CREATE TABLE dos (id INT);
    `;
    const repSup = auditarSqlMigracion({
      sql: sqlSuprimido,
      opciones: { requerirRollback: true },
    });
    assert.equal(repSup.conteoPorRegla.SQL006, 0);
    assert.equal(repSup.metricas.supresionesAplicadas, 2);
  });

  it('SQL007: detecta contraseñas literales en DDL/DCL, enmascara secreto y no falla en comentarios ni cadenas', () => {
    const sqlConSecretos = `
      BEGIN;
      CREATE USER app_svc IDENTIFIED BY 'ClaveSuperSecreta123!';
      ALTER USER app_admin WITH PASSWORD 'OtraClaveEnTextoPlano';
      GRANT ALL PRIVILEGES ON db.* TO 'reportes'@'%' IDENTIFIED BY 'PassGrant999';
      COMMIT;
    `;
    const reporte = auditarSqlMigracion({ sql: sqlConSecretos });
    assert.equal(reporte.conteoPorRegla.SQL007, 3);
    assert.equal(reporte.resumenHallazgos.criticas, 3);
    for (const h of reporte.hallazgos) {
      assert.ok(!h.fragmento.includes('ClaveSuperSecreta123!'));
      assert.ok(!h.fragmento.includes('OtraClaveEnTextoPlano'));
      assert.ok(!h.fragmento.includes('PassGrant999'));
      assert.ok(h.fragmento.includes("'***'"));
    }

    // Comentarios y cadenas de texto jamás deben disparar falsos positivos
    const sqlSoloComentariosYLiterales = `
      -- DROP TABLE usuarios;
      /* TRUNCATE TABLE pagos; ALTER USER root WITH PASSWORD 'falsa'; */
      INSERT INTO documentacion (contenido)
      VALUES ('DROP TABLE usuarios; UPDATE clientes SET saldo = 0; ALTER USER admin WITH PASSWORD ''ejemplo''');
    `;
    const repSinFalsos = auditarSqlMigracion({ sql: sqlSoloComentariosYLiterales });
    assert.equal(repSinFalsos.resumenHallazgos.total, 0);
    assert.equal(repSinFalsos.puntajeSql, 100);
  });

  it('aplica supresión en línea al final de sentencia sin afectar la sentencia siguiente', () => {
    const sql = `
      CREATE INDEX idx_suprimido ON usuarios (email); -- qa-sql-ignore: SQL003
      CREATE INDEX idx_detectado ON usuarios (nombre);
    `;
    const reporte = auditarSqlMigracion({ sql, opciones: { motor: 'postgres' } });
    assert.equal(reporte.conteoPorRegla.SQL003, 1);
    assert.equal(reporte.hallazgos[0].linea, 3);
    assert.equal(reporte.metricas.supresionesAplicadas, 1);
  });
});

describe('auditor-sql-migraciones · auditarDirectorioSql y verificarSecuencia', () => {
  it('escanea archivos .sql en orden determinista y valida secuencia de versiones cuando verificarSecuencia es true', () => {
    const dirTmp = mkdtempSync(join(tmpdir(), 'qa-sql-dir-'));
    try {
      mkdirSync(join(dirTmp, 'node_modules'), { recursive: true });
      writeFileSync(join(dirTmp, 'node_modules', 'ignorado.sql'), 'DROP DATABASE prod;', 'utf8');
      writeFileSync(join(dirTmp, 'README.txt'), 'DROP TABLE no_es_sql;', 'utf8');

      writeFileSync(
        join(dirTmp, '001_init.sql'),
        '-- UP\nCREATE TABLE cuentas (id SERIAL PRIMARY KEY);\n-- DOWN\nDROP TABLE IF EXISTS cuentas;\n',
        'utf8'
      );
      writeFileSync(
        join(dirTmp, '002_indice.sql'),
        '-- UP\nCREATE INDEX CONCURRENTLY idx_cuentas_id ON cuentas (id);\n-- DOWN\nDROP INDEX IF EXISTS idx_cuentas_id;\n',
        'utf8'
      );

      const repOk = auditarDirectorioSql(dirTmp, {
        requerirRollback: true,
        verificarSecuencia: true,
      });
      assert.equal(repOk.archivosAuditados, 2);
      assert.deepEqual(
        repOk.archivos.map((a) => a.archivo),
        ['001_init.sql', '002_indice.sql']
      );
      assert.equal(repOk.secuencia.verificada, true);
      assert.equal(repOk.secuencia.valida, true);
      assert.equal(repOk.puntajeSql, 100);
      assert.equal(repOk.resumenHallazgos.total, 0);

      // Introducir salto (004), duplicado (002_dup) y archivo sin prefijo
      writeFileSync(
        join(dirTmp, '002_duplicado.sql'),
        '-- UP\nCREATE TABLE pagos (id SERIAL PRIMARY KEY);\n-- DOWN\nDROP TABLE IF EXISTS pagos;\n',
        'utf8'
      );
      writeFileSync(
        join(dirTmp, '004_salto.sql'),
        '-- UP\nCREATE TABLE facturas (id SERIAL PRIMARY KEY);\n-- DOWN\nDROP TABLE IF EXISTS facturas;\n',
        'utf8'
      );
      writeFileSync(
        join(dirTmp, 'sin_prefijo.sql'),
        '-- UP\nCREATE TABLE notas (id SERIAL PRIMARY KEY);\n-- DOWN\nDROP TABLE IF EXISTS notas;\n',
        'utf8'
      );

      const repSec = auditarDirectorioSql(dirTmp, {
        requerirRollback: true,
        verificarSecuencia: true,
      });
      assert.equal(repSec.secuencia.valida, false);
      const tipos = repSec.secuencia.problemas.map((p) => p.tipo);
      assert.ok(tipos.includes('version-duplicada'));
      assert.ok(tipos.includes('salto-secuencia'));
      assert.ok(tipos.includes('sin-prefijo-version'));
      assert.equal(repSec.conteoPorRegla.SQL006, 3);

      // Verificar detección de desorden lexicográfico (10_ antes de 2_)
      const dirDesorden = mkdtempSync(join(tmpdir(), 'qa-sql-desorden-'));
      try {
        writeFileSync(join(dirDesorden, '10_decimo.sql'), 'CREATE TABLE t10 (id INT);', 'utf8');
        writeFileSync(join(dirDesorden, '2_segundo.sql'), 'CREATE TABLE t2 (id INT);', 'utf8');
        const repDesorden = auditarDirectorioSql(dirDesorden, { verificarSecuencia: true });
        assert.equal(repDesorden.secuencia.valida, false);
        assert.ok(
          repDesorden.secuencia.problemas.some(
            (p) => p.tipo === 'orden-lexicografico-inconsistente'
          )
        );
      } finally {
        rmSync(dirDesorden, { recursive: true, force: true });
      }
    } finally {
      rmSync(dirTmp, { recursive: true, force: true });
    }
  });
});

describe('auditor-sql-migraciones · Compuerta CI, reporte Markdown e integración CLI', () => {
  it('evalúa compuerta por puntajeMinimo, maxHallazgosCriticos, maxHallazgosAltos y severidadMaxima, y formatea Markdown', () => {
    const reporteLimpio = auditarSqlMigracion({
      sql: '-- UP\nCREATE TABLE ok (id INT);\n-- DOWN\nDROP TABLE ok;',
      archivo: '001_ok.sql',
      opciones: { requerirRollback: true },
    });
    const compOk = evaluarCompuertaSqlMigraciones(reporteLimpio, {
      puntajeMinimo: 90,
      maxHallazgosCriticos: 0,
      maxHallazgosAltos: 0,
      severidadMaxima: 'ninguna',
    });
    assert.equal(compOk.aprobada, true);
    assert.equal(compOk.violaciones.length, 0);

    const mdOk = formatearReporteSqlMigracionesMarkdown(reporteLimpio, compOk);
    assert.ok(mdOk.includes('Auditoría Estática de Migraciones SQL — **APROBADA**'));
    assert.ok(mdOk.includes('No se detectaron riesgos DDL/DML'));

    const reporteConMedia = auditarSqlMigracion({
      sql: 'CREATE TABLE a (id INT);\nCREATE TABLE b (id INT);',
      archivo: '002_sin_tx.sql',
    });
    assert.equal(reporteConMedia.resumenHallazgos.medias, 1);

    // Con severidadMaxima: 'baja', una regla media viola la compuerta aunque puntaje=88 >= 80
    const compSev = evaluarCompuertaSqlMigraciones(reporteConMedia, {
      puntajeMinimo: 80,
      maxHallazgosCriticos: 0,
      maxHallazgosAltos: 0,
      severidadMaxima: 'baja',
    });
    assert.equal(compSev.aprobada, false);
    assert.ok(compSev.violaciones.some((v) => v.includes('severidad máxima permitida (baja)')));

    // Formateo de 1 argumento recibiendo la compuerta directamente
    const mdRechazada = formatearReporteSqlMigracionesMarkdown(compSev);
    assert.ok(mdRechazada.includes('RECHAZADA'));
    assert.ok(mdRechazada.includes('Violaciones de Compuerta'));
    assert.ok(mdRechazada.includes('`SQL006`'));
  });

  it('CLI auditar-sql soporta --archivo, --ruta, --motor, --requerir-rollback, --formato y --compuerta', () => {
    const dirTmp = mkdtempSync(join(tmpdir(), 'qa-sql-cli-'));
    try {
      const rutaLimpia = join(dirTmp, '001_segura.sql');
      writeFileSync(
        rutaLimpia,
        [
          '-- UP',
          'BEGIN;',
          'CREATE TABLE clientes (id SERIAL PRIMARY KEY, email VARCHAR(255) NOT NULL DEFAULT \'\');',
          'COMMIT;',
          '-- DOWN',
          'DROP TABLE IF EXISTS clientes;',
        ].join('\n'),
        'utf8'
      );

      const rutaRiesgosa = join(dirTmp, '002_riesgosa.sql');
      writeFileSync(
        rutaRiesgosa,
        [
          'CREATE INDEX idx_clientes_email ON clientes (email);',
          'DELETE FROM clientes;',
          "ALTER USER app WITH PASSWORD 'supersecret';",
        ].join('\n'),
        'utf8'
      );

      const rutaSoloIndice = join(dirTmp, '003_indice.sql');
      writeFileSync(
        rutaSoloIndice,
        'CREATE INDEX idx_clientes_email ON clientes (email);\n',
        'utf8'
      );

      // 1. Archivo limpio con --compuerta -> exit 0
      const resOk = correrCli([
        'auditar-sql',
        '--archivo',
        rutaLimpia,
        '--requerir-rollback',
        '--puntaje-minimo',
        '90',
        '--compuerta',
      ]);
      assert.equal(resOk.status, 0, resOk.stderr);
      const jsonOk = JSON.parse(resOk.stdout);
      assert.equal(jsonOk.aprobada, true);
      assert.equal(jsonOk.puntaje, 100);

      // 2. Archivo riesgoso SIN --compuerta -> exit 0 con reporte JSON
      const resSinComp = correrCli(['auditar-sql', '--archivo', rutaRiesgosa, '--formato', 'json']);
      assert.equal(resSinComp.status, 0, resSinComp.stderr);
      const repJson = JSON.parse(resSinComp.stdout);
      assert.equal(repJson.conteoPorRegla.SQL003, 1);
      assert.equal(repJson.conteoPorRegla.SQL005, 1);
      assert.equal(repJson.conteoPorRegla.SQL007, 1);

      // 3. Archivo riesgoso CON --compuerta y --formato markdown -> exit 1
      const resFailMd = correrCli([
        'auditar-sql',
        '--archivo',
        rutaRiesgosa,
        '--formato',
        'markdown',
        '--compuerta',
      ]);
      assert.equal(resFailMd.status, 1);
      assert.ok(resFailMd.stdout.includes('RECHAZADA'));
      assert.ok(resFailMd.stdout.includes('SQL005'));
      assert.ok(resFailMd.stdout.includes('SQL007'));

      // 4. Motor sqlite omite SQL003 y aprueba compuerta
      const resSqlite = correrCli([
        'auditar-sql',
        '--archivo',
        rutaSoloIndice,
        '--motor',
        'sqlite',
        '--compuerta',
      ]);
      assert.equal(resSqlite.status, 0, resSqlite.stderr);
      assert.equal(JSON.parse(resSqlite.stdout).aprobada, true);

      // 5. --requerir-rollback sobre archivo sin -- DOWN bloquea cuando puntaje-minimo es 95
      const resSinRollback = correrCli([
        'auditar-sql',
        '--archivo',
        rutaSoloIndice,
        '--motor',
        'sqlite',
        '--requerir-rollback',
        '--puntaje-minimo',
        '95',
        '--compuerta',
      ]);
      assert.equal(resSinRollback.status, 1);
      assert.equal(JSON.parse(resSinRollback.stdout).aprobada, false);

      // 6. --ruta apuntando a directorio completo con --compuerta
      const resDir = correrCli([
        'auditar-sql',
        '--ruta',
        dirTmp,
        '--verificar-secuencia',
        '--formato',
        'markdown',
        '--compuerta',
      ]);
      assert.equal(resDir.status, 1);
      assert.ok(resDir.stdout.includes('Archivos SQL auditados:** 3'));
      assert.ok(resDir.stdout.includes('Secuencia de versiones:** válida'));

      // 7. Errores de uso CLI -> exit 1
      const resSinArgs = correrCli(['auditar-sql']);
      assert.equal(resSinArgs.status, 1);
      assert.ok(resSinArgs.stderr.includes('--ruta'));

      const resMotorInvalido = correrCli([
        'auditar-sql',
        '--archivo',
        rutaLimpia,
        '--motor',
        'mssql',
      ]);
      assert.equal(resMotorInvalido.status, 1);
      assert.ok(resMotorInvalido.stderr.includes('Motor SQL no soportado'));
    } finally {
      rmSync(dirTmp, { recursive: true, force: true });
    }
  });
});

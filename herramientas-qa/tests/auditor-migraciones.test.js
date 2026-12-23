import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REGLAS_MIGRACIONES,
  auditarMigracion,
  auditarArchivoMigracion,
  auditarDirectorioMigraciones,
  evaluarCompuertaMigraciones,
  formatearReporteMigracionesMarkdown,
} from '../src/index.js';

const SQL_MIGRACION_SEGURA = `
-- up
CREATE TABLE IF NOT EXISTS ordenes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cliente_id BIGINT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente',
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ordenes_cliente ON ordenes (cliente_id);

-- down
DROP INDEX CONCURRENTLY IF EXISTS idx_ordenes_cliente;
DROP TABLE IF EXISTS ordenes;
`;

const JS_MIGRACION_SEGURA = `
export async function up(knex) {
  await knex.schema.createTableIfNotExists('sesiones_api', (table) => {
    table.bigIncrements('id').primary();
    table.text('token_hash').notNullable();
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('sesiones_api');
}
`;

describe('auditor-migraciones · Catálogo, Validación y Migraciones Seguras', () => {
  it('expone catálogo inmutable REGLAS_MIGRACIONES (MIG001-MIG006) y valida tipos de entrada', () => {
    assert.ok(Object.isFrozen(REGLAS_MIGRACIONES));
    assert.deepEqual(Object.keys(REGLAS_MIGRACIONES), [
      'MIG001',
      'MIG002',
      'MIG003',
      'MIG004',
      'MIG005',
      'MIG006',
    ]);

    for (const regla of Object.values(REGLAS_MIGRACIONES)) {
      assert.ok(Object.isFrozen(regla));
      assert.equal(typeof regla.id, 'string');
      assert.equal(typeof regla.nombre, 'string');
      assert.equal(typeof regla.categoria, 'string');
      assert.equal(typeof regla.severidad, 'string');
      assert.equal(typeof regla.penalizacion, 'number');
      assert.equal(typeof regla.descripcion, 'string');
      assert.equal(typeof regla.sugerencia, 'string');
    }

    assert.throws(() => auditarMigracion(null), TypeError);
    assert.throws(() => auditarMigracion('SELECT 1;', 'opciones-invalidas'), TypeError);
    assert.throws(() => auditarMigracion('SELECT 1;', { exigirRollback: 'si' }), TypeError);
    assert.throws(() => auditarArchivoMigracion(''), TypeError);
    assert.throws(() => auditarArchivoMigracion('/ruta/inexistente/001.sql'), Error);
    assert.throws(() => auditarDirectorioMigraciones(''), TypeError);
    assert.throws(() => auditarDirectorioMigraciones('/dir/inexistente/migraciones'), Error);
    assert.throws(() => evaluarCompuertaMigraciones(null), TypeError);
    assert.throws(() => evaluarCompuertaMigraciones({ desconocido: true }), TypeError);
    assert.throws(() => evaluarCompuertaMigraciones(SQL_MIGRACION_SEGURA, { puntajeMinimo: 105 }), RangeError);
    assert.throws(() => evaluarCompuertaMigraciones(SQL_MIGRACION_SEGURA, { maxCriticas: -1 }), RangeError);
    assert.throws(() => formatearReporteMigracionesMarkdown('invalido'), TypeError);
    assert.throws(() => formatearReporteMigracionesMarkdown({}), TypeError);
  });

  it('otorga 100/100 a migraciones SQL y JS/Knex idempotentes con rollback válido', () => {
    const repSql = auditarMigracion(SQL_MIGRACION_SEGURA, { archivo: '001_ordenes.sql' });
    assert.equal(repSql.tipo, 'sql');
    assert.equal(repSql.tieneRollback, true);
    assert.equal(repSql.puntajeMigraciones, 100);
    assert.equal(repSql.clasificacion, 'excelente');
    assert.equal(repSql.seguro, true);
    assert.equal(repSql.resumenHallazgos.total, 0);
    assert.equal(repSql.metricas.totalSentenciasUp, 2);
    assert.equal(repSql.metricas.totalSentenciasDown, 2);

    const repJs = auditarMigracion(JS_MIGRACION_SEGURA, { archivo: '002_sesiones.js' });
    assert.equal(repJs.tipo, 'js');
    assert.equal(repJs.tieneRollback, true);
    assert.equal(repJs.puntajeMigraciones, 100);
    assert.equal(repJs.seguro, true);
    assert.equal(repJs.resumenHallazgos.total, 0);
  });
});

describe('auditor-migraciones · Reglas MIG001 (DDL Destructivo), MIG002 (Bloqueos) y MIG003 (Rollback)', () => {
  it('MIG001: detecta DROP TABLE, TRUNCATE, DROP COLUMN y DELETE/UPDATE sin WHERE ignorando literales y DOWN', () => {
    const sql = `
      INSERT INTO auditoria (evento) VALUES ('DROP TABLE simulado en cadena');
      DELETE FROM sesiones_temporales WHERE expirado_en < '2026-01-01';
      UPDATE usuarios SET verificado = true WHERE id = 42;
      ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS chk_estado;
      DROP TABLE clientes_legacy;
      TRUNCATE TABLE logs_acceso;
      ALTER TABLE usuarios DROP COLUMN telefono_respaldo;
      DELETE FROM tokens_activos;
      UPDATE cuentas SET saldo = 0;

      -- down
      DROP TABLE IF EXISTS tabla_temporal_migracion;
    `;

    const rep = auditarMigracion(sql);
    assert.equal(rep.conteoPorRegla.MIG001, 5);
    assert.equal(rep.resumenHallazgos.criticas, 5);
    assert.equal(rep.seguro, false);

    const detalles = rep.hallazgos.filter((h) => h.regla === 'MIG001').map((h) => h.detalle);
    assert.ok(detalles.some((d) => /DROP.*clientes_legacy/i.test(d)));
    assert.ok(detalles.some((d) => /TRUNCATE.*logs_acceso/i.test(d)));
    assert.ok(detalles.some((d) => /DROP COLUMN/i.test(d)));
    assert.ok(detalles.some((d) => /DELETE FROM "tokens_activos" sin cláusula WHERE/i.test(d)));
    assert.ok(detalles.some((d) => /UPDATE sobre "cuentas" sin cláusula WHERE/i.test(d)));
  });

  it('MIG002: detecta índices sin CONCURRENTLY, ADD COLUMN NOT NULL sin DEFAULT y ADD CONSTRAINT sin NOT VALID', () => {
    const sqlRiesgo = `
      CREATE INDEX IF NOT EXISTS idx_pagos_fecha ON pagos (fecha);
      DROP INDEX idx_pagos_anterior;
      REINDEX TABLE pagos;
      ALTER TABLE pagos ADD COLUMN IF NOT EXISTS referencia TEXT NOT NULL;
      ALTER TABLE pagos ADD CONSTRAINT fk_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id);

      -- down
      DROP INDEX CONCURRENTLY IF EXISTS idx_pagos_fecha;
    `;

    const repRiesgo = auditarMigracion(sqlRiesgo);
    assert.equal(repRiesgo.conteoPorRegla.MIG002, 5);
    assert.equal(repRiesgo.resumenHallazgos.altas, 5);

    // Patrones seguros equivalentes no deben disparar MIG002
    const sqlSeguro = `
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pagos_fecha ON pagos (fecha);
      ALTER TABLE pagos ADD COLUMN IF NOT EXISTS referencia TEXT NOT NULL DEFAULT '';
      ALTER TABLE pagos ADD CONSTRAINT fk_usuario FOREIGN KEY (usuario_id) REFERENCES usuarios(id) NOT VALID;
      ALTER TABLE pagos VALIDATE CONSTRAINT fk_usuario;

      -- down
      DROP INDEX CONCURRENTLY IF EXISTS idx_pagos_fecha;
    `;
    const repSeguro = auditarMigracion(sqlSeguro);
    assert.equal(repSeguro.conteoPorRegla.MIG002, 0);
    assert.equal(repSeguro.puntajeMigraciones, 100);
  });

  it('MIG003: exige sección de rollback ejecutable (-- down / down()) y permite desactivar con exigirRollback=false', () => {
    const sqlSinDown = 'CREATE TABLE IF NOT EXISTS eventos (id BIGINT PRIMARY KEY);';
    const repSinDown = auditarMigracion(sqlSinDown);
    assert.equal(repSinDown.tieneRollback, false);
    assert.equal(repSinDown.conteoPorRegla.MIG003, 1);
    assert.equal(repSinDown.seguro, false);

    const sqlDownVacio = `
      CREATE TABLE IF NOT EXISTS eventos (id BIGINT PRIMARY KEY);
      -- +goose Down
      -- pendiente de implementar
    `;
    const repDownVacio = auditarMigracion(sqlDownVacio);
    assert.equal(repDownVacio.tieneRollback, false);
    assert.equal(repDownVacio.conteoPorRegla.MIG003, 1);

    const repOpcional = auditarMigracion(sqlSinDown, { exigirRollback: false });
    assert.equal(repOpcional.conteoPorRegla.MIG003, 0);
    assert.equal(repOpcional.puntajeMigraciones, 100);
  });
});

describe('auditor-migraciones · Reglas MIG004 (ALTER COLUMN), MIG005 (Idempotencia/Tx) y MIG006 (Higiene/JS)', () => {
  it('MIG004: detecta estrechamiento de tipo en ALTER/MODIFY COLUMN y SET NOT NULL directo permitiendo ensanchamientos', () => {
    const sql = `
      ALTER TABLE perfiles ALTER COLUMN bio TYPE TEXT;
      ALTER TABLE perfiles ALTER COLUMN id TYPE BIGINT;
      ALTER TABLE perfiles ALTER COLUMN nombre TYPE VARCHAR(40);
      ALTER TABLE perfiles ALTER COLUMN edad TYPE SMALLINT;
      ALTER TABLE perfiles ALTER COLUMN email SET NOT NULL;
      ALTER TABLE perfiles MODIFY COLUMN estado VARCHAR(12);

      -- down
      SELECT 1;
    `;

    const rep = auditarMigracion(sql);
    assert.equal(rep.conteoPorRegla.MIG004, 4);
    assert.ok(rep.hallazgos.some((h) => /nombre.*VARCHAR\(40\)/i.test(h.detalle)));
    assert.ok(rep.hallazgos.some((h) => /edad.*SMALLINT/i.test(h.detalle)));
    assert.ok(rep.hallazgos.some((h) => /email.*SET NOT NULL/i.test(h.detalle)));
    assert.ok(rep.hallazgos.some((h) => /estado.*VARCHAR\(12\)/i.test(h.detalle)));
  });

  it('MIG005 y MIG006: detecta CONCURRENTLY en BEGIN/COMMIT, DDL no idempotente, RENAME, GRANT ALL, credenciales y supresiones', () => {
    const claveDbFalsa = ['Secr3t', 'Migracion2026!'].join('_');
    const sql = `
      BEGIN;
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_items_sku ON items (sku);
      COMMIT;
      CREATE TABLE facturas (id BIGINT PRIMARY KEY);
      ALTER TABLE facturas RENAME COLUMN total TO monto_total;
      GRANT ALL PRIVILEGES ON DATABASE produccion TO app_user;
      ALTER ROLE app_user WITH PASSWORD '${claveDbFalsa}';
      INSERT INTO archivo_facturas SELECT * FROM facturas;

      -- migraciones-ignore: MIG001
      DROP TABLE IF EXISTS borrador_ignorado;

      -- down
      DROP TABLE facturas;
    `;

    const rep = auditarMigracion(sql);
    assert.equal(rep.conteoPorRegla.MIG001, 0); // suprimido con migraciones-ignore
    assert.equal(rep.conteoPorRegla.MIG005, 4); // CONCURRENTLY en BEGIN + CREATE TABLE + RENAME + DROP sin IF EXISTS en down
    assert.equal(rep.conteoPorRegla.MIG006, 3); // GRANT ALL + password + INSERT SELECT *
    assert.ok(!JSON.stringify(rep).includes(claveDbFalsa));
    assert.ok(rep.hallazgos.some((h) => /BEGIN\/COMMIT/i.test(h.detalle)));
    assert.ok(rep.hallazgos.some((h) => /REDACTADO/.test(String(h.evidencia))));

    // También audita scripts JS/Knex sin down() y con builder destructivo
    const jsRiesgoso = `
      export async function up(knex) {
        await knex.schema.createTable('temporal', (t) => t.increments('id'));
        await knex.schema.dropTable('clientes');
        await knex.raw('TRUNCATE TABLE logs');
      }
    `;
    const repJs = auditarMigracion(jsRiesgoso, { archivo: '003_limpieza.js' });
    assert.equal(repJs.conteoPorRegla.MIG003, 1);
    assert.equal(repJs.conteoPorRegla.MIG001, 2);
    assert.equal(repJs.conteoPorRegla.MIG005, 1);
  });
});

describe('auditor-migraciones · Directorio, Colisiones de Versión, Compuerta CI y Markdown', () => {
  it('audita directorio de migraciones, detecta colisión de versión MIG006, evalúa compuerta y formatea Markdown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-migraciones-'));
    try {
      const dirIgnorado = join(dir, 'ignorado');
      mkdirSync(dirIgnorado, { recursive: true });

      const archivo001 = join(dir, '001_ordenes.sql');
      writeFileSync(archivo001, SQL_MIGRACION_SEGURA, 'utf8');
      writeFileSync(join(dir, '002_sesiones.js'), JS_MIGRACION_SEGURA, 'utf8');
      writeFileSync(join(dirIgnorado, '999_peligroso.sql'), 'DROP TABLE produccion;', 'utf8');

      // Archivo binario debe omitirse limpiamente
      writeFileSync(join(dir, 'binario.sql'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

      const repArchivo = auditarArchivoMigracion(archivo001);
      assert.equal(repArchivo.puntajeMigraciones, 100);

      const repDirLimpio = auditarDirectorioMigraciones(dir, {
        directoriosIgnorados: ['ignorado'],
      });
      assert.equal(repDirLimpio.puntajeMigraciones, 100);
      assert.equal(repDirLimpio.metricas.archivosAuditados, 2);
      assert.equal(repDirLimpio.seguro, true);

      const compuertaOk = evaluarCompuertaMigraciones(repDirLimpio, { puntajeMinimo: 90 });
      assert.equal(compuertaOk.aprobada, true);
      assert.equal(compuertaOk.violaciones.length, 0);

      const mdOk = formatearReporteMigracionesMarkdown(repDirLimpio, compuertaOk);
      assert.match(mdOk, /Auditoría de Migraciones SQL\/Esquema — \*\*APROBADA\*\*/);
      assert.match(mdOk, /100\/100/);

      // Introducir colisión de versión 002_* y DDL inseguro
      writeFileSync(
        join(dir, '002_duplicada_riesgo.sql'),
        'DROP TABLE historial_pagos;\nCREATE INDEX idx_fecha ON ordenes (creado_en);',
        'utf8'
      );

      const compuertaFail = evaluarCompuertaMigraciones(
        { directorio: dir },
        {
          directoriosIgnorados: ['ignorado'],
          puntajeMinimo: 85,
          maxCriticas: 0,
          maxAltas: 0,
        }
      );
      assert.equal(compuertaFail.aprobada, false);
      assert.ok(compuertaFail.reporte.conteoPorRegla.MIG006 >= 1);
      assert.ok(compuertaFail.reporte.conteoPorRegla.MIG001 >= 1);
      assert.ok(compuertaFail.reporte.conteoPorRegla.MIG002 >= 1);
      assert.ok(compuertaFail.reporte.conteoPorRegla.MIG003 >= 1);
      assert.ok(compuertaFail.violaciones.length >= 3);

      const mdDosArgs = formatearReporteMigracionesMarkdown(compuertaFail.reporte, compuertaFail);
      const mdUnArg = formatearReporteMigracionesMarkdown(compuertaFail);
      const mdSoloRep = formatearReporteMigracionesMarkdown(compuertaFail.reporte);

      assert.equal(mdDosArgs, mdUnArg);
      assert.match(mdDosArgs, /— \*\*RECHAZADA\*\*/);
      assert.match(mdDosArgs, /### Violaciones de Compuerta/);
      assert.match(mdDosArgs, /### Hallazgos Detectados/);
      assert.match(mdSoloRep, /— \*\*CON RIESGOS\*\*/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

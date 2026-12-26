import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  REGISTRO_PILARES,
  PILARES_AUDITORIA,
  PILARES_DIRECTORIO_DEFECTO,
  obtenerPilar,
  listarPilares,
  buscarMetaRegla,
  detectarPilarDeReporte,
  extraerPuntajeReporte,
  detectarArchivosAuditados,
  ejecutarPilarDirectorio,
  listarComandosCli,
  generarTextoAyudaCli,
} from '../src/registro-pilares.js';
import { COMANDOS_CLI } from '../src/cli.js';

describe('registro-pilares · Contrato Declarativo de los 21 Pilares QA', () => {
  it('registra exactamente 21 Pilares QA inmutables con metadatos y comandos CLI consistentes', () => {
    assert.equal(Object.isFrozen(REGISTRO_PILARES), true);
    const pilares = Object.values(REGISTRO_PILARES);
    assert.equal(pilares.length, 21);

    const ids = new Set();
    const comandos = new Set();

    for (const pilar of pilares) {
      assert.equal(Object.isFrozen(pilar), true);
      assert.equal(typeof pilar.id, 'string');
      assert.ok(pilar.id.length > 0);
      assert.equal(ids.has(pilar.id), false, `ID duplicado: ${pilar.id}`);
      ids.add(pilar.id);

      assert.equal(typeof pilar.nombre, 'string');
      assert.ok(pilar.nombre.length > 0);
      assert.equal(typeof pilar.categoria, 'string');
      assert.equal(typeof pilar.soportaDirectorio, 'boolean');
      assert.ok(Array.isArray(pilar.comandosCli) && pilar.comandosCli.length >= 1);

      for (const cmd of pilar.comandosCli) {
        assert.equal(typeof cmd.comando, 'string');
        assert.equal(typeof cmd.uso, 'string');
        assert.equal(typeof cmd.descripcion, 'string');
        assert.equal(comandos.has(cmd.comando), false, `Comando CLI duplicado: ${cmd.comando}`);
        comandos.add(cmd.comando);
      }

      if (pilar.soportaDirectorio) {
        assert.equal(typeof pilar.ejecutarDirectorio, 'function');
        assert.equal(typeof pilar.pesoPorDefecto, 'number');
        assert.equal(typeof pilar.campoPuntaje, 'string');
      }
    }

    assert.equal(comandos.size, 24);
  });

  it('deriva PILARES_AUDITORIA y PILARES_DIRECTORIO_DEFECTO desde el registro unico', () => {
    assert.equal(Object.isFrozen(PILARES_AUDITORIA), true);
    assert.equal(Object.isFrozen(PILARES_DIRECTORIO_DEFECTO), true);
    assert.equal(Object.keys(PILARES_AUDITORIA).length, 11);
    assert.deepEqual(
      [...PILARES_DIRECTORIO_DEFECTO].sort(),
      [
        'calidad-tests',
        'configuracion-ci',
        'dependencias',
        'migraciones',
        'privacidad',
        'resiliencia-red',
        'sql-migraciones',
      ]
    );
    assert.equal(PILARES_AUDITORIA.graphql.soportaDirectorio, false);
    assert.equal(PILARES_AUDITORIA.privacidad.pesoPorDefecto, 1.5);
  });

  it('resuelve pilares, filtros y metadatos de Reglas de Auditoria declarativamente', () => {
    assert.equal(obtenerPilar('privacidad')?.id, 'privacidad');
    assert.equal(obtenerPilar('inexistente'), null);

    const soloDir = listarPilares({ soportaDirectorio: true });
    assert.equal(soloDir.length, 7);

    const conReglas = listarPilares({ conReglas: true });
    assert.equal(conReglas.length, 11);

    const metaCi = buscarMetaRegla('CI001', 'configuracion-ci');
    assert.ok(metaCi);
    assert.equal(metaCi.categoria, 'inyeccion-ci');

    const metaFallback = buscarMetaRegla('GQL-001', 'general');
    assert.ok(metaFallback);
    assert.equal(buscarMetaRegla('REGLA-INEXISTENTE', 'privacidad'), null);
  });

  it('detecta pilar, puntaje y archivos auditados desde reportes heterogeneos', () => {
    assert.equal(detectarPilarDeReporte({ puntajeGraphql: 95 }), 'graphql');
    assert.equal(detectarPilarDeReporte({ pilar: 'custom' }), 'custom');
    assert.equal(detectarPilarDeReporte({}), 'general');

    assert.equal(extraerPuntajeReporte({ puntajePrivacidad: 88 }, 'privacidad'), 88);
    assert.equal(extraerPuntajeReporte({ puntajePersonalizado: 77 }, 'otro'), 77);

    assert.equal(detectarArchivosAuditados({ puntajeDependencias: 100 }, 'dependencias'), 1);
    assert.equal(detectarArchivosAuditados({ totalJobs: 3 }, 'configuracion-ci'), 1);
    assert.equal(detectarArchivosAuditados({ totalWorkflows: 2 }, 'configuracion-ci'), 2);
  });

  it('ejecuta adaptadores de directorio con verificacion declarativa de aplicabilidad', () => {
    const dirTmp = mkdtempSync(join(tmpdir(), 'qa-registro-dir-'));
    try {
      mkdirSync(join(dirTmp, 'src'), { recursive: true });
      writeFileSync(join(dirTmp, 'src', 'app.js'), 'export const ok = true;\n', 'utf8');

      const omisionDeps = ejecutarPilarDirectorio('dependencias', dirTmp);
      assert.equal(omisionDeps.estado, 'omitido');
      assert.match(omisionDeps.motivoOmision, /package\.json/);

      const omisionCi = ejecutarPilarDirectorio('configuracion-ci', dirTmp);
      assert.equal(omisionCi.estado, 'omitido');
      assert.match(omisionCi.motivoOmision, /\.github\/workflows/);

      const evalPriv = ejecutarPilarDirectorio('privacidad', dirTmp);
      assert.equal(evalPriv.estado, 'evaluado');
      assert.equal(evalPriv.archivosAuditados, 1);
      assert.equal(evalPriv.puntaje, 100);

      assert.throws(() => ejecutarPilarDirectorio('graphql', dirTmp), RangeError);
    } finally {
      rmSync(dirTmp, { recursive: true, force: true });
    }
  });

  it('genera listado y texto de ayuda CLI completo en paridad 1-a-1 con COMANDOS_CLI', () => {
    const comandos = listarComandosCli();
    assert.equal(comandos.length, 24);
    assert.deepEqual(
      comandos.map((c) => c.comando).sort(),
      Object.keys(COMANDOS_CLI).sort()
    );
    const ayuda = generarTextoAyudaCli();
    assert.match(ayuda, /herramientas-qa/);
    for (const cmd of comandos) {
      assert.ok(ayuda.includes(cmd.comando), `Falta ${cmd.comando} en ayuda CLI`);
    }
  });
});

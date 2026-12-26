import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizarSeveridad,
  normalizarHallazgoSarif,
  generarReporteSarif,
} from '../src/sarif.js';

describe('sarif · Normalización Canónica y Reporte SARIF 2.1.0', () => {
  it('normaliza severidades heterogéneas al vocabulario canónico', () => {
    assert.equal(normalizarSeveridad('critico'), 'critica');
    assert.equal(normalizarSeveridad('HIGH'), 'alta');
    assert.equal(normalizarSeveridad('warning'), 'media');
    assert.equal(normalizarSeveridad('info'), 'baja');
    assert.equal(normalizarSeveridad('desconocida'), 'media');
  });

  it('normaliza hallazgos y enriquece metadatos desde el registro declarativo de pilares', () => {
    const { canonico, sarifResult } = normalizarHallazgoSarif(
      {
        regla: 'CI001',
        ubicacion: '.github\\workflows\\ci.yml:14',
        detalle: 'Expresión no confiable en run:',
      },
      { pilar: 'configuracion-ci', prefijarRegla: true }
    );

    assert.equal(canonico.pilar, 'configuracion-ci');
    assert.equal(canonico.ruleIdSarif, 'configuracion-ci/CI001');
    assert.equal(canonico.archivo, '.github/workflows/ci.yml');
    assert.equal(canonico.linea, 14);
    assert.equal(canonico.categoria, 'inyeccion-ci');
    assert.equal(sarifResult.level, 'error');
    assert.match(canonico.huella, /^[0-9a-f]{16}$/);
  });

  it('genera Reporte SARIF 2.1.0 deduplicando reglas del driver en orden determinista', () => {
    const sarif = generarReporteSarif([
      {
        pilar: 'privacidad',
        regla: 'PRIV001',
        severidad: 'critica',
        archivo: 'src/a.js',
        linea: 10,
        detalle: 'Clave privada expuesta',
      },
      {
        pilar: 'privacidad',
        regla: 'PRIV001',
        severidad: 'critica',
        archivo: 'src/b.js',
        linea: 20,
        detalle: 'Clave privada expuesta en segundo archivo',
      },
      {
        pilar: 'dependencias',
        regla: 'DEP001',
        severidad: 'alta',
        archivo: 'package.json',
        linea: 5,
        detalle: 'Script postinstall sospechoso',
      },
    ]);

    assert.equal(sarif.$schema, 'https://json.schemastore.org/sarif-2.1.0.json');
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs.length, 1);
    assert.equal(sarif.runs[0].results.length, 3);
    assert.deepEqual(
      sarif.runs[0].tool.driver.rules.map((r) => r.id),
      ['DEP001', 'PRIV001']
    );
  });

  it('rechaza entradas inválidas con TypeError', () => {
    assert.throws(() => normalizarHallazgoSarif(null), TypeError);
    assert.throws(() => generarReporteSarif('invalido'), TypeError);
    assert.throws(() => generarReporteSarif([123]), TypeError);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  REGLAS_CI_WORKFLOW,
  parsearWorkflowYaml,
  auditarWorkflowCi,
  auditarDirectorioWorkflowsCi,
  evaluarCompuertaWorkflowCi,
  formatearReporteWorkflowCiMarkdown,
} from '../src/index.js';

const WORKFLOW_ENDURECIDO = `name: CI
on:
  pull_request:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11 # v4
      - name: Run tests
        env:
          PR_TITLE: \${{ github.event.pull_request.title }}
        run: |
          echo "Testing $PR_TITLE"
          npm test
`;

describe('auditor-configuracion-ci · Parser y reglas CI001–CI006', () => {
  it('aprueba con 100/100 un workflow endurecido con SHA pinning, timeout, concurrency y env', () => {
    const parsed = parsearWorkflowYaml(WORKFLOW_ENDURECIDO);
    assert.deepEqual(parsed.triggers, ['pull_request']);
    assert.equal(parsed.tienePermissionsGlobal, true);
    assert.equal(parsed.tieneConcurrency, true);
    assert.equal(parsed.jobs.length, 1);

    const reporte = auditarWorkflowCi(WORKFLOW_ENDURECIDO, '.github/workflows/ci.yml');
    assert.equal(reporte.puntajeSeguridadCi, 100);
    assert.equal(reporte.totalHallazgos, 0);
  });

  it('detecta CI001-CI006 en workflow vulnerable (script injection, @v4, pull_request_target, write-all, sin timeout, secretos)', () => {
    const workflowVulnerable = `name: Vulnerable PR Handler
on:
  pull_request_target:
    types: [opened]

permissions: write-all

jobs:
  pr-comment:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - name: Echo unsafe title
        run: |
          echo "PR: \${{ github.event.pull_request.title }}"
          curl -H "Authorization: Bearer \${{ secrets.DEPLOY_TOKEN }}" https://api.ejemplo.com
`;

    const reporte = auditarWorkflowCi(workflowVulnerable, '.github/workflows/pr.yml');
    const reglas = new Set(reporte.hallazgos.map((h) => h.regla));

    assert.ok(reglas.has(REGLAS_CI_WORKFLOW.CI001.id));
    assert.ok(reglas.has(REGLAS_CI_WORKFLOW.CI002.id));
    assert.ok(reglas.has(REGLAS_CI_WORKFLOW.CI003.id));
    assert.ok(reglas.has(REGLAS_CI_WORKFLOW.CI004.id));
    assert.ok(reglas.has(REGLAS_CI_WORKFLOW.CI005.id));
    assert.ok(reglas.has(REGLAS_CI_WORKFLOW.CI006.id));
    assert.equal(reporte.conteoPorSeveridad.critica, 1);
    assert.ok(reporte.conteoPorSeveridad.alta >= 2);
    assert.ok(reporte.puntajeSeguridadCi < 30);
  });

  it('rechaza entradas YAML vacías o directorios inexistentes con TypeError', () => {
    assert.throws(() => parsearWorkflowYaml(''), TypeError);
    assert.throws(() => auditarDirectorioWorkflowsCi('/ruta/que/no/existe/ci'), TypeError);
  });
});

describe('auditor-configuracion-ci · Escaneo de directorio, compuerta CI y Markdown', () => {
  it('escanea múltiples archivos .yml/.yaml en directorio y evalúa compuerta + Markdown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'herramientas-qa-ci-'));
    try {
      writeFileSync(join(dir, 'ci.yml'), WORKFLOW_ENDURECIDO, 'utf8');
      writeFileSync(
        join(dir, 'deploy.yaml'),
        `on: push\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n`,
        'utf8',
      );
      writeFileSync(join(dir, 'README.md'), '# ignored\n', 'utf8');

      const dirReport = auditarDirectorioWorkflowsCi(dir);
      assert.equal(dirReport.totalWorkflows, 2);
      assert.ok(dirReport.totalHallazgos >= 3);

      const failGate = evaluarCompuertaWorkflowCi(dirReport, { minPuntaje: 90, maxAltas: 0 });
      assert.equal(failGate.aprobada, false);
      assert.ok(failGate.razonesRechazo.some((r) => r.includes('Hallazgos altos')));

      const mdFail = formatearReporteWorkflowCiMarkdown(failGate);
      assert.match(mdFail, /Auditoría de Seguridad CI\/CD .* — RECHAZADA/);
      assert.match(mdFail, /CI002/);

      const okGate = evaluarCompuertaWorkflowCi(WORKFLOW_ENDURECIDO, { minPuntaje: 95 });
      assert.equal(okGate.aprobada, true);
      const mdOk = formatearReporteWorkflowCiMarkdown(okGate);
      assert.match(mdOk, /APROBADA/);
      assert.match(mdOk, /\*\*100\/100\*\*/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('soporta reglasDesactivadas por ID/código, baseDir relativo y expone metadatos nombre/categoria', () => {
    for (const regla of Object.values(REGLAS_CI_WORKFLOW)) {
      assert.equal(typeof regla.nombre, 'string');
      assert.equal(typeof regla.categoria, 'string');
      assert.ok(regla.nombre.length > 0);
      assert.ok(regla.categoria.length > 0);
    }

    const dir = mkdtempSync(join(tmpdir(), 'herramientas-qa-ci-opts-'));
    try {
      const wfDir = join(dir, '.github', 'workflows');
      mkdirSync(wfDir, { recursive: true });
      writeFileSync(
        join(wfDir, 'build.yml'),
        `on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n`,
        'utf8',
      );

      const filtrado = auditarDirectorioWorkflowsCi(wfDir, {
        baseDir: dir,
        reglasDesactivadas: ['CI004', 'job-sin-timeout'],
      });
      assert.equal(filtrado.totalWorkflows, 1);
      assert.equal(filtrado.workflows[0].archivo, '.github/workflows/build.yml');
      assert.deepEqual(
        filtrado.hallazgos.map((h) => h.regla),
        ['CI002'],
      );
      assert.equal(filtrado.puntajeSeguridadCi, 82);

      assert.throws(() => auditarWorkflowCi(WORKFLOW_ENDURECIDO, 'ci.yml', 'invalido'), TypeError);
      assert.throws(
        () => auditarWorkflowCi(WORKFLOW_ENDURECIDO, 'ci.yml', { reglasDesactivadas: 'CI001' }),
        TypeError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

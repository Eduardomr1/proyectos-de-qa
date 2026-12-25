/**
 * Auditor de Workflows GitHub Actions y Pipelines CI/CD (21.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para analizar archivos YAML de GitHub
 * Actions (`.github/workflows/*.yml`), detectar inyecciones de expresiones en
 * `run:`, actions de terceros sin pinneo a SHA-1 de 40 hex, triggers
 * `pull_request_target` riesgosos, permisos excesivos, jobs sin `timeout-minutes`
 * y exposición de secretos, calculando puntaje 0–100, compuerta CI y Markdown.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export const REGLAS_CI_WORKFLOW = Object.freeze({
  CI001: Object.freeze({
    id: 'CI001',
    codigo: 'inyeccion-expresion-run',
    nombre: 'inyeccion-expresion-run',
    categoria: 'inyeccion-ci',
    severidad: 'critica',
    penalizacion: 25,
    descripcion: 'Expresión de contexto controlable por atacante (${{ github.event.* / github.head_ref }}) interpolada directamente en `run:`.',
    sugerencia: 'Pasar el valor vía `env:` del paso y referenciar la variable de entorno entre comillas en el shell (`"$VAR"`).',
  }),
  CI002: Object.freeze({
    id: 'CI002',
    codigo: 'action-sin-sha-pinning',
    nombre: 'action-sin-sha-pinning',
    categoria: 'supply-chain-ci',
    severidad: 'alta',
    penalizacion: 18,
    descripcion: 'Step `uses:` apunta a una etiqueta mutable (`@v4`, `@main`) en lugar de un commit SHA completo de 40 caracteres hexadecimales.',
    sugerencia: 'Fijar la versión al SHA completo del commit (ej. `actions/checkout@<40-hex-sha> # v4`) para prevenir ataques a la cadena de suministro.',
  }),
  CI003: Object.freeze({
    id: 'CI003',
    codigo: 'pull-request-target-riesgoso',
    nombre: 'pull-request-target-riesgoso',
    categoria: 'privilegios-ci',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Workflow activado por `pull_request_target` que hace checkout explícito de la rama o SHA del PR (`head.ref` / `head.sha`).',
    sugerencia: 'Usar `pull_request` sin privilegios de escritura/secretos, o aislar la descarga de artefactos en un workflow separado `workflow_run`.',
  }),
  CI004: Object.freeze({
    id: 'CI004',
    codigo: 'permisos-excesivos-o-ausentes',
    nombre: 'permisos-excesivos-o-ausentes',
    categoria: 'privilegios-ci',
    severidad: 'media',
    penalizacion: 12,
    descripcion: 'Workflow con `permissions: write-all` o sin bloque explícito de mínimo privilegio `permissions:`.',
    sugerencia: 'Declarar `permissions: { contents: read }` (o los permisos mínimos estrictos requeridos) a nivel de workflow o job.',
  }),
  CI005: Object.freeze({
    id: 'CI005',
    codigo: 'job-sin-timeout',
    nombre: 'job-sin-timeout',
    categoria: 'resiliencia-ci',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Job sin `timeout-minutes` explícito (el valor por defecto de 360 minutos oculta cuelgues y consume cuota).',
    sugerencia: 'Definir `timeout-minutes` acotado (ej. `10` o `15`) en cada job.',
  }),
  CI006: Object.freeze({
    id: 'CI006',
    codigo: 'secreto-expuesto-o-sin-concurrency',
    nombre: 'secreto-expuesto-o-sin-concurrency',
    categoria: 'secretos-ci',
    severidad: 'baja',
    penalizacion: 5,
    descripcion: 'Impresión/interpolación directa de `${{ secrets.* }}` en `echo`/`curl` o ausencia de `concurrency` en workflows de `pull_request`.',
    sugerencia: 'Evitar imprimir secretos en comandos shell y configurar `concurrency` con `cancel-in-progress: true` en PRs.',
  }),
});

const CONTEXTOS_NO_CONFIABLES = [
  /github\.event\.issue\.(?:title|body)/i,
  /github\.event\.pull_request\.(?:title|body|head\.ref|head\.label)/i,
  /github\.event\.comment\.body/i,
  /github\.event\.review\.body/i,
  /github\.event\.review_comment\.body/i,
  /github\.event\.discussion\.(?:title|body)/i,
  /github\.event\.commits\[[^\]]+\]\.(?:message|author\.name|author\.email)/i,
  /github\.event\.head_commit\.(?:message|author\.name|author\.email)/i,
  /github\.head_ref\b/i,
];

const REGEX_SHA_40 = /^[0-9a-f]{40}$/i;
const REGEX_EXPRESION_GHA = /\$\{\{\s*([^}]+?)\s*\}\}/g;

function contarIndentacion(linea) {
  let espacios = 0;
  for (let i = 0; i < linea.length; i += 1) {
    if (linea[i] === ' ') espacios += 1;
    else if (linea[i] === '\t') espacios += 2;
    else break;
  }
  return espacios;
}

function limpiarValorYaml(valor) {
  const sinComentario = valor.replace(/\s+#.*$/, '').trim();
  if (
    (sinComentario.startsWith('"') && sinComentario.endsWith('"')) ||
    (sinComentario.startsWith("'") && sinComentario.endsWith("'"))
  ) {
    return sinComentario.slice(1, -1);
  }
  return sinComentario;
}

/**
 * Parsea un archivo YAML de GitHub Actions en una representación estructural
 * suficiente para auditoría estática (triggers, permisos, concurrency, jobs y steps).
 */
export function parsearWorkflowYaml(contenido) {
  if (typeof contenido !== 'string' || contenido.trim().length === 0) {
    throw new TypeError('El contenido del workflow YAML debe ser una cadena no vacía.');
  }

  const lineas = contenido.replace(/\r\n/g, '\n').split('\n');
  const triggers = new Set();
  let tienePermissionsGlobal = false;
  let permissionsGlobalWriteAll = false;
  let lineaPermissionsGlobal = 1;
  let tieneConcurrency = false;
  const jobs = [];

  let seccionRaiz = null;
  let jobActual = null;
  let stepActual = null;
  let enBloqueRun = false;
  let indentBloqueRun = 0;
  let runLineas = [];
  let runLineaInicio = 1;

  function cerrarRunSiActivo() {
    if (enBloqueRun && stepActual) {
      stepActual.runBlocks.push({
        linea: runLineaInicio,
        texto: runLineas.join('\n'),
      });
    }
    enBloqueRun = false;
    indentBloqueRun = 0;
    runLineas = [];
  }

  function cerrarStepSiActivo() {
    cerrarRunSiActivo();
    if (stepActual && jobActual) {
      jobActual.steps.push(stepActual);
      stepActual = null;
    }
  }

  function cerrarJobSiActivo() {
    cerrarStepSiActivo();
    if (jobActual) {
      jobs.push(jobActual);
      jobActual = null;
    }
  }

  for (let i = 0; i < lineas.length; i += 1) {
    const raw = lineas[i];
    const numLinea = i + 1;
    const trimmed = raw.trim();

    if (enBloqueRun) {
      const indent = contarIndentacion(raw);
      if (trimmed === '' || indent > indentBloqueRun) {
        runLineas.push(trimmed);
        continue;
      }
      cerrarRunSiActivo();
    }

    if (trimmed === '' || trimmed.startsWith('#')) continue;

    const indent = contarIndentacion(raw);

    if (indent === 0) {
      cerrarJobSiActivo();
      if (/^on\s*:/.test(trimmed) || /^['"]on['"]\s*:/.test(trimmed)) {
        seccionRaiz = 'on';
        const resto = trimmed.replace(/^(?:['"]?on['"]?)\s*:\s*/, '');
        if (resto.startsWith('[')) {
          const items = resto.slice(1, resto.indexOf(']') === -1 ? resto.length : resto.indexOf(']')).split(',');
          for (const item of items) {
            const limpio = limpiarValorYaml(item);
            if (limpio) triggers.add(limpio);
          }
        } else if (resto && !resto.startsWith('#')) {
          triggers.add(limpiarValorYaml(resto));
        }
        continue;
      }

      if (/^permissions\s*:/.test(trimmed)) {
        seccionRaiz = 'permissions';
        tienePermissionsGlobal = true;
        lineaPermissionsGlobal = numLinea;
        const resto = limpiarValorYaml(trimmed.slice('permissions:'.length));
        if (resto === 'write-all') {
          permissionsGlobalWriteAll = true;
        }
        continue;
      }

      if (/^concurrency\s*:/.test(trimmed)) {
        seccionRaiz = 'concurrency';
        tieneConcurrency = true;
        continue;
      }

      if (/^jobs\s*:/.test(trimmed)) {
        seccionRaiz = 'jobs';
        continue;
      }

      seccionRaiz = trimmed.split(':')[0]?.trim() ?? null;
      continue;
    }

    if (seccionRaiz === 'on') {
      if (indent === 2) {
        const matchTrigger = trimmed.match(/^-?\s*([a-zA-Z_][a-zA-Z0-9_-]*)\s*(?::|$)/);
        if (matchTrigger) {
          triggers.add(matchTrigger[1]);
        }
      }
      continue;
    }

    if (seccionRaiz !== 'jobs') continue;

    if (indent === 2 && !trimmed.startsWith('-')) {
      const matchJob = trimmed.match(/^([a-zA-Z0-9_-]+)\s*:/);
      if (matchJob) {
        cerrarJobSiActivo();
        jobActual = {
          id: matchJob[1],
          linea: numLinea,
          tieneTimeout: false,
          tienePermissions: false,
          permissionsWriteAll: false,
          steps: [],
        };
      }
      continue;
    }

    if (!jobActual) continue;

    if (indent === 4 && !trimmed.startsWith('-')) {
      if (/^timeout-minutes\s*:/.test(trimmed)) {
        jobActual.tieneTimeout = true;
      } else if (/^permissions\s*:/.test(trimmed)) {
        jobActual.tienePermissions = true;
        const resto = limpiarValorYaml(trimmed.slice('permissions:'.length));
        if (resto === 'write-all') {
          jobActual.permissionsWriteAll = true;
        }
      }
      continue;
    }

    if (trimmed.startsWith('- ') || trimmed === '-') {
      cerrarStepSiActivo();
      stepActual = {
        linea: numLinea,
        uses: null,
        usesLinea: numLinea,
        withLines: [],
        runBlocks: [],
      };
      const despuesGuion = trimmed.slice(1).trim();
      if (/^uses\s*:/.test(despuesGuion)) {
        stepActual.uses = limpiarValorYaml(despuesGuion.slice('uses:'.length));
        stepActual.usesLinea = numLinea;
      } else if (/^run\s*:/.test(despuesGuion)) {
        const resto = despuesGuion.slice('run:'.length).trim();
        if (resto === '|' || resto === '|-' || resto === '>' || resto === '>-') {
          enBloqueRun = true;
          indentBloqueRun = indent;
          runLineaInicio = numLinea;
          runLineas = [];
        } else if (resto) {
          stepActual.runBlocks.push({ linea: numLinea, texto: limpiarValorYaml(resto) });
        }
      }
      continue;
    }

    if (!stepActual) continue;

    if (/^uses\s*:/.test(trimmed)) {
      stepActual.uses = limpiarValorYaml(trimmed.slice('uses:'.length));
      stepActual.usesLinea = numLinea;
    } else if (/^run\s*:/.test(trimmed)) {
      const resto = trimmed.slice('run:'.length).trim();
      if (resto === '|' || resto === '|-' || resto === '>' || resto === '>-') {
        enBloqueRun = true;
        indentBloqueRun = indent;
        runLineaInicio = numLinea;
        runLineas = [];
      } else if (resto) {
        stepActual.runBlocks.push({ linea: numLinea, texto: limpiarValorYaml(resto) });
      }
    } else if (indent >= 10) {
      stepActual.withLines.push({ linea: numLinea, texto: trimmed });
    }
  }

  cerrarJobSiActivo();

  return {
    triggers: Array.from(triggers),
    tienePermissionsGlobal,
    permissionsGlobalWriteAll,
    lineaPermissionsGlobal,
    tieneConcurrency,
    jobs,
  };
}

const ORDEN_SEVERIDAD = Object.freeze({ critica: 0, alta: 1, media: 2, baja: 3 });

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function normalizarReglasDesactivadas(lista) {
  if (lista === undefined || lista === null) return new Set();
  if (!Array.isArray(lista)) {
    throw new TypeError('opciones.reglasDesactivadas debe ser un arreglo de IDs o códigos de regla.');
  }
  const resultado = new Set();
  for (const item of lista) {
    if (typeof item !== 'string') {
      throw new TypeError('Cada elemento de opciones.reglasDesactivadas debe ser una cadena.');
    }
    const limpio = item.trim();
    if (!limpio) continue;
    resultado.add(limpio.toUpperCase());
    resultado.add(limpio.toLowerCase());
  }
  return resultado;
}

function crearHallazgoCi(reglaId, archivo, linea, detalle, extra = {}) {
  const regla = REGLAS_CI_WORKFLOW[reglaId];
  return {
    regla: regla.id,
    codigo: regla.codigo,
    nombre: regla.nombre,
    categoria: regla.categoria,
    severidad: regla.severidad,
    penalizacion: regla.penalizacion,
    archivo,
    linea,
    detalle,
    sugerencia: regla.sugerencia,
    ...extra,
  };
}

function esActionTercerosSinSha(uses) {
  if (typeof uses !== 'string') return false;
  const limpio = uses.trim();
  if (!limpio || limpio.startsWith('./') || limpio.startsWith('docker://')) {
    return false;
  }
  const arroba = limpio.lastIndexOf('@');
  if (arroba === -1) return true;
  const ref = limpio.slice(arroba + 1).trim();
  return !REGEX_SHA_40.test(ref);
}

/**
 * Audita un archivo YAML de GitHub Actions contra las reglas CI001–CI006.
 *
 * @param {string} contenido
 * @param {string} [archivo='workflow.yml']
 * @param {object} [opciones]
 * @param {string[]} [opciones.reglasDesactivadas]
 * @param {string[]} [opciones.ignorarReglas]
 */
export function auditarWorkflowCi(contenido, archivo = 'workflow.yml', opciones = {}) {
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }
  const reglasDesactivadas = normalizarReglasDesactivadas(
    opciones.reglasDesactivadas ?? opciones.ignorarReglas,
  );
  const parsed = parsearWorkflowYaml(contenido);
  const hallazgos = [];
  const esPullRequestTarget = parsed.triggers.includes('pull_request_target');
  const esPullRequest = parsed.triggers.includes('pull_request') || esPullRequestTarget;

  if (parsed.permissionsGlobalWriteAll) {
    hallazgos.push(
      crearHallazgoCi(
        'CI004',
        archivo,
        parsed.lineaPermissionsGlobal,
        'Workflow declara `permissions: write-all`, otorgando permisos máximos al GITHUB_TOKEN.',
      ),
    );
  } else if (!parsed.tienePermissionsGlobal) {
    const todosJobsConPermisos = parsed.jobs.length > 0 && parsed.jobs.every((j) => j.tienePermissions);
    if (!todosJobsConPermisos) {
      hallazgos.push(
        crearHallazgoCi(
          'CI004',
          archivo,
          1,
          'Workflow sin bloque explícito `permissions:` de mínimo privilegio.',
        ),
      );
    }
  }

  if (esPullRequest && !parsed.tieneConcurrency) {
    hallazgos.push(
      crearHallazgoCi(
        'CI006',
        archivo,
        1,
        'Workflow activado por pull request sin `concurrency` (`cancel-in-progress: true`).',
      ),
    );
  }

  for (const job of parsed.jobs) {
    if (job.permissionsWriteAll) {
      hallazgos.push(
        crearHallazgoCi(
          'CI004',
          archivo,
          job.linea,
          `El job "${job.id}" declara \`permissions: write-all\`.`,
          { job: job.id },
        ),
      );
    }

    if (!job.tieneTimeout) {
      hallazgos.push(
        crearHallazgoCi(
          'CI005',
          archivo,
          job.linea,
          `El job "${job.id}" no define \`timeout-minutes\`.`,
          { job: job.id },
        ),
      );
    }

    for (const step of job.steps) {
      if (step.uses) {
        if (esActionTercerosSinSha(step.uses)) {
          hallazgos.push(
            crearHallazgoCi(
              'CI002',
              archivo,
              step.usesLinea,
              `Action "${step.uses}" en job "${job.id}" no está fijada a un SHA-1 completo de 40 caracteres.`,
              { job: job.id, uses: step.uses },
            ),
          );
        }

        if (esPullRequestTarget && /^actions\/checkout@/i.test(step.uses)) {
          const checkoutHeadPr = step.withLines.find((w) =>
            /ref\s*:.*github\.event\.pull_request\.head\.(?:ref|sha)/i.test(w.texto),
          );
          if (checkoutHeadPr) {
            hallazgos.push(
              crearHallazgoCi(
                'CI003',
                archivo,
                checkoutHeadPr.linea,
                `Checkout de código del PR (${checkoutHeadPr.texto}) dentro de workflow \`pull_request_target\`.`,
                { job: job.id },
              ),
            );
          }
        }
      }

      for (const runBlock of step.runBlocks) {
        REGEX_EXPRESION_GHA.lastIndex = 0;
        let match;
        while ((match = REGEX_EXPRESION_GHA.exec(runBlock.texto)) !== null) {
          const expr = match[1];
          if (CONTEXTOS_NO_CONFIABLES.some((rx) => rx.test(expr))) {
            hallazgos.push(
              crearHallazgoCi(
                'CI001',
                archivo,
                runBlock.linea,
                `Expresión no confiable \`\${{ ${expr} }}\` interpolada directamente en \`run:\` del job "${job.id}".`,
                { job: job.id, expresion: expr },
              ),
            );
          }
          if (/secrets\.[A-Za-z0-9_]+/i.test(expr)) {
            hallazgos.push(
              crearHallazgoCi(
                'CI006',
                archivo,
                runBlock.linea,
                `Secreto \`\${{ ${expr} }}\` interpolado directamente en script \`run:\` del job "${job.id}".`,
                { job: job.id, expresion: expr },
              ),
            );
          }
        }
      }
    }
  }

  const hallazgosFiltrados =
    reglasDesactivadas.size === 0
      ? hallazgos
      : hallazgos.filter(
          (h) =>
            !reglasDesactivadas.has(h.regla.toUpperCase()) &&
            !reglasDesactivadas.has(h.codigo.toLowerCase()),
        );

  hallazgosFiltrados.sort(
    (a, b) =>
      ORDEN_SEVERIDAD[a.severidad] - ORDEN_SEVERIDAD[b.severidad] ||
      a.linea - b.linea ||
      a.regla.localeCompare(b.regla),
  );

  const conteoPorSeveridad = { critica: 0, alta: 0, media: 0, baja: 0 };
  let penalizacion = 0;
  for (const h of hallazgosFiltrados) {
    conteoPorSeveridad[h.severidad] += 1;
    penalizacion += h.penalizacion;
  }

  return {
    archivo,
    triggers: parsed.triggers,
    totalJobs: parsed.jobs.length,
    totalHallazgos: hallazgosFiltrados.length,
    conteoPorSeveridad,
    puntajeSeguridadCi: Math.max(0, 100 - penalizacion),
    hallazgos: hallazgosFiltrados,
  };
}

/**
 * Audita todos los archivos `.yml` / `.yaml` dentro de un directorio de workflows.
 *
 * @param {string} rutaDir
 * @param {object} [opciones]
 * @param {string[]} [opciones.reglasDesactivadas]
 * @param {string[]} [opciones.ignorarReglas]
 * @param {string} [opciones.baseDir]
 */
export function auditarDirectorioWorkflowsCi(rutaDir, opciones = {}) {
  if (!esObjetoPlano(opciones)) {
    throw new TypeError('opciones debe ser un objeto plano.');
  }
  const reglasDesactivadas = normalizarReglasDesactivadas(
    opciones.reglasDesactivadas ?? opciones.ignorarReglas,
  );
  const baseDir =
    typeof opciones.baseDir === 'string' && opciones.baseDir.trim() !== ''
      ? resolve(opciones.baseDir)
      : null;

  const dirAbs = resolve(rutaDir);
  if (!existsSync(dirAbs) || !statSync(dirAbs).isDirectory()) {
    throw new TypeError(`La ruta "${rutaDir}" no es un directorio válido.`);
  }

  const archivos = readdirSync(dirAbs)
    .filter((nombre) => /\.(?:yml|yaml)$/i.test(nombre))
    .sort()
    .map((nombre) => join(dirAbs, nombre));

  const reportes = archivos.map((ruta) => {
    const rutaEtiqueta = baseDir ? relative(baseDir, ruta).replace(/\\/g, '/') : ruta;
    return auditarWorkflowCi(readFileSync(ruta, 'utf8'), rutaEtiqueta, {
      reglasDesactivadas: [...reglasDesactivadas],
    });
  });
  const hallazgos = reportes.flatMap((r) => r.hallazgos);
  const conteoPorSeveridad = { critica: 0, alta: 0, media: 0, baja: 0 };
  for (const h of hallazgos) {
    conteoPorSeveridad[h.severidad] += 1;
  }

  const puntajePromedio =
    reportes.length === 0
      ? 100
      : Math.round(
          (reportes.reduce((acc, r) => acc + r.puntajeSeguridadCi, 0) / reportes.length) * 100,
        ) / 100;

  return {
    directorio: dirAbs,
    totalWorkflows: reportes.length,
    totalHallazgos: hallazgos.length,
    conteoPorSeveridad,
    puntajeSeguridadCi: puntajePromedio,
    workflows: reportes,
    hallazgos,
  };
}

/**
 * Evalúa la compuerta de seguridad CI para un workflow individual o directorio de workflows.
 */
export function evaluarCompuertaWorkflowCi(reporteOContenido, opciones = {}) {
  const {
    minPuntaje = 80,
    maxCriticas = 0,
    maxAltas = 0,
    maxMedias = Infinity,
    archivo = 'workflow.yml',
  } = opciones;

  const reporte =
    typeof reporteOContenido === 'string'
      ? auditarWorkflowCi(reporteOContenido, archivo)
      : reporteOContenido;

  if (!reporte || typeof reporte !== 'object' || !reporte.conteoPorSeveridad) {
    throw new TypeError('Se requiere un reporte válido de auditarWorkflowCi/auditarDirectorioWorkflowsCi o YAML en string.');
  }

  const razonesRechazo = [];
  if (reporte.puntajeSeguridadCi < minPuntaje) {
    razonesRechazo.push(
      `Puntaje de seguridad CI (${reporte.puntajeSeguridadCi}/100) inferior al mínimo (${minPuntaje}).`,
    );
  }
  if (reporte.conteoPorSeveridad.critica > maxCriticas) {
    razonesRechazo.push(
      `Hallazgos críticos (${reporte.conteoPorSeveridad.critica}) superan el máximo (${maxCriticas}).`,
    );
  }
  if (reporte.conteoPorSeveridad.alta > maxAltas) {
    razonesRechazo.push(
      `Hallazgos altos (${reporte.conteoPorSeveridad.alta}) superan el máximo (${maxAltas}).`,
    );
  }
  if (reporte.conteoPorSeveridad.media > maxMedias) {
    razonesRechazo.push(
      `Hallazgos medios (${reporte.conteoPorSeveridad.media}) superan el máximo (${maxMedias}).`,
    );
  }

  return {
    aprobada: razonesRechazo.length === 0,
    razonesRechazo,
    umbrales: { minPuntaje, maxCriticas, maxAltas, maxMedias },
    reporte,
  };
}

/**
 * Formatea la evaluación o reporte de auditoría de workflows CI en Markdown para PRs.
 */
export function formatearReporteWorkflowCiMarkdown(evaluacionOReporte) {
  const esCompuerta = Boolean(evaluacionOReporte && typeof evaluacionOReporte === 'object' && evaluacionOReporte.reporte);
  const reporte = esCompuerta ? evaluacionOReporte.reporte : evaluacionOReporte;
  const estado = esCompuerta
    ? evaluacionOReporte.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.conteoPorSeveridad.critica === 0 && reporte.conteoPorSeveridad.alta === 0
      ? 'SALUDABLE'
      : 'CON RIESGOS';

  const objetivo = reporte.directorio ?? reporte.archivo ?? 'workflow.yml';
  const lineas = [
    `## Auditoría de Seguridad CI/CD (${objetivo}) — ${estado}`,
    '',
    `- **Puntaje de seguridad CI:** **${reporte.puntajeSeguridadCi}/100**`,
    `- **Hallazgos:** ${reporte.totalHallazgos} (Crítica: ${reporte.conteoPorSeveridad.critica} · Alta: ${reporte.conteoPorSeveridad.alta} · Media: ${reporte.conteoPorSeveridad.media} · Baja: ${reporte.conteoPorSeveridad.baja})`,
  ];

  if (reporte.totalWorkflows !== undefined) {
    lineas.push(`- **Workflows auditados:** ${reporte.totalWorkflows}`);
  } else if (reporte.totalJobs !== undefined) {
    lineas.push(`- **Jobs analizados:** ${reporte.totalJobs}`);
  }

  if (esCompuerta && evaluacionOReporte.razonesRechazo.length > 0) {
    lineas.push('', '### Razones de rechazo', '');
    for (const razon of evaluacionOReporte.razonesRechazo) {
      lineas.push(`- ${razon}`);
    }
  }

  if (reporte.hallazgos.length > 0) {
    lineas.push(
      '',
      '### Hallazgos detectados',
      '',
      '| Severidad | Regla | Línea | Detalle |',
      '| :---: | :--- | :---: | :--- |',
    );
    for (const h of reporte.hallazgos) {
      lineas.push(
        `| **${h.severidad.toUpperCase()}** | \`${h.regla}\` (\`${h.codigo}\`) | ${h.linea} | ${h.detalle.replace(/\|/g, '\\|')} |`,
      );
    }
  }

  return lineas.join('\n');
}

export { CONTEXTOS_NO_CONFIABLES, REGEX_SHA_40, REGEX_EXPRESION_GHA };

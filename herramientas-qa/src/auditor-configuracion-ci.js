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
import { join, resolve } from 'node:path';

export const REGLAS_CI_WORKFLOW = Object.freeze({
  CI001: Object.freeze({
    id: 'CI001',
    codigo: 'inyeccion-expresion-run',
    severidad: 'critica',
    penalizacion: 25,
    descripcion: 'Expresión de contexto controlable por atacante (${{ github.event.* / github.head_ref }}) interpolada directamente en `run:`.',
    sugerencia: 'Pasar el valor vía `env:` del paso y referenciar la variable de entorno entre comillas en el shell (`"$VAR"`).',
  }),
  CI002: Object.freeze({
    id: 'CI002',
    codigo: 'action-sin-sha-pinning',
    severidad: 'alta',
    penalizacion: 18,
    descripcion: 'Step `uses:` apunta a una etiqueta mutable (`@v4`, `@main`) en lugar de un commit SHA completo de 40 caracteres hexadecimales.',
    sugerencia: 'Fijar la versión al SHA completo del commit (ej. `actions/checkout@<40-hex-sha> # v4`) para prevenir ataques a la cadena de suministro.',
  }),
  CI003: Object.freeze({
    id: 'CI003',
    codigo: 'pull-request-target-riesgoso',
    severidad: 'alta',
    penalizacion: 20,
    descripcion: 'Workflow activado por `pull_request_target` que hace checkout explícito de la rama o SHA del PR (`head.ref` / `head.sha`).',
    sugerencia: 'Usar `pull_request` sin privilegios de escritura/secretos, o aislar la descarga de artefactos en un workflow separado `workflow_run`.',
  }),
  CI004: Object.freeze({
    id: 'CI004',
    codigo: 'permisos-excesivos-o-ausentes',
    severidad: 'media',
    penalizacion: 12,
    descripcion: 'Workflow con `permissions: write-all` o sin bloque explícito de mínimo privilegio `permissions:`.',
    sugerencia: 'Declarar `permissions: { contents: read }` (o los permisos mínimos estrictos requeridos) a nivel de workflow o job.',
  }),
  CI005: Object.freeze({
    id: 'CI005',
    codigo: 'job-sin-timeout',
    severidad: 'media',
    penalizacion: 10,
    descripcion: 'Job sin `timeout-minutes` explícito (el valor por defecto de 360 minutos oculta cuelgues y consume cuota).',
    sugerencia: 'Definir `timeout-minutes` acotado (ej. `10` o `15`) en cada job.',
  }),
  CI006: Object.freeze({
    id: 'CI006',
    codigo: 'secreto-expuesto-o-sin-concurrency',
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
      if (indent <= 4) {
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

export { CONTEXTOS_NO_CONFIABLES, REGEX_SHA_40, REGEX_EXPRESION_GHA };

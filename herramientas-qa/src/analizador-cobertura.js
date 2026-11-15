/**
 * Analizador de Cobertura LCOV, Auditor de Riesgo y Compuerta de Regresión CI
 *
 * Módulo puro sin dependencias externas para parsear reportes estándar `lcov.info`
 * (generados por Node `--experimental-test-coverage`, Jest, Vitest o c8/Istanbul),
 * cuantificar cobertura de líneas/ramas/funciones, detectar regresiones respecto a una
 * línea base y aplicar políticas diferenciadas en rutas críticas.
 */

function calcularPorcentaje(cubiertas, encontradas) {
  if (encontradas <= 0) return 100;
  return Number(((cubiertas / encontradas) * 100).toFixed(2));
}

function normalizarRutaArchivo(ruta) {
  return String(ruta ?? '').trim().replace(/\\/g, '/');
}

/**
 * Agrupa números de línea descubiertos en rangos legibles (e.g. [10, 11, 12, 18] -> ['10-12', '18']).
 * @param {number[]} lineas
 * @returns {string[]}
 */
export function agruparRangosLineas(lineas) {
  if (!Array.isArray(lineas) || lineas.length === 0) return [];
  const ordenadas = Array.from(new Set(lineas.filter((n) => Number.isInteger(n) && n > 0))).sort(
    (a, b) => a - b
  );
  if (ordenadas.length === 0) return [];

  const rangos = [];
  let inicio = ordenadas[0];
  let anterior = ordenadas[0];

  for (let i = 1; i < ordenadas.length; i += 1) {
    const actual = ordenadas[i];
    if (actual === anterior + 1) {
      anterior = actual;
      continue;
    }
    rangos.push(inicio === anterior ? String(inicio) : `${inicio}-${anterior}`);
    inicio = actual;
    anterior = actual;
  }

  rangos.push(inicio === anterior ? String(inicio) : `${inicio}-${anterior}`);
  return rangos;
}

function crearEstadoRegistro() {
  return {
    testName: '',
    ruta: '',
    lineHits: new Map(),
    fnHits: new Map(),
    branchStats: new Map(),
    resumenLf: null,
    resumenLh: null,
    resumenFnf: null,
    resumenFnh: null,
    resumenBrf: null,
    resumenBrh: null,
  };
}

function finalizarRegistro(estado) {
  let lf = estado.lineHits.size;
  let lh = 0;
  const lineasDescubiertas = [];

  for (const [numLinea, hits] of estado.lineHits.entries()) {
    if (hits > 0) {
      lh += 1;
    } else {
      lineasDescubiertas.push(numLinea);
    }
  }

  // Respaldo cuando el emisor solo incluye totales LF/LH sin líneas DA
  if (lf === 0 && estado.resumenLf !== null) {
    lf = estado.resumenLf;
    lh = estado.resumenLh ?? 0;
  }

  let fnf = estado.fnHits.size;
  let fnh = 0;
  const funcionesSinCobertura = [];
  for (const [nombreFn, hits] of estado.fnHits.entries()) {
    if (hits > 0) {
      fnh += 1;
    } else {
      funcionesSinCobertura.push(nombreFn);
    }
  }
  if (fnf === 0 && estado.resumenFnf !== null) {
    fnf = estado.resumenFnf;
    fnh = estado.resumenFnh ?? 0;
  }

  let brf = estado.branchStats.size;
  let brh = 0;
  for (const covered of estado.branchStats.values()) {
    if (covered) brh += 1;
  }
  if (brf === 0 && estado.resumenBrf !== null) {
    brf = estado.resumenBrf;
    brh = estado.resumenBrh ?? 0;
  }

  const lineasPorc = calcularPorcentaje(lh, lf);
  const funcionesPorc = calcularPorcentaje(fnh, fnf);
  const ramasPorc = calcularPorcentaje(brh, brf);

  return {
    testName: estado.testName,
    ruta: estado.ruta,
    lineas: { encontradas: lf, cubiertas: lh, porcentaje: lineasPorc },
    funciones: { encontradas: fnf, cubiertas: fnh, porcentaje: funcionesPorc },
    ramas: { encontradas: brf, cubiertas: brh, porcentaje: ramasPorc },
    lineasDescubiertas: lineasDescubiertas.sort((a, b) => a - b),
    rangosDescubiertos: agruparRangosLineas(lineasDescubiertas),
    funcionesSinCobertura: funcionesSinCobertura.sort(),
  };
}

/**
 * Parsea un reporte en formato estándar LCOV y retorna métricas detalladas por archivo.
 * @param {string} contenidoLcov
 */
export function parsearLcov(contenidoLcov) {
  if (typeof contenidoLcov !== 'string') {
    throw new Error('El contenido LCOV debe ser una cadena de texto.');
  }

  const registros = [];
  let actual = null;

  for (const rawLine of contenidoLcov.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line === 'end_of_record') {
      if (actual && actual.ruta) {
        registros.push(finalizarRegistro(actual));
      }
      actual = null;
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const clave = line.slice(0, colonIdx);
    const valor = line.slice(colonIdx + 1);

    if (!actual) {
      actual = crearEstadoRegistro();
    }

    switch (clave) {
      case 'TN':
        actual.testName = valor;
        break;
      case 'SF':
        actual.ruta = normalizarRutaArchivo(valor);
        break;
      case 'DA': {
        const [lineaStr, hitsStr] = valor.split(',');
        const numLinea = Number.parseInt(lineaStr, 10);
        const hits = Number.parseInt(hitsStr, 10) || 0;
        if (Number.isInteger(numLinea) && numLinea > 0) {
          actual.lineHits.set(numLinea, (actual.lineHits.get(numLinea) ?? 0) + hits);
        }
        break;
      }
      case 'FN': {
        const comaIdx = valor.indexOf(',');
        const nombreFn = comaIdx !== -1 ? valor.slice(comaIdx + 1) : valor;
        if (nombreFn && !actual.fnHits.has(nombreFn)) {
          actual.fnHits.set(nombreFn, 0);
        }
        break;
      }
      case 'FNDA': {
        const comaIdx = valor.indexOf(',');
        if (comaIdx !== -1) {
          const hits = Number.parseInt(valor.slice(0, comaIdx), 10) || 0;
          const nombreFn = valor.slice(comaIdx + 1);
          actual.fnHits.set(nombreFn, (actual.fnHits.get(nombreFn) ?? 0) + hits);
        }
        break;
      }
      case 'BRDA': {
        const [lineaStr, blockStr, branchStr, takenStr] = valor.split(',');
        const llave = `${lineaStr}:${blockStr}:${branchStr}`;
        const tomada = takenStr !== '-' && (Number.parseInt(takenStr, 10) || 0) > 0;
        actual.branchStats.set(llave, Boolean(actual.branchStats.get(llave)) || tomada);
        break;
      }
      case 'LF':
        actual.resumenLf = Number.parseInt(valor, 10) || 0;
        break;
      case 'LH':
        actual.resumenLh = Number.parseInt(valor, 10) || 0;
        break;
      case 'FNF':
        actual.resumenFnf = Number.parseInt(valor, 10) || 0;
        break;
      case 'FNH':
        actual.resumenFnh = Number.parseInt(valor, 10) || 0;
        break;
      case 'BRF':
        actual.resumenBrf = Number.parseInt(valor, 10) || 0;
        break;
      case 'BRH':
        actual.resumenBrh = Number.parseInt(valor, 10) || 0;
        break;
      default:
        break;
    }
  }

  // Tolerancia si el archivo LCOV omitió el último end_of_record
  if (actual && actual.ruta) {
    registros.push(finalizarRegistro(actual));
  }

  return registros;
}

/**
 * Consolida estadísticas ponderadas globales a partir de registros LCOV por archivo.
 * @param {ReturnType<typeof parsearLcov>} archivos
 */
export function calcularResumenCobertura(archivos) {
  let lfTotal = 0;
  let lhTotal = 0;
  let fnfTotal = 0;
  let fnhTotal = 0;
  let brfTotal = 0;
  let brhTotal = 0;

  for (const archivo of archivos) {
    lfTotal += archivo.lineas.encontradas;
    lhTotal += archivo.lineas.cubiertas;
    fnfTotal += archivo.funciones.encontradas;
    fnhTotal += archivo.funciones.cubiertas;
    brfTotal += archivo.ramas.encontradas;
    brhTotal += archivo.ramas.cubiertas;
  }

  const archivosOrdenadosPorRiesgo = [...archivos].sort(
    (a, b) => a.lineas.porcentaje - b.lineas.porcentaje || b.lineas.encontradas - a.lineas.encontradas
  );

  return {
    totalArchivos: archivos.length,
    lineas: {
      encontradas: lfTotal,
      cubiertas: lhTotal,
      porcentaje: calcularPorcentaje(lhTotal, lfTotal),
    },
    funciones: {
      encontradas: fnfTotal,
      cubiertas: fnhTotal,
      porcentaje: calcularPorcentaje(fnhTotal, fnfTotal),
    },
    ramas: {
      encontradas: brfTotal,
      cubiertas: brhTotal,
      porcentaje: calcularPorcentaje(brhTotal, brfTotal),
    },
    archivosOrdenadosPorRiesgo,
  };
}

/**
 * Evalúa una compuerta de calidad sobre cobertura global y módulos críticos específicos.
 * @param {ReturnType<typeof parsearLcov>} archivos
 * @param {object} [opciones]
 */
export function evaluarCompuertaCobertura(archivos, opciones = {}) {
  const {
    minLineasPorc = 80,
    minRamasPorc = 70,
    minFuncionesPorc = 80,
    reglasPorRuta = [],
  } = opciones;

  const resumen = calcularResumenCobertura(archivos);
  const infracciones = [];

  if (archivos.length === 0) {
    infracciones.push('El reporte LCOV no contiene registros de archivos válidos.');
  } else {
    if (resumen.lineas.porcentaje < minLineasPorc) {
      infracciones.push(
        `Cobertura global de líneas (${resumen.lineas.porcentaje}%) inferior al mínimo requerido (${minLineasPorc}%).`
      );
    }
    if (resumen.ramas.porcentaje < minRamasPorc) {
      infracciones.push(
        `Cobertura global de ramas (${resumen.ramas.porcentaje}%) inferior al mínimo requerido (${minRamasPorc}%).`
      );
    }
    if (resumen.funciones.porcentaje < minFuncionesPorc) {
      infracciones.push(
        `Cobertura global de funciones (${resumen.funciones.porcentaje}%) inferior al mínimo requerido (${minFuncionesPorc}%).`
      );
    }
  }

  const incumplimientosCriticos = [];
  for (const regla of reglasPorRuta) {
    const matcher =
      regla.patron instanceof RegExp
        ? regla.patron
        : new RegExp(String(regla.patron), 'i');

    for (const archivo of archivos) {
      if (!matcher.test(archivo.ruta)) continue;

      const minArchLineas = regla.minLineasPorc ?? minLineasPorc;
      const minArchRamas = regla.minRamasPorc ?? minRamasPorc;

      if (archivo.lineas.porcentaje < minArchLineas || archivo.ramas.porcentaje < minArchRamas) {
        const detalle = `${archivo.ruta}: líneas ${archivo.lineas.porcentaje}% (req ${minArchLineas}%), ramas ${archivo.ramas.porcentaje}% (req ${minArchRamas}%)`;
        infracciones.push(`Módulo crítico bajo umbral [${detalle}]`);
        incumplimientosCriticos.push({
          ruta: archivo.ruta,
          lineasPorc: archivo.lineas.porcentaje,
          ramasPorc: archivo.ramas.porcentaje,
          rangosDescubiertos: archivo.rangosDescubiertos,
        });
      }
    }
  }

  return {
    aprobada: infracciones.length === 0,
    resumen,
    infracciones,
    incumplimientosCriticos,
  };
}

/**
 * Compara cobertura actual contra una línea base ("ratchet gate") para prevenir
 * caídas silenciosas de cobertura en Pull Requests.
 * @param {ReturnType<typeof parsearLcov>} archivosActuales
 * @param {ReturnType<typeof parsearLcov>} archivosBase
 * @param {number} [maxRegresionPorc=0.5]
 */
export function compararCoberturaContraLineaBase(
  archivosActuales,
  archivosBase,
  maxRegresionPorc = 0.5
) {
  const actualRes = calcularResumenCobertura(archivosActuales);
  const baseRes = calcularResumenCobertura(archivosBase);

  const deltaGlobalLineasPorc = Number(
    (actualRes.lineas.porcentaje - baseRes.lineas.porcentaje).toFixed(2)
  );
  const deltaGlobalRamasPorc = Number(
    (actualRes.ramas.porcentaje - baseRes.ramas.porcentaje).toFixed(2)
  );

  const mapaBase = new Map(archivosBase.map((a) => [a.ruta, a]));
  const regresionesPorArchivo = [];
  const archivosNuevos = [];
  const mejoras = [];

  for (const actual of archivosActuales) {
    const prev = mapaBase.get(actual.ruta);
    if (!prev) {
      archivosNuevos.push({
        ruta: actual.ruta,
        lineasPorc: actual.lineas.porcentaje,
      });
      continue;
    }

    const deltaLineas = Number((actual.lineas.porcentaje - prev.lineas.porcentaje).toFixed(2));
    if (deltaLineas < -maxRegresionPorc) {
      regresionesPorArchivo.push({
        ruta: actual.ruta,
        basePorc: prev.lineas.porcentaje,
        actualPorc: actual.lineas.porcentaje,
        deltaPorc: deltaLineas,
      });
    } else if (deltaLineas > 0) {
      mejoras.push({
        ruta: actual.ruta,
        deltaPorc: deltaLineas,
      });
    }
  }

  const regresionGlobal =
    deltaGlobalLineasPorc < -maxRegresionPorc || deltaGlobalRamasPorc < -maxRegresionPorc;

  return {
    sinRegresion: !regresionGlobal && regresionesPorArchivo.length === 0,
    deltaGlobalLineasPorc,
    deltaGlobalRamasPorc,
    regresionGlobal,
    regresionesPorArchivo,
    archivosNuevos,
    mejoras,
  };
}

/**
 * Formatea un reporte ejecutivo en Markdown para resúmenes de Pull Request o CI.
 * @param {ReturnType<typeof evaluarCompuertaCobertura>} evaluacion
 */
export function formatearResumenCoberturaMarkdown(evaluacion) {
  const { aprobada, resumen, infracciones } = evaluacion;
  const estado = aprobada ? 'APROBADA' : 'RECHAZADA';
  const filas = [
    `## Compuerta de Cobertura QA: ${estado}`,
    '',
    '| Métrica | Cubiertas | Totales | Porcentaje |',
    '|---|---:|---:|---:|',
    `| **Líneas** | ${resumen.lineas.cubiertas} | ${resumen.lineas.encontradas} | **${resumen.lineas.porcentaje}%** |`,
    `| **Ramas** | ${resumen.ramas.cubiertas} | ${resumen.ramas.encontradas} | **${resumen.ramas.porcentaje}%** |`,
    `| **Funciones** | ${resumen.funciones.cubiertas} | ${resumen.funciones.encontradas} | **${resumen.funciones.porcentaje}%** |`,
  ];

  if (infracciones.length > 0) {
    filas.push('', '### Infracciones Detectadas');
    for (const inf of infracciones) {
      filas.push(`- ${inf}`);
    }
  }

  return filas.join('\n');
}

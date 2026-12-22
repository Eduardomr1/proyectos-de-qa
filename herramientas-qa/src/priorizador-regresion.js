import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Reglas por defecto para inferir criticidad de negocio/seguridad a partir de rutas, nombres o etiquetas.
 */
export const REGLAS_CRITICIDAD_REGRESION = Object.freeze([
  Object.freeze({
    id: 'crit-autenticacion',
    nivel: 'critica',
    peso: 1.0,
    patron: /(?:^|[/._-])(auth|login|logout|session|jwt|oauth|sso|permiso|rbac|acl)(?:$|[/._-])/i,
  }),
  Object.freeze({
    id: 'crit-pagos-facturacion',
    nivel: 'critica',
    peso: 1.0,
    patron: /(?:^|[/._-])(pago|pagos|payment|checkout|billing|stripe|factura|orden|order)(?:$|[/._-])/i,
  }),
  Object.freeze({
    id: 'crit-seguridad-privacidad',
    nivel: 'critica',
    peso: 0.95,
    patron: /(?:^|[/._-])(seguridad|security|crypto|secret|token|privacidad|privacy|pii)(?:$|[/._-])/i,
  }),
  Object.freeze({
    id: 'crit-contratos-datos',
    nivel: 'alta',
    peso: 0.8,
    patron: /(?:^|[/._-])(contrato|contract|schema|openapi|migracion|migration|database|db|sql)(?:$|[/._-])/i,
  }),
  Object.freeze({
    id: 'crit-nucleo-infra',
    nivel: 'alta',
    peso: 0.75,
    patron: /(?:^|[/._-])(core|kernel|router|middleware|gateway|config|smoke)(?:$|[/._-])/i,
  }),
]);

export const PESOS_RIESGO_POR_DEFECTO = Object.freeze({
  cambioDirecto: 40,
  cambioDependencia: 25,
  criticidad: 20,
  falloReciente: 10,
  flakiness: 5,
});

const MAPA_CRITICIDAD_NUMERICA = Object.freeze({
  critica: 1.0,
  alta: 0.75,
  media: 0.45,
  baja: 0.15,
});

function normalizarRuta(ruta) {
  return String(ruta ?? '')
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
}

function redondear2(valor) {
  return Math.round((valor + Number.EPSILON) * 100) / 100;
}

function limitarRango(valor, min, max) {
  return Math.min(max, Math.max(min, valor));
}

function inferirModuloDesdeArchivoTest(archivoTest) {
  const limpio = normalizarRuta(archivoTest);
  if (!limpio) return [];
  const base = limpio.split('/').pop() ?? '';
  const sinExtension = base.replace(/\.(test|spec)\.(js|mjs|cjs|ts|tsx|jsx)$/i, '');
  if (!sinExtension || sinExtension === base) return [];
  return [sinExtension];
}

function rutasCoinciden(rutaA, rutaB) {
  const a = normalizarRuta(rutaA).toLowerCase();
  const b = normalizarRuta(rutaB).toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.endsWith(`/${b}`) || b.endsWith(`/${a}`)) return true;

  const baseA = a.split('/').pop()?.replace(/\.[^.]+$/, '') ?? '';
  const baseB = b.split('/').pop()?.replace(/\.[^.]+$/, '') ?? '';
  return Boolean(baseA && baseB && baseA === baseB);
}

/**
 * Normaliza un inventario de pruebas unitarias, integracion o E2E.
 * @param {Array<object>|{pruebas?: Array<object>, tests?: Array<object>}} entrada
 * @returns {Array<object>}
 */
export function normalizarInventarioPruebas(entrada) {
  const lista = Array.isArray(entrada)
    ? entrada
    : entrada && typeof entrada === 'object'
      ? entrada.pruebas ?? entrada.tests
      : null;

  if (!Array.isArray(lista)) {
    throw new TypeError(
      'El inventario de pruebas debe ser un arreglo o un objeto con la propiedad "pruebas" o "tests".'
    );
  }

  return lista.map((item, indice) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TypeError(`Elemento de prueba invalido en el indice ${indice}.`);
    }

    const nombreCrudo = item.nombre ?? item.id ?? item.title ?? item.name;
    if (typeof nombreCrudo !== 'string' || nombreCrudo.trim() === '') {
      throw new TypeError(`La prueba en el indice ${indice} requiere un "nombre" o "id" no vacio.`);
    }

    const duracionCruda = item.duracionMs ?? item.durationMs ?? item.duracion ?? 1000;
    const duracionMs = Number(duracionCruda);
    if (!Number.isFinite(duracionMs) || duracionMs < 0) {
      throw new RangeError(`Duracion invalida en "${nombreCrudo}": ${duracionCruda}.`);
    }

    const archivo = normalizarRuta(item.archivo ?? item.file ?? '');
    const etiquetasRaw = item.etiquetas ?? item.tags ?? [];
    const etiquetas = Array.isArray(etiquetasRaw)
      ? etiquetasRaw.map((t) => String(t).trim()).filter(Boolean)
      : [];

    const modulosRaw = item.modulos ?? item.cubre ?? item.archivosCubiertos ?? item.covers ?? [];
    const modulosExplicitos = Array.isArray(modulosRaw)
      ? modulosRaw.map(normalizarRuta).filter(Boolean)
      : [];
    const modulos =
      modulosExplicitos.length > 0 ? modulosExplicitos : inferirModuloDesdeArchivoTest(archivo);

    const ejecucionesRecientes = Math.max(0, Number(item.ejecucionesRecientes ?? item.runs ?? 0) || 0);
    const fallosRecientes = Math.max(0, Number(item.fallosRecientes ?? item.failures ?? 0) || 0);

    let tasaFallo = 0;
    if (item.tasaFallo !== undefined && item.tasaFallo !== null) {
      tasaFallo = limitarRango(Number(item.tasaFallo) || 0, 0, 1);
    } else if (ejecucionesRecientes > 0) {
      tasaFallo = limitarRango(fallosRecientes / ejecucionesRecientes, 0, 1);
    } else if (fallosRecientes > 0) {
      tasaFallo = 1;
    }

    const tasaFlaky = limitarRango(Number(item.tasaFlaky ?? item.flakiness ?? 0) || 0, 0, 1);

    let criticidadExplicita = null;
    if (typeof item.criticidad === 'string') {
      const clave = item.criticidad.trim().toLowerCase();
      if (Object.hasOwn(MAPA_CRITICIDAD_NUMERICA, clave)) {
        criticidadExplicita = { nivel: clave, peso: MAPA_CRITICIDAD_NUMERICA[clave] };
      }
    } else if (typeof item.criticidad === 'number' && Number.isFinite(item.criticidad)) {
      const peso = limitarRango(item.criticidad, 0, 1);
      const nivel = peso >= 0.85 ? 'critica' : peso >= 0.65 ? 'alta' : peso >= 0.35 ? 'media' : 'baja';
      criticidadExplicita = { nivel, peso };
    }

    const esSmoke = etiquetas.some((e) => /^(smoke|obligatoria|critical-path)$/i.test(e));
    const obligatoria = Boolean(item.obligatoria ?? item.mandatory ?? esSmoke);

    return {
      id: String(item.id ?? nombreCrudo).trim(),
      nombre: nombreCrudo.trim(),
      archivo,
      duracionMs,
      modulos,
      etiquetas,
      criticidadExplicita,
      fallosRecientes,
      ejecucionesRecientes,
      tasaFallo: redondear2(tasaFallo),
      tasaFlaky: redondear2(tasaFlaky),
      obligatoria,
    };
  });
}

/**
 * Normaliza archivos modificados desde arreglo, objetos diff o texto plano (p. ej. git diff --name-only).
 * @param {string|Array<string|object>|null|undefined} cambios
 * @returns {Array<{archivo: string, lineasCambiadas: number}>}
 */
export function normalizarCambiosDiff(cambios) {
  if (!cambios) return [];

  let elementos = [];
  if (typeof cambios === 'string') {
    elementos = cambios
      .split(/\r?\n|,/)
      .map((linea) => linea.trim())
      .filter(Boolean);
  } else if (Array.isArray(cambios)) {
    elementos = cambios;
  } else if (typeof cambios === 'object' && Array.isArray(cambios.archivos ?? cambios.cambios)) {
    elementos = cambios.archivos ?? cambios.cambios;
  } else {
    throw new TypeError('Los cambios deben ser una cadena, un arreglo o un objeto con "archivos".');
  }

  const mapa = new Map();
  for (const item of elementos) {
    const archivo =
      typeof item === 'string'
        ? normalizarRuta(item)
        : normalizarRuta(item?.archivo ?? item?.file ?? item?.path ?? '');
    if (!archivo) continue;

    const lineas =
      typeof item === 'object' && item !== null
        ? Math.max(1, Number(item.lineasCambiadas ?? item.linesChanged ?? item.lineas ?? 1) || 1)
        : 1;

    const previo = mapa.get(archivo);
    if (previo) {
      previo.lineasCambiadas += lineas;
    } else {
      mapa.set(archivo, { archivo, lineasCambiadas: lineas });
    }
  }

  return Array.from(mapa.values());
}

/**
 * Construye mapa inverso de impacto transitivo a partir de grafo de dependencias.
 * Si `dependencias['src/pagos.js'] = ['src/auth.js']`, un cambio en `src/auth.js`
 * impacta transitivamente a `src/pagos.js`.
 * @param {Record<string, string[]>} dependencias
 * @param {Array<{archivo: string}>} cambiosNormalizados
 * @returns {Set<string>}
 */
function calcularModulosImpactadosPorDependencia(dependencias, cambiosNormalizados) {
  const impactados = new Set();
  if (!dependencias || typeof dependencias !== 'object' || cambiosNormalizados.length === 0) {
    return impactados;
  }

  const grafoInverso = new Map();
  for (const [modulo, deps] of Object.entries(dependencias)) {
    if (!Array.isArray(deps)) continue;
    const modNorm = normalizarRuta(modulo);
    for (const dep of deps) {
      const depNorm = normalizarRuta(dep);
      if (!depNorm) continue;
      if (!grafoInverso.has(depNorm)) grafoInverso.set(depNorm, new Set());
      grafoInverso.get(depNorm).add(modNorm);
    }
  }

  const cola = cambiosNormalizados.map((c) => c.archivo);
  const visitados = new Set();

  while (cola.length > 0) {
    const actual = cola.shift();
    if (visitados.has(actual)) continue;
    visitados.add(actual);

    for (const [claveDep, dependientes] of grafoInverso.entries()) {
      if (rutasCoinciden(actual, claveDep)) {
        for (const dependiente of dependientes) {
          if (!visitados.has(dependiente)) {
            impactados.add(dependiente);
            cola.push(dependiente);
          }
        }
      }
    }
  }

  return impactados;
}

function evaluarCriticidadPrueba(prueba, reglasCriticidad) {
  if (prueba.criticidadExplicita) {
    return {
      nivel: prueba.criticidadExplicita.nivel,
      peso: prueba.criticidadExplicita.peso,
      reglaId: 'explicita',
    };
  }

  const candidatos = [prueba.nombre, prueba.archivo, ...prueba.modulos, ...prueba.etiquetas].filter(Boolean);
  let mejor = { nivel: 'baja', peso: 0.15, reglaId: null };

  for (const regla of reglasCriticidad) {
    const coincide = candidatos.some((texto) => regla.patron.test(texto));
    if (coincide && regla.peso > mejor.peso) {
      mejor = { nivel: regla.nivel, peso: regla.peso, reglaId: regla.id };
    }
  }

  return mejor;
}

/**
 * Calcula el puntaje de riesgo (0-100) y razones explicables para una prueba individual.
 * @param {object} pruebaNormalizada
 * @param {object} contexto
 * @returns {object}
 */
export function calcularPuntajeRiesgoPrueba(pruebaNormalizada, contexto = {}) {
  const cambios = contexto.cambios ?? [];
  const modulosDependientes = contexto.modulosDependientes ?? new Set();
  const reglasCriticidad = contexto.reglasCriticidad ?? REGLAS_CRITICIDAD_REGRESION;
  const pesos = { ...PESOS_RIESGO_POR_DEFECTO, ...(contexto.pesos ?? {}) };

  const razones = [];
  const coincidenciasDirectas = [];
  const coincidenciasDependencia = [];

  for (const cambio of cambios) {
    const tocaModulo = pruebaNormalizada.modulos.some((m) => rutasCoinciden(m, cambio.archivo));
    const tocaArchivoTest =
      pruebaNormalizada.archivo && rutasCoinciden(pruebaNormalizada.archivo, cambio.archivo);
    if (tocaModulo || tocaArchivoTest) {
      coincidenciasDirectas.push(cambio.archivo);
    }
  }

  if (coincidenciasDirectas.length === 0 && modulosDependientes.size > 0) {
    for (const depImpactada of modulosDependientes) {
      if (pruebaNormalizada.modulos.some((m) => rutasCoinciden(m, depImpactada))) {
        coincidenciasDependencia.push(depImpactada);
      }
    }
  }

  const impactoDirecto = coincidenciasDirectas.length > 0;
  const impactoDependencia = !impactoDirecto && coincidenciasDependencia.length > 0;

  let puntosCambio = 0;
  if (impactoDirecto) {
    puntosCambio = pesos.cambioDirecto;
    razones.push(`impacto-directo:${coincidenciasDirectas.slice(0, 3).join(',')}`);
  } else if (impactoDependencia) {
    puntosCambio = pesos.cambioDependencia;
    razones.push(`impacto-dependencia:${coincidenciasDependencia.slice(0, 3).join(',')}`);
  }

  const criticidad = evaluarCriticidadPrueba(pruebaNormalizada, reglasCriticidad);
  const puntosCriticidad = criticidad.peso * pesos.criticidad;
  if (criticidad.nivel === 'critica' || criticidad.nivel === 'alta') {
    razones.push(`criticidad:${criticidad.nivel}`);
  }

  const puntosFallos = pruebaNormalizada.tasaFallo * pesos.falloReciente;
  if (pruebaNormalizada.tasaFallo > 0) {
    razones.push(`fallos-recientes:${Math.round(pruebaNormalizada.tasaFallo * 100)}%`);
  }

  const puntosFlaky = pruebaNormalizada.tasaFlaky * pesos.flakiness;
  if (pruebaNormalizada.tasaFlaky > 0) {
    razones.push(`flaky:${Math.round(pruebaNormalizada.tasaFlaky * 100)}%`);
  }

  if (pruebaNormalizada.obligatoria) {
    razones.push('obligatoria');
  }

  const puntajeBruto = puntosCambio + puntosCriticidad + puntosFallos + puntosFlaky;
  const puntajeRiesgo = redondear2(limitarRango(puntajeBruto, 0, 100));
  const nivelRiesgo =
    puntajeRiesgo >= 75
      ? 'critico'
      : puntajeRiesgo >= 50
        ? 'alto'
        : puntajeRiesgo >= 25
          ? 'medio'
          : 'bajo';

  const duracionSeg = Math.max(0.05, pruebaNormalizada.duracionMs / 1000);
  const densidadRiesgoPorSegundo = redondear2(puntajeRiesgo / duracionSeg);

  return {
    ...pruebaNormalizada,
    impactoDirecto,
    impactoDependencia,
    impactada: impactoDirecto || impactoDependencia,
    nivelCriticidad: criticidad.nivel,
    puntajeRiesgo,
    nivelRiesgo,
    densidadRiesgoPorSegundo,
    razones,
  };
}

function seleccionarConMochilaOptima(candidatas, presupuestoRestanteMs) {
  const escalaMs = Math.max(50, Math.ceil(presupuestoRestanteMs / 2000));
  const capacidad = Math.floor(presupuestoRestanteMs / escalaMs);
  if (capacidad <= 0 || candidatas.length === 0) {
    return { elegidas: [], descartadas: [...candidatas], usoDp: false };
  }

  const n = candidatas.length;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(capacidad + 1));

  for (let i = 1; i <= n; i += 1) {
    const prueba = candidatas[i - 1];
    const peso = Math.max(1, Math.ceil(prueba.duracionMs / escalaMs));
    const valor = prueba.puntajeRiesgo;

    for (let w = 0; w <= capacidad; w += 1) {
      let mejor = dp[i - 1][w];
      if (peso <= w) {
        const conPrueba = dp[i - 1][w - peso] + valor;
        if (conPrueba > mejor) {
          mejor = conPrueba;
        }
      }
      dp[i][w] = mejor;
    }
  }

  const seleccionIdx = new Set();
  let w = capacidad;
  for (let i = n; i >= 1; i -= 1) {
    if (dp[i][w] !== dp[i - 1][w]) {
      seleccionIdx.add(i - 1);
      const peso = Math.max(1, Math.ceil(candidatas[i - 1].duracionMs / escalaMs));
      w = Math.max(0, w - peso);
    }
  }

  const elegidas = [];
  const descartadas = [];
  for (let i = 0; i < n; i += 1) {
    if (seleccionIdx.has(i)) elegidas.push(candidatas[i]);
    else descartadas.push(candidatas[i]);
  }

  return { elegidas, descartadas, usoDp: true };
}

/**
 * Prioriza pruebas por riesgo y selecciona el subconjunto optimo dentro del presupuesto CI.
 * @param {Array<object>|object} inventario
 * @param {object} [opciones]
 * @returns {object}
 */
export function priorizarSuiteRegresion(inventario, opciones = {}) {
  const pruebas = normalizarInventarioPruebas(inventario);
  const cambios = normalizarCambiosDiff(opciones.cambios);
  const dependencias = opciones.dependencias ?? {};
  const reglasCriticidad = opciones.reglasCriticidad ?? REGLAS_CRITICIDAD_REGRESION;
  const estrategia = opciones.estrategia ?? 'eficiencia';
  const incluirObligatorias = opciones.incluirObligatorias ?? true;
  const minPuntajeInclusion = Number(opciones.minPuntajeInclusion ?? 0);

  if (!['eficiencia', 'riesgo', 'optimo'].includes(estrategia)) {
    throw new RangeError(
      `Estrategia de priorizacion invalida: "${estrategia}". Usa "eficiencia", "riesgo" u "optimo".`
    );
  }

  const presupuestoRaw = opciones.presupuestoMs ?? Infinity;
  const presupuestoMs = Number(presupuestoRaw);
  if (Number.isNaN(presupuestoMs) || presupuestoMs < 0) {
    throw new RangeError(`Presupuesto de tiempo CI invalido: ${presupuestoRaw}.`);
  }

  const modulosDependientes = calcularModulosImpactadosPorDependencia(dependencias, cambios);
  const evaluadas = pruebas.map((prueba) =>
    calcularPuntajeRiesgoPrueba(prueba, {
      cambios,
      modulosDependientes,
      reglasCriticidad,
      pesos: opciones.pesos,
    })
  );

  const obligatorias = incluirObligatorias ? evaluadas.filter((p) => p.obligatoria) : [];
  const opcionales = evaluadas.filter((p) => !(incluirObligatorias && p.obligatoria));

  const comparadorRiesgo = (a, b) =>
    b.puntajeRiesgo - a.puntajeRiesgo ||
    a.duracionMs - b.duracionMs ||
    a.nombre.localeCompare(b.nombre);

  const comparadorEficiencia = (a, b) =>
    Number(b.impactada) - Number(a.impactada) ||
    b.densidadRiesgoPorSegundo - a.densidadRiesgoPorSegundo ||
    b.puntajeRiesgo - a.puntajeRiesgo ||
    a.nombre.localeCompare(b.nombre);

  obligatorias.sort(comparadorRiesgo);

  let tiempoAcumulado = 0;
  const seleccionadas = [];
  const diferidas = [];

  for (const prueba of obligatorias) {
    tiempoAcumulado += prueba.duracionMs;
    seleccionadas.push(prueba);
  }

  const excedePresupuestoObligatorias =
    Number.isFinite(presupuestoMs) && tiempoAcumulado > presupuestoMs;

  const elegibles = [];
  for (const prueba of opcionales) {
    if (prueba.puntajeRiesgo < minPuntajeInclusion) {
      diferidas.push({ ...prueba, motivoDiferida: 'debajo-umbral-riesgo' });
    } else {
      elegibles.push(prueba);
    }
  }

  let estrategiaUsada = estrategia;
  if (!Number.isFinite(presupuestoMs)) {
    elegibles.sort(estrategia === 'riesgo' ? comparadorRiesgo : comparadorEficiencia);
    for (const prueba of elegibles) {
      tiempoAcumulado += prueba.duracionMs;
      seleccionadas.push(prueba);
    }
  } else {
    const restanteMs = Math.max(0, presupuestoMs - tiempoAcumulado);
    if (estrategia === 'optimo' && elegibles.length <= 500 && restanteMs > 0) {
      const { elegidas, descartadas, usoDp } = seleccionarConMochilaOptima(elegibles, restanteMs);
      if (usoDp) {
        elegidas.sort(comparadorRiesgo);
        for (const p of elegidas) {
          tiempoAcumulado += p.duracionMs;
          seleccionadas.push(p);
        }
        descartadas.sort(comparadorRiesgo);
        for (const p of descartadas) {
          diferidas.push({ ...p, motivoDiferida: 'fuera-presupuesto-ci' });
        }
      } else {
        estrategiaUsada = 'eficiencia';
      }
    }

    if (estrategia !== 'optimo' || estrategiaUsada !== 'optimo') {
      elegibles.sort(estrategia === 'riesgo' ? comparadorRiesgo : comparadorEficiencia);
      for (const prueba of elegibles) {
        if (tiempoAcumulado + prueba.duracionMs <= presupuestoMs) {
          tiempoAcumulado += prueba.duracionMs;
          seleccionadas.push(prueba);
        } else {
          diferidas.push({ ...prueba, motivoDiferida: 'fuera-presupuesto-ci' });
        }
      }
    }
  }

  let acumulado = 0;
  const seleccionadasConOrden = seleccionadas.map((prueba, idx) => {
    acumulado += prueba.duracionMs;
    return {
      orden: idx + 1,
      ...prueba,
      duracionAcumuladaMs: acumulado,
    };
  });

  diferidas.sort(comparadorRiesgo);

  const duracionTotalSuiteMs = evaluadas.reduce((acc, p) => acc + p.duracionMs, 0);
  const duracionSeleccionadaMs = acumulado;
  const ahorroTiempoMs = Math.max(0, duracionTotalSuiteMs - duracionSeleccionadaMs);
  const ahorroTiempoPorc =
    duracionTotalSuiteMs > 0 ? redondear2((ahorroTiempoMs / duracionTotalSuiteMs) * 100) : 0;

  const riesgoTotalSuite = redondear2(evaluadas.reduce((acc, p) => acc + p.puntajeRiesgo, 0));
  const riesgoCubierto = redondear2(
    seleccionadasConOrden.reduce((acc, p) => acc + p.puntajeRiesgo, 0)
  );
  const coberturaRiesgoPorc =
    riesgoTotalSuite > 0 ? redondear2((riesgoCubierto / riesgoTotalSuite) * 100) : 100;

  const pruebasImpactadasTotal = evaluadas.filter((p) => p.impactada).length;
  const pruebasImpactadasCubiertas = seleccionadasConOrden.filter((p) => p.impactada).length;
  const coberturaImpactoPorc =
    pruebasImpactadasTotal > 0
      ? redondear2((pruebasImpactadasCubiertas / pruebasImpactadasTotal) * 100)
      : 100;

  const utilizacionPresupuestoPorc = Number.isFinite(presupuestoMs)
    ? presupuestoMs > 0
      ? redondear2((duracionSeleccionadaMs / presupuestoMs) * 100)
      : duracionSeleccionadaMs > 0
        ? 100
        : 0
    : null;

  return {
    resumen: {
      totalPruebas: evaluadas.length,
      pruebasSeleccionadas: seleccionadasConOrden.length,
      pruebasDiferidas: diferidas.length,
      archivosCambiados: cambios.length,
      duracionTotalSuiteMs,
      duracionSeleccionadaMs,
      ahorroTiempoMs,
      ahorroTiempoPorc,
      presupuestoMs: Number.isFinite(presupuestoMs) ? presupuestoMs : null,
      utilizacionPresupuestoPorc,
      excedePresupuestoObligatorias,
      riesgoTotalSuite,
      riesgoCubierto,
      coberturaRiesgoPorc,
      pruebasImpactadasTotal,
      pruebasImpactadasCubiertas,
      coberturaImpactoPorc,
      estrategiaUsada,
    },
    cambios,
    seleccionadas: seleccionadasConOrden,
    diferidas,
  };
}

/**
 * Evalua si el plan de regresion priorizado cumple con la compuerta de calidad CI.
 * @param {object} planOEntrada
 * @param {object} [opciones]
 * @returns {object}
 */
export function evaluarCompuertaRegresion(planOEntrada, opciones = {}) {
  const plan =
    planOEntrada && typeof planOEntrada === 'object' && Object.hasOwn(planOEntrada, 'seleccionadas')
      ? planOEntrada
      : priorizarSuiteRegresion(planOEntrada?.inventario ?? planOEntrada, {
          ...opciones,
          ...(planOEntrada && !Array.isArray(planOEntrada) ? planOEntrada : {}),
        });

  const minCoberturaRiesgoPorc = Number(opciones.minCoberturaRiesgoPorc ?? 80);
  const minCoberturaImpactoPorc = Number(opciones.minCoberturaImpactoPorc ?? 100);
  const maxExcesoPresupuestoMs = Number(opciones.maxExcesoPresupuestoMs ?? 0);
  const maxPruebasCriticasDiferidas = Number(opciones.maxPruebasCriticasDiferidas ?? 0);
  const minPruebasSeleccionadas = Number(
    opciones.minPruebasSeleccionadas ?? (plan.resumen.totalPruebas > 0 ? 1 : 0)
  );

  const violaciones = [];

  if (plan.resumen.coberturaRiesgoPorc < minCoberturaRiesgoPorc) {
    violaciones.push(
      `Cobertura de riesgo insuficiente: ${plan.resumen.coberturaRiesgoPorc}% < minimo ${minCoberturaRiesgoPorc}%.`
    );
  }

  if (plan.resumen.coberturaImpactoPorc < minCoberturaImpactoPorc) {
    violaciones.push(
      `Cobertura de pruebas impactadas insuficiente: ${plan.resumen.coberturaImpactoPorc}% < minimo ${minCoberturaImpactoPorc}%.`
    );
  }

  if (plan.resumen.presupuestoMs !== null) {
    const excesoMs = Math.max(0, plan.resumen.duracionSeleccionadaMs - plan.resumen.presupuestoMs);
    if (excesoMs > maxExcesoPresupuestoMs) {
      violaciones.push(
        `Las pruebas obligatorias exceden el presupuesto CI por ${excesoMs} ms (maximo permitido ${maxExcesoPresupuestoMs} ms).`
      );
    }
  }

  const criticasDiferidas = plan.diferidas.filter((p) => p.nivelRiesgo === 'critico');
  if (criticasDiferidas.length > maxPruebasCriticasDiferidas) {
    violaciones.push(
      `Se diferieron ${criticasDiferidas.length} pruebas de riesgo critico (maximo permitido ${maxPruebasCriticasDiferidas}): ${criticasDiferidas
        .slice(0, 3)
        .map((p) => p.nombre)
        .join(', ')}.`
    );
  }

  if (plan.resumen.pruebasSeleccionadas < minPruebasSeleccionadas) {
    violaciones.push(
      `Pruebas seleccionadas insuficientes: ${plan.resumen.pruebasSeleccionadas} < minimo ${minPruebasSeleccionadas}.`
    );
  }

  return {
    aprobada: violaciones.length === 0,
    violaciones,
    umbrales: {
      minCoberturaRiesgoPorc,
      minCoberturaImpactoPorc,
      maxExcesoPresupuestoMs,
      maxPruebasCriticasDiferidas,
      minPruebasSeleccionadas,
    },
    resumen: plan.resumen,
    cambios: plan.cambios,
    seleccionadas: plan.seleccionadas,
    diferidas: plan.diferidas,
  };
}

/**
 * Carga inventario y opcionalmente cambios/dependencias desde archivos en disco y prioriza la suite.
 * @param {{rutaInventario: string, rutaCambios?: string, rutaDependencias?: string, opciones?: object}} params
 * @returns {object}
 */
export function priorizarDesdeArchivos({
  rutaInventario,
  rutaCambios,
  rutaDependencias,
  opciones = {},
}) {
  if (!rutaInventario) {
    throw new TypeError('Se requiere "rutaInventario" para priorizar desde archivos.');
  }

  const inventario = JSON.parse(readFileSync(resolve(rutaInventario), 'utf8'));

  let cambios = opciones.cambios ?? [];
  if (rutaCambios) {
    const contenidoCambios = readFileSync(resolve(rutaCambios), 'utf8');
    if (rutaCambios.toLowerCase().endsWith('.json')) {
      cambios = JSON.parse(contenidoCambios);
    } else {
      cambios = contenidoCambios;
    }
  }

  let dependencias = opciones.dependencias ?? {};
  if (rutaDependencias) {
    dependencias = JSON.parse(readFileSync(resolve(rutaDependencias), 'utf8'));
  }

  return priorizarSuiteRegresion(inventario, {
    ...opciones,
    cambios,
    dependencias,
  });
}

/**
 * Formatea un reporte ejecutivo en Markdown para Pull Requests o pipelines CI.
 * @param {object} resultado
 * @returns {string}
 */
export function formatearReporteRegresionMarkdown(resultado) {
  const r = resultado.resumen;
  const tieneCompuerta = Object.hasOwn(resultado, 'aprobada');
  const estado = tieneCompuerta
    ? resultado.aprobada
      ? '✅ Compuerta APROBADA'
      : '❌ Compuerta BLOQUEADA'
    : '📋 Plan de Regresion Priorizado';

  const lineas = [
    `## ${estado} · Priorizador de Regresion`,
    '',
    '| Metrica | Valor |',
    '|---|---|',
    `| Pruebas seleccionadas | ${r.pruebasSeleccionadas} / ${r.totalPruebas} |`,
    `| Pruebas diferidas | ${r.pruebasDiferidas} |`,
    `| Duracion seleccionada | ${r.duracionSeleccionadaMs} ms${r.presupuestoMs !== null ? ` / ${r.presupuestoMs} ms (${r.utilizacionPresupuestoPorc}%)` : ''} |`,
    `| Ahorro de tiempo | ${r.ahorroTiempoMs} ms (${r.ahorroTiempoPorc}%) |`,
    `| Cobertura de riesgo | ${r.coberturaRiesgoPorc}% (${r.riesgoCubierto} / ${r.riesgoTotalSuite}) |`,
    `| Cobertura de impacto | ${r.coberturaImpactoPorc}% (${r.pruebasImpactadasCubiertas} / ${r.pruebasImpactadasTotal}) |`,
    `| Estrategia | \`${r.estrategiaUsada}\` |`,
    '',
  ];

  if (tieneCompuerta && resultado.violaciones.length > 0) {
    lineas.push('### ❌ Violaciones de Compuerta', '');
    for (const v of resultado.violaciones) {
      lineas.push(`- ${v}`);
    }
    lineas.push('');
  }

  if (resultado.seleccionadas.length > 0) {
    lineas.push('### 🎯 Top Pruebas Priorizadas', '');
    lineas.push('| # | Prueba | Riesgo | Nivel | Duracion (ms) | Razones |');
    lineas.push('|---|---|---|---|---|---|');
    for (const p of resultado.seleccionadas.slice(0, 15)) {
      const razones = p.razones.length > 0 ? p.razones.join(', ') : 'base';
      lineas.push(
        `| ${p.orden} | \`${p.nombre}\` | ${p.puntajeRiesgo} | ${p.nivelRiesgo} | ${p.duracionMs} | ${razones} |`
      );
    }
    lineas.push('');
  }

  const diferidasRelevantes = resultado.diferidas.filter(
    (p) => p.nivelRiesgo === 'critico' || p.nivelRiesgo === 'alto'
  );
  if (diferidasRelevantes.length > 0) {
    lineas.push('### ⚠️ Pruebas de Riesgo Alto/Critico Diferidas', '');
    for (const p of diferidasRelevantes.slice(0, 10)) {
      lineas.push(
        `- \`${p.nombre}\` (riesgo ${p.puntajeRiesgo}, ${p.duracionMs} ms, motivo: ${p.motivoDiferida})`
      );
    }
    lineas.push('');
  }

  return lineas.join('\n');
}

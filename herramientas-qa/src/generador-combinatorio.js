/**
 * Motor de Diseño Combinatorio Pairwise (All-Pairs / Algoritmo IPO) y Compuerta de Cobertura de Pares
 *
 * Módulo puro sin dependencias externas para generar matrices mínimas de pruebas 2-way (ISTQB),
 * resolver restricciones de combinaciones prohibidas sobre el subespacio restringido, auditar
 * cobertura de pares en suites existentes y exportar artefactos en JSON, Markdown y CSV RFC 4180.
 */

import { crearGeneradorDeterminista } from './generador-datos.js';

const MAX_NODOS_SOLVER = 50_000;

function redondear2(numero) {
  return Number(numero.toFixed(2));
}

function claveValor(valor) {
  if (valor === null) return 'null';
  const tipo = typeof valor;
  if (tipo === 'boolean') return `bool:${valor}`;
  if (tipo === 'number') {
    if (Number.isNaN(valor)) return 'num:NaN';
    return Object.is(valor, -0) ? 'num:0' : `num:${valor}`;
  }
  if (tipo === 'string') return `str:${JSON.stringify(valor)}`;
  if (tipo === 'undefined') return 'undefined';
  return `json:${JSON.stringify(valor)}`;
}

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

/**
 * Valida y normaliza una definición de parámetros combinatorios.
 * Acepta un mapa `{ param: [valores...] }` o un arreglo `[{ nombre, valores }]`.
 *
 * @param {Record<string, unknown[]> | Array<{ nombre: string, valores: unknown[] }>} parametros
 */
export function normalizarModeloCombinatorio(parametros) {
  let entradas;

  if (Array.isArray(parametros)) {
    entradas = parametros.map((item, idx) => {
      if (!esObjetoPlano(item)) {
        throw new TypeError(`El parámetro en índice ${idx} debe ser un objeto { nombre, valores }.`);
      }
      return [item.nombre, item.valores];
    });
  } else if (esObjetoPlano(parametros)) {
    entradas = Object.entries(parametros);
  } else {
    throw new TypeError(
      'El modelo combinatorio debe ser un objeto { parametro: valores[] } o un arreglo de descriptores.'
    );
  }

  if (entradas.length === 0) {
    throw new RangeError('El modelo combinatorio debe definir al menos un parámetro.');
  }

  const nombresVistos = new Set();
  const normalizados = [];

  for (let idx = 0; idx < entradas.length; idx += 1) {
    const [nombreCrudo, valoresCrudos] = entradas[idx];
    if (typeof nombreCrudo !== 'string' || nombreCrudo.trim().length === 0) {
      throw new TypeError(`El nombre del parámetro en posición ${idx} debe ser una cadena no vacía.`);
    }
    const nombre = nombreCrudo.trim();
    if (nombresVistos.has(nombre)) {
      throw new RangeError(`Parámetro duplicado en el modelo combinatorio: "${nombre}".`);
    }
    if (!Array.isArray(valoresCrudos) || valoresCrudos.length === 0) {
      throw new RangeError(`El parámetro "${nombre}" debe tener un arreglo no vacío de valores.`);
    }

    const clavesVistas = new Set();
    const valoresUnicos = [];
    const mapaIndiceValor = new Map();

    for (const val of valoresCrudos) {
      const clave = claveValor(val);
      if (!clavesVistas.has(clave)) {
        clavesVistas.add(clave);
        mapaIndiceValor.set(clave, valoresUnicos.length);
        valoresUnicos.push(val);
      }
    }

    nombresVistos.add(nombre);
    normalizados.push({
      nombre,
      valores: valoresUnicos,
      mapaIndiceValor,
      indiceOriginal: idx,
    });
  }

  return {
    parametros: normalizados,
    ordenParametros: normalizados.map((p) => p.nombre),
  };
}

function normalizarListaRestriccionesExterna(restricciones = []) {
  if (!Array.isArray(restricciones)) {
    throw new TypeError('Las restricciones deben especificarse como un arreglo.');
  }

  return restricciones.map((item, idx) => {
    if (typeof item === 'function') {
      return {
        indice: idx,
        id: item.name || `restriccion-${idx + 1}`,
        descripcion: `Predicado personalizado #${idx + 1}`,
        tipo: 'predicado',
        prohibir: item,
      };
    }

    if (!esObjetoPlano(item)) {
      throw new TypeError(`La restricción en índice ${idx} debe ser un objeto o función.`);
    }

    if (typeof item.prohibir === 'function') {
      return {
        indice: idx,
        id: String(item.id || `restriccion-${idx + 1}`),
        descripcion: String(item.descripcion || `Predicado personalizado #${idx + 1}`),
        tipo: 'predicado',
        prohibir: item.prohibir,
      };
    }

    const condiciones = esObjetoPlano(item.condiciones) ? item.condiciones : item;
    const paresCondicion = Object.entries(condiciones);
    if (paresCondicion.length === 0) {
      throw new RangeError(
        `La restricción declarativa en índice ${idx} no puede estar vacía.`
      );
    }

    const descripcionAuto = paresCondicion
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join(' && ');

    return {
      indice: idx,
      id: String(item.id || `restriccion-${idx + 1}`),
      descripcion: String(item.descripcion || `Combinación prohibida: ${descripcionAuto}`),
      tipo: 'declarativa',
      condiciones,
    };
  });
}

/**
 * Evalúa si un caso de prueba concreto incumple alguna restricción declarativa o de predicado.
 *
 * @param {Record<string, unknown>} caso
 * @param {Array<Record<string, unknown> | Function>} [restricciones=[]]
 */
export function validarRestriccionesCaso(caso, restricciones = []) {
  if (!esObjetoPlano(caso)) {
    throw new TypeError('El caso a validar debe ser un objeto plano.');
  }

  const reglas = normalizarListaRestriccionesExterna(restricciones);
  const violaciones = [];

  for (const regla of reglas) {
    if (regla.tipo === 'predicado') {
      if (Boolean(regla.prohibir(caso))) {
        violaciones.push({
          indice: regla.indice,
          id: regla.id,
          descripcion: regla.descripcion,
        });
      }
      continue;
    }

    let coincideTodo = true;
    for (const [clave, valorProhibido] of Object.entries(regla.condiciones)) {
      if (!Object.hasOwn(caso, clave) || claveValor(caso[clave]) !== claveValor(valorProhibido)) {
        coincideTodo = false;
        break;
      }
    }

    if (coincideTodo) {
      violaciones.push({
        indice: regla.indice,
        id: regla.id,
        descripcion: regla.descripcion,
      });
    }
  }

  return {
    valido: violaciones.length === 0,
    violaciones,
  };
}

function compilarRestriccionesInternas(restricciones, paramsOrdenados) {
  const reglasExternas = normalizarListaRestriccionesExterna(restricciones);
  const indicePorNombre = new Map(paramsOrdenados.map((p, idx) => [p.nombre, idx]));
  const compiladas = [];
  const indicesRestringidosSet = new Set();
  let tienePredicados = false;

  for (const regla of reglasExternas) {
    if (regla.tipo === 'predicado') {
      tienePredicados = true;
      compiladas.push(regla);
      continue;
    }

    const paresIndices = [];
    let imposibleDeCoincidir = false;

    for (const [nombreParam, valorProhibido] of Object.entries(regla.condiciones)) {
      if (!indicePorNombre.has(nombreParam)) {
        throw new RangeError(
          `La restricción "${regla.id}" referencia un parámetro inexistente: "${nombreParam}".`
        );
      }
      const pIdx = indicePorNombre.get(nombreParam);
      const valIdx = paramsOrdenados[pIdx].mapaIndiceValor.get(claveValor(valorProhibido));
      if (valIdx === undefined) {
        // Valor fuera del dominio actual: la exclusión nunca se dispara sobre valores válidos
        imposibleDeCoincidir = true;
      } else {
        paresIndices.push([pIdx, valIdx]);
      }
    }

    if (!imposibleDeCoincidir && paresIndices.length > 0) {
      for (const [pIdx] of paresIndices) {
        indicesRestringidosSet.add(pIdx);
      }
      compiladas.push({
        ...regla,
        paresIndices,
      });
    }
  }

  const indicesRestringidos = tienePredicados
    ? paramsOrdenados.map((_, idx) => idx)
    : Array.from(indicesRestringidosSet).sort(
        (a, b) => paramsOrdenados[a].valores.length - paramsOrdenados[b].valores.length
      );

  const declarativas = compiladas.filter((r) => r.tipo === 'declarativa');
  const predicados = compiladas.filter((r) => r.tipo === 'predicado');

  return {
    declarativas,
    predicados,
    tieneRestricciones: declarativas.length > 0 || predicados.length > 0,
    indicesRestringidos,
  };
}

function violaDeclarativasParcial(fila, declarativas) {
  for (let i = 0; i < declarativas.length; i += 1) {
    const pares = declarativas[i].paresIndices;
    let todasCoinciden = true;
    for (let j = 0; j < pares.length; j += 1) {
      const [pIdx, vIdx] = pares[j];
      if (fila[pIdx] !== vIdx) {
        todasCoinciden = false;
        break;
      }
    }
    if (todasCoinciden) return true;
  }
  return false;
}

function vectorACasoObjeto(fila, paramsOrdenados, ordenOriginal) {
  const mapaTemp = new Map();
  for (let i = 0; i < paramsOrdenados.length; i += 1) {
    mapaTemp.set(paramsOrdenados[i].nombre, paramsOrdenados[i].valores[fila[i]]);
  }
  const caso = {};
  for (const nombre of ordenOriginal) {
    caso[nombre] = mapaTemp.get(nombre);
  }
  return caso;
}

function violaPredicadosCompleta(fila, paramsOrdenados, ordenOriginal, predicados) {
  if (predicados.length === 0) return false;
  const caso = vectorACasoObjeto(fila, paramsOrdenados, ordenOriginal);
  for (let i = 0; i < predicados.length; i += 1) {
    if (Boolean(predicados[i].prohibir(caso))) {
      return true;
    }
  }
  return false;
}

/**
 * Busca una asignación válida sobre las columnas restringidas pendientes para determinar
 * si una fila parcial es satisfacible bajo todas las restricciones del modelo.
 */
function buscarCompletadoValido(filaInicial, paramsOrdenados, ordenOriginal, contextoRestricciones) {
  const { declarativas, predicados, tieneRestricciones, indicesRestringidos } =
    contextoRestricciones;

  if (!tieneRestricciones) {
    return [...filaInicial];
  }

  if (violaDeclarativasParcial(filaInicial, declarativas)) {
    return null;
  }

  const pendientes = [];
  for (const idx of indicesRestringidos) {
    if (filaInicial[idx] === -1) {
      pendientes.push(idx);
    }
  }

  if (pendientes.length === 0) {
    if (predicados.length > 0 && violaPredicadosCompleta(filaInicial, paramsOrdenados, ordenOriginal, predicados)) {
      return null;
    }
    return [...filaInicial];
  }

  const trabajo = [...filaInicial];
  let nodos = 0;

  function dfs(pos) {
    nodos += 1;
    if (nodos > MAX_NODOS_SOLVER) return false;

    if (pos === pendientes.length) {
      return !violaPredicadosCompleta(trabajo, paramsOrdenados, ordenOriginal, predicados);
    }

    const pIdx = pendientes[pos];
    const totalVals = paramsOrdenados[pIdx].valores.length;

    for (let vIdx = 0; vIdx < totalVals; vIdx += 1) {
      trabajo[pIdx] = vIdx;
      if (!violaDeclarativasParcial(trabajo, declarativas)) {
        if (dfs(pos + 1)) {
          return true;
        }
      }
    }

    trabajo[pIdx] = -1;
    return false;
  }

  return dfs(0) ? trabajo : null;
}

function esAsignacionSatisfacible(fila, paramsOrdenados, ordenOriginal, contextoRestricciones) {
  return buscarCompletadoValido(fila, paramsOrdenados, ordenOriginal, contextoRestricciones) !== null;
}

function llavePar(i, vi, j, vj) {
  return i < j ? `${i}:${vi}|${j}:${vj}` : `${j}:${vj}|${i}:${vi}`;
}

function parsearLlavePar(llave) {
  const [izq, der] = llave.split('|');
  const [iStr, viStr] = izq.split(':');
  const [jStr, vjStr] = der.split(':');
  return [
    Number.parseInt(iStr, 10),
    Number.parseInt(viStr, 10),
    Number.parseInt(jStr, 10),
    Number.parseInt(vjStr, 10),
  ];
}

function marcarParesFila(fila, paresPendientes) {
  for (let i = 0; i < fila.length; i += 1) {
    if (fila[i] === -1) continue;
    for (let j = i + 1; j < fila.length; j += 1) {
      if (fila[j] === -1) continue;
      paresPendientes.delete(llavePar(i, fila[i], j, fila[j]));
    }
  }
}

function calcularCombinacionesCartesianas(params) {
  return params.reduce((acc, p) => acc * p.valores.length, 1);
}

function elegirCandidato(mejores, rng) {
  if (mejores.length === 1 || !rng) return mejores[0];
  return rng.elegir(mejores);
}

/**
 * Selecciona el índice de valor válido para `col` que maximiza nuevos pares cubiertos
 * en `paresPendientes`, desempatando por menor frecuencia de uso y RNG opcional.
 */
function seleccionarMejorValorColumna({
  fila,
  col,
  limiteCompaneros,
  paramsOrdenados,
  ordenParametros,
  contextoRestricciones,
  paresPendientes,
  frecuenciasColumna,
  rng,
}) {
  const domLen = paramsOrdenados[col].valores.length;
  let mejorPuntaje = -1;
  let menorFrecuencia = Infinity;
  let mejores = [];

  for (let valIdx = 0; valIdx < domLen; valIdx += 1) {
    fila[col] = valIdx;
    if (!esAsignacionSatisfacible(fila, paramsOrdenados, ordenParametros, contextoRestricciones)) {
      continue;
    }

    let ganancia = 0;
    for (let o = 0; o < limiteCompaneros; o += 1) {
      if (o !== col && fila[o] !== -1 && paresPendientes.has(llavePar(col, valIdx, o, fila[o]))) {
        ganancia += 1;
      }
    }

    const freq = frecuenciasColumna[col][valIdx];
    if (ganancia > mejorPuntaje) {
      mejorPuntaje = ganancia;
      menorFrecuencia = freq;
      mejores = [valIdx];
    } else if (ganancia === mejorPuntaje) {
      if (freq < menorFrecuencia) {
        menorFrecuencia = freq;
        mejores = [valIdx];
      } else if (freq === menorFrecuencia) {
        mejores.push(valIdx);
      }
    }
  }

  fila[col] = -1;
  return mejores.length > 0 ? elegirCandidato(mejores, rng) : -1;
}

/**
 * Genera una matriz mínima de casos de prueba con cobertura 2-way (Pairwise / All-Pairs)
 * utilizando el algoritmo In-Parameter-Order (IPO) con soporte de restricciones y casos semilla.
 *
 * @param {Record<string, unknown[]> | Array<{ nombre: string, valores: unknown[] }>} parametros
 * @param {object} [opciones]
 * @param {Array<Record<string, unknown> | Function>} [opciones.restricciones=[]]
 * @param {Array<Record<string, unknown>>} [opciones.casosSemilla=[]]
 * @param {string | number} [opciones.semilla]
 */
export function generarMatrizPairwise(parametros, opciones = {}) {
  const { restricciones = [], casosSemilla = [], semilla } = opciones;
  const { parametros: paramsOriginales, ordenParametros } = normalizarModeloCombinatorio(parametros);
  const rng = semilla !== undefined ? crearGeneradorDeterminista(semilla) : null;

  // Ordenar por cardinalidad descendente maximiza la compactación en IPO
  const paramsOrdenados = [...paramsOriginales].sort(
    (a, b) => b.valores.length - a.valores.length || a.indiceOriginal - b.indiceOriginal
  );
  const k = paramsOrdenados.length;
  const contextoRestricciones = compilarRestriccionesInternas(restricciones, paramsOrdenados);
  const combinacionesCartesianas = calcularCombinacionesCartesianas(paramsOrdenados);

  // Caso degenerado: 1 solo parámetro (0 pares entre parámetros distintos)
  if (k === 1) {
    if (!Array.isArray(casosSemilla)) {
      throw new TypeError('casosSemilla debe ser un arreglo de objetos.');
    }
    const p0 = paramsOrdenados[0];
    const casosUnicos = [];
    const vistos = new Set();

    for (let sIdx = 0; sIdx < casosSemilla.length; sIdx += 1) {
      const semillaCaso = casosSemilla[sIdx];
      if (!esObjetoPlano(semillaCaso)) {
        throw new TypeError(`El caso semilla en índice ${sIdx} debe ser un objeto plano.`);
      }
      if (!Object.hasOwn(semillaCaso, p0.nombre)) {
        throw new RangeError(
          `El caso semilla en índice ${sIdx} omite el parámetro requerido "${p0.nombre}".`
        );
      }
      const valIdx = p0.mapaIndiceValor.get(claveValor(semillaCaso[p0.nombre]));
      if (valIdx === undefined) {
        throw new RangeError(
          `El caso semilla en índice ${sIdx} usa un valor fuera de dominio para "${p0.nombre}".`
        );
      }
      if (!esAsignacionSatisfacible([valIdx], paramsOrdenados, ordenParametros, contextoRestricciones)) {
        throw new RangeError(
          `El caso semilla en índice ${sIdx} incumple al menos una restricción del modelo.`
        );
      }
      if (!vistos.has(valIdx)) {
        vistos.add(valIdx);
        casosUnicos.push(vectorACasoObjeto([valIdx], paramsOrdenados, ordenParametros));
      }
    }

    for (let vIdx = 0; vIdx < p0.valores.length; vIdx += 1) {
      if (vistos.has(vIdx)) continue;
      if (esAsignacionSatisfacible([vIdx], paramsOrdenados, ordenParametros, contextoRestricciones)) {
        vistos.add(vIdx);
        casosUnicos.push(vectorACasoObjeto([vIdx], paramsOrdenados, ordenParametros));
      }
    }

    return {
      casos: casosUnicos,
      estadisticas: {
        totalParametros: 1,
        totalCasos: casosUnicos.length,
        combinacionesCartesianas,
        reduccionPorc:
          combinacionesCartesianas > 0
            ? redondear2(((combinacionesCartesianas - casosUnicos.length) / combinacionesCartesianas) * 100)
            : 0,
        paresTotalesTeoricos: 0,
        paresValidos: 0,
        paresExcluidosPorRestriccion: 0,
        paresCubiertos: 0,
        coberturaParesPorc: 100,
      },
      paresNoCubiertos: [],
      ordenParametros,
    };
  }

  // 1. Enumerar todos los pares 2-way satisfacibles
  let paresTotalesTeoricos = 0;
  let paresExcluidosPorRestriccion = 0;
  const paresValidosSet = new Set();
  const filaPrueba = new Array(k).fill(-1);

  for (let i = 0; i < k; i += 1) {
    for (let j = i + 1; j < k; j += 1) {
      const lenI = paramsOrdenados[i].valores.length;
      const lenJ = paramsOrdenados[j].valores.length;
      for (let vi = 0; vi < lenI; vi += 1) {
        filaPrueba[i] = vi;
        for (let vj = 0; vj < lenJ; vj += 1) {
          filaPrueba[j] = vj;
          paresTotalesTeoricos += 1;
          if (
            esAsignacionSatisfacible(
              filaPrueba,
              paramsOrdenados,
              ordenParametros,
              contextoRestricciones
            )
          ) {
            paresValidosSet.add(llavePar(i, vi, j, vj));
          } else {
            paresExcluidosPorRestriccion += 1;
          }
        }
        filaPrueba[j] = -1;
      }
      filaPrueba[i] = -1;
    }
  }

  const paresPendientes = new Set(paresValidosSet);
  const filasSemilla = [];
  const firmasExistentes = new Set();

  // 2. Validar e incorporar casos semilla obligatorios (si se proporcionaron)
  if (!Array.isArray(casosSemilla)) {
    throw new TypeError('casosSemilla debe ser un arreglo de objetos.');
  }

  for (let sIdx = 0; sIdx < casosSemilla.length; sIdx += 1) {
    const semillaCaso = casosSemilla[sIdx];
    if (!esObjetoPlano(semillaCaso)) {
      throw new TypeError(`El caso semilla en índice ${sIdx} debe ser un objeto plano.`);
    }
    const vector = new Array(k).fill(-1);
    for (let pIdx = 0; pIdx < k; pIdx += 1) {
      const param = paramsOrdenados[pIdx];
      if (!Object.hasOwn(semillaCaso, param.nombre)) {
        throw new RangeError(
          `El caso semilla en índice ${sIdx} omite el parámetro requerido "${param.nombre}".`
        );
      }
      const valIdx = param.mapaIndiceValor.get(claveValor(semillaCaso[param.nombre]));
      if (valIdx === undefined) {
        throw new RangeError(
          `El caso semilla en índice ${sIdx} usa un valor fuera de dominio para "${param.nombre}".`
        );
      }
      vector[pIdx] = valIdx;
    }

    if (!esAsignacionSatisfacible(vector, paramsOrdenados, ordenParametros, contextoRestricciones)) {
      throw new RangeError(
        `El caso semilla en índice ${sIdx} incumple al menos una restricción del modelo.`
      );
    }

    const firma = vector.join(',');
    if (!firmasExistentes.has(firma)) {
      firmasExistentes.add(firma);
      filasSemilla.push(vector);
      marcarParesFila(vector, paresPendientes);
    }
  }

  // 3. Construcción IPO (In-Parameter-Order) sobre pares aún no cubiertos
  const filasGeneradas = [];
  const frecuenciasColumna = paramsOrdenados.map((p) => new Array(p.valores.length).fill(0));

  for (const filaS of filasSemilla) {
    for (let c = 0; c < k; c += 1) {
      frecuenciasColumna[c][filaS[c]] += 1;
    }
  }

  // Paso A: Inicializar con los pares válidos pendientes de (P0, P1)
  for (let v0 = 0; v0 < paramsOrdenados[0].valores.length; v0 += 1) {
    for (let v1 = 0; v1 < paramsOrdenados[1].valores.length; v1 += 1) {
      const llave = llavePar(0, v0, 1, v1);
      if (!paresPendientes.has(llave)) continue;
      const fila = new Array(k).fill(-1);
      fila[0] = v0;
      fila[1] = v1;
      filasGeneradas.push(fila);
      frecuenciasColumna[0][v0] += 1;
      frecuenciasColumna[1][v1] += 1;
      paresPendientes.delete(llave);
    }
  }

  // Paso B: Crecimiento Horizontal + Crecimiento Vertical para m = 2 .. k - 1
  for (let m = 2; m < k; m += 1) {
    const domLen = paramsOrdenados[m].valores.length;

    // B.1 Crecimiento horizontal: asignar P_m en cada fila existente
    for (let rIdx = 0; rIdx < filasGeneradas.length; rIdx += 1) {
      const fila = filasGeneradas[rIdx];
      if (fila[m] !== -1) continue;

      const elegido = seleccionarMejorValorColumna({
        fila,
        col: m,
        limiteCompaneros: m,
        paramsOrdenados,
        ordenParametros,
        contextoRestricciones,
        paresPendientes,
        frecuenciasColumna,
        rng,
      });

      if (elegido !== -1) {
        fila[m] = elegido;
        frecuenciasColumna[m][elegido] += 1;
        for (let i = 0; i < m; i += 1) {
          if (fila[i] !== -1) {
            paresPendientes.delete(llavePar(i, fila[i], m, elegido));
          }
        }
      }
    }

    // B.2 Crecimiento vertical: cubrir todos los pares pendientes (i < m, m)
    const pendientesColumnaM = [];
    for (let i = 0; i < m; i += 1) {
      const lenI = paramsOrdenados[i].valores.length;
      for (let vi = 0; vi < lenI; vi += 1) {
        for (let vm = 0; vm < domLen; vm += 1) {
          const llave = llavePar(i, vi, m, vm);
          if (paresPendientes.has(llave)) {
            pendientesColumnaM.push([i, vi, vm, llave]);
          }
        }
      }
    }

    for (let idx = 0; idx < pendientesColumnaM.length; idx += 1) {
      const [i, vi, vm, llave] = pendientesColumnaM[idx];
      if (!paresPendientes.has(llave)) continue;

      // Intentar empaquetar el par dentro de una fila incompleta existente
      let mejorFilaIdx = -1;
      let mejorGanancia = -1;

      for (let rIdx = 0; rIdx < filasGeneradas.length; rIdx += 1) {
        const fila = filasGeneradas[rIdx];
        const compatibleI = fila[i] === -1 || fila[i] === vi;
        const compatibleM = fila[m] === -1 || fila[m] === vm;
        if (!compatibleI || !compatibleM) continue;

        const prevI = fila[i];
        const prevM = fila[m];
        fila[i] = vi;
        fila[m] = vm;

        if (esAsignacionSatisfacible(fila, paramsOrdenados, ordenParametros, contextoRestricciones)) {
          let ganancia = 0;
          for (let c = 0; c <= m; c += 1) {
            if (fila[c] === -1) continue;
            if (prevI === -1 && c !== i && paresPendientes.has(llavePar(c, fila[c], i, vi))) {
              ganancia += 1;
            }
            if (prevM === -1 && c !== m && paresPendientes.has(llavePar(c, fila[c], m, vm))) {
              ganancia += 1;
            }
          }
          if (ganancia > mejorGanancia) {
            mejorGanancia = ganancia;
            mejorFilaIdx = rIdx;
          }
        }

        fila[i] = prevI;
        fila[m] = prevM;
      }

      if (mejorFilaIdx !== -1) {
        const fila = filasGeneradas[mejorFilaIdx];
        if (fila[i] === -1) {
          fila[i] = vi;
          frecuenciasColumna[i][vi] += 1;
        }
        if (fila[m] === -1) {
          fila[m] = vm;
          frecuenciasColumna[m][vm] += 1;
        }
        marcarParesFila(fila, paresPendientes);
      } else {
        const nuevaFila = new Array(k).fill(-1);
        nuevaFila[i] = vi;
        nuevaFila[m] = vm;
        filasGeneradas.push(nuevaFila);
        frecuenciasColumna[i][vi] += 1;
        frecuenciasColumna[m][vm] += 1;
        paresPendientes.delete(llave);
      }
    }
  }

  // Paso C: Completar comodines (-1) de manera codiciosa respetando restricciones
  for (let rIdx = 0; rIdx < filasGeneradas.length; rIdx += 1) {
    const fila = filasGeneradas[rIdx];
    for (let c = 0; c < k; c += 1) {
      if (fila[c] !== -1) continue;

      const elegido = seleccionarMejorValorColumna({
        fila,
        col: c,
        limiteCompaneros: k,
        paramsOrdenados,
        ordenParametros,
        contextoRestricciones,
        paresPendientes,
        frecuenciasColumna,
        rng,
      });

      if (elegido !== -1) {
        fila[c] = elegido;
        frecuenciasColumna[c][elegido] += 1;
      } else {
        // Respaldo exacto vía solver cuando múltiples columnas restringidas quedan acopladas
        const completada = buscarCompletadoValido(
          fila,
          paramsOrdenados,
          ordenParametros,
          contextoRestricciones
        );
        if (completada) {
          for (let j = 0; j < k; j += 1) {
            fila[j] = completada[j];
          }
        }
      }
    }
    marcarParesFila(fila, paresPendientes);
  }

  // Paso D: Barrido de garantía para cualquier par válido aún pendiente (e.g., restricciones acopladas)
  let seguridadIteraciones = paresPendientes.size + 1;
  while (paresPendientes.size > 0 && seguridadIteraciones > 0) {
    seguridadIteraciones -= 1;
    const primeraLlave = paresPendientes.values().next().value;
    const [i, vi, j, vj] = parsearLlavePar(primeraLlave);
    const fila = new Array(k).fill(-1);
    fila[i] = vi;
    fila[j] = vj;

    for (let c = 0; c < k; c += 1) {
      if (fila[c] !== -1) continue;
      const elegido = seleccionarMejorValorColumna({
        fila,
        col: c,
        limiteCompaneros: k,
        paramsOrdenados,
        ordenParametros,
        contextoRestricciones,
        paresPendientes,
        frecuenciasColumna,
        rng,
      });
      if (elegido !== -1) {
        fila[c] = elegido;
        frecuenciasColumna[c][elegido] += 1;
      } else {
        const completada = buscarCompletadoValido(
          fila,
          paramsOrdenados,
          ordenParametros,
          contextoRestricciones
        );
        if (completada) {
          for (let t = 0; t < k; t += 1) fila[t] = completada[t];
        }
        break;
      }
    }

    if (fila.every((v) => v !== -1)) {
      filasGeneradas.push(fila);
      marcarParesFila(fila, paresPendientes);
    } else {
      break;
    }
  }

  // Deduplicar filas finales y reconstruir en orden original de parámetros
  const casosFinales = [];
  const firmasFinales = new Set();

  for (const fila of [...filasSemilla, ...filasGeneradas]) {
    if (fila.some((v) => v === -1)) continue;
    const firma = fila.join(',');
    if (firmasFinales.has(firma)) continue;
    firmasFinales.add(firma);
    casosFinales.push(vectorACasoObjeto(fila, paramsOrdenados, ordenParametros));
  }

  const paresValidos = paresValidosSet.size;
  const paresCubiertos = paresValidos - paresPendientes.size;
  const coberturaParesPorc =
    paresValidos === 0 ? 100 : redondear2((paresCubiertos / paresValidos) * 100);
  const reduccionPorc =
    combinacionesCartesianas > 0
      ? redondear2(((combinacionesCartesianas - casosFinales.length) / combinacionesCartesianas) * 100)
      : 0;

  const paresNoCubiertos = Array.from(paresPendientes).map((llave) => {
    const [i, vi, j, vj] = parsearLlavePar(llave);
    const pi = paramsOrdenados[i];
    const pj = paramsOrdenados[j];
    const [primero, valPrimero, segundo, valSegundo] =
      pi.indiceOriginal < pj.indiceOriginal
        ? [pi.nombre, pi.valores[vi], pj.nombre, pj.valores[vj]]
        : [pj.nombre, pj.valores[vj], pi.nombre, pi.valores[vi]];
    return {
      parametros: [primero, segundo],
      valores: { [primero]: valPrimero, [segundo]: valSegundo },
    };
  });

  return {
    casos: casosFinales,
    estadisticas: {
      totalParametros: k,
      totalCasos: casosFinales.length,
      combinacionesCartesianas,
      reduccionPorc,
      paresTotalesTeoricos,
      paresValidos,
      paresExcluidosPorRestriccion,
      paresCubiertos,
      coberturaParesPorc,
    },
    paresNoCubiertos,
    ordenParametros,
  };
}

/**
 * Audita una suite existente de casos de prueba frente a un modelo combinatorio y sus restricciones,
 * cuantificando cobertura exacta de pares 2-way, pares faltantes, duplicados y violaciones.
 *
 * @param {Record<string, unknown[]> | Array<{ nombre: string, valores: unknown[] }>} parametros
 * @param {Array<Record<string, unknown>>} casos
 * @param {object} [opciones]
 * @param {Array<Record<string, unknown> | Function>} [opciones.restricciones=[]]
 */
export function evaluarCoberturaPares(parametros, casos, opciones = {}) {
  const { restricciones = [] } = opciones;
  if (!Array.isArray(casos)) {
    throw new TypeError('Los casos de prueba a evaluar deben ser un arreglo.');
  }

  const { parametros: params, ordenParametros } = normalizarModeloCombinatorio(parametros);
  const k = params.length;
  const contextoRestricciones = compilarRestriccionesInternas(restricciones, params);
  const combinacionesCartesianas = calcularCombinacionesCartesianas(params);

  let paresTotalesTeoricos = 0;
  let paresExcluidosPorRestriccion = 0;
  const paresValidosSet = new Set();
  const resumenPorPar = new Map();
  const filaPrueba = new Array(k).fill(-1);

  for (let i = 0; i < k; i += 1) {
    for (let j = i + 1; j < k; j += 1) {
      const claveGrupo = `${i}:${j}`;
      let validosGrupo = 0;
      const lenI = params[i].valores.length;
      const lenJ = params[j].valores.length;
      for (let vi = 0; vi < lenI; vi += 1) {
        filaPrueba[i] = vi;
        for (let vj = 0; vj < lenJ; vj += 1) {
          filaPrueba[j] = vj;
          paresTotalesTeoricos += 1;
          if (esAsignacionSatisfacible(filaPrueba, params, ordenParametros, contextoRestricciones)) {
            paresValidosSet.add(llavePar(i, vi, j, vj));
            validosGrupo += 1;
          } else {
            paresExcluidosPorRestriccion += 1;
          }
        }
        filaPrueba[j] = -1;
      }
      filaPrueba[i] = -1;
      resumenPorPar.set(claveGrupo, {
        par: `${params[i].nombre} × ${params[j].nombre}`,
        validos: validosGrupo,
        cubiertos: 0,
      });
    }
  }

  const paresCubiertosSet = new Set();
  const casosFueraDeDominio = [];
  const casosConRestriccionViolada = [];
  const casosDuplicados = [];
  const firmasVistas = new Map();
  let casosValidos = 0;

  for (let idx = 0; idx < casos.length; idx += 1) {
    const caso = casos[idx];
    if (!esObjetoPlano(caso)) {
      casosFueraDeDominio.push({
        indice: idx,
        errores: ['El caso no es un objeto plano.'],
      });
      continue;
    }

    const erroresDominio = [];
    const vector = new Array(k).fill(-1);

    for (let pIdx = 0; pIdx < k; pIdx += 1) {
      const param = params[pIdx];
      if (!Object.hasOwn(caso, param.nombre)) {
        erroresDominio.push(`Falta el parámetro "${param.nombre}".`);
        continue;
      }
      const valIdx = param.mapaIndiceValor.get(claveValor(caso[param.nombre]));
      if (valIdx === undefined) {
        erroresDominio.push(
          `Valor fuera de dominio para "${param.nombre}": ${JSON.stringify(caso[param.nombre])}.`
        );
        continue;
      }
      vector[pIdx] = valIdx;
    }

    if (erroresDominio.length > 0) {
      casosFueraDeDominio.push({
        indice: idx,
        errores: erroresDominio,
      });
      continue;
    }

    const validacionRestr = validarRestriccionesCaso(caso, restricciones);
    if (!validacionRestr.valido) {
      casosConRestriccionViolada.push({
        indice: idx,
        caso,
        restriccionesVioladas: validacionRestr.violaciones,
      });
      continue;
    }

    casosValidos += 1;
    const firma = vector.join(',');
    if (firmasVistas.has(firma)) {
      casosDuplicados.push({
        indice: idx,
        duplicadoDe: firmasVistas.get(firma),
      });
    } else {
      firmasVistas.set(firma, idx);
    }

    for (let i = 0; i < k; i += 1) {
      for (let j = i + 1; j < k; j += 1) {
        const llave = llavePar(i, vector[i], j, vector[j]);
        if (paresValidosSet.has(llave) && !paresCubiertosSet.has(llave)) {
          paresCubiertosSet.add(llave);
          const grupo = resumenPorPar.get(`${i}:${j}`);
          if (grupo) grupo.cubiertos += 1;
        }
      }
    }
  }

  const paresFaltantes = [];
  for (const llave of paresValidosSet) {
    if (!paresCubiertosSet.has(llave)) {
      const [i, vi, j, vj] = parsearLlavePar(llave);
      paresFaltantes.push({
        parametros: [params[i].nombre, params[j].nombre],
        valores: {
          [params[i].nombre]: params[i].valores[vi],
          [params[j].nombre]: params[j].valores[vj],
        },
      });
    }
  }

  const coberturaPorParParametros = Array.from(resumenPorPar.values()).map((g) => ({
    par: g.par,
    validos: g.validos,
    cubiertos: g.cubiertos,
    faltantes: g.validos - g.cubiertos,
    porcentaje: g.validos === 0 ? 100 : redondear2((g.cubiertos / g.validos) * 100),
  }));

  const paresValidos = paresValidosSet.size;
  const paresCubiertos = paresCubiertosSet.size;
  const coberturaParesPorc =
    paresValidos === 0 ? 100 : redondear2((paresCubiertos / paresValidos) * 100);
  const reduccionVsCartesianoPorc =
    combinacionesCartesianas > 0
      ? redondear2(((combinacionesCartesianas - casos.length) / combinacionesCartesianas) * 100)
      : 0;

  return {
    totalCasosAnalizados: casos.length,
    casosValidos,
    combinacionesCartesianas,
    reduccionVsCartesianoPorc,
    paresTotalesTeoricos,
    paresValidos,
    paresExcluidosPorRestriccion,
    paresCubiertos,
    coberturaParesPorc,
    paresFaltantes,
    casosFueraDeDominio,
    casosConRestriccionViolada,
    casosDuplicados,
    coberturaPorParParametros,
    ordenParametros,
  };
}

/**
 * Evalúa una compuerta de calidad combinatoria CI sobre una suite de pruebas.
 *
 * @param {Record<string, unknown[]> | Array<{ nombre: string, valores: unknown[] }>} parametros
 * @param {Array<Record<string, unknown>>} casos
 * @param {object} [opciones]
 */
export function evaluarCompuertaCombinatoria(parametros, casos, opciones = {}) {
  const {
    restricciones = [],
    minCoberturaParesPorc = 100,
    maxCasos = Infinity,
    permitirDuplicados = true,
    permitirFueraDeDominio = false,
  } = opciones;

  const evaluacion = evaluarCoberturaPares(parametros, casos, { restricciones });
  const infracciones = [];

  if (casos.length === 0 && evaluacion.paresValidos > 0) {
    infracciones.push('La suite combinatoria no contiene casos de prueba.');
  }

  if (evaluacion.coberturaParesPorc < minCoberturaParesPorc) {
    infracciones.push(
      `Cobertura de pares 2-way (${evaluacion.coberturaParesPorc}%) inferior al mínimo requerido (${minCoberturaParesPorc}%); faltan ${evaluacion.paresFaltantes.length} par(es).`
    );
  }

  if (evaluacion.casosConRestriccionViolada.length > 0) {
    infracciones.push(
      `Se detectaron ${evaluacion.casosConRestriccionViolada.length} caso(s) que incumplen restricciones del dominio.`
    );
  }

  if (!permitirFueraDeDominio && evaluacion.casosFueraDeDominio.length > 0) {
    infracciones.push(
      `Se detectaron ${evaluacion.casosFueraDeDominio.length} caso(s) incompletos o fuera de dominio.`
    );
  }

  if (!permitirDuplicados && evaluacion.casosDuplicados.length > 0) {
    infracciones.push(
      `Se detectaron ${evaluacion.casosDuplicados.length} caso(s) duplicados con política sin duplicados activa.`
    );
  }

  if (Number.isFinite(maxCasos) && casos.length > maxCasos) {
    infracciones.push(
      `El tamaño de la suite (${casos.length} casos) excede el presupuesto máximo permitido (${maxCasos}).`
    );
  }

  return {
    aprobada: infracciones.length === 0,
    infracciones,
    evaluacion,
  };
}

function escaparCeldaMarkdown(valor) {
  if (valor === null || valor === undefined) return '';
  return String(valor).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * Formatea una matriz generada o el veredicto de una compuerta combinatoria en Markdown.
 *
 * @param {ReturnType<typeof generarMatrizPairwise> | ReturnType<typeof evaluarCompuertaCombinatoria>} entrada
 */
export function formatearMatrizCombinatoriaMarkdown(entrada) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError('Se requiere un resultado de generarMatrizPairwise o evaluarCompuertaCombinatoria.');
  }

  // Modo veredicto de compuerta combinatoria
  if (Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.evaluacion)) {
    const { aprobada, infracciones, evaluacion } = entrada;
    const estado = aprobada ? 'APROBADA' : 'RECHAZADA';
    const lineas = [
      `## Compuerta Combinatoria QA: ${estado}`,
      '',
      '| Métrica | Valor |',
      '|---|---:|',
      `| **Casos analizados** | ${evaluacion.totalCasosAnalizados} |`,
      `| **Casos válidos** | ${evaluacion.casosValidos} |`,
      `| **Pares válidos cubiertos** | ${evaluacion.paresCubiertos} / ${evaluacion.paresValidos} |`,
      `| **Cobertura 2-way** | **${evaluacion.coberturaParesPorc}%** |`,
      `| **Reducción vs cartesiano** | ${evaluacion.reduccionVsCartesianoPorc}% (${evaluacion.combinacionesCartesianas} combs.) |`,
      `| **Violaciones de restricción** | ${evaluacion.casosConRestriccionViolada.length} |`,
      `| **Casos duplicados** | ${evaluacion.casosDuplicados.length} |`,
    ];

    if (infracciones.length > 0) {
      lineas.push('', '### Infracciones Detectadas');
      for (const inf of infracciones) {
        lineas.push(`- ${inf}`);
      }
    }

    if (evaluacion.paresFaltantes.length > 0) {
      lineas.push('', '### Pares Faltantes');
      const limite = Math.min(10, evaluacion.paresFaltantes.length);
      for (let i = 0; i < limite; i += 1) {
        const pf = evaluacion.paresFaltantes[i];
        const desc = pf.parametros.map((p) => `${p}=${JSON.stringify(pf.valores[p])}`).join(' × ');
        lineas.push(`- ${desc}`);
      }
      if (evaluacion.paresFaltantes.length > limite) {
        lineas.push(`- ... y ${evaluacion.paresFaltantes.length - limite} par(es) más.`);
      }
    }

    return lineas.join('\n');
  }

  // Modo matriz generada por generarMatrizPairwise
  const { casos = [], estadisticas, ordenParametros = [] } = entrada;
  const columnas =
    ordenParametros.length > 0
      ? ordenParametros
      : casos.length > 0
        ? Object.keys(casos[0])
        : [];

  const lineas = [
    '## Matriz de Pruebas Combinatorias (Pairwise / IPO)',
    '',
    '| Métrica | Valor |',
    '|---|---:|',
    `| **Parámetros** | ${estadisticas.totalParametros} |`,
    `| **Casos generados** | **${estadisticas.totalCasos}** |`,
    `| **Combinaciones cartesianas** | ${estadisticas.combinacionesCartesianas} |`,
    `| **Reducción combinatoria** | **${estadisticas.reduccionPorc}%** |`,
    `| **Pares válidos cubiertos** | ${estadisticas.paresCubiertos} / ${estadisticas.paresValidos} (${estadisticas.coberturaParesPorc}%) |`,
  ];

  if (columnas.length > 0 && casos.length > 0) {
    lineas.push(
      '',
      `| # | ${columnas.map(escaparCeldaMarkdown).join(' | ')} |`,
      `|---:|${columnas.map(() => '---').join('|')}|`
    );
    for (let i = 0; i < casos.length; i += 1) {
      const fila = columnas.map((col) => escaparCeldaMarkdown(casos[i][col])).join(' | ');
      lineas.push(`| ${i + 1} | ${fila} |`);
    }
  }

  return lineas.join('\n');
}

function escaparCeldaCsv(valor) {
  if (valor === null || valor === undefined) return '';
  const texto = String(valor);
  if (/[",\r\n]/.test(texto)) {
    return `"${texto.replace(/"/g, '""')}"`;
  }
  return texto;
}

/**
 * Serializa una lista de casos combinatorios a formato CSV estándar (RFC 4180).
 *
 * @param {Array<Record<string, unknown>>} casos
 * @param {string[]} [ordenParametros]
 */
export function formatearMatrizCombinatoriaCsv(casos, ordenParametros) {
  if (!Array.isArray(casos)) {
    throw new TypeError('Los casos para exportar a CSV deben ser un arreglo.');
  }

  const columnas =
    Array.isArray(ordenParametros) && ordenParametros.length > 0
      ? ordenParametros
      : Array.from(
          casos.reduce((set, caso) => {
            if (esObjetoPlano(caso)) {
              for (const k of Object.keys(caso)) set.add(k);
            }
            return set;
          }, new Set())
        );

  if (columnas.length === 0) return '';

  const filas = [columnas.map(escaparCeldaCsv).join(',')];
  for (const caso of casos) {
    const celdas = columnas.map((col) => escaparCeldaCsv(esObjetoPlano(caso) ? caso[col] : ''));
    filas.push(celdas.join(','));
  }

  return filas.join('\n');
}

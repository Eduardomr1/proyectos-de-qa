import { createHash } from 'node:crypto';

const ALFABETO_ALFANUMERICO = 'abcdefghijklmnopqrstuvwxyz0123456789';
const CONTRASENAS_COMUNES_PRUEBA = Object.freeze([
  '12345678',
  'password',
  'qwerty123',
  'admin123',
  '123456789',
]);

/**
 * Convierte cualquier semilla (cadena o número) en un entero sin signo de 32 bits
 * mediante SHA-256 para inicializar un generador pseudoaleatorio reproducible.
 *
 * @param {string | number} semilla
 * @returns {number}
 */
export function derivarEstadoSemilla(semilla = 'qa-default-seed') {
  const texto = String(semilla);
  const digest = createHash('sha256').update(texto, 'utf8').digest();
  const estado = digest.readUInt32BE(0);
  return estado === 0 ? 0x6d2b79f5 : estado;
}

/**
 * Crea un generador pseudoaleatorio determinista basado en Mulberry32.
 * Misma semilla -> exactamente la misma secuencia de datos en local y en CI.
 *
 * @param {string | number} [semilla='qa-default-seed']
 */
export function crearGeneradorDeterminista(semilla = 'qa-default-seed') {
  let estado = derivarEstadoSemilla(semilla);

  function siguienteUint32() {
    estado = (estado + 0x6d2b79f5) | 0;
    let t = Math.imul(estado ^ (estado >>> 15), 1 | estado);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }

  function siguienteFloat() {
    return siguienteUint32() / 4294967296;
  }

  function enteroEntre(min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
      throw new RangeError(`Rango entero invalido: [${min}, ${max}]`);
    }
    return min + Math.floor(siguienteFloat() * (max - min + 1));
  }

  function elegir(elementos) {
    if (!Array.isArray(elementos) || elementos.length === 0) {
      throw new TypeError('Se requiere un arreglo no vacio para elegir un elemento');
    }
    return elementos[enteroEntre(0, elementos.length - 1)];
  }

  function cadenaAlfanumerica(longitud = 8) {
    if (!Number.isInteger(longitud) || longitud < 0) {
      throw new RangeError(`La longitud debe ser un entero no negativo: ${longitud}`);
    }
    let resultado = '';
    for (let i = 0; i < longitud; i += 1) {
      resultado += ALFABETO_ALFANUMERICO[enteroEntre(0, ALFABETO_ALFANUMERICO.length - 1)];
    }
    return resultado;
  }

  function uuidDeterminista() {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i += 4) {
      const palabra = siguienteUint32();
      bytes[i] = (palabra >>> 24) & 0xff;
      bytes[i + 1] = (palabra >>> 16) & 0xff;
      bytes[i + 2] = (palabra >>> 8) & 0xff;
      bytes[i + 3] = palabra & 0xff;
    }
    // RFC 4122 variante 1, version 4
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }

  return Object.freeze({
    semillaOriginal: semilla,
    siguienteFloat,
    enteroEntre,
    elegir,
    cadenaAlfanumerica,
    uuidDeterminista,
  });
}

/**
 * Genera casos sistemáticos de Análisis de Valores Límite (BVA) y Partición de
 * Equivalencia (EP) para cadenas de texto con restricciones de longitud [min, max].
 *
 * @param {object} [opciones]
 * @param {number} [opciones.min=1]
 * @param {number} [opciones.max=200]
 * @param {string} [opciones.caracter='a']
 * @param {boolean} [opciones.incluirUnicode=true]
 */
export function generarValoresLimiteTexto({
  min = 1,
  max = 200,
  caracter = 'a',
  incluirUnicode = true,
} = {}) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min) {
    throw new RangeError(`Limites de longitud invalidos: min=${min}, max=${max}`);
  }
  if (typeof caracter !== 'string' || caracter.length !== 1) {
    throw new TypeError('El parametro "caracter" debe ser un string de longitud 1');
  }

  const casos = [];
  const vistos = new Set();

  function agregarCaso(id, valor, validoEsperado, particion, descripcion) {
    registrarCasoUnico(casos, vistos, `${id}::${valor.length}`, {
      id,
      valor,
      longitud: valor.length,
      validoEsperado,
      particion,
      descripcion,
    });
  }

  agregarCaso(
    'vacio',
    '',
    min === 0,
    min === 0 ? 'limite-minimo' : 'invalida-vacio',
    'Cadena completamente vacia (0 caracteres)'
  );

  if (min > 0) {
    agregarCaso(
      'solo-espacios',
      '   \t  ',
      false,
      'invalida-blancos',
      'Cadena compuesta unicamente por espacios y tabuladores (prevencion BUG-004)'
    );
  }

  if (min > 1) {
    agregarCaso(
      'bajo-minimo',
      caracter.repeat(min - 1),
      false,
      'limite-inferior-invalido',
      `Un caracter por debajo del minimo permitido (${min - 1})`
    );
  }

  if (min > 0) {
    agregarCaso(
      'en-minimo',
      caracter.repeat(min),
      true,
      'limite-inferior-valido',
      `Exactamente en el limite minimo permitido (${min})`
    );
  }

  if (min + 1 <= max) {
    agregarCaso(
      'sobre-minimo',
      caracter.repeat(min + 1),
      true,
      'limite-inferior-interno',
      `Un caracter por encima del minimo permitido (${min + 1})`
    );
  }

  const puntoMedio = Math.floor((min + max) / 2);
  if (puntoMedio > min + 1 && puntoMedio < max - 1) {
    agregarCaso(
      'nominal',
      caracter.repeat(puntoMedio),
      true,
      'equivalencia-nominal',
      `Valor nominal representativo dentro del rango (${puntoMedio})`
    );
  }

  if (max - 1 >= min && max - 1 !== min + 1) {
    agregarCaso(
      'bajo-maximo',
      caracter.repeat(max - 1),
      true,
      'limite-superior-interno',
      `Un caracter por debajo del maximo permitido (${max - 1})`
    );
  }

  if (max > min) {
    agregarCaso(
      'en-maximo',
      caracter.repeat(max),
      true,
      'limite-superior-valido',
      `Exactamente en el limite maximo permitido (${max})`
    );
  }

  agregarCaso(
    'sobre-maximo',
    caracter.repeat(max + 1),
    false,
    'limite-superior-invalido',
    `Un caracter por encima del maximo permitido (${max + 1}, prevencion BUG-003)`
  );

  if (max >= Math.max(min, 5) + 4) {
    const nucleo = caracter.repeat(Math.max(min, 5));
    agregarCaso(
      'bordes-con-espacios',
      `  ${nucleo}  `,
      true,
      'normalizacion-trim',
      'Texto valido rodeado de espacios para verificar recorte (trim)'
    );
  }

  if (incluirUnicode && max >= Math.max(min, 12)) {
    const baseUnicode = 'Revisión técnica áéíóú ñ ü';
    const ajustado =
      baseUnicode.length < min
        ? baseUnicode.padEnd(min, 'a')
        : baseUnicode.slice(0, max);
    agregarCaso(
      'unicode-nfc',
      ajustado,
      true,
      'equivalencia-unicode',
      'Texto con caracteres latinos acentuados en forma normalizada NFC'
    );
  }

  return casos;
}

function registrarCasoUnico(casos, vistos, clave, caso) {
  if (vistos.has(clave)) return false;
  vistos.add(clave);
  casos.push(caso);
  return true;
}

function construirFronterasRangoNumerico({
  min,
  max,
  paso = 1,
  redondear = (n) => n,
  puntoMedioFn = (a, b) => Math.floor((a + b) / 2),
}) {
  const bajoMin = redondear(min - paso);
  const sobreMin = redondear(Math.min(max, min + paso));
  const nominal = redondear(puntoMedioFn(min, max));
  const bajoMax = redondear(Math.max(min, max - paso));
  const sobreMax = redondear(max + paso);

  return [
    { id: 'bajo-minimo', valor: bajoMin, validoEsperado: false, particion: 'limite-inferior-invalido' },
    { id: 'en-minimo', valor: min, validoEsperado: true, particion: 'limite-inferior-valido' },
    { id: 'sobre-minimo', valor: sobreMin, validoEsperado: true, particion: 'limite-inferior-interno' },
    { id: 'nominal', valor: nominal, validoEsperado: true, particion: 'equivalencia-nominal' },
    { id: 'bajo-maximo', valor: bajoMax, validoEsperado: true, particion: 'limite-superior-interno' },
    { id: 'en-maximo', valor: max, validoEsperado: true, particion: 'limite-superior-valido' },
    { id: 'sobre-maximo', valor: sobreMax, validoEsperado: false, particion: 'limite-superior-invalido' },
  ];
}

/**
 * Genera casos de Análisis de Valores Límite (BVA) para parámetros enteros
 * (como `limit`, `offset`, montos en centavos o contadores).
 *
 * @param {object} [opciones]
 * @param {number} [opciones.min=1]
 * @param {number} [opciones.max=100]
 */
export function generarValoresLimiteEntero({ min = 1, max = 100 } = {}) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new RangeError(`Rango entero invalido: min=${min}, max=${max}`);
  }

  return [
    ...construirFronterasRangoNumerico({ min, max, paso: 1 }),
    { id: 'decimal', valor: min + 0.5, validoEsperado: false, particion: 'tipo-no-entero' },
    {
      id: 'fuera-safe-integer',
      valor: Number.MAX_SAFE_INTEGER + 2,
      validoEsperado: false,
      particion: 'desbordamiento-precision',
    },
    { id: 'nan', valor: Number.NaN, validoEsperado: false, particion: 'tipo-invalido' },
  ];
}

/**
 * Genera fronteras numéricas avanzadas (BVA extendido) incluyendo signo cero (-0),
 * deriva binaria IEEE-754 (0.1 + 0.2), subnormales, límites Safe Integer e infinitos.
 *
 * @param {object} [opciones]
 * @param {number} [opciones.min=0]
 * @param {number} [opciones.max=10000]
 * @param {boolean} [opciones.permitirDecimales=false]
 * @param {number} [opciones.precisionDecimales=2]
 * @param {boolean} [opciones.incluirEspecialesIeee754=true]
 */
export function generarFronterasNumericasAvanzadas({
  min = 0,
  max = 10000,
  permitirDecimales = false,
  precisionDecimales = 2,
  incluirEspecialesIeee754 = true,
} = {}) {
  if (
    typeof min !== 'number' ||
    typeof max !== 'number' ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min > max
  ) {
    throw new RangeError(`Rango numerico invalido: min=${min}, max=${max}`);
  }
  if (!Number.isInteger(precisionDecimales) || precisionDecimales < 0 || precisionDecimales > 10) {
    throw new RangeError(`Precision decimal invalida (0-10): ${precisionDecimales}`);
  }
  if (!permitirDecimales && (!Number.isInteger(min) || !Number.isInteger(max))) {
    throw new RangeError('Los limites min/max deben ser enteros cuando permitirDecimales es false');
  }

  const paso = permitirDecimales ? Number((10 ** -precisionDecimales).toFixed(precisionDecimales)) : 1;
  const redondear = permitirDecimales
    ? (n) => Number(n.toFixed(precisionDecimales))
    : (n) => Math.round(n);
  const puntoMedioFn = permitirDecimales ? (a, b) => (a + b) / 2 : (a, b) => Math.floor((a + b) / 2);

  const casos = [];
  const vistos = new Set();

  function agregarCasoNumerico(id, valor, validoEsperado, particion, descripcion) {
    const claveValor = Object.is(valor, -0) ? '-0' : String(valor);
    registrarCasoUnico(casos, vistos, `${id}::${claveValor}`, {
      id,
      valor,
      validoEsperado,
      particion,
      descripcion,
      esFinito: Number.isFinite(valor),
      esEntero: Number.isInteger(valor),
      esCeroNegativo: Object.is(valor, -0),
    });
  }

  for (const base of construirFronterasRangoNumerico({ min, max, paso, redondear, puntoMedioFn })) {
    agregarCasoNumerico(
      base.id,
      base.valor,
      base.validoEsperado,
      base.particion,
      `Frontera numerica ${base.id} (${base.valor}) respecto al rango [${min}, ${max}]`
    );
  }

  agregarCasoNumerico(
    'cero',
    0,
    min <= 0 && max >= 0,
    'frontera-cero',
    'Valor neutro cero para detectar comparaciones falsy o divisiones inseguras'
  );

  const negativoInmediato = redondear(-paso);
  agregarCasoNumerico(
    'negativo-inmediato',
    negativoInmediato,
    min <= negativoInmediato && max >= negativoInmediato,
    min > negativoInmediato ? 'limite-negativo-invalido' : 'equivalencia-negativo',
    `Primer valor negativo inmediato (${negativoInmediato}) fuera de rangos no negativos`
  );

  if (incluirEspecialesIeee754) {
    agregarCasoNumerico(
      'menos-cero',
      -0,
      false,
      'ieee754-cero-negativo',
      'Cero negativo (-0) IEEE-754 que difiere en Object.is(0, -0) y formato textual'
    );
    agregarCasoNumerico(
      'ieee754-suma-binaria',
      0.1 + 0.2,
      false,
      'ieee754-deriva-binaria',
      'Resultado IEEE-754 0.1 + 0.2 (0.30000000000000004) con exceso de precision binaria'
    );

    if (!permitirDecimales) {
      agregarCasoNumerico(
        'decimal-no-permitido',
        Number((min + 0.5).toFixed(1)),
        false,
        'tipo-no-entero',
        'Numero decimal en dominio estrictamente entero'
      );
    } else {
      const pasoExcedido = 10 ** -(precisionDecimales + 1);
      agregarCasoNumerico(
        'precision-decimal-excedida',
        Number((min + pasoExcedido).toFixed(precisionDecimales + 1)),
        false,
        'precision-decimal-excedida',
        `Valor con ${precisionDecimales + 1} decimales que excede la escala permitida (${precisionDecimales})`
      );
    }

    agregarCasoNumerico(
      'subnormal-min-value',
      Number.MIN_VALUE,
      false,
      'ieee754-subnormal',
      'Numero positivo subnormal minimo representable en IEEE-754 (5e-324)'
    );
    agregarCasoNumerico(
      'epsilon',
      Number.EPSILON,
      false,
      'ieee754-epsilon',
      'Diferencia minima representable entre 1 y el siguiente flotante (Number.EPSILON)'
    );
    agregarCasoNumerico(
      'max-safe-integer',
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER >= min && Number.MAX_SAFE_INTEGER <= max,
      'limite-safe-integer',
      'Entero seguro maximo exacto en IEEE-754 (2^53 - 1)'
    );
    agregarCasoNumerico(
      'min-safe-integer',
      Number.MIN_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER >= min && Number.MIN_SAFE_INTEGER <= max,
      'limite-safe-integer',
      'Entero seguro minimo exacto en IEEE-754 (-(2^53 - 1))'
    );
    agregarCasoNumerico(
      'sobre-max-safe-integer',
      Number.MAX_SAFE_INTEGER + 2,
      false,
      'desbordamiento-safe-integer',
      'Entero que pierde precision por encima de Number.MAX_SAFE_INTEGER'
    );
    agregarCasoNumerico(
      'bajo-min-safe-integer',
      Number.MIN_SAFE_INTEGER - 2,
      false,
      'desbordamiento-safe-integer',
      'Entero que pierde precision por debajo de Number.MIN_SAFE_INTEGER'
    );
    agregarCasoNumerico(
      'infinito-positivo',
      Number.POSITIVE_INFINITY,
      false,
      'no-finito',
      'Infinito positivo no serializable en JSON estricto'
    );
    agregarCasoNumerico(
      'infinito-negativo',
      Number.NEGATIVE_INFINITY,
      false,
      'no-finito',
      'Infinito negativo no serializable en JSON estricto'
    );
    agregarCasoNumerico(
      'nan',
      Number.NaN,
      false,
      'tipo-invalido',
      'Valor NaN que falla validaciones numericas finitas'
    );
  }

  return casos;
}

const CATEGORIAS_ENTRADA_HOSTIL = Object.freeze([
  'desbordamiento',
  'unicode',
  'control',
  'inyeccion',
  'ruta',
  'prototipo',
]);

/**
 * Genera vectores de entrada hostil sanitizados e inocuos para pruebas de regresión
 * QA (BVA de desbordamiento, normalización Unicode, caracteres de control, escape y rutas).
 *
 * @param {object} [opciones]
 * @param {number} [opciones.maxLongitud=200]
 * @param {string[]} [opciones.categorias]
 * @param {string | number} [opciones.semilla='qa-hostil-seed']
 */
export function generarVectoresEntradaHostil({
  maxLongitud = 200,
  categorias = undefined,
  semilla = 'qa-hostil-seed',
} = {}) {
  if (!Number.isInteger(maxLongitud) || maxLongitud < 1) {
    throw new RangeError(`maxLongitud debe ser un entero positivo: ${maxLongitud}`);
  }

  let filtroCategorias = null;
  if (categorias !== undefined) {
    if (!Array.isArray(categorias) || categorias.length === 0) {
      throw new TypeError('El parametro "categorias" debe ser un arreglo no vacio');
    }
    for (const cat of categorias) {
      if (!CATEGORIAS_ENTRADA_HOSTIL.includes(cat)) {
        throw new RangeError(
          `Categoria de vector hostil desconocida "${cat}". Disponibles: ${CATEGORIAS_ENTRADA_HOSTIL.join(', ')}`
        );
      }
    }
    filtroCategorias = new Set(categorias);
  }

  const rng = crearGeneradorDeterminista(semilla);
  const etiqueta = rng.cadenaAlfanumerica(6);

  const catalogo = [
    {
      id: 'cadena-vacia',
      categoria: 'desbordamiento',
      valor: '',
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'longitud-minima',
      descripcion: 'Cadena vacia para verificar rechazo de campos obligatorios',
    },
    {
      id: 'blancos-unicode-invisibles',
      categoria: 'desbordamiento',
      valor: ' \t\n\r\u00A0\u200B ',
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'normalizacion-trim-unicode',
      descripcion: 'Espacios no separables (NBSP) y zero-width space para validar trim estricto',
    },
    {
      id: 'sobre-longitud-maxima',
      categoria: 'desbordamiento',
      valor: `qa-${etiqueta}-`.padEnd(maxLongitud + 1, 'A').slice(0, maxLongitud + 1),
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'longitud-maxima',
      descripcion: `Cadena de ${maxLongitud + 1} caracteres para validar corte BVA en max+1`,
    },
    {
      id: 'marcas-combinantes-acotadas',
      categoria: 'desbordamiento',
      valor: `e${'\u0301'.repeat(64)}`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'conteo-grafemas-vs-utf16',
      descripcion: 'Secuencia acotada de marcas combinantes que diverge entre grafemas y .length',
    },
    {
      id: 'unicode-nfd-descompuesto',
      categoria: 'unicode',
      valor: `Revisión-${etiqueta}`.normalize('NFD'),
      esperadoRechazoOSanitizado: false,
      objetivoValidacion: 'normalizacion-nfc',
      descripcion: 'Texto latino en forma NFD para probar normalizacion canonica NFC antes de comparar',
    },
    {
      id: 'emojis-pares-sustitutos',
      categoria: 'unicode',
      valor: '🚀🧪🔐👨‍👩‍👧‍👦',
      esperadoRechazoOSanitizado: false,
      objetivoValidacion: 'manejo-utf16-zwj',
      descripcion: 'Pares sustitutos UTF-16 y secuencia ZWJ sin corrupcion de codificacion',
    },
    {
      id: 'bidi-override-inerte',
      categoria: 'unicode',
      valor: `archivo-${etiqueta}\u202Etxt.qa`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'bloqueo-caracteres-bidi',
      descripcion: 'Marcador direccional Bidi RLO (U+202E) inocuo para detectar suplantacion visual',
    },
    {
      id: 'homoglifo-cirilico',
      categoria: 'unicode',
      valor: `аdmin-${etiqueta}@pruebas.local`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'deteccion-homoglifos',
      descripcion: 'Letra cirilica "а" (U+0430) en lugar de "a" ASCII para probar defensa de homoglifos',
    },
    {
      id: 'byte-nulo-embebido',
      categoria: 'control',
      valor: `entrada-${etiqueta}\u0000sufijo`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'rechazo-null-byte',
      descripcion: 'Caracter NUL (\\u0000) para verificar que no trunque cadenas en parsers C/SQL',
    },
    {
      id: 'inyeccion-crlf-cabecera',
      categoria: 'control',
      valor: `valor-${etiqueta}\r\nX-QA-Probe: inocuo`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'sanitizacion-crlf',
      descripcion: 'Secuencia CR+LF inocua para confirmar bloqueo de division de cabeceras HTTP',
    },
    {
      id: 'formula-csv-inerte',
      categoria: 'control',
      valor: `=1+1 /* qa-${etiqueta} */`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'neutralizacion-csv-formula',
      descripcion: 'Prefijo "=" inocuo para verificar escape de formulas al exportar CSV',
    },
    {
      id: 'sql-comillas-parametrizadas',
      categoria: 'inyeccion',
      valor: `qa-${etiqueta}' OR '1'='1' -- inocuo`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'consulta-parametrizada',
      descripcion: 'Literal con comillas SQL sanitizado para confirmar consultas parametrizadas sin error 500',
    },
    {
      id: 'xss-etiqueta-inerte',
      categoria: 'inyeccion',
      valor: `<svg data-qa="${etiqueta}" role="img" aria-label="probe"></svg>`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'escape-html',
      descripcion: 'Etiqueta SVG inerte sin manejadores activos para verificar escape HTML seguro',
    },
    {
      id: 'nosql-operador-serializado',
      categoria: 'inyeccion',
      valor: `{"$ne":null,"qa":"${etiqueta}"}`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'validacion-tipo-string',
      descripcion: 'Cadena JSON con operador $ne para confirmar tipado estricto en filtros',
    },
    {
      id: 'redos-acotado',
      categoria: 'inyeccion',
      valor: `${'a'.repeat(32)}!`,
      esperadoRechazoOSanitizado: false,
      objetivoValidacion: 'regex-tiempo-lineal',
      descripcion: 'Entrada repetitiva acotada para verificar ausencia de backtracking exponencial',
    },
    {
      id: 'path-traversal-unix',
      categoria: 'ruta',
      valor: `../../qa-simulado/${etiqueta}.txt`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'normalizacion-ruta-posix',
      descripcion: 'Ruta relativa ascendente inocua para validar confinamiento de directorio base',
    },
    {
      id: 'path-traversal-windows',
      categoria: 'ruta',
      valor: `..\\..\\qa-simulado\\${etiqueta}.ini`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'normalizacion-ruta-windows',
      descripcion: 'Ruta ascendente con separador Windows para validar normalizacion multiplataforma',
    },
    {
      id: 'json-prototype-pollution-inerte',
      categoria: 'prototipo',
      valor: `{"__proto__":{"qaMarca":"${etiqueta}"},"constructor":{"prototype":{"qa":true}}}`,
      esperadoRechazoOSanitizado: true,
      objetivoValidacion: 'proteccion-prototype-pollution',
      descripcion: 'Carga JSON inerte con claves __proto__ y constructor para probar aislamiento de prototipos',
    },
  ];

  const seleccionados = filtroCategorias
    ? catalogo.filter((v) => filtroCategorias.has(v.categoria))
    : catalogo;

  return seleccionados.map((item) => ({
    ...item,
    longitud: item.valor.length,
    inocuo: true,
  }));
}

function esAnioBisiesto(anio) {
  return (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
}

function obtenerPartesZonaHoraria(fecha, zonaHoraria) {
  const formateador = new Intl.DateTimeFormat('en-CA', {
    timeZone: zonaHoraria,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'shortOffset',
  });
  const mapa = new Map();
  for (const parte of formateador.formatToParts(fecha)) {
    mapa.set(parte.type, parte.value);
  }
  const fechaLocal = `${mapa.get('year')}-${mapa.get('month')}-${mapa.get('day')}`;
  const horaLocal = `${mapa.get('hour')}:${mapa.get('minute')}:${mapa.get('second')}`;
  const desplazamientoZona = mapa.get('timeZoneName') ?? 'UTC';
  const fechaUtc = fecha.toISOString().slice(0, 10);

  return {
    fechaLocal,
    horaLocal,
    fechaUtc,
    desplazamientoZona,
    desfaseDiaUtc: fechaLocal !== fechaUtc,
  };
}

function resolverInstanteLocalEnZona(anio, mes, dia, hora, minuto, segundo, zonaHoraria) {
  const objetivoMs = Date.UTC(anio, mes - 1, dia, hora, minuto, segundo);
  let estimacion = new Date(objetivoMs);

  for (let i = 0; i < 3; i += 1) {
    const { fechaLocal, horaLocal } = obtenerPartesZonaHoraria(estimacion, zonaHoraria);
    const [y, m, d] = fechaLocal.split('-').map(Number);
    const [hh, mm, ss] = horaLocal.split(':').map(Number);
    const observadoMs = Date.UTC(y, m - 1, d, hh, mm, ss);
    const diff = objetivoMs - observadoMs;
    if (diff === 0) break;
    estimacion = new Date(estimacion.getTime() + diff);
  }

  return estimacion;
}

/**
 * Genera casos límite de fechas de calendario y fronteras de zona horaria
 * (años bisiestos seculares y ordinarios, fin de mes, rollovers UTC vs hora local
 * como `America/Mazatlan`, transiciones DST de referencia y límites Epoch/Y2K38).
 *
 * @param {object} [opciones]
 * @param {number} [opciones.anioBase=2026]
 * @param {string} [opciones.zonaHoraria='America/Mazatlan']
 * @param {boolean} [opciones.incluirInvalidas=true]
 */
export function generarFechasLimiteCalendario({
  anioBase = 2026,
  zonaHoraria = 'America/Mazatlan',
  incluirInvalidas = true,
} = {}) {
  if (!Number.isInteger(anioBase) || anioBase < 1900 || anioBase > 2100) {
    throw new RangeError(`anioBase fuera de rango permitido (1900-2100): ${anioBase}`);
  }
  if (typeof zonaHoraria !== 'string' || zonaHoraria.trim() === '') {
    throw new TypeError('El parametro "zonaHoraria" debe ser un identificador IANA no vacio');
  }

  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zonaHoraria });
  } catch {
    throw new RangeError(`Zona horaria IANA invalida: "${zonaHoraria}"`);
  }

  const anioNoBisiesto = esAnioBisiesto(anioBase) ? anioBase + 1 : anioBase;
  const anioBisiesto = esAnioBisiesto(anioBase)
    ? anioBase
    : anioBase + ((4 - (anioBase % 4)) % 4 || 4);
  const anioBisiestoEfectivo = esAnioBisiesto(anioBisiesto) ? anioBisiesto : anioBisiesto + 4;

  const corteNocturnoLocal = resolverInstanteLocalEnZona(
    anioBase,
    11,
    17,
    20,
    30,
    0,
    zonaHoraria
  );
  const finAnioLocal = resolverInstanteLocalEnZona(
    anioBase,
    12,
    31,
    23,
    59,
    59,
    zonaHoraria
  );

  const casos = [];
  const vistos = new Set();

  function agregarFecha(id, valor, tipo, validoEsperado, particion, descripcion) {
    if (!incluirInvalidas && !validoEsperado) return;

    let partes = {
      fechaLocal: null,
      horaLocal: null,
      fechaUtc: null,
      desplazamientoZona: null,
      desfaseDiaUtc: false,
    };
    let anioEvaluado = null;

    if (validoEsperado) {
      const fecha = new Date(valor);
      partes = obtenerPartesZonaHoraria(fecha, zonaHoraria);
      anioEvaluado = fecha.getUTCFullYear();
    } else {
      const matchAnio = /^(\d{4})-/.exec(valor);
      anioEvaluado = matchAnio ? Number.parseInt(matchAnio[1], 10) : null;
    }

    registrarCasoUnico(casos, vistos, id, {
      id,
      valor,
      tipo,
      validoEsperado,
      particion,
      zonaHoraria,
      ...partes,
      esAnioBisiesto: anioEvaluado !== null ? esAnioBisiesto(anioEvaluado) : false,
      descripcion,
    });
  }

  agregarFecha(
    'bisiesto-valido-div-4',
    `${anioBisiestoEfectivo}-02-29T12:00:00.000Z`,
    'iso-instant',
    true,
    'bisiesto-valido',
    `29 de febrero en año bisiesto ordinario (${anioBisiestoEfectivo}, divisible por 4)`
  );
  agregarFecha(
    'bisiesto-secular-valido-400',
    '2000-02-29T12:00:00.000Z',
    'iso-instant',
    true,
    'bisiesto-secular-valido',
    '29 de febrero de 2000 (año secular divisible por 400)'
  );
  agregarFecha(
    'bisiesto-secular-invalido-100',
    '1900-02-29',
    'fecha-calendario',
    false,
    'bisiesto-invalido',
    '29 de febrero de 1900 rechazado (divisible por 100 pero no por 400)'
  );
  agregarFecha(
    'bisiesto-anio-comun-invalido',
    `${anioNoBisiesto}-02-29`,
    'fecha-calendario',
    false,
    'bisiesto-invalido',
    `29 de febrero inexistente en año no bisiesto (${anioNoBisiesto})`
  );
  agregarFecha(
    'fin-febrero-anio-comun',
    `${anioNoBisiesto}-02-28T23:59:59.999Z`,
    'iso-instant',
    true,
    'fin-febrero-no-bisiesto',
    `Ultimo milisegundo de febrero en año comun (${anioNoBisiesto})`
  );
  agregarFecha(
    'dia-31-mes-30-invalido',
    `${anioBase}-04-31`,
    'fecha-calendario',
    false,
    'dia-inexistente-mes',
    '31 de abril invalido (previene rollover silencioso a 1 de mayo en JS Date)'
  );
  agregarFecha(
    'mes-13-invalido',
    `${anioBase}-13-01`,
    'fecha-calendario',
    false,
    'mes-fuera-de-rango',
    'Mes 13 fuera de rango gregoriano [01, 12]'
  );
  agregarFecha(
    'corte-nocturno-local-vs-utc',
    corteNocturnoLocal.toISOString(),
    'iso-instant',
    true,
    'desfase-dia-zona-utc',
    `20:30:00 en ${zonaHoraria} el ${anioBase}-11-17 (verifica corte diario local frente a UTC)`
  );
  agregarFecha(
    'inicio-anio-utc-madrugada',
    `${anioBase}-01-01T02:00:00.000Z`,
    'iso-instant',
    true,
    'cruce-anio-zona-utc',
    `02:00 UTC del ${anioBase}-01-01 que cruza al 31 de diciembre anterior en zonas negativas`
  );
  agregarFecha(
    'fin-de-anio-local',
    finAnioLocal.toISOString(),
    'iso-instant',
    true,
    'frontera-fin-anio-local',
    `23:59:59 del 31 de diciembre local en ${zonaHoraria}`
  );
  agregarFecha(
    'transicion-dst-primavera-ref',
    `${anioBase}-03-08T10:00:00.000Z`,
    'iso-instant',
    true,
    'frontera-dst-primavera',
    'Instante de referencia para transicion de horario de verano de marzo en Norteamerica'
  );
  agregarFecha(
    'transicion-dst-otono-ref',
    `${anioBase}-11-01T09:00:00.000Z`,
    'iso-instant',
    true,
    'frontera-dst-otono',
    'Instante de referencia para transicion de horario de otoño de noviembre en Norteamerica'
  );
  agregarFecha(
    'epoch-unix',
    '1970-01-01T00:00:00.000Z',
    'iso-instant',
    true,
    'unix-epoch',
    'Origen Epoch Unix 1970-01-01T00:00:00.000Z'
  );
  agregarFecha(
    'limite-y2k38',
    '2038-01-19T03:14:07.000Z',
    'iso-instant',
    true,
    'unix-32bit-limite',
    'Maximo timestamp entero con signo de 32 bits (Y2K38)'
  );

  return casos;
}

/**
 * Construye credenciales deterministas de prueba para escenarios positivos y
 * negativos de autenticación (normalización de mayúsculas BUG-001 y política de
 * contraseñas BUG-005).
 *
 * @param {string | number} semilla
 * @param {object} [opciones]
 * @param {'minusculas' | 'mayusculas' | 'mixto' | 'invalido'} [opciones.varianteEmail='minusculas']
 * @param {'fuerte' | 'comun' | 'corta'} [opciones.fortalezaPassword='fuerte']
 */
export function generarCredencialesPrueba(
  semilla,
  { varianteEmail = 'minusculas', fortalezaPassword = 'fuerte' } = {}
) {
  const rng = crearGeneradorDeterminista(semilla);
  const sufijo = rng.cadenaAlfanumerica(8);
  const baseLocal = `qa.${sufijo}`;
  const dominio = 'pruebas.local';

  let email;
  switch (varianteEmail) {
    case 'minusculas':
      email = `${baseLocal}@${dominio}`;
      break;
    case 'mayusculas':
      email = `${baseLocal}@${dominio}`.toUpperCase();
      break;
    case 'mixto':
      email = `Qa.${sufijo.slice(0, 4).toUpperCase()}${sufijo.slice(4)}@Pruebas.Local`;
      break;
    case 'invalido':
      email = `${baseLocal}-sin-arroba`;
      break;
    default:
      throw new RangeError(`Variante de email no soportada: ${varianteEmail}`);
  }

  let password;
  switch (fortalezaPassword) {
    case 'fuerte':
      password = `Qa#${rng.cadenaAlfanumerica(6)}9!`;
      break;
    case 'comun':
      password = rng.elegir(CONTRASENAS_COMUNES_PRUEBA);
      break;
    case 'corta':
      password = rng.cadenaAlfanumerica(5);
      break;
    default:
      throw new RangeError(`Fortaleza de password no soportada: ${fortalezaPassword}`);
  }

  return {
    email,
    emailNormalizado: varianteEmail === 'invalido' ? null : `${baseLocal}@${dominio}`,
    password,
    esValidaEsperada: varianteEmail !== 'invalido' && fortalezaPassword === 'fuerte',
  };
}

/**
 * Construye payloads deterministas para el dominio del Gestor de Tareas
 * cubriendo flujos válidos y regresiones conocidas (BUG-003 y BUG-004).
 *
 * @param {string | number} semilla
 * @param {'valida' | 'limiteMaximo' | 'excedeMaximo' | 'soloEspacios' | 'conEspaciosBorde' | 'vacia'} [modo='valida']
 */
export function generarPayloadTarea(semilla, modo = 'valida') {
  const rng = crearGeneradorDeterminista(semilla);
  const etiqueta = rng.cadenaAlfanumerica(6);

  switch (modo) {
    case 'valida':
      return { title: `Verificar contrato de tarea #${etiqueta}` };
    case 'limiteMaximo': {
      const prefijo = `Tarea-${etiqueta}-`;
      return { title: prefijo + 'x'.repeat(200 - prefijo.length) };
    }
    case 'excedeMaximo': {
      const prefijo = `Tarea-${etiqueta}-`;
      return { title: prefijo + 'x'.repeat(201 - prefijo.length) };
    }
    case 'soloEspacios':
      return { title: '     ' };
    case 'conEspaciosBorde':
      return { title: `   Tarea recortada #${etiqueta}   ` };
    case 'vacia':
      return { title: '' };
    default:
      throw new RangeError(`Modo de payload de tarea no soportado: ${modo}`);
  }
}

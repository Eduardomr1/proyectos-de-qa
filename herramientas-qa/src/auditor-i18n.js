/**
 * Auditor de Catálogos i18n, Interpolación, Plurales ICU y Expansión Visual (11.º Pilar QA)
 *
 * Módulo puro sin dependencias externas para comparar catálogos de localización
 * anidados o planos contra un idioma base, detectar claves faltantes, huérfanas,
 * vacías o sin traducir, verificar paridad de placeholders (`{{var}}`, `{0}`, `%s`,
 * `%{var}`, `${var}`, `%1$s`), validar ramas plural/select ICU apoyado en
 * `Intl.PluralRules` nativo de Node.js 22, auditar paridad de etiquetas HTML/Markdown
 * y detectar expansiones visuales excesivas que rompen interfaces UI.
 */

export const REGLAS_I18N = Object.freeze({
  'clave-faltante': Object.freeze({
    id: 'clave-faltante',
    severidad: 'critica',
    penalizacion: 15,
    descripcion: 'Clave presente en el catálogo base pero ausente en el catálogo de destino.',
    sugerencia: 'Agregar la traducción correspondiente para evitar mostrar claves crudas o fallback en producción.',
  }),
  'placeholder-incompatible': Object.freeze({
    id: 'placeholder-incompatible',
    severidad: 'critica',
    penalizacion: 20,
    descripcion: 'Los marcadores de interpolación ({{var}}, {0}, %s, %1$s) difieren entre el texto base y la traducción.',
    sugerencia: 'Conservar exactamente los mismos nombres, sintaxis y orden secuencial de placeholders que el catálogo base.',
  }),
  'plural-icu-invalido': Object.freeze({
    id: 'plural-icu-invalido',
    severidad: 'critica',
    penalizacion: 18,
    descripcion: 'Bloque ICU MessageFormat (plural/select/selectordinal) malformado, sin rama "other", con selectores traducidos o categorías plurales faltantes para el locale.',
    sugerencia: 'Mantener llaves balanceadas, palabras clave ICU sin traducir (one/few/many/other) y cubrir las categorías plurales del idioma.',
  }),
  'valor-vacio': Object.freeze({
    id: 'valor-vacio',
    severidad: 'alta',
    penalizacion: 12,
    descripcion: 'Clave presente en el catálogo destino con cadena vacía, solo espacios en blanco o valor nulo.',
    sugerencia: 'Proveer una traducción válida o eliminar la clave si es obsoleta para evitar textos en blanco en la UI.',
  }),
  'etiqueta-formato-incompatible': Object.freeze({
    id: 'etiqueta-formato-incompatible',
    severidad: 'alta',
    penalizacion: 12,
    descripcion: 'Las etiquetas HTML/XML (<1>, <strong>, <br/>) o formato Markdown ([enlace](url), `código`, **negrita**) están desbalanceados o no coinciden con el texto base.',
    sugerencia: 'Preservar etiquetas HTML de apertura/cierre, enlaces Markdown y fragmentos de código intactos.',
  }),
  'clave-huerfana': Object.freeze({
    id: 'clave-huerfana',
    severidad: 'media',
    penalizacion: 6,
    descripcion: 'Clave presente en el catálogo destino que no existe en el catálogo base de referencia.',
    sugerencia: 'Depurar claves obsoletas del catálogo traducido o sincronizarlas en el idioma base si son nuevas.',
  }),
  'expansion-visual-excesiva': Object.freeze({
    id: 'expansion-visual-excesiva',
    severidad: 'media',
    penalizacion: 8,
    descripcion: 'La longitud visible traducida supera el ratio de expansión permitido respecto al texto base, con riesgo de desbordamiento o truncado UI.',
    sugerencia: 'Acortar la redacción traducida o ajustar el contenedor UI para absorber la expansión lingüística.',
  }),
  'traduccion-sin-cambios': Object.freeze({
    id: 'traduccion-sin-cambios',
    severidad: 'baja',
    penalizacion: 4,
    descripcion: 'El texto en el catálogo destino es idéntico al idioma base y podría haber quedado sin traducir.',
    sugerencia: 'Confirmar si el término es invariante (marca/acrónimo) o completar la traducción al idioma destino.',
  }),
});

const CATEGORIAS_PLURAL_ICU = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const TIPOS_BLOQUE_ICU_RAMAS = new Set(['plural', 'select', 'selectordinal']);
const ETIQUETAS_VOID_HTML = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const REGEX_TAG_HTML = /<\/?([A-Za-z0-9][A-Za-z0-9_-]*)(?:\s+[^<>]*)?\/?>/g;
const REGEX_LINK_MD = /\[([^\]\r\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const REGEX_CODIGO_MD = /(?<!\\)`([^`\r\n]+)`/g;
const REGEX_NEGRITA_MD = /\*\*([^*\r\n]+)\*\*/g;
const REGEX_PRINTF = /(?<!%)%(?:(\d+)\$)?[-+0#]*(?:\d+)?(?:\.\d+)?([sdifuxXoOgG])(?![0-9A-Za-z_])/g;

function esObjetoPlano(valor) {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function redondear2(numero) {
  return Math.round(numero * 100) / 100;
}

function clasificarPuntajeI18n(puntaje) {
  if (puntaje >= 90) return 'EXCELENTE';
  if (puntaje >= 75) return 'ACEPTABLE';
  if (puntaje >= 50) return 'OBSERVADO';
  return 'CRITICO';
}

function extraerIdiomaPrimario(locale) {
  if (typeof locale !== 'string') return '';
  const limpio = locale.trim().replace(/_/g, '-').toLowerCase();
  if (!limpio) return '';
  return limpio.split('-')[0];
}

function resolverPluralRulesLocale(locale, tipo = 'cardinal') {
  if (typeof locale !== 'string') return null;
  const limpio = locale.trim().replace(/_/g, '-');
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(limpio)) {
    return null;
  }
  try {
    const soportados = Intl.PluralRules.supportedLocalesOf([limpio]);
    if (soportados.length === 0) return null;
    // Evitar nombres de archivo de prueba como "es-ok" interpretados como tag regional falso
    const partes = limpio.split('-');
    if (partes.length > 1 && partes[1].toLowerCase() === 'ok') return null;
    return new Intl.PluralRules(soportados[0], { type: tipo });
  } catch {
    return null;
  }
}

function obtenerCategoriasRequeridasLocale(locale, tipoIcu) {
  const tipoRules = tipoIcu === 'selectordinal' ? 'ordinal' : 'cardinal';
  const pr = resolverPluralRulesLocale(locale, tipoRules);
  if (!pr) return null;
  const requeridas = new Set(['other']);
  for (let n = 0; n <= 105; n += 1) {
    requeridas.add(pr.select(n));
  }
  return { pr, requeridas };
}

function parsearJsonCatalogo(entrada, etiqueta = 'catálogo i18n') {
  let datos = entrada;
  if (typeof entrada === 'string') {
    const limpio = entrada.trim();
    if (!limpio) {
      throw new RangeError(`El ${etiqueta} JSON está vacío.`);
    }
    try {
      datos = JSON.parse(limpio);
    } catch (err) {
      throw new SyntaxError(`El ${etiqueta} contiene JSON inválido: ${err.message}`);
    }
  }
  if (!esObjetoPlano(datos)) {
    throw new TypeError(`Se esperaba un objeto JSON plano para el ${etiqueta}.`);
  }
  return datos;
}

/**
 * Aplana recursivamente un catálogo i18n anidado (objetos o arreglos) a claves
 * planas separadas por punto (`auth.login.title`), protegiendo contra ciclos y
 * colisiones de prototipo.
 *
 * @param {string | Record<string, any>} catalogo
 * @param {object} [opciones]
 * @param {string} [opciones.separador='.']
 * @returns {Record<string, string | null>}
 */
export function aplanarCatalogoI18n(catalogo, opciones = {}) {
  const { separador = '.' } = opciones;
  if (typeof separador !== 'string' || separador.length === 0) {
    throw new TypeError('El separador de claves debe ser una cadena no vacía.');
  }

  const raiz = parsearJsonCatalogo(catalogo, 'catálogo i18n');
  const resultado = new Map();
  const visitados = new Set();

  function recorrer(nodo, prefijo) {
    if (nodo === null || nodo === undefined) {
      if (prefijo) resultado.set(prefijo, null);
      return;
    }

    if (typeof nodo === 'string') {
      if (prefijo) resultado.set(prefijo, nodo);
      return;
    }

    if (typeof nodo === 'number' || typeof nodo === 'boolean') {
      if (prefijo) resultado.set(prefijo, String(nodo));
      return;
    }

    if (Array.isArray(nodo)) {
      if (visitados.has(nodo)) {
        throw new RangeError(`Referencia circular detectada en el catálogo i18n en "${prefijo}".`);
      }
      visitados.add(nodo);
      for (let i = 0; i < nodo.length; i += 1) {
        const claveHija = prefijo ? `${prefijo}${separador}${i}` : String(i);
        recorrer(nodo[i], claveHija);
      }
      visitados.delete(nodo);
      return;
    }

    if (typeof nodo === 'object') {
      if (visitados.has(nodo)) {
        throw new RangeError(`Referencia circular detectada en el catálogo i18n en "${prefijo}".`);
      }
      visitados.add(nodo);
      for (const clave of Object.keys(nodo)) {
        const claveHija = prefijo ? `${prefijo}${separador}${clave}` : clave;
        recorrer(nodo[clave], claveHija);
      }
      visitados.delete(nodo);
    }
  }

  recorrer(raiz, '');

  return Object.fromEntries([...resultado.entries()].sort((a, b) => a[0].localeCompare(b[0])));
}

function encontrarLlaveCierre(texto, indiceApertura) {
  let profundidad = 0;
  for (let i = indiceApertura; i < texto.length; i += 1) {
    const ch = texto[i];
    if (ch === "'" && (texto.slice(i, i + 3) === "'{'" || texto.slice(i, i + 3) === "'}'")) {
      i += 2;
      continue;
    }
    if (ch === '{') {
      profundidad += 1;
    } else if (ch === '}') {
      profundidad -= 1;
      if (profundidad === 0) {
        return i;
      }
    }
  }
  return -1;
}

function dividirComasNivelCero(contenido) {
  const partes = [];
  let profundidad = 0;
  let inicio = 0;
  for (let i = 0; i < contenido.length; i += 1) {
    const ch = contenido[i];
    if (ch === "'" && (contenido.slice(i, i + 3) === "'{'" || textoEscapadoLlave(contenido, i))) {
      i += 2;
      continue;
    }
    if (ch === '{') profundidad += 1;
    else if (ch === '}') profundidad = Math.max(0, profundidad - 1);
    else if (ch === ',' && profundidad === 0) {
      partes.push(contenido.slice(inicio, i));
      inicio = i + 1;
    }
  }
  partes.push(contenido.slice(inicio));
  return partes;
}

function textoEscapadoLlave(texto, indice) {
  return texto.slice(indice, indice + 3) === "'{'" || texto.slice(indice, indice + 3) === "'}'";
}

function parsearRamasIcu(cuerpo, variable, tipo) {
  const ramas = new Map();
  const errores = [];
  let pos = 0;
  let offset = null;

  const saltarEspacios = () => {
    while (pos < cuerpo.length && /\s/.test(cuerpo[pos])) {
      pos += 1;
    }
  };

  saltarEspacios();
  if ((tipo === 'plural' || tipo === 'selectordinal') && cuerpo.slice(pos).startsWith('offset:')) {
    const matchOffset = /^offset:\s*(\d+)/.exec(cuerpo.slice(pos));
    if (!matchOffset) {
      errores.push(`Directiva "offset:" inválida en bloque ICU "${variable}".`);
      return { ramas, offset, errores };
    }
    offset = Number.parseInt(matchOffset[1], 10);
    pos += matchOffset[0].length;
  }

  while (pos < cuerpo.length) {
    saltarEspacios();
    if (pos >= cuerpo.length) break;

    const inicioSel = pos;
    while (pos < cuerpo.length && !/[\s{}]/.test(cuerpo[pos])) {
      pos += 1;
    }
    const selector = cuerpo.slice(inicioSel, pos);
    if (!selector) {
      errores.push(`Selector ICU vacío en bloque "${variable}" (${tipo}).`);
      break;
    }

    saltarEspacios();
    if (pos >= cuerpo.length || cuerpo[pos] !== '{') {
      errores.push(`Se esperaba "{" después del selector "${selector}" en bloque ICU "${variable}".`);
      break;
    }

    const finRama = encontrarLlaveCierre(cuerpo, pos);
    if (finRama === -1) {
      errores.push(`Rama "${selector}" sin llave de cierre "}" en bloque ICU "${variable}".`);
      break;
    }

    const textoRama = cuerpo.slice(pos + 1, finRama);
    pos = finRama + 1;

    if ((tipo === 'plural' || tipo === 'selectordinal') && !CATEGORIAS_PLURAL_ICU.has(selector) && !/^=\d+$/.test(selector)) {
      errores.push(
        `Selector plural ICU inválido "${selector}" en "${variable}" (permitidos: zero, one, two, few, many, other o =N).`
      );
    }

    if (ramas.has(selector)) {
      errores.push(`Selector ICU duplicado "${selector}" en bloque "${variable}".`);
    }

    const subAnalisis = extraerPlaceholdersI18n(textoRama);
    for (const errSub of subAnalisis.erroresIcu) {
      errores.push(errSub);
    }

    ramas.set(selector, {
      selector,
      texto: textoRama,
      analisis: subAnalisis,
    });
  }

  if (ramas.size === 0 && errores.length === 0) {
    errores.push(`Bloque ICU "${variable}" (${tipo}) sin ramas definidas.`);
  }

  if (!ramas.has('other')) {
    errores.push(`Bloque ICU "${variable}" (${tipo}) carece de la rama obligatoria "other".`);
  }

  return { ramas, offset, errores };
}

/**
 * Extrae marcadores de interpolación (`{{var}}`, `%{var}`, `${var}`, `{0}`, `{var}`,
 * `{var, number}`, `%s`, `%1$s`) y analiza bloques ICU (`plural`, `select`, `selectordinal`)
 * detectando llaves desbalanceadas o ramas malformadas.
 *
 * @param {string} texto
 */
export function extraerPlaceholdersI18n(texto) {
  if (typeof texto !== 'string') {
    throw new TypeError('Se esperaba una cadena de texto para extraer placeholders.');
  }

  const nombradosEIndexados = [];
  const secuencialesPrintf = [];
  const bloquesIcu = [];
  const erroresIcu = [];
  const fragmentosPlanos = [];

  let i = 0;
  let inicioPlano = 0;

  const registrarTextoPlano = (segmento) => {
    if (!segmento) return;
    fragmentosPlanos.push(segmento);
    const sinPorcentajeDoble = segmento.replaceAll('%%', '  ');
    REGEX_PRINTF.lastIndex = 0;
    let m;
    while ((m = REGEX_PRINTF.exec(sinPorcentajeDoble)) !== null) {
      const posIndexada = m[1];
      const spec = m[2];
      const crudo = m[0];
      if (posIndexada) {
        nombradosEIndexados.push({
          tipo: 'printf-posicional',
          nombre: posIndexada,
          firma: `%${posIndexada}$${spec}`,
          crudo,
        });
      } else {
        secuencialesPrintf.push({
          tipo: 'printf',
          firma: `%${spec}`,
          crudo,
        });
      }
    }
  };

  while (i < texto.length) {
    if (textoEscapadoLlave(texto, i)) {
      i += 3;
      continue;
    }

    // Mustache {{ var }}
    if (texto[i] === '{' && texto[i + 1] === '{') {
      const fin = texto.indexOf('}}', i + 2);
      if (fin !== -1) {
        registrarTextoPlano(texto.slice(inicioPlano, i));
        const crudo = texto.slice(i, fin + 2);
        const nombre = texto.slice(i + 2, fin).trim();
        if (!nombre) {
          erroresIcu.push('Placeholder Mustache "{{}}" vacío.');
        } else {
          nombradosEIndexados.push({
            tipo: 'mustache',
            nombre,
            firma: `{{${nombre}}}`,
            crudo,
          });
        }
        i = fin + 2;
        inicioPlano = i;
        continue;
      }
      registrarTextoPlano(texto.slice(inicioPlano, i));
      erroresIcu.push('Placeholder Mustache "{{" sin cierre "}}".');
      i += 2;
      inicioPlano = i;
      continue;
    }

    // Ruby / i18n-js %{var} o JS template ${var}
    if ((texto[i] === '%' || texto[i] === '$') && texto[i + 1] === '{') {
      const pref = texto[i];
      const fin = texto.indexOf('}', i + 2);
      if (fin !== -1) {
        registrarTextoPlano(texto.slice(inicioPlano, i));
        const crudo = texto.slice(i, fin + 1);
        const nombre = texto.slice(i + 2, fin).trim();
        if (!nombre) {
          erroresIcu.push(`Placeholder "${pref}{}" vacío.`);
        } else {
          nombradosEIndexados.push({
            tipo: pref === '%' ? 'porcentaje-llaves' : 'dolar-llaves',
            nombre,
            firma: `${pref}{${nombre}}`,
            crudo,
          });
        }
        i = fin + 1;
        inicioPlano = i;
        continue;
      }
      registrarTextoPlano(texto.slice(inicioPlano, i));
      erroresIcu.push(`Placeholder "${pref}{" sin llave de cierre "}".`);
      i += 2;
      inicioPlano = i;
      continue;
    }

    // Llave simple { ... } o bloque ICU
    if (texto[i] === '{') {
      registrarTextoPlano(texto.slice(inicioPlano, i));
      const fin = encontrarLlaveCierre(texto, i);
      if (fin === -1) {
        erroresIcu.push('Llave "{" sin cierre "}" en expresión de interpolación o ICU.');
        inicioPlano = texto.length;
        break;
      }

      const crudo = texto.slice(i, fin + 1);
      const interior = texto.slice(i + 1, fin);
      const partes = dividirComasNivelCero(interior);

      if (partes.length === 1) {
        const nombre = partes[0].trim();
        if (!nombre) {
          erroresIcu.push('Placeholder "{}" vacío.');
        } else {
          nombradosEIndexados.push({
            tipo: /^\d+$/.test(nombre) ? 'posicional' : 'llave-simple',
            nombre,
            firma: `{${nombre}}`,
            crudo,
          });
        }
      } else {
        const variable = partes[0].trim();
        const tipoIcu = partes[1].trim().toLowerCase();

        if (!variable) {
          erroresIcu.push('Bloque ICU sin nombre de variable antes de la primera coma.');
        } else if (TIPOS_BLOQUE_ICU_RAMAS.has(tipoIcu)) {
          const cuerpoRamas = partes.slice(2).join(',');
          const { ramas, offset, errores } = parsearRamasIcu(cuerpoRamas, variable, tipoIcu);
          erroresIcu.push(...errores);
          bloquesIcu.push({
            variable,
            tipo: tipoIcu,
            offset,
            ramas,
            crudo,
          });
        } else if (!tipoIcu) {
          erroresIcu.push(`Bloque ICU "${variable}" sin tipo de formato después de la coma.`);
        } else {
          nombradosEIndexados.push({
            tipo: 'icu-formato',
            nombre: variable,
            formato: tipoIcu,
            firma: `{${variable}, ${tipoIcu}}`,
            crudo,
          });
        }
      }

      i = fin + 1;
      inicioPlano = i;
      continue;
    }

    if (texto[i] === '}') {
      if (texto[i + 1] === '}') {
        registrarTextoPlano(texto.slice(inicioPlano, i));
        erroresIcu.push('Cierre Mustache "}}" inesperado sin apertura.');
        i += 2;
        inicioPlano = i;
        continue;
      }
      registrarTextoPlano(texto.slice(inicioPlano, i));
      erroresIcu.push('Llave de cierre "}" inesperada sin apertura.');
      i += 1;
      inicioPlano = i;
      continue;
    }

    i += 1;
  }

  registrarTextoPlano(texto.slice(inicioPlano));

  const firmasUnicas = new Set(nombradosEIndexados.map((p) => p.firma));
  const firmasBranches = new Set();
  for (const bloque of bloquesIcu) {
    for (const rama of bloque.ramas.values()) {
      for (const firma of rama.analisis.firmasNombradas) {
        firmasBranches.add(firma);
      }
      for (const seq of rama.analisis.secuencialesPrintf) {
        secuencialesPrintf.push(seq);
      }
    }
  }

  const todasFirmasNombradas = new Set([...firmasUnicas, ...firmasBranches]);

  return {
    nombradosEIndexados,
    firmasNombradas: [...todasFirmasNombradas].sort(),
    secuencialesPrintf,
    bloquesIcu,
    erroresIcu,
    todos: [...todasFirmasNombradas, ...secuencialesPrintf.map((p) => p.firma)],
  };
}

/**
 * Extrae etiquetas HTML/XML/componentes (`<strong>`, `<br/>`, `<1>`) y tokens
 * Markdown (`[enlace](url)`, `` `código` ``, `**negrita**`) verificando balance.
 *
 * @param {string} texto
 */
export function extraerEtiquetasFormatoI18n(texto) {
  if (typeof texto !== 'string') {
    throw new TypeError('Se esperaba una cadena de texto para extraer etiquetas de formato.');
  }

  const etiquetasHtml = [];
  const conteoHtml = new Map();
  const pilaHtml = [];
  const erroresSintaxis = [];

  REGEX_TAG_HTML.lastIndex = 0;
  let match;
  while ((match = REGEX_TAG_HTML.exec(texto)) !== null) {
    const crudo = match[0];
    const nombre = match[1].toLowerCase();
    const esCierre = crudo.startsWith('</');
    const esAutoCierre = /\/>$/.test(crudo) || (!esCierre && ETIQUETAS_VOID_HTML.has(nombre));

    let clase = 'open';
    if (esAutoCierre) {
      clase = 'self';
    } else if (esCierre) {
      clase = 'close';
      const ultimo = pilaHtml.pop();
      if (!ultimo) {
        erroresSintaxis.push(`Etiqueta de cierre "${crudo}" sin etiqueta de apertura previa.`);
      } else if (ultimo !== nombre) {
        erroresSintaxis.push(`Etiqueta de cierre "${crudo}" no coincide con apertura "<${ultimo}>".`);
      }
    } else {
      pilaHtml.push(nombre);
    }

    const firma = `${clase}:${nombre}`;
    etiquetasHtml.push({ clase, nombre, firma, crudo });
    conteoHtml.set(firma, (conteoHtml.get(firma) ?? 0) + 1);
  }

  for (const pendiente of pilaHtml) {
    erroresSintaxis.push(`Etiqueta "<${pendiente}>" sin etiqueta de cierre "</${pendiente}>".`);
  }

  const enlacesMarkdown = [];
  REGEX_LINK_MD.lastIndex = 0;
  while ((match = REGEX_LINK_MD.exec(texto)) !== null) {
    enlacesMarkdown.push({
      texto: match[1],
      url: match[2],
    });
  }

  const codigoInline = [];
  REGEX_CODIGO_MD.lastIndex = 0;
  while ((match = REGEX_CODIGO_MD.exec(texto)) !== null) {
    codigoInline.push(match[1]);
  }
  const backticksSinEscape = texto.replace(/\\`/g, '').match(/`/g) ?? [];
  if (backticksSinEscape.length % 2 !== 0) {
    erroresSintaxis.push('Marcador Markdown de código "`" sin cierre.');
  }

  const negritasMarkdown = [];
  REGEX_NEGRITA_MD.lastIndex = 0;
  while ((match = REGEX_NEGRITA_MD.exec(texto)) !== null) {
    negritasMarkdown.push(match[1]);
  }
  const doblesAsteriscos = texto.replace(/\\\*/g, '').match(/\*\*/g) ?? [];
  if (doblesAsteriscos.length % 2 !== 0) {
    erroresSintaxis.push('Marcador Markdown de negrita "**" sin cierre.');
  }

  return {
    etiquetasHtml,
    conteoHtml: Object.fromEntries([...conteoHtml.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    enlacesMarkdown,
    codigoInline,
    negritasMarkdown,
    erroresSintaxis,
  };
}

function limpiarTextoParaLongitudVisible(texto, analisisPlaceholders) {
  let resultado = texto;
  if (analisisPlaceholders.bloquesIcu.length > 0) {
    for (const bloque of analisisPlaceholders.bloquesIcu) {
      let maxRama = '';
      let maxLen = -1;
      for (const rama of bloque.ramas.values()) {
        const lenRama = limpiarTextoParaLongitudVisible(rama.texto, rama.analisis);
        if (lenRama > maxLen) {
          maxLen = lenRama;
          maxRama = rama.texto;
        }
      }
      resultado = resultado.replace(bloque.crudo, maxRama);
    }
  }

  return resultado
    .replace(REGEX_TAG_HTML, '')
    .replace(/\{\{[^}]+\}\}/g, '')
    .replace(/%\{[^}]+\}/g, '')
    .replace(/\$\{[^}]+\}/g, '')
    .replace(/\{[^}]+\}/g, '')
    .replace(REGEX_PRINTF, '')
    .replace(/\[([^\]\r\n]*)\]\([^)]+\)/g, '$1')
    .replace(/`([^`\r\n]+)`/g, '$1')
    .replace(/\*\*([^*\r\n]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim().length;
}

function esValorVacio(valor) {
  return valor === null || valor === undefined || (typeof valor === 'string' && valor.trim() === '');
}

function esTextoInvarianteParaTraduccion(texto) {
  const limpio = texto.trim();
  if (!limpio) return true;
  if (/^https?:\/\/\S+$/i.test(limpio) || /^mailto:\S+$/i.test(limpio)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(limpio)) return true;

  // Quitar placeholders y etiquetas antes de evaluar si queda texto traducible real
  const sinTokens = limpio
    .replace(REGEX_TAG_HTML, ' ')
    .replace(/\{\{[^}]+\}\}/g, ' ')
    .replace(/[%{][$]?\{[^}]+\}/g, ' ')
    .replace(/\$\{[^}]+\}/g, ' ')
    .replace(/\{[^}]+\}/g, ' ')
    .replace(REGEX_PRINTF, ' ')
    .trim();

  if (sinTokens.length <= 2) return true;
  // Si no contiene letras Unicode (solo números, símbolos, emojis o puntuación), es invariante
  if (!/\p{L}/u.test(sinTokens)) return true;
  return false;
}

function coincideListaPatrones(valor, patrones) {
  if (!Array.isArray(patrones) || patrones.length === 0) return false;
  for (const patron of patrones) {
    if (typeof patron === 'string' && patron === valor) return true;
    if (patron instanceof RegExp) {
      patron.lastIndex = 0;
      if (patron.test(valor)) return true;
    }
  }
  return false;
}

function compararPlaceholders(clave, basePh, destPh) {
  const diferencias = [];

  const setBase = new Set(basePh.firmasNombradas);
  const setDest = new Set(destPh.firmasNombradas);
  const faltantes = [...setBase].filter((f) => !setDest.has(f));
  const sobrantes = [...setDest].filter((f) => !setBase.has(f));

  if (faltantes.length > 0 || sobrantes.length > 0) {
    const partes = [];
    if (faltantes.length > 0) partes.push(`faltantes: ${faltantes.join(', ')}`);
    if (sobrantes.length > 0) partes.push(`no esperados: ${sobrantes.join(', ')}`);
    diferencias.push(
      `Placeholders incompatibles en "${clave}" (${partes.join('; ')}).`
    );
  }

  const seqBase = basePh.secuencialesPrintf.map((p) => p.firma);
  const seqDest = destPh.secuencialesPrintf.map((p) => p.firma);
  if (
    seqBase.length !== seqDest.length ||
    seqBase.some((firma, idx) => firma !== seqDest[idx])
  ) {
    diferencias.push(
      `Secuencia printf incompatible en "${clave}" (base: [${seqBase.join(', ')}], destino: [${seqDest.join(', ')}]).`
    );
  }

  // Verificar paridad de placeholders por cada rama ICU compartida (e.g. "one" vs "one", "other" vs "other")
  for (const bloqueBase of basePh.bloquesIcu) {
    const bloqueDest = destPh.bloquesIcu.find(
      (b) => b.variable === bloqueBase.variable && b.tipo === bloqueBase.tipo
    );
    if (!bloqueDest) continue;
    for (const [selector, ramaBase] of bloqueBase.ramas.entries()) {
      const ramaDest = bloqueDest.ramas.get(selector);
      if (!ramaDest) continue;
      const baseRamaSet = new Set(ramaBase.analisis.firmasNombradas);
      const destRamaSet = new Set(ramaDest.analisis.firmasNombradas);
      const faltRama = [...baseRamaSet].filter((f) => !destRamaSet.has(f));
      const sobRama = [...destRamaSet].filter((f) => !baseRamaSet.has(f));
      if (faltRama.length > 0 || sobRama.length > 0) {
        diferencias.push(
          `Placeholders incompatibles en rama ICU "${selector}" de "${clave}" (esperados: [${[...baseRamaSet].join(', ')}], encontrados: [${[...destRamaSet].join(', ')}]).`
        );
      }
    }
  }

  return diferencias;
}

function compararBloquesIcu(clave, basePh, destPh, localeDestino) {
  const errores = [];

  for (const err of destPh.erroresIcu) {
    errores.push(`Error de sintaxis ICU en "${clave}": ${err}`);
  }

  for (const bloqueBase of basePh.bloquesIcu) {
    const bloqueDest = destPh.bloquesIcu.find(
      (b) => b.variable === bloqueBase.variable && b.tipo === bloqueBase.tipo
    );
    if (!bloqueDest) {
      errores.push(
        `Falta bloque ICU "${bloqueBase.tipo}" para variable "${bloqueBase.variable}" en "${clave}".`
      );
      continue;
    }

    if (bloqueBase.tipo === 'select') {
      for (const selector of bloqueBase.ramas.keys()) {
        if (!bloqueDest.ramas.has(selector)) {
          errores.push(
            `Rama select ICU "${selector}" faltante en "${clave}" para variable "${bloqueBase.variable}".`
          );
        }
      }
    } else if (bloqueDest.ramas.size > 0) {
      const infoLocale = obtenerCategoriasRequeridasLocale(localeDestino, bloqueDest.tipo);
      if (infoLocale) {
        const faltantesCat = new Set();
        if (!bloqueDest.ramas.has('other')) {
          faltantesCat.add('other');
        }
        for (let n = 0; n <= 105; n += 1) {
          if (bloqueDest.ramas.has(`=${n}`)) continue;
          const cat = infoLocale.pr.select(n);
          if (!bloqueDest.ramas.has(cat)) {
            faltantesCat.add(cat);
          }
        }
        if (faltantesCat.size > 0) {
          errores.push(
            `Ramas plurales ICU requeridas para locale "${localeDestino}" faltantes en "${clave}": [${[...faltantesCat].sort().join(', ')}].`
          );
        }
      }
    }
  }

  // Detectar bloques ICU inesperados que no existen en el texto base
  for (const bloqueDest of destPh.bloquesIcu) {
    const existeEnBase = basePh.bloquesIcu.some(
      (b) => b.variable === bloqueDest.variable && b.tipo === bloqueDest.tipo
    );
    if (!existeEnBase) {
      errores.push(
        `Bloque ICU inesperado "${bloqueDest.tipo}" para variable "${bloqueDest.variable}" en "${clave}".`
      );
    }
  }

  return errores;
}

function compararEtiquetasFormato(clave, baseFmt, destFmt) {
  const errores = [];
  for (const err of destFmt.erroresSintaxis) {
    errores.push(`Sintaxis de formato inválida en "${clave}": ${err}`);
  }

  const todasFirmasHtml = new Set([
    ...Object.keys(baseFmt.conteoHtml),
    ...Object.keys(destFmt.conteoHtml),
  ]);
  for (const firma of todasFirmasHtml) {
    const cBase = baseFmt.conteoHtml[firma] ?? 0;
    const cDest = destFmt.conteoHtml[firma] ?? 0;
    if (cBase !== cDest) {
      errores.push(
        `Paridad HTML incompatible en "${clave}" para "${firma}" (base: ${cBase}, destino: ${cDest}).`
      );
      break;
    }
  }

  if (baseFmt.enlacesMarkdown.length !== destFmt.enlacesMarkdown.length) {
    errores.push(
      `Cantidad de enlaces Markdown incompatible en "${clave}" (base: ${baseFmt.enlacesMarkdown.length}, destino: ${destFmt.enlacesMarkdown.length}).`
    );
  } else if (baseFmt.enlacesMarkdown.length > 0) {
    const urlsBase = baseFmt.enlacesMarkdown.map((l) => l.url).sort();
    const urlsDest = destFmt.enlacesMarkdown.map((l) => l.url).sort();
    if (urlsBase.some((u, idx) => u !== urlsDest[idx])) {
      errores.push(
        `Destinos URL de enlaces Markdown alterados en "${clave}" (base: [${urlsBase.join(', ')}], destino: [${urlsDest.join(', ')}]).`
      );
    }
  }

  if (baseFmt.codigoInline.length !== destFmt.codigoInline.length) {
    errores.push(
      `Fragmentos de código Markdown (\`...\`) incompatibles en "${clave}" (base: ${baseFmt.codigoInline.length}, destino: ${destFmt.codigoInline.length}).`
    );
  }

  if (baseFmt.negritasMarkdown.length !== destFmt.negritasMarkdown.length) {
    errores.push(
      `Marcadores Markdown de negrita (**...**) incompatibles en "${clave}" (base: ${baseFmt.negritasMarkdown.length}, destino: ${destFmt.negritasMarkdown.length}).`
    );
  }

  // Detectar bloques ICU inesperados que no existen en el texto base
  for (const bloqueDest of destPh.bloquesIcu) {
    const existeEnBase = basePh.bloquesIcu.some(
      (b) => b.variable === bloqueDest.variable && b.tipo === bloqueDest.tipo
    );
    if (!existeEnBase) {
      errores.push(
        `Bloque ICU inesperado "${bloqueDest.tipo}" para variable "${bloqueDest.variable}" en "${clave}".`
      );
    }
  }

  return errores;
}

/**
 * Audita un catálogo de traducción contra el catálogo base de referencia.
 *
 * @param {string | Record<string, any>} catalogoBase
 * @param {string | Record<string, any>} catalogoDestino
 * @param {object} [opciones]
 * @param {string} [opciones.localeBase='base']
 * @param {string} [opciones.localeDestino='destino']
 * @param {number} [opciones.maxRatioExpansion=1.6]
 * @param {number} [opciones.minLongitudExpansion=8]
 * @param {Array<string | RegExp>} [opciones.ignorarClaves=[]]
 * @param {Array<string | RegExp>} [opciones.ignorarSinCambios=[]]
 * @param {boolean} [opciones.detectarSinCambios=true]
 * @param {boolean} [opciones.verificarExpansion=true]
 * @param {boolean} [opciones.verificarPluralesIcu=true]
 * @param {boolean} [opciones.verificarEtiquetas=true]
 */
export function auditarCatalogoI18n(catalogoBase, catalogoDestino, opciones = {}) {
  const {
    localeBase = 'base',
    localeDestino = 'destino',
    maxRatioExpansion = 1.6,
    minLongitudExpansion = 8,
    ignorarClaves = [],
    ignorarSinCambios = [],
    detectarSinCambios = true,
    verificarExpansion = true,
    verificarPluralesIcu = true,
    verificarEtiquetas = true,
  } = opciones;

  if (typeof maxRatioExpansion !== 'number' || !Number.isFinite(maxRatioExpansion) || maxRatioExpansion <= 0) {
    throw new RangeError(`maxRatioExpansion debe ser un número finito > 0 (recibido: ${maxRatioExpansion}).`);
  }
  if (typeof minLongitudExpansion !== 'number' || !Number.isFinite(minLongitudExpansion) || minLongitudExpansion < 0) {
    throw new RangeError(`minLongitudExpansion debe ser un número finito >= 0 (recibido: ${minLongitudExpansion}).`);
  }

  const planoBase = aplanarCatalogoI18n(catalogoBase);
  const planoDestino = aplanarCatalogoI18n(catalogoDestino);

  const clavesBase = Object.keys(planoBase).filter((c) => !coincideListaPatrones(c, ignorarClaves));
  const clavesDestino = Object.keys(planoDestino).filter((c) => !coincideListaPatrones(c, ignorarClaves));
  const setClavesBase = new Set(clavesBase);

  const hallazgos = [];
  const clavesFaltantes = [];
  const clavesHuerfanas = [];
  const expansiones = [];

  let vacias = 0;
  let sinCambios = 0;
  let placeholdersIncompatibles = 0;
  let pluralesIcuInvalidos = 0;
  let etiquetasIncompatibles = 0;
  let expansionesExcesivas = 0;
  let clavesTraducidasValidas = 0;

  const idiomaBase = extraerIdiomaPrimario(localeBase);
  const idiomaDest = extraerIdiomaPrimario(localeDestino);
  const localesDistintos = !idiomaBase || !idiomaDest || idiomaBase !== idiomaDest;

  const agregarHallazgo = (reglaId, clave, detalle, extra = {}) => {
    const regla = REGLAS_I18N[reglaId];
    hallazgos.push({
      regla: reglaId,
      severidad: regla.severidad,
      locale: localeDestino,
      clave,
      detalle,
      ...extra,
    });
  };

  for (const clave of clavesBase) {
    const valorBase = planoBase[clave];
    const tieneClave = Object.hasOwn(planoDestino, clave);

    if (!tieneClave) {
      clavesFaltantes.push(clave);
      agregarHallazgo('clave-faltante', clave, `Clave "${clave}" faltante en locale "${localeDestino}".`);
      continue;
    }

    const valorDestino = planoDestino[clave];
    if (esValorVacio(valorDestino)) {
      vacias += 1;
      agregarHallazgo('valor-vacio', clave, `Valor vacío o nulo en "${clave}" para locale "${localeDestino}".`);
      continue;
    }

    clavesTraducidasValidas += 1;

    if (esValorVacio(valorBase)) {
      continue;
    }

    const textoBase = String(valorBase);
    const textoDestino = String(valorDestino);

    const phBase = extraerPlaceholdersI18n(textoBase);
    const phDest = extraerPlaceholdersI18n(textoDestino);

    const erroresPh = compararPlaceholders(clave, phBase, phDest);
    if (erroresPh.length > 0) {
      placeholdersIncompatibles += 1;
      agregarHallazgo('placeholder-incompatible', clave, erroresPh.join(' '));
    }

    if (verificarPluralesIcu) {
      const erroresIcu = compararBloquesIcu(clave, phBase, phDest, localeDestino);
      if (erroresIcu.length > 0) {
        pluralesIcuInvalidos += 1;
        agregarHallazgo('plural-icu-invalido', clave, erroresIcu.join(' '));
      }
    }

    if (verificarEtiquetas) {
      const fmtBase = extraerEtiquetasFormatoI18n(textoBase);
      const fmtDest = extraerEtiquetasFormatoI18n(textoDestino);
      const erroresFmt = compararEtiquetasFormato(clave, fmtBase, fmtDest);
      if (erroresFmt.length > 0) {
        etiquetasIncompatibles += 1;
        agregarHallazgo('etiqueta-formato-incompatible', clave, erroresFmt.join(' '));
      }
    }

    if (
      detectarSinCambios &&
      localesDistintos &&
      textoBase.trim() === textoDestino.trim() &&
      !esTextoInvarianteParaTraduccion(textoBase) &&
      !coincideListaPatrones(textoBase, ignorarSinCambios)
    ) {
      sinCambios += 1;
      agregarHallazgo(
        'traduccion-sin-cambios',
        clave,
        `Texto idéntico al idioma base ("${localeBase}") en "${clave}": "${textoDestino}".`
      );
    }

    if (verificarExpansion) {
      const lenBase = limpiarTextoParaLongitudVisible(textoBase, phBase);
      const lenDest = limpiarTextoParaLongitudVisible(textoDestino, phDest);
      if (lenBase > 0) {
        const ratio = redondear2(lenDest / lenBase);
        const entradaExp = {
          locale: localeDestino,
          clave,
          longitudBase: lenBase,
          longitudDestino: lenDest,
          ratio,
        };
        expansiones.push(entradaExp);

        const superaUmbralNormal = lenBase >= minLongitudExpansion && ratio > maxRatioExpansion;
        const superaUmbralCorto =
          lenBase < minLongitudExpansion &&
          lenDest > Math.max(minLongitudExpansion * maxRatioExpansion, lenBase * 2.5);

        if (superaUmbralNormal || superaUmbralCorto) {
          expansionesExcesivas += 1;
          agregarHallazgo(
            'expansion-visual-excesiva',
            clave,
            `Expansión visual de ${ratio}x (${lenBase} -> ${lenDest} chars) en "${clave}" supera límite (${maxRatioExpansion}x).`,
            { ratioExpansion: ratio, longitudBase: lenBase, longitudDestino: lenDest }
          );
        }
      }
    }
  }

  for (const clave of clavesDestino) {
    if (!setClavesBase.has(clave)) {
      clavesHuerfanas.push(clave);
      agregarHallazgo('clave-huerfana', clave, `Clave huérfana "${clave}" en locale "${localeDestino}" no existe en base.`);
    }
  }

  let criticas = 0;
  let altas = 0;
  let medias = 0;
  let bajas = 0;
  let penalizacionTotal = 0;
  const conteoPorRegla = {};

  for (const h of hallazgos) {
    if (h.severidad === 'critica') criticas += 1;
    else if (h.severidad === 'alta') altas += 1;
    else if (h.severidad === 'media') medias += 1;
    else bajas += 1;

    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
    penalizacionTotal += REGLAS_I18N[h.regla]?.penalizacion ?? 5;
  }

  const puntajeI18n = Math.max(0, Math.min(100, 100 - penalizacionTotal));
  const coberturaTraduccionPorc =
    clavesBase.length > 0 ? redondear2((clavesTraducidasValidas / clavesBase.length) * 100) : 100;

  const ratioExpansionPromedio =
    expansiones.length > 0
      ? redondear2(expansiones.reduce((acc, e) => acc + e.ratio, 0) / expansiones.length)
      : 1;
  const ratioExpansionMaximo =
    expansiones.length > 0 ? Math.max(...expansiones.map((e) => e.ratio)) : 1;

  const expansionesCriticas = [...expansiones]
    .filter((e) => e.ratio > maxRatioExpansion || hallazgos.some((h) => h.regla === 'expansion-visual-excesiva' && h.clave === e.clave))
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 10);

  return {
    localeBase,
    localeDestino,
    totalClavesBase: clavesBase.length,
    totalClavesDestino: clavesDestino.length,
    clavesTraducidasValidas,
    coberturaTraduccionPorc,
    metricas: {
      faltantes: clavesFaltantes.length,
      huerfanas: clavesHuerfanas.length,
      vacias,
      sinCambios,
      placeholdersIncompatibles,
      pluralesIcuInvalidos,
      etiquetasIncompatibles,
      expansionesExcesivas,
      ratioExpansionPromedio,
      ratioExpansionMaximo,
    },
    resumenHallazgos: {
      total: hallazgos.length,
      criticas,
      altas,
      medias,
      bajas,
    },
    conteoPorRegla,
    puntajeI18n,
    clasificacion: clasificarPuntajeI18n(puntajeI18n),
    hallazgos,
    clavesFaltantes,
    clavesHuerfanas,
    expansionesCriticas,
  };
}

/**
 * Audita múltiples locales destino contra un único catálogo base consolidando
 * métricas globales, cobertura mínima y hallazgos por idioma.
 *
 * @param {string | Record<string, any>} catalogoBase
 * @param {Record<string, string | Record<string, any>> | Array<{ locale: string, catalogo: string | Record<string, any> }>} localesDestino
 * @param {object} [opciones]
 */
export function auditarMultiplesLocalesI18n(catalogoBase, localesDestino, opciones = {}) {
  const entradas = [];
  if (Array.isArray(localesDestino)) {
    for (const item of localesDestino) {
      if (!esObjetoPlano(item) || typeof item.locale !== 'string' || !item.locale.trim()) {
        throw new TypeError('Cada elemento de localesDestino debe incluir { locale, catalogo }.');
      }
      entradas.push([item.locale.trim(), item.catalogo]);
    }
  } else if (esObjetoPlano(localesDestino)) {
    for (const [locale, catalogo] of Object.entries(localesDestino)) {
      entradas.push([locale, catalogo]);
    }
  } else {
    throw new TypeError('localesDestino debe ser un mapa { locale: catalogo } o un arreglo [{ locale, catalogo }].');
  }

  if (entradas.length === 0) {
    throw new RangeError('Se requiere al menos un locale destino para auditar.');
  }

  entradas.sort((a, b) => a[0].localeCompare(b[0]));

  const reportes = entradas.map(([locale, catalogo]) =>
    auditarCatalogoI18n(catalogoBase, catalogo, {
      ...opciones,
      localeDestino: locale,
    })
  );

  const localeBase = reportes[0].localeBase;
  const totalClavesBase = reportes[0].totalClavesBase;
  const totalEsperadas = reportes.reduce((acc, r) => acc + r.totalClavesBase, 0);
  const totalTraducidas = reportes.reduce((acc, r) => acc + r.clavesTraducidasValidas, 0);
  const coberturaTraduccionPorc =
    totalEsperadas > 0 ? redondear2((totalTraducidas / totalEsperadas) * 100) : 100;

  const hallazgos = reportes.flatMap((r) => r.hallazgos);
  const conteoPorRegla = {};
  for (const h of hallazgos) {
    conteoPorRegla[h.regla] = (conteoPorRegla[h.regla] ?? 0) + 1;
  }

  const metricas = {
    faltantes: reportes.reduce((acc, r) => acc + r.metricas.faltantes, 0),
    huerfanas: reportes.reduce((acc, r) => acc + r.metricas.huerfanas, 0),
    vacias: reportes.reduce((acc, r) => acc + r.metricas.vacias, 0),
    sinCambios: reportes.reduce((acc, r) => acc + r.metricas.sinCambios, 0),
    placeholdersIncompatibles: reportes.reduce((acc, r) => acc + r.metricas.placeholdersIncompatibles, 0),
    pluralesIcuInvalidos: reportes.reduce((acc, r) => acc + r.metricas.pluralesIcuInvalidos, 0),
    etiquetasIncompatibles: reportes.reduce((acc, r) => acc + r.metricas.etiquetasIncompatibles, 0),
    expansionesExcesivas: reportes.reduce((acc, r) => acc + r.metricas.expansionesExcesivas, 0),
    ratioExpansionPromedio: redondear2(
      reportes.reduce((acc, r) => acc + r.metricas.ratioExpansionPromedio, 0) / reportes.length
    ),
    ratioExpansionMaximo: Math.max(...reportes.map((r) => r.metricas.ratioExpansionMaximo)),
  };

  const resumenHallazgos = {
    total: hallazgos.length,
    criticas: reportes.reduce((acc, r) => acc + r.resumenHallazgos.criticas, 0),
    altas: reportes.reduce((acc, r) => acc + r.resumenHallazgos.altas, 0),
    medias: reportes.reduce((acc, r) => acc + r.resumenHallazgos.medias, 0),
    bajas: reportes.reduce((acc, r) => acc + r.resumenHallazgos.bajas, 0),
  };

  const puntajeI18n = Math.round(
    reportes.reduce((acc, r) => acc + r.puntajeI18n, 0) / reportes.length
  );

  const expansionesCriticas = reportes
    .flatMap((r) => r.expansionesCriticas)
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 10);

  return {
    localeBase,
    localesDestino: reportes.map((r) => r.localeDestino),
    totalLocales: reportes.length,
    totalClavesBase,
    clavesTraducidasValidas: totalTraducidas,
    coberturaTraduccionPorc,
    metricas,
    resumenHallazgos,
    conteoPorRegla,
    puntajeI18n,
    clasificacion: clasificarPuntajeI18n(puntajeI18n),
    hallazgos,
    expansionesCriticas,
    locales: reportes,
  };
}

/**
 * Evalúa una compuerta bloqueante de CI sobre un reporte de auditoría i18n (de un
 * solo locale o consolidado multi-locale) o sobre `{ base, destino }` / `{ base, locales }`.
 *
 * @param {ReturnType<typeof auditarCatalogoI18n> | ReturnType<typeof auditarMultiplesLocalesI18n> | { base: any, destino?: any, locales?: any }} entradaOReporte
 * @param {object} [opciones]
 * @param {number} [opciones.minCoberturaPorc=100]
 * @param {number} [opciones.minPuntaje=80]
 * @param {number} [opciones.maxCriticas=0]
 * @param {number} [opciones.maxAltas=0]
 * @param {number} [opciones.maxFaltantes=0]
 * @param {number} [opciones.maxHuerfanas=Infinity]
 * @param {number} [opciones.maxVacias=0]
 * @param {number} [opciones.maxPlaceholdersInvalidos=0]
 * @param {number} [opciones.maxPluralesInvalidos=0]
 * @param {number} [opciones.maxEtiquetasInvalidas=0]
 * @param {number} [opciones.maxSinCambios=Infinity]
 * @param {number} [opciones.maxExpansiones=Infinity]
 * @param {number} [opciones.maxRatioExpansionPermitido=Infinity]
 */
export function evaluarCompuertaI18n(entradaOReporte, opciones = {}) {
  const {
    minCoberturaPorc = 100,
    minPuntaje = 80,
    maxCriticas = 0,
    maxAltas = 0,
    maxFaltantes = 0,
    maxHuerfanas = Infinity,
    maxVacias = 0,
    maxPlaceholdersInvalidos = 0,
    maxPluralesInvalidos = 0,
    maxEtiquetasInvalidas = 0,
    maxSinCambios = Infinity,
    maxExpansiones = Infinity,
    maxRatioExpansionPermitido = Infinity,
    ...opcionesAuditoria
  } = opciones;

  if (typeof minCoberturaPorc !== 'number' || !Number.isFinite(minCoberturaPorc) || minCoberturaPorc < 0 || minCoberturaPorc > 100) {
    throw new RangeError(`minCoberturaPorc debe estar entre 0 y 100 (recibido: ${minCoberturaPorc}).`);
  }
  if (typeof minPuntaje !== 'number' || !Number.isFinite(minPuntaje) || minPuntaje < 0 || minPuntaje > 100) {
    throw new RangeError(`minPuntaje debe estar entre 0 y 100 (recibido: ${minPuntaje}).`);
  }

  for (const [nombre, valor] of [
    ['maxCriticas', maxCriticas],
    ['maxAltas', maxAltas],
    ['maxFaltantes', maxFaltantes],
    ['maxHuerfanas', maxHuerfanas],
    ['maxVacias', maxVacias],
    ['maxPlaceholdersInvalidos', maxPlaceholdersInvalidos],
    ['maxPluralesInvalidos', maxPluralesInvalidos],
    ['maxEtiquetasInvalidas', maxEtiquetasInvalidas],
    ['maxSinCambios', maxSinCambios],
    ['maxExpansiones', maxExpansiones],
    ['maxRatioExpansionPermitido', maxRatioExpansionPermitido],
  ]) {
    if (typeof valor !== 'number' || Number.isNaN(valor) || valor < 0) {
      throw new RangeError(`${nombre} debe ser un número >= 0 (recibido: ${valor}).`);
    }
  }

  if (!esObjetoPlano(entradaOReporte)) {
    throw new TypeError('Se requiere un reporte i18n o un objeto { base, destino | locales } para evaluar la compuerta.');
  }

  const esReporteYaAuditado =
    esObjetoPlano(entradaOReporte.metricas) &&
    esObjetoPlano(entradaOReporte.resumenHallazgos) &&
    typeof entradaOReporte.puntajeI18n === 'number';

  let reporte;
  if (esReporteYaAuditado) {
    reporte = entradaOReporte;
  } else if (Object.hasOwn(entradaOReporte, 'base') && Object.hasOwn(entradaOReporte, 'locales')) {
    reporte = auditarMultiplesLocalesI18n(entradaOReporte.base, entradaOReporte.locales, opcionesAuditoria);
  } else if (Object.hasOwn(entradaOReporte, 'base') && Object.hasOwn(entradaOReporte, 'destino')) {
    reporte = auditarCatalogoI18n(entradaOReporte.base, entradaOReporte.destino, opcionesAuditoria);
  } else {
    throw new TypeError('Entrada no reconocida para evaluarCompuertaI18n: se esperaba reporte auditado o { base, destino|locales }.');
  }

  const violaciones = [];

  if (reporte.coberturaTraduccionPorc < minCoberturaPorc) {
    violaciones.push(
      `Cobertura de traducción (${reporte.coberturaTraduccionPorc}%) inferior al mínimo (${minCoberturaPorc}%).`
    );
  }
  if (reporte.puntajeI18n < minPuntaje) {
    violaciones.push(
      `Puntaje i18n (${reporte.puntajeI18n}/100) inferior al mínimo (${minPuntaje}/100).`
    );
  }
  if (reporte.resumenHallazgos.criticas > maxCriticas) {
    violaciones.push(
      `Hallazgos críticos (${reporte.resumenHallazgos.criticas}) superan máximo permitido (${maxCriticas}).`
    );
  }
  if (reporte.resumenHallazgos.altas > maxAltas) {
    violaciones.push(
      `Hallazgos altos (${reporte.resumenHallazgos.altas}) superan máximo permitido (${maxAltas}).`
    );
  }
  if (reporte.metricas.faltantes > maxFaltantes) {
    violaciones.push(
      `Claves faltantes (${reporte.metricas.faltantes}) superan máximo permitido (${maxFaltantes}).`
    );
  }
  if (reporte.metricas.huerfanas > maxHuerfanas) {
    violaciones.push(
      `Claves huérfanas (${reporte.metricas.huerfanas}) superan máximo permitido (${maxHuerfanas}).`
    );
  }
  if (reporte.metricas.vacias > maxVacias) {
    violaciones.push(
      `Claves vacías (${reporte.metricas.vacias}) superan máximo permitido (${maxVacias}).`
    );
  }
  if (reporte.metricas.placeholdersIncompatibles > maxPlaceholdersInvalidos) {
    violaciones.push(
      `Placeholders incompatibles (${reporte.metricas.placeholdersIncompatibles}) superan máximo permitido (${maxPlaceholdersInvalidos}).`
    );
  }
  if (reporte.metricas.pluralesIcuInvalidos > maxPluralesInvalidos) {
    violaciones.push(
      `Plurales ICU inválidos (${reporte.metricas.pluralesIcuInvalidos}) superan máximo permitido (${maxPluralesInvalidos}).`
    );
  }
  if (reporte.metricas.etiquetasIncompatibles > maxEtiquetasInvalidas) {
    violaciones.push(
      `Etiquetas de formato incompatibles (${reporte.metricas.etiquetasIncompatibles}) superan máximo permitido (${maxEtiquetasInvalidas}).`
    );
  }
  if (reporte.metricas.sinCambios > maxSinCambios) {
    violaciones.push(
      `Claves sin traducir (${reporte.metricas.sinCambios}) superan máximo permitido (${maxSinCambios}).`
    );
  }
  if (reporte.metricas.expansionesExcesivas > maxExpansiones) {
    violaciones.push(
      `Expansiones visuales excesivas (${reporte.metricas.expansionesExcesivas}) superan máximo permitido (${maxExpansiones}).`
    );
  }
  if (reporte.metricas.ratioExpansionMaximo > maxRatioExpansionPermitido) {
    violaciones.push(
      `Ratio máximo de expansión visual (${reporte.metricas.ratioExpansionMaximo}x) supera límite (${maxRatioExpansionPermitido}x).`
    );
  }

  return {
    aprobada: violaciones.length === 0,
    violaciones,
    umbrales: {
      minCoberturaPorc,
      minPuntaje,
      maxCriticas,
      maxAltas,
      maxFaltantes,
      maxHuerfanas,
      maxVacias,
      maxPlaceholdersInvalidos,
      maxPluralesInvalidos,
      maxEtiquetasInvalidas,
      maxSinCambios,
      maxExpansiones,
      maxRatioExpansionPermitido,
    },
    reporte,
  };
}

/**
 * Formatea un reporte o evaluación de compuerta i18n en Markdown legible para PRs.
 *
 * @param {ReturnType<typeof evaluarCompuertaI18n> | ReturnType<typeof auditarCatalogoI18n> | ReturnType<typeof auditarMultiplesLocalesI18n>} entrada
 * @returns {string}
 */
export function formatearReporteI18nMarkdown(entrada) {
  if (!esObjetoPlano(entrada)) {
    throw new TypeError('Se requiere un reporte o evaluación i18n válida para formatear Markdown.');
  }

  const esEvaluacion = Object.hasOwn(entrada, 'aprobada') && esObjetoPlano(entrada.reporte);
  const reporte = esEvaluacion ? entrada.reporte : entrada;
  const estado = esEvaluacion
    ? entrada.aprobada
      ? 'APROBADA'
      : 'RECHAZADA'
    : reporte.resumenHallazgos.criticas === 0 && reporte.resumenHallazgos.altas === 0
      ? 'SALUDABLE'
      : 'CON HALLAZGOS';

  const destinoDesc = Array.isArray(reporte.localesDestino)
    ? reporte.localesDestino.join(', ')
    : reporte.localeDestino;

  const lineas = [
    `## Auditoría i18n (Catálogos, Placeholders e ICU) — **${estado}**`,
    '',
    `- **Locales:** \`${reporte.localeBase}\` -> \`${destinoDesc}\``,
    `- **Puntaje i18n:** ${reporte.puntajeI18n}/100 (${reporte.clasificacion})`,
    `- **Cobertura de Traducción:** ${reporte.coberturaTraduccionPorc}% (${reporte.clavesTraducidasValidas}/${Array.isArray(reporte.locales) ? reporte.totalClavesBase * reporte.locales.length : reporte.totalClavesBase} claves válidas)`,
    `- **Paridad Técnica:** ${reporte.metricas.placeholdersIncompatibles} placeholders incompatibles · ${reporte.metricas.pluralesIcuInvalidos} plurales ICU inválidos · ${reporte.metricas.etiquetasIncompatibles} etiquetas incompatibles`,
    `- **Integridad de Catálogo:** ${reporte.metricas.faltantes} faltantes · ${reporte.metricas.huerfanas} huérfanas · ${reporte.metricas.vacias} vacías · ${reporte.metricas.sinCambios} sin traducir`,
    `- **Expansión Visual UI:** promedio \`${reporte.metricas.ratioExpansionPromedio}x\` · máx \`${reporte.metricas.ratioExpansionMaximo}x\` (${reporte.metricas.expansionesExcesivas} excesivas)`,
  ];

  if (esEvaluacion && entrada.violaciones.length > 0) {
    lineas.push('', '### Violaciones de Compuerta', '');
    for (const v of entrada.violaciones) {
      lineas.push(`- ${v}`);
    }
  }

  if (Array.isArray(reporte.locales) && reporte.locales.length > 1) {
    lineas.push(
      '',
      '### Resumen por Locale',
      '',
      '| Locale | Cobertura | Puntaje | Faltantes | Huérfanas | Placeholders | ICU | Etiquetas |',
      '|---|---:|---:|---:|---:|---:|---:|---:|'
    );
    for (const loc of reporte.locales) {
      lineas.push(
        `| \`${loc.localeDestino}\` | ${loc.coberturaTraduccionPorc}% | ${loc.puntajeI18n}/100 | ${loc.metricas.faltantes} | ${loc.metricas.huerfanas} | ${loc.metricas.placeholdersIncompatibles} | ${loc.metricas.pluralesIcuInvalidos} | ${loc.metricas.etiquetasIncompatibles} |`
      );
    }
  }

  if (reporte.expansionesCriticas.length > 0) {
    lineas.push(
      '',
      '### Expansiones Visuales Destacadas',
      '',
      '| Locale | Clave | Base | Destino | Ratio |',
      '|---|---|---:|---:|---:|'
    );
    for (const e of reporte.expansionesCriticas) {
      lineas.push(
        `| \`${e.locale}\` | \`${e.clave.replaceAll('|', '\\|')}\` | ${e.longitudBase} | ${e.longitudDestino} | ${e.ratio}x |`
      );
    }
  }

  if (reporte.hallazgos.length > 0) {
    lineas.push('', '### Hallazgos Detectados', '');
    for (const h of reporte.hallazgos.slice(0, 30)) {
      lineas.push(
        `- **[${h.severidad.toUpperCase()}]** \`${h.regla}\` (\`${h.locale}\` · \`${h.clave}\`): ${h.detalle}`
      );
    }
    if (reporte.hallazgos.length > 30) {
      lineas.push('', `_Se muestran los primeros 30 de ${reporte.hallazgos.length} hallazgos totales._`);
    }
  }

  return lineas.join('\n');
}

/**
 * Auditor de Accesibilidad Web Semántica y Contraste WCAG 2.1 AA
 *
 * Módulo puro sin dependencias externas para inspeccionar fragmentos HTML,
 * componentes web y combinaciones de color conforme a los criterios de éxito WCAG 2.1 AA.
 */

/**
 * Normaliza un código hexadecimal de 3 o 6 dígitos a valores RGB [0, 255].
 * @param {string} hex
 * @returns {[number, number, number]}
 */
export function hexARgb(hex) {
  let limpio = hex.replace(/^#/, '').trim();
  if (limpio.length === 3) {
    limpio = limpio
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (limpio.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(limpio)) {
    throw new Error(`Color hexadecimal inválido: "${hex}". Se espera formato #RGB o #RRGGBB.`);
  }
  const num = Number.parseInt(limpio, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

/**
 * Calcula la luminancia relativa conforme a WCAG 2.1.
 * @param {string} hexColor
 * @returns {number}
 */
export function calcularLuminanciaRelativa(hexColor) {
  const [r, g, b] = hexARgb(hexColor);
  const srgb = [r / 255, g / 255, b / 255].map((val) => {
    return val <= 0.04045 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4);
  });

  const [rLin, gLin, bLin] = srgb;
  return Number((0.2126 * (rLin ?? 0) + 0.7152 * (gLin ?? 0) + 0.0722 * (bLin ?? 0)).toFixed(5));
}

/**
 * Calcula el ratio de contraste entre dos colores (ej. '#FFFFFF' y '#000000').
 * @param {string} hexFg Color de primer plano / texto
 * @param {string} hexBg Color de fondo
 * @returns {number} Ratio entre 1 y 21
 */
export function calcularRatioContraste(hexFg, hexBg) {
  const l1 = calcularLuminanciaRelativa(hexFg);
  const l2 = calcularLuminanciaRelativa(hexBg);

  const masClaro = Math.max(l1, l2);
  const masOscuro = Math.min(l1, l2);

  return Number(((masClaro + 0.05) / (masOscuro + 0.05)).toFixed(2));
}

/**
 * Evalúa el cumplimiento WCAG 2.1 AA y AAA para texto normal y grande.
 * @param {string} hexFg
 * @param {string} hexBg
 * @param {boolean} [esTextoGrande=false]
 */
export function evaluarContrasteWcag(hexFg, hexBg, esTextoGrande = false) {
  const ratio = calcularRatioContraste(hexFg, hexBg);
  const umbralAa = esTextoGrande ? 3.0 : 4.5;
  const umbralAaa = esTextoGrande ? 4.5 : 7.0;

  return {
    ratio,
    esTextoGrande,
    pasaAa: ratio >= umbralAa,
    pasaAaa: ratio >= umbralAaa,
    umbralRequeridoAa: umbralAa,
    umbralRequeridoAaa: umbralAaa,
  };
}

/**
 * Audita fragmentos HTML detectando infracciones de accesibilidad semántica.
 * @param {string} html
 */
export function auditarAccesibilidadHtml(html) {
  const infracciones = [];

  if (typeof html !== 'string' || html.trim().length === 0) {
    return {
      totalInfracciones: 0,
      infracciones: [],
      pasaCompuertaA11y: true,
    };
  }

  // 1. WCAG 1.1.1: Imágenes sin atributo alt o con texto vacío / redundante
  const imgRegex = /<img\b([^>]*)>/gi;
  let match;
  while ((match = imgRegex.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const tagCompleto = match[0];
    if (!/\balt\s*=/i.test(attrs)) {
      infracciones.push({
        criterio: 'WCAG 1.1.1 Non-text Content',
        severidad: 'CRITICA',
        elemento: tagCompleto,
        descripcion: 'La etiqueta <img> no posee el atributo "alt" para lectores de pantalla.',
        sugerencia: 'Añadir un atributo alt descriptivo o alt="" si es puramente decorativa.',
      });
    } else {
      const altMatch = /\balt\s*=\s*["']([^"']*)["']/i.exec(attrs);
      const altText = altMatch ? altMatch[1].trim().toLowerCase() : '';
      if (/^(imagen|foto|image|picture|graphic)$/i.test(altText)) {
        infracciones.push({
          criterio: 'WCAG 1.1.1 Non-text Content',
          severidad: 'MODERADA',
          elemento: tagCompleto,
          descripcion: `Texto alternativo genérico o redundante: "${altText}".`,
          sugerencia: 'Describir el contenido o propósito de la imagen en lugar de indicar que es una foto.',
        });
      }
    }
  }

  // 2. WCAG 4.1.2: Botones vacíos o sin texto accesible
  const btnRegex = /<button\b([^>]*)>(.*?)<\/button>/gis;
  while ((match = btnRegex.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const contenido = (match[2] ?? '').replace(/<[^>]+>/g, '').trim();
    const tieneAriaLabel = /\baria-label\s*=\s*["'][^"']+["']/i.test(attrs);
    const tieneAriaLabelledby = /\baria-labelledby\s*=\s*["'][^"']+["']/i.test(attrs);

    if (contenido.length === 0 && !tieneAriaLabel && !tieneAriaLabelledby) {
      infracciones.push({
        criterio: 'WCAG 4.1.2 Name, Role, Value',
        severidad: 'CRITICA',
        elemento: match[0].slice(0, 80),
        descripcion: 'El elemento <button> carece de texto accesible, aria-label o aria-labelledby.',
        sugerencia: 'Añadir texto descriptivo dentro del botón o proveer un atributo aria-label.',
      });
    }
  }

  // 3. WCAG 4.1.2: Inputs de formulario sin etiqueta asociada
  const inputRegex = /<input\b([^>]*)>/gi;
  while ((match = inputRegex.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const typeMatch = /\btype\s*=\s*["']([^"']*)["']/i.exec(attrs);
    const type = typeMatch ? typeMatch[1].toLowerCase() : 'text';

    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') {
      continue;
    }

    const tieneAriaLabel = /\baria-label\s*=\s*["'][^"']+["']/i.test(attrs);
    const tieneAriaLabelledby = /\baria-labelledby\s*=\s*["'][^"']+["']/i.test(attrs);
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs);

    let tieneLabelAsociado = false;
    if (idMatch) {
      const inputId = idMatch[1];
      const labelRegex = new RegExp(`<label\\b[^>]*\\bfor\\s*=\\s*["']${inputId}["']`, 'i');
      tieneLabelAsociado = labelRegex.test(html);
    }

    if (!tieneAriaLabel && !tieneAriaLabelledby && !tieneLabelAsociado) {
      infracciones.push({
        criterio: 'WCAG 4.1.2 Name, Role, Value',
        severidad: 'CRITICA',
        elemento: match[0],
        descripcion: `El campo <input type="${type}"> no tiene <label for="...">, aria-label ni aria-labelledby.`,
        sugerencia: 'Asociar una etiqueta <label for="id"> visible o proporcionar aria-label.',
      });
    }
  }

  // 4. WCAG 2.4.4: Enlaces con texto vago o vacío
  const linkRegex = /<a\b([^>]*)>(.*?)<\/a>/gis;
  while ((match = linkRegex.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const contenido = (match[2] ?? '').replace(/<[^>]+>/g, '').trim().toLowerCase();
    const contenidoSinAcentos = contenido
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const tieneAriaLabel = /\baria-label\s*=\s*["'][^"']+["']/i.test(attrs);

    if (contenido.length === 0 && !tieneAriaLabel) {
      infracciones.push({
        criterio: 'WCAG 2.4.4 Link Purpose (In Context)',
        severidad: 'CRITICA',
        elemento: match[0].slice(0, 80),
        descripcion: 'El enlace <a> está vacío y no contiene texto perceptible ni aria-label.',
        sugerencia: 'Añadir texto descriptivo al hipervínculo.',
      });
    } else if (
      ['click aqui', 'clic aqui', 'click here', 'aqui', 'leer mas', 'ver mas', 'more'].includes(contenidoSinAcentos) &&
      !tieneAriaLabel
    ) {
      infracciones.push({
        criterio: 'WCAG 2.4.4 Link Purpose (In Context)',
        severidad: 'MENOR',
        elemento: match[0].slice(0, 80),
        descripcion: `Texto de enlace ambiguo fuera de contexto: "${contenido}".`,
        sugerencia: 'Usar texto descriptivo específico del destino (ej. "Descargar reporte en PDF").',
      });
    }
  }

  // 5. WCAG 1.3.1: Saltos en la jerarquía de encabezados (h1 -> h3 sin h2)
  const headingRegex = /<h([1-6])\b[^>]*>/gi;
  const niveles = [];
  while ((match = headingRegex.exec(html)) !== null) {
    niveles.push(Number.parseInt(match[1], 10));
  }
  for (let i = 0; i < niveles.length - 1; i += 1) {
    const actual = niveles[i] ?? 0;
    const siguiente = niveles[i + 1] ?? 0;
    if (siguiente > actual + 1) {
      infracciones.push({
        criterio: 'WCAG 1.3.1 Info and Relationships',
        severidad: 'MODERADA',
        elemento: `<h${siguiente}>`,
        descripcion: `Salto no secuencial en jerarquía de encabezados: de <h${actual}> a <h${siguiente}>.`,
        sugerencia: `Utilizar <h${actual + 1}> antes de saltar a <h${siguiente}> para mantener la navegación semántica.`,
      });
    }
  }

  // 6. WCAG 2.4.3: Anti-patrón de tabindex positivo
  const positiveTabindexRegex = /<[^>]*\btabindex\s*=\s*["']([1-9][0-9]*)["'][^>]*>/gi;
  while ((match = positiveTabindexRegex.exec(html)) !== null) {
    infracciones.push({
      criterio: 'WCAG 2.4.3 Focus Order',
      severidad: 'MODERADA',
      elemento: match[0].slice(0, 80),
      descripcion: `Uso de tabindex positivo (tabindex="${match[1]}"), altera el orden natural del teclado.`,
      sugerencia: 'Usar tabindex="0" para incluir en el flujo natural o tabindex="-1" para foco programático.',
    });
  }

  // 7. WCAG 2.1.1: Eventos onClick en elementos no semánticos sin teclado
  const clickDivRegex = /<(div|span)\b[^>]*\bonclick\s*=[^>]*>/gi;
  while ((match = clickDivRegex.exec(html)) !== null) {
    const attrs = match[0];
    const tieneRole = /\brole\s*=\s*["']button["']/i.test(attrs);
    const tieneTabindex = /\btabindex\s*=/i.test(attrs);

    if (!tieneRole || !tieneTabindex) {
      infracciones.push({
        criterio: 'WCAG 2.1.1 Keyboard',
        severidad: 'CRITICA',
        elemento: match[0].slice(0, 80),
        descripcion: 'Elemento no semántico interactivo con onclick sin role="button" ni tabindex.',
        sugerencia: 'Reemplazar por <button> nativo o incorporar role="button" y tabindex="0" con manejador onKeyDown.',
      });
    }
  }

  const criticasCount = infracciones.filter((i) => i.severidad === 'CRITICA').length;

  return {
    totalInfracciones: infracciones.length,
    criticasCount,
    infracciones,
    pasaCompuertaA11y: criticasCount === 0,
  };
}

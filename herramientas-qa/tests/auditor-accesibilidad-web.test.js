import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hexARgb,
  calcularLuminanciaRelativa,
  calcularRatioContraste,
  evaluarContrasteWcag,
  auditarAccesibilidadHtml,
} from '../src/auditor-accesibilidad-web.js';

describe('auditor-accesibilidad-web · Matemáticas de Contraste y Luminancia WCAG', () => {
  it('convierte colores hexadecimales #RGB y #RRGGBB a tripletas numéricas', () => {
    assert.deepEqual(hexARgb('#FFFFFF'), [255, 255, 255]);
    assert.deepEqual(hexARgb('#000'), [0, 0, 0]);
    assert.deepEqual(hexARgb('#336699'), [51, 102, 153]);

    assert.throws(() => hexARgb('invalido'), /hexadecimal inválido/);
    assert.throws(() => hexARgb('#12345'), /hexadecimal inválido/);
  });

  it('calcula la luminancia relativa conforme a la fórmula sRGB de WCAG 2.1', () => {
    const blanco = calcularLuminanciaRelativa('#FFFFFF');
    const negro = calcularLuminanciaRelativa('#000000');

    assert.equal(blanco, 1);
    assert.equal(negro, 0);
  });

  it('calcula ratios extremos de contraste (blanco sobre negro = 21:1, idénticos = 1:1)', () => {
    const ratioExtremo = calcularRatioContraste('#FFFFFF', '#000000');
    assert.equal(ratioExtremo, 21);

    const ratioIdentico = calcularRatioContraste('#FFFFFF', '#FFFFFF');
    assert.equal(ratioIdentico, 1);
  });

  it('evalúa umbrales WCAG AA (4.5:1 texto normal, 3:1 texto grande) y AAA', () => {
    // #595959 sobre blanco (~7.0:1) pasa AA y AAA
    const contrasteAlto = evaluarContrasteWcag('#595959', '#FFFFFF');
    assert.equal(contrasteAlto.pasaAa, true);

    // #767676 sobre blanco (~4.54:1) pasa AA para texto normal
    const contrasteJusto = evaluarContrasteWcag('#767676', '#FFFFFF', false);
    assert.equal(contrasteJusto.pasaAa, true);

    // #999999 sobre blanco (~2.85:1) falla AA texto normal y grande
    const contrasteBajo = evaluarContrasteWcag('#999999', '#FFFFFF', false);
    assert.equal(contrasteBajo.pasaAa, false);
    assert.equal(contrasteBajo.pasaAaa, false);

    // #888888 sobre blanco (~3.5:1) pasa para texto grande (umbral 3.0), pero falla texto normal (4.5)
    const contrasteTextoGrande = evaluarContrasteWcag('#888888', '#FFFFFF', true);
    assert.equal(contrasteTextoGrande.pasaAa, true);
  });
});

describe('auditor-accesibilidad-web · Auditoría Semántica de Fragmentos HTML', () => {
  it('aprueba markup completamente accesible sin infracciones críticas', () => {
    const html = `
      <main>
        <h1>Panel de Control</h1>
        <h2>Configuración</h2>
        <img src="logo.png" alt="Logotipo de la empresa">
        <label for="username">Usuario</label>
        <input id="username" type="text" name="user">
        <button type="button">Guardar Cambios</button>
        <button type="button" aria-label="Cerrar modal"><svg></svg></button>
        <a href="/reporte" aria-label="Descargar reporte anual en PDF">Descargar</a>
      </main>
    `;

    const resultado = auditarAccesibilidadHtml(html);
    assert.equal(resultado.pasaCompuertaA11y, true);
    assert.equal(resultado.criticasCount, 0);
  });

  it('detecta imágenes sin atributo alt o con textos alternativos redundantes', () => {
    const html = `
      <div>
        <img src="foto1.jpg">
        <img src="foto2.jpg" alt="Foto">
        <img src="foto3.jpg" alt="imagen">
      </div>
    `;

    const resultado = auditarAccesibilidadHtml(html);
    assert.equal(resultado.pasaCompuertaA11y, false);
    assert.equal(resultado.totalInfracciones, 3);
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('no posee el atributo "alt"')));
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('genérico o redundante')));
  });

  it('detecta botones vacíos sin texto accesible ni aria-label', () => {
    const html = `
      <div>
        <button class="icon-btn"><svg></svg></button>
      </div>
    `;

    const resultado = auditarAccesibilidadHtml(html);
    assert.equal(resultado.criticasCount, 1);
    assert.ok(resultado.infracciones.some((i) => i.criterio.includes('WCAG 4.1.2')));
  });

  it('detecta inputs de formulario sin etiqueta label asociada ni aria-label', () => {
    const html = `
      <form>
        <input type="text" name="telefono" placeholder="Ingrese teléfono">
        <input type="email" id="email-field">
        <label for="otro-id">Email</label>
      </form>
    `;

    const resultado = auditarAccesibilidadHtml(html);
    assert.equal(resultado.criticasCount, 2);
    assert.ok(resultado.infracciones.every((i) => i.descripcion.includes('<label for="...">')));
  });

  it('detecta textos de enlace ambiguos o vacíos fuera de contexto', () => {
    const html = `
      <div>
        <a href="/dest1">Click aquí</a>
        <a href="/dest2"></a>
      </div>
    `;

    const resultado = auditarAccesibilidadHtml(html);
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('ambiguo')));
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('enlace <a> está vacío')));
  });

  it('detecta saltos no secuenciales en encabezados y tabindex positivo', () => {
    const html = `
      <div>
        <h1>Título Principal</h1>
        <h3>Subtítulo sin H2 previo</h3>
        <button tabindex="2">Primer Botón Forzado</button>
        <div onclick="guardar()">Guardar Div</div>
      </div>
    `;

    const resultado = auditarAccesibilidadHtml(html);
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('Salto no secuencial')));
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('tabindex positivo')));
    assert.ok(resultado.infracciones.some((i) => i.descripcion.includes('Elemento no semántico')));
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REGLAS_PRIVACIDAD,
  enmascararValor,
  calcularEntropiaShannon,
  validarTarjetaLuhn,
  validarCurp,
  validarRfc,
  validarIban,
  auditarTextoPrivacidad,
  redactarTextoSensible,
  auditarArchivoPrivacidad,
  auditarDirectorioPrivacidad,
  evaluarCompuertaPrivacidad,
  formatearReportePrivacidadMarkdown,
} from '../src/index.js';

describe('auditor-privacidad · Validadores Criptográficos, Luhn, CURP, RFC, IBAN y Entropía', () => {
  it('valida entropía Shannon y enmascaramiento seguro sin exponer secretos completos', () => {
    assert.ok(Object.isFrozen(REGLAS_PRIVACIDAD));
    assert.equal(calcularEntropiaShannon(''), 0);
    assert.equal(calcularEntropiaShannon('aaaaaaaaaa'), 0);
    const entropiaToken = calcularEntropiaShannon('k9LmQ2pR8xV4zB7wN1cT5yH3j');
    assert.ok(entropiaToken > 4.2);

    assert.equal(enmascararValor('ab'), '**');
    assert.equal(enmascararValor('123456'), '1****6');
    assert.equal(enmascararValor('secretoMuyLargo99'), 'sec***99');
    assert.throws(() => calcularEntropiaShannon(123), TypeError);
    assert.throws(() => enmascararValor(null), TypeError);
  });

  it('valida tarjetas de pago con Luhn, CURP con dígito RENAPO, RFC e IBAN Mod-97', () => {
    assert.equal(validarTarjetaLuhn('4532-0151-1283-0366'), true);
    assert.equal(validarTarjetaLuhn('4532-0151-1283-0367'), false);
    assert.equal(validarTarjetaLuhn('4444444444444444'), false);
    assert.equal(validarTarjetaLuhn('123456'), false);

    assert.equal(validarCurp('MAMC850214MDFRNN09'), true);
    assert.equal(validarCurp('MAMC850214MDFRNN08'), false);
    assert.equal(validarCurp('MAMC850230MDFRNN09', { verificarDigito: false }), false);

    assert.equal(validarRfc('GODE561231GR8'), true);
    assert.equal(validarRfc('EMP990230ABC'), false);

    assert.equal(validarIban('ES91 2100 0418 4502 0005 1332'), true);
    assert.equal(validarIban('ES91 2100 0418 4502 0005 1333'), false);
  });
});

describe('auditor-privacidad · Detección de Secretos, PII, Fugas en Logs y Redacción Segura', () => {
  it('detecta llaves PEM, credenciales de nube, URIs con contraseña, JWT y asignaciones en duro sin exponer el valor crudo', () => {
    const claveAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
    const tokenGithub = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
    const headerPem = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
    const uriDb = ['postgres://svc_app', 'S3cr3tPassw0rd!@db.internal:5432/prod'].join(':');
    const jwtFalso = [
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJzdWIiOiJ1c3ItMDEiLCJyb2xlIjoiYWRtaW4ifQ',
      'firmaSimuladaParaPruebas123',
    ].join('.');
    const asignacionSecreta = 'const appSecret = "miClaveSuperPrivada99";';

    const codigoFuente = [
      headerPem,
      `AWS_ACCESS_KEY_ID=${claveAws}`,
      `const gh = "${tokenGithub}";`,
      `const dbUrl = "${uriDb}";`,
      `const authHeader = "Bearer ${jwtFalso}";`,
      asignacionSecreta,
    ].join('\n');

    const reporte = auditarTextoPrivacidad(codigoFuente, { archivo: 'src/config.js' });
    const reglas = new Set(reporte.hallazgos.map((h) => h.regla));

    assert.equal(reporte.libreDeFugas, false);
    assert.ok(reporte.puntajePrivacidad < 40);
    assert.ok(reglas.has('secreto-clave-privada-pem'));
    assert.ok(reglas.has('secreto-proveedor-nube'));
    assert.ok(reglas.has('secreto-uri-credenciales'));
    assert.ok(reglas.has('secreto-bearer-jwt'));
    assert.ok(reglas.has('secreto-asignacion-credencial'));

    const serializado = JSON.stringify(reporte.hallazgos);
    assert.ok(!serializado.includes(claveAws));
    assert.ok(!serializado.includes(tokenGithub));
    assert.ok(!serializado.includes('miClaveSuperPrivada99'));
  });

  it('detecta PII LATAM/global (tarjeta Luhn, CURP, RFC, SSN, IBAN, correo, teléfono), alta entropía y log-leaks', () => {
    const tokenOpaco = ['z8Q', 'm4P', '9vX', '2nK', '7wR', '5tL', '3yB', '6cH'].join('');
    const muestra = [
      'const curp = "MAMC850214MDFRNN09";',
      'const rfc = "GODE561231GR8";',
      'const card = "4532-0151-1283-0366";',
      'const ssn = "123-45-6789";',
      'const iban = "ES91 2100 0418 4502 0005 1332";',
      'const contacto = "ana.garcia@ejemplo.mx";',
      'const tel = "+52 (669) 123-4567";',
      `const opaco = "${tokenOpaco}";`,
      'console.info("Payload login", { usuario: contacto, password: req.body.password });',
    ].join('\n');

    const reporte = auditarTextoPrivacidad(muestra, { archivo: 'src/auth.js' });
    const reglas = new Set(reporte.hallazgos.map((h) => h.regla));

    assert.ok(reglas.has('pii-curp-mx'));
    assert.ok(reglas.has('pii-rfc-mx'));
    assert.ok(reglas.has('pii-tarjeta-pago-luhn'));
    assert.ok(reglas.has('pii-ssn-us'));
    assert.ok(reglas.has('pii-iban'));
    assert.ok(reglas.has('pii-correo-electronico'));
    assert.ok(reglas.has('pii-telefono-internacional'));
    assert.ok(reglas.has('secreto-entropia-alta'));
    assert.ok(reglas.has('log-leak-sensible'));
  });

  it('respeta placeholders seguros, supresiones en línea, valoresPermitidos y redacta texto en estilos etiqueta/mascara/hash', () => {
    const textoLimpio = [
      'const API_KEY = process.env.API_KEY ?? "${API_KEY}";',
      'const pass = "changeme";',
      '// privacidad-ignore: pii-correo-electronico',
      'const soporte = "soporte@herramientas-qa.local";',
      'const sha = "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";',
      'const nombreFuncion = "evaluarCompuertaPrivacidadCorporativa";',
    ].join('\n');

    const limpio = auditarTextoPrivacidad(textoLimpio);
    assert.equal(limpio.puntajePrivacidad, 100);
    assert.equal(limpio.resumenHallazgos.total, 0);

    const claveStripe = ['sk', 'live', '51TestSecretValue00001111'].join('_');
    const entradaSensible = [
      `stripeKey="${claveStripe}"`,
      'cliente="ana.lopez@empresa.mx"',
      'tarjeta="4532-0151-1283-0366"',
      'console.log("debug", password);',
    ].join('\n');

    const redEtiqueta = redactarTextoSensible(entradaSensible, { estilo: 'etiqueta' });
    assert.equal(redEtiqueta.totalRedacciones, 3);
    assert.ok(!redEtiqueta.textoRedactado.includes(claveStripe));
    assert.ok(!redEtiqueta.textoRedactado.includes('ana.lopez@empresa.mx'));
    assert.ok(!redEtiqueta.textoRedactado.includes('4532-0151-1283-0366'));
    assert.match(redEtiqueta.textoRedactado, /\[REDACTADO:secreto-proveedor-nube\]/);
    assert.match(redEtiqueta.textoRedactado, /\[REDACTADO:pii-correo-electronico\]/);
    assert.match(redEtiqueta.textoRedactado, /console\.log\("debug", password\);/);

    const redMascara = redactarTextoSensible(entradaSensible, { estilo: 'mascara' });
    assert.ok(!redMascara.textoRedactado.includes('ana.lopez@empresa.mx'));
    assert.match(redMascara.textoRedactado, /\*\*\*/);

    const redHash = redactarTextoSensible(entradaSensible, { estilo: 'hash' });
    assert.match(redHash.textoRedactado, /\[HASH:[a-f0-9]{8}\]/);

    assert.throws(() => redactarTextoSensible(entradaSensible, { estilo: 'invalido' }), RangeError);
  });
});

describe('auditor-privacidad · Escaneo de Archivos/Directorios, Compuerta CI y Markdown', () => {
  it('audita archivos individuales y directorios recursivos omitiendo node_modules, binarios y archivos ignorados', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-priv-dir-'));
    try {
      const srcDir = join(dirTemporal, 'src');
      const nodeModulesDir = join(dirTemporal, 'node_modules', 'pkg');
      const ignoredCustomDir = join(dirTemporal, 'fixtures-privados');
      mkdirSync(srcDir, { recursive: true });
      mkdirSync(nodeModulesDir, { recursive: true });
      mkdirSync(ignoredCustomDir, { recursive: true });

      const archivoLimpio = join(srcDir, 'app.js');
      const archivoConFuga = join(srcDir, 'cliente.js');
      const archivoBinarioExt = join(dirTemporal, 'logo.png');
      const archivoBinarioSinExt = join(srcDir, 'blob.dat');
      const archivoEnvEjemplo = join(dirTemporal, '.env.example');
      const archivoNodeModules = join(nodeModulesDir, 'index.js');
      const archivoDirCustom = join(ignoredCustomDir, 'ignorado.js');

      const claveAwsFalsa = ['AKIA', 'TEST9876543210AB'].join('');

      writeFileSync(archivoLimpio, 'export const saludar = (nombre) => `Hola ${nombre}`;\n', 'utf8');
      writeFileSync(
        archivoConFuga,
        [
          `export const awsKey = "${claveAwsFalsa}";`,
          'export const contacto = "soporte.cliente@empresa.mx";',
        ].join('\n'),
        'utf8'
      );
      writeFileSync(archivoBinarioExt, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      writeFileSync(archivoBinarioSinExt, Buffer.from([0x01, 0x02, 0x00, 0x04]));
      writeFileSync(archivoEnvEjemplo, `AWS_ACCESS_KEY_ID=${claveAwsFalsa}\n`, 'utf8');
      writeFileSync(archivoNodeModules, `const key = "${claveAwsFalsa}";\n`, 'utf8');
      writeFileSync(archivoDirCustom, `const curp = "MAMC850214MDFRNN09";\n`, 'utf8');

      const repArchivoLimpio = auditarArchivoPrivacidad(archivoLimpio);
      assert.equal(repArchivoLimpio.puntajePrivacidad, 100);
      assert.equal(repArchivoLimpio.resumenHallazgos.total, 0);

      const repBinario = auditarArchivoPrivacidad(archivoBinarioSinExt);
      assert.equal(repBinario.omitidoPorBinario, true);
      assert.equal(repBinario.puntajePrivacidad, 100);

      assert.throws(() => auditarArchivoPrivacidad(''), TypeError);
      assert.throws(() => auditarArchivoPrivacidad(srcDir), RangeError);

      const repDir = auditarDirectorioPrivacidad(dirTemporal, {
        directoriosIgnorados: ['fixtures-privados'],
      });

      assert.equal(repDir.totalArchivos, 2);
      assert.equal(repDir.archivosConHallazgos, 1);
      assert.ok(repDir.archivosOmitidos >= 5);
      assert.equal(repDir.resumenHallazgos.criticas, 1);
      assert.equal(repDir.resumenHallazgos.medias, 1);
      assert.equal(repDir.conteoPorCategoria.secreto, 1);
      assert.equal(repDir.conteoPorCategoria.pii, 1);
      assert.equal(repDir.puntajePrivacidad, 60);
      assert.equal(repDir.clasificacion, 'OBSERVADO');
      assert.ok(repDir.hallazgos.every((h) => h.archivo === 'src/cliente.js'));

      const repSoloApp = auditarDirectorioPrivacidad(dirTemporal, {
        directoriosIgnorados: ['fixtures-privados'],
        patronesIgnorados: [/cliente\.js$/],
      });
      assert.equal(repSoloApp.totalArchivos, 1);
      assert.equal(repSoloApp.puntajePrivacidad, 100);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });

  it('evalúa la compuerta CI de privacidad con umbrales granulares y formatea reportes Markdown seguros', () => {
    const dirTemporal = mkdtempSync(join(tmpdir(), 'herramientas-qa-priv-gate-'));
    try {
      const archivoConFuga = join(dirTemporal, 'leak.js');
      const tokenSlack = ['xoxb', '123456789012', 'abcdefghijklmnop'].join('-');
      writeFileSync(
        archivoConFuga,
        [
          `const slack = "${tokenSlack}";`,
          'console.log("Auth:", { token: slack, password: req.body.password });',
        ].join('\n'),
        'utf8'
      );

      const rechazada = evaluarCompuertaPrivacidad(
        { directorio: dirTemporal },
        { minPuntaje: 85, maxCriticas: 0, maxAltas: 0, maxSecretos: 0, maxLogLeaks: 0 }
      );
      assert.equal(rechazada.aprobada, false);
      assert.ok(rechazada.violaciones.length >= 4);

      const mdRechazada = formatearReportePrivacidadMarkdown(rechazada);
      assert.match(mdRechazada, /Auditoría de Privacidad, PII y Secretos — \*\*RECHAZADA\*\*/);
      assert.match(mdRechazada, /Violaciones de Compuerta/);
      assert.match(mdRechazada, /Resumen por Archivo/);
      assert.match(mdRechazada, /Hallazgos Detectados/);
      assert.ok(!mdRechazada.includes(tokenSlack));

      const aprobadaTexto = evaluarCompuertaPrivacidad('export const ok = true;\n');
      assert.equal(aprobadaTexto.aprobada, true);
      assert.equal(aprobadaTexto.violaciones.length, 0);

      const mdAprobada = formatearReportePrivacidadMarkdown(aprobadaTexto);
      assert.match(mdAprobada, /APROBADA/);

      const mdDirecto = formatearReportePrivacidadMarkdown(aprobadaTexto.reporte);
      assert.match(mdDirecto, /SALUDABLE/);

      const tolerante = evaluarCompuertaPrivacidad(
        { archivo: archivoConFuga },
        { minPuntaje: 40, maxCriticas: 1, maxAltas: 2 }
      );
      assert.equal(tolerante.aprobada, true);

      assert.throws(() => evaluarCompuertaPrivacidad(42), TypeError);
      assert.throws(() => evaluarCompuertaPrivacidad({}), TypeError);
      assert.throws(() => evaluarCompuertaPrivacidad('ok', { minPuntaje: 105 }), RangeError);
      assert.throws(() => evaluarCompuertaPrivacidad('ok', { maxCriticas: -1 }), RangeError);
      assert.throws(() => formatearReportePrivacidadMarkdown(null), TypeError);
    } finally {
      rmSync(dirTemporal, { recursive: true, force: true });
    }
  });
});

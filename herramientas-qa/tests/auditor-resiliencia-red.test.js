import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  REGLAS_RESILIENCIA_RED,
  ESTRATEGIAS_BACKOFF_JITTER,
  auditarPoliticaResilienciaRed,
  auditarCodigoResilienciaRed,
  simularBackoffJitters,
} from '../src/index.js';

describe('auditor-resiliencia-red · Catálogo y Reglas Estáticas de Timeouts y Reintentos', () => {
  it('expone catálogo inmutable con las 8 reglas y valida argumentos de entrada', () => {
    assert.ok(Object.isFrozen(REGLAS_RESILIENCIA_RED));
    assert.ok(Object.isFrozen(ESTRATEGIAS_BACKOFF_JITTER));
    assert.equal(Object.keys(REGLAS_RESILIENCIA_RED).length, 8);
    assert.equal(ESTRATEGIAS_BACKOFF_JITTER.length, 5);

    for (const regla of Object.values(REGLAS_RESILIENCIA_RED)) {
      assert.ok(Object.isFrozen(regla));
      assert.equal(typeof regla.id, 'string');
      assert.equal(typeof regla.penalizacion, 'number');
    }

    assert.throws(() => auditarCodigoResilienciaRed(123), TypeError);
    assert.throws(() => auditarCodigoResilienciaRed('ok', { maxTimeoutMs: 0 }), RangeError);
    assert.throws(() => auditarCodigoResilienciaRed('ok', { maxReintentos: -1 }), RangeError);
    assert.throws(() => auditarCodigoResilienciaRed('ok', { reglasDesactivadas: 'x' }), TypeError);
    assert.throws(() => auditarPoliticaResilienciaRed('no-objeto'), TypeError);
  });

  it('detecta timeouts ausentes o excesivos en fetch, axios, http.request y respeta AbortController/setTimeout', () => {
    const inseguro = `
      const apiSinTimeout = axios.create({ baseURL: 'https://api.ejemplo.local' });
      async function consultar() {
        const a = await fetch('https://api.ejemplo.local/items');
        const b = await axios.get('https://api.ejemplo.local/slow', { timeout: 60000 });
        const req = http.request({ hostname: 'api.ejemplo.local', path: '/health' });
        return { a, b, req };
      }
    `;
    const repInseguro = auditarCodigoResilienciaRed(inseguro, { maxTimeoutMs: 30000 });
    assert.equal(repInseguro.conteoPorRegla['cliente-sin-timeout'], 3);
    assert.equal(repInseguro.conteoPorRegla['timeout-excesivo'], 1);

    const protegido = `
      // Comentario con fetch('ignorado') y texto "axios.get('ignorado')"
      const breaker = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 10000 });
      const api = axios.create({ baseURL: 'https://api.ejemplo.local', timeout: 5000 });
      async function consultarSeguro() {
        const ac = new AbortController();
        setTimeout(() => ac.abort(), 4000);
        try {
          await breaker.fire(() => fetch('https://api.ejemplo.local/a', { signal: ac.signal }));
          await fetch('https://api.ejemplo.local/b', { signal: AbortSignal.timeout(3000) });
          await api.get('/c');
          const req = http.request({ hostname: 'api.ejemplo.local', path: '/d' });
          req.setTimeout(3500);
          return { ok: true };
        } catch {
          return { ok: false, degradado: true };
        }
      }
    `;
    const repProtegido = auditarCodigoResilienciaRed(protegido);
    assert.equal(repProtegido.puntajeResilienciaRed, 100);
    assert.equal(repProtegido.resumenHallazgos.total, 0);
  });

  it('detecta reintentos infinitos o excesivos y evita falsos positivos en bucles/recursiones acotadas', () => {
    const riesgosReintento = `
      const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 5000 });
      async function loopInfinito() {
        while (true) {
          try {
            return await fetch('https://api.test/a', { signal: AbortSignal.timeout(2000) });
          } catch {
            return { ok: false };
          }
        }
      }
      async function loopExcesivo() {
        for (let i = 0; i < 12; i += 1) {
          try {
            return await fetch('https://api.test/b', { signal: AbortSignal.timeout(2000) });
          } catch {
            if (i === 11) return { ok: false };
            await sleep(Math.random() * 500);
          }
        }
      }
      async function recInfinita(url) {
        try {
          return await fetch(url, { signal: AbortSignal.timeout(2000) });
        } catch {
          await sleep(Math.random() * 200);
          return recInfinita(url);
        }
      }
    `;
    const rep = auditarCodigoResilienciaRed(riesgosReintento, { maxReintentos: 5 });
    assert.equal(rep.conteoPorRegla['reintentos-infinitos'], 2);
    assert.equal(rep.conteoPorRegla['reintentos-excesivos'], 1);

    const acotado = `
      const breaker = new CircuitBreaker({ failureThreshold: 4, resetTimeoutMs: 8000 });
      async function whileAcotado(url) {
        let intentos = 0;
        while (true) {
          try {
            return await breaker.fire(() => fetch(url, { signal: AbortSignal.timeout(2000) }));
          } catch {
            intentos += 1;
            if (intentos >= 3) return { degradado: true };
            await sleep(Math.random() * 300);
          }
        }
      }
      async function recursionAcotada(url, retries = 3) {
        try {
          return await fetch(url, { signal: AbortSignal.timeout(2000) });
        } catch {
          if (retries <= 0) return { degradado: true };
          await sleep(Math.random() * 300);
          return recursionAcotada(url, retries - 1);
        }
      }
    `;
    const repAcotado = auditarCodigoResilienciaRed(acotado);
    assert.equal(repAcotado.puntajeResilienciaRed, 100);
    assert.equal(repAcotado.hallazgos.length, 0);
  });
});

describe('auditor-resiliencia-red · Backoff sin Jitter, Idempotencia POST/PATCH, Circuit-Breaker y Fallback', () => {
  it('detecta backoff fijo, reintentos inseguros en POST/PATCH y ausencia de circuit-breaker o fallback', () => {
    const vulnerable = `
      const api = axios.create({ baseURL: 'https://pagos.local', timeout: 3000 });
      axiosRetry(api, { retries: 3, retryDelay: (n) => n * 1000 });

      async function cobrarPedido(payload) {
        const res = await api.post('/cargos', payload);
        return res.data;
      }

      async function actualizarParcial(id, data) {
        for (let intento = 0; intento < 3; intento += 1) {
          try {
            return await fetch('https://pagos.local/ordenes/' + id, {
              method: 'PATCH',
              signal: AbortSignal.timeout(3000),
            });
          } catch (err) {
            throw err;
          }
        }
      }
    `;

    const rep = auditarCodigoResilienciaRed(vulnerable);
    const reglas = new Set(rep.hallazgos.map((h) => h.regla));
    assert.ok(reglas.has('backoff-sin-jitter'));
    assert.ok(reglas.has('reintento-no-idempotente'));
    assert.ok(reglas.has('circuit-breaker-ausente'));
    assert.ok(reglas.has('fallback-ausente'));
    assert.equal(rep.resiliente, false);
    assert.equal(rep.conteoPorRegla['reintento-no-idempotente'], 2);
  });

  it('aprueba clientes resilientes con helper de jitter, Idempotency-Key, CircuitBreaker y fallback en código y JSON', () => {
    const codigoSano = `
      const disyuntor = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 12000 });
      function esperarConJitter(intento) {
        const techo = Math.min(5000, 100 * (2 ** intento));
        return sleep(Math.floor(Math.random() * techo));
      }
      async function crearOrdenResiliente(payload, idempotencyKey) {
        for (let intento = 0; intento < 3; intento += 1) {
          try {
            return await disyuntor.fire(() =>
              fetch('https://pagos.local/ordenes', {
                method: 'POST',
                headers: { 'Idempotency-Key': idempotencyKey },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(4000),
              })
            );
          } catch {
            if (intento === 2) return { estado: 'en_cola', fallback: true };
            await esperarConJitter(intento);
          }
        }
      }
    `;
    const repCodigo = auditarCodigoResilienciaRed(codigoSano);
    assert.equal(repCodigo.puntajeResilienciaRed, 100);
    assert.equal(repCodigo.clasificacion, 'EXCELENTE');
    assert.equal(repCodigo.resiliente, true);

    const politicaSana = auditarPoliticaResilienciaRed({
      baseUrl: 'https://pagos.local',
      timeoutMs: 3500,
      retries: 3,
      backoff: 'exponential',
      jitter: 'full',
      methods: ['GET', 'POST'],
      headers: { 'Idempotency-Key': '${REQ_UUID}' },
      circuitBreaker: { failureThreshold: 5, resetTimeoutMs: 10000 },
      fallback: 'cachedResponse',
    });
    assert.equal(politicaSana.puntajeResilienciaRed, 100);
    assert.equal(politicaSana.resumenHallazgos.total, 0);

    const politicaInsegura = auditarPoliticaResilienciaRed({
      baseUrl: 'https://legacy.local',
      retries: Infinity,
      backoff: 'fixed',
      jitter: false,
      methods: ['PATCH'],
      circuitBreaker: false,
    });
    assert.ok(politicaInsegura.conteoPorRegla['cliente-sin-timeout'] === 1);
    assert.ok(politicaInsegura.conteoPorRegla['reintentos-infinitos'] === 1);
    assert.ok(politicaInsegura.conteoPorRegla['backoff-sin-jitter'] === 1);
    assert.ok(politicaInsegura.conteoPorRegla['reintento-no-idempotente'] === 1);
    assert.ok(politicaInsegura.conteoPorRegla['circuit-breaker-ausente'] === 1);
    assert.ok(politicaInsegura.conteoPorRegla['fallback-ausente'] === 1);

    const jsonNoRed = auditarCodigoResilienciaRed(JSON.stringify({ name: 'demo', version: '1.0.0' }));
    assert.equal(jsonNoRed.totalClientesDetectados, 0);
    assert.equal(jsonNoRed.puntajeResilienciaRed, 100);
  });
});

describe('auditor-resiliencia-red · Simulador Determinista de Backoff y Jitter', () => {
  it('reproduce exactamente la misma distribución por semilla y demuestra reducción de colisiones frente a fixed/exponential', () => {
    const simA = simularBackoffJitters({
      semilla: 'seed-resiliencia-2026',
      intentos: 5,
      baseMs: 100,
      maxMs: 4000,
      factor: 2,
      clientesConcurrentes: 60,
    });
    const simB = simularBackoffJitters({
      semilla: 'seed-resiliencia-2026',
      intentos: 5,
      baseMs: 100,
      maxMs: 4000,
      factor: 2,
      clientesConcurrentes: 60,
    });
    const simDistinta = simularBackoffJitters({
      semilla: 'seed-distinta',
      intentos: 5,
      baseMs: 100,
      maxMs: 4000,
      clientesConcurrentes: 60,
    });

    assert.deepEqual(simA, simB);
    assert.notDeepEqual(
      simA.resultadosPorEstrategia['full-jitter'].muestraPrimerClienteMs,
      simDistinta.resultadosPorEstrategia['full-jitter'].muestraPrimerClienteMs
    );

    const fixed = simA.resultadosPorEstrategia.fixed;
    const exp = simA.resultadosPorEstrategia.exponential;
    const full = simA.resultadosPorEstrategia['full-jitter'];
    const equal = simA.resultadosPorEstrategia['equal-jitter'];
    const decorr = simA.resultadosPorEstrategia['decorrelated-jitter'];

    assert.equal(fixed.colisionPromedioPorc, 100);
    assert.equal(fixed.riesgoThunderingHerd, 'CRITICO');
    assert.equal(exp.colisionPromedioPorc, 100);
    assert.equal(exp.riesgoThunderingHerd, 'CRITICO');

    assert.ok(full.colisionPromedioPorc < 30);
    assert.ok(equal.colisionPromedioPorc < 40);
    assert.ok(decorr.colisionPromedioPorc < 30);
    assert.ok(['full-jitter', 'equal-jitter', 'decorrelated-jitter'].includes(simA.mejorEstrategiaRecomendada));

    for (const paso of equal.porIntento) {
      assert.ok(paso.minMs >= paso.techoMs / 2);
      assert.ok(paso.maxMs <= 4000);
    }
    for (const paso of decorr.porIntento) {
      assert.ok(paso.minMs >= 100);
      assert.ok(paso.maxMs <= 4000);
    }

    assert.throws(() => simularBackoffJitters({ intentos: 0 }), RangeError);
    assert.throws(() => simularBackoffJitters({ baseMs: -5 }), RangeError);
    assert.throws(() => simularBackoffJitters({ baseMs: 500, maxMs: 100 }), RangeError);
    assert.throws(() => simularBackoffJitters({ factor: 0.5 }), RangeError);
    assert.throws(() => simularBackoffJitters({ clientesConcurrentes: 0 }), RangeError);
    assert.throws(() => simularBackoffJitters({ estrategias: [] }), TypeError);
    assert.throws(() => simularBackoffJitters({ estrategias: ['aleatoria'] }), RangeError);
  });
});

# `@eduardomr1/herramientas-qa` · Kit de Ingeniería de Calidad (Node.js 22)

[![CI Herramientas QA](https://github.com/Eduardomr1/proyectos-de-qa/actions/workflows/ci-herramientas-qa.yml/badge.svg)](https://github.com/Eduardomr1/proyectos-de-qa/actions/workflows/ci-herramientas-qa.yml)
[![Node.js 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/Dependencies-0%20(Zero%20Supply--Chain%20Risk)-059669)](#)
[![Test Runner](https://img.shields.io/badge/Runner-node%3Atest%20(100%25%20Pass)-2563eb)](#)

Biblioteca modular y herramienta de línea de comandos (CLI) construida exclusivamente sobre APIs nativas de **Node.js 22** (`node:crypto`, `node:test`, `node:assert/strict`, `node:fs`) con **cero dependencias externas**, diseñada para estandarizar veinte pilares críticos de automatización QA e Ingeniería de Confiabilidad:

1. **Generación Determinista de Datos y Análisis de Valores Límite (BVA / EP):** Semillas reproducibles mediante `SHA-256` + `Mulberry32` para replicar fallos de CI exactamente iguales en entorno local, junto con fronteras numéricas IEEE-754 (`-0`, `0.1+0.2`, `MAX_SAFE_INTEGER`), vectores de entrada hostil sanitizados para regresión (*fuzzing* inocuo) y límites de calendario/zona horaria (años bisiestos y desfases `America/Mazatlan` vs UTC).
2. **Validación Estricta de Contratos JSON Schema & Presupuestos HTTP SLA:** Detección temprana de deriva de tipos (`0`/`1` frente a `boolean` como en `BUG-006`), propiedades filtradas no documentadas (`additionalProperties: false`) y violaciones de latencia.
3. **Analizador de Estabilidad de Suites & Flakiness Gate (Playwright JSON & JUnit XML):** Cuantificación de *flip-rate* entre corridas, detección de pruebas que aprueban tras reintento, cálculo de percentiles de duración ($P50, P90, P95, P99$) y compuerta de calidad bloqueante para mantener **0% pruebas intermitentes**.
4. **Auditor Defensivo de Seguridad API (OWASP API Top 10 · 2023):** Catálogo inmutable de vectores de verificación defensiva (`BOLA`, `Broken Auth`, `BOPLA / Mass Assignment`, `Resource Consumption`, `Injection / Prototype Pollution`), auditor de cabeceras HTTP/CORS y detector de fugas de *stack traces* o errores crudos de SQL.
5. **Auditoría de Accesibilidad Web (WCAG 2.1 AA) y Contraste de Color:** Algoritmo matemático de luminancia relativa y ratio de contraste ($L_1 + 0.05 / L_2 + 0.05$) conforme a W3C/WCAG 2.1, auditoría de semántica HTML (`alt` en imágenes, nombres accesibles en botones/enlaces, inputs con labels asociados, orden jerárquico de encabezados `<h1>`-`<h6>`, `lang` en `<html>`, enlaces vacíos o ambiguos) y compuertas de calidad a11y.
6. **Analizador de Cobertura LCOV & Compuerta de Regresión (*Ratchet Gate*):** Parser nativo de reportes estándar `lcov.info`, agrupación de rangos de líneas descubiertas, evaluación ponderada global y umbrales estrictos para módulos críticos (`auth`, `pagos`), detección de regresiones contra línea base y generación de reportes ejecutivos Markdown para Pull Requests.
7. **Diseño Combinatorio Pairwise (All-Pairs / IPO) & Compuerta de Cobertura de Pares:** Generador 2-way basado en el algoritmo *In-Parameter-Order (IPO)* con solver de restricciones declarativas y predicados sobre subespacio restringido, soporte de casos semilla obligatorios, auditoría de cobertura de pares en suites existentes y exportación a JSON, Markdown y CSV RFC 4180.
8. **Evaluador de Carga, Latencia P95/P99, Apdex Score y Regresión de Rendimiento:** Ingesta de muestras JSON, arreglos columnares (`latenciasMs`, `statusHttp`, `timestampMs`) y flujos NDJSON/CSV estilo k6; cálculo de percentiles ($P50\text{–}P99$) reutilizando `calcularPercentil`, throughput (RPS), tasa de errores, desviación estándar, coeficiente de variación, puntaje Apdex $[T, 4T]$, compuerta de presupuesto SLA, detección de regresiones contra línea base y reporte Markdown.
9. **Auditor de Calidad de Tests y Resiliencia a Mutación (Análisis Estático JS/TS):** Tokenizador léxico y analizador estructural sin dependencias para suites JS/TS (`node:test`, Jest, Vitest, Playwright); detecta pruebas sin aserciones, `expect()` sin matcher encadenado, tautologías triviales (`expect(true).toBe(true)`, `assert.ok(true)`), pruebas omitidas (`.skip`/`xit`/`.todo`), modificadores `.only`, títulos duplicados en el mismo alcance y llamadas no deterministas (`Math.random()`, `Date.now()`, `new Date()` sin mocks); calcula `puntajeResiliencia` (0–100), compuerta CI y reporte Markdown.
10. **Auditor de Trazas HTTP (HAR 1.2) y Cuellos de Botella E2E:** Ingesta de archivos HAR 1.2 o arreglos de red capturados en Playwright/Chrome DevTools; calcula percentiles $P50\text{–}P99$ (reutilizando `calcularPercentil`), TTFB, ahorro por compresión y desglose por tipo de recurso; detecta peticiones fallidas (`4xx`/`5xx`/abortadas), llamadas duplicadas patrón N+1 dentro de ventana temporal, payloads sin compresión, activos estáticos sin caché efectiva, contenido mixto HTTP/HTTPS, cadenas de redirección y secretos expuestos en query strings, con compuerta CI y reporte Markdown.
11. **Auditor de Especificaciones OpenAPI 3.x y Detector de Drift Contractual:** Parser y resolvedor `$ref` local con protección contra ciclos; audita operaciones mutantes sin esquema de seguridad, parámetros sin `schema`, ausencia de respuestas de error `4xx`/`5xx`, `operationId` faltante o duplicado y esquemas sin restricciones (`maxLength`, `enum`, `properties`); compara versiones contra una especificación base para detectar cambios rupturistas (*breaking changes*: endpoints eliminados, nuevos campos/parámetros obligatorios, cambios de tipo, enums restringidos o propiedades de respuesta eliminadas) con compuerta CI y reporte Markdown.
12. **Auditor de Catálogos i18n, Interpolación, Plurales ICU y Expansión Visual:** Aplanado seguro de catálogos JSON anidados (`auth.login.title`), detección de claves faltantes, huérfanas, vacías o sin traducir; verificación de paridad de placeholders (`{{var}}`, `{0}`, `%s`, `%1$s`, `%{var}`, `${var}`), bloques `plural`/`select`/`selectordinal` ICU validados con `Intl.PluralRules` nativo por idioma destino, paridad de etiquetas HTML/Markdown, control de ratio de expansión visual UI, puntaje `puntajeI18n` (0–100), auditoría multi-locale, compuerta CI y reporte Markdown.
13. **Auditor de Privacidad, PII, Secretos y Fugas en Logs + Redactor Seguro:** Detección de credenciales en duro, llaves privadas PEM, tokens de proveedores nube/SaaS, URIs con contraseñas, tokens Bearer/JWT y secretos de alta entropía Shannon; validadores estrictos de PII global y LATAM (tarjetas de pago vía Luhn, CURP mexicana con dígito verificador RENAPO, RFC, US SSN, IBAN Mod-97, correos y teléfonos); detección de fugas en sentencias de log, soporte de allowlists y supresiones `privacidad-ignore`, redacción segura (`etiqueta`, `mascara`, `hash`), escaneo recursivo de archivos/directorios, puntaje `puntajePrivacidad` (0–100), compuerta CI y reporte Markdown.
14. **Priorizador de Regresión Basado en Riesgo & Planificador de Presupuesto CI:** Puntaje de riesgo (0–100) y densidad de riesgo por segundo combinando impacto directo sobre archivos modificados (*diff*), propagación transitiva por grafo de dependencias (con protección contra ciclos), inferencia de criticidad de negocio/seguridad (`auth`, `pagos`, `seguridad`, `contratos`, `core`), tasa de fallos recientes y *flakiness*; selección dentro de presupuesto de tiempo CI mediante estrategias `eficiencia`, `riesgo` u `optimo` (mochila 0/1 DP), prioridad para pruebas `smoke`/`obligatoria`, compuerta CI (`evaluarCompuertaRegresion`) y reporte Markdown para PRs.
15. **Auditor de Resiliencia de Red, Timeouts, Backoff Jitter & Circuit-Breaker + Simulador Determinista:** Análisis estático de clientes HTTP (`fetch`, `axios`, `axios.create`, `http.request`, `got`, `ky`) y políticas JSON/JS para detectar ausencia o exceso de timeouts / `AbortController` / `AbortSignal.timeout`, bucles o recursiones con reintentos infinitos o desbordados, estrategias de espera fija sin jitter (*thundering herd*), reintentos inseguros sobre métodos no idempotentes (`POST`/`PATCH`) sin `Idempotency-Key` y ausencia de *circuit breaker* o *fallback*; incluye supresiones en línea `resiliencia-ignore`, escaneo recursivo, simulador determinista de colisiones (`simularBackoffJitters`: `fixed`, `exponential`, `full-jitter`, `equal-jitter`, `decorrelated-jitter`), puntaje `puntajeResilienciaRed` (0–100), compuerta CI (`evaluarCompuertaResilienciaRed`) y reporte Markdown.
16. **Auditor de Dependencias y Supply Chain (`DEP001`–`DEP006`):** Auditoría sin dependencias de `package.json` y `package-lock.json` (v1/v2/v3) cubriendo scripts de ciclo de vida riesgosos (`preinstall`/`install`/`postinstall`/`prepare` con `curl|wget | sh`, `eval`, `base64`, `powershell`, exfiltración de `process.env`) y hooks `hasInstallScript` en el lockfile (`DEP001`); rangos de versión no deterministas (`*`, `latest`, `>=` sin techo, `x`), URLs `http://`/`git+http://` y repos Git sin commit SHA fijado (`DEP002`); integridad del lockfile (`integrity` faltante, `sha1-`, `resolved` por `http://`, desincronización semver contra `package.json`, `DEP003`); política de licencias SPDX (`licenciasProhibidas`, `licenciasPermitidas`, licencia ausente/`UNLICENSED`, `DEP004`); higiene del manifiesto (duplicados entre `dependencies`/`devDependencies` y ausencia de `engines`, `DEP005`); y detección de posible *typosquatting* mediante distancia de Levenshtein = 1 contra paquetes populares del ecosistema Node (`DEP006`), con puntaje `puntajeDependencias` (0–100), compuerta CI y reporte Markdown.
17. **Auditor de Contratos GraphQL SDL y Seguridad de Consultas (`GQL-001`–`GQL-007`):** Lexer y parser ligero sin dependencias para esquemas GraphQL SDL (`type`, `input`, `enum`, `interface`, `union`, `scalar`, `schema`, `extend`, directivas y descripciones `"""..."""`) y documentos de consulta; audita campos de lista sin paginación (`first`/`limit`/`take`/`pageSize`/`after`, `GQL-001`), mutaciones y campos sensibles (`password`, `token`, `secret`, `ssn`, `creditCard`, `admin*`, `delete*`) sin directivas de autorización (`@auth`/`@requiresRole`/`@hasScope`/`@authenticated`, `GQL-002`), `@deprecated` sin `reason` explícito (`GQL-003`), profundidad excesiva de consultas, abuso de aliases (*alias batching*) y fragmentos recursivos cíclicos (`GQL-004`), introspección en producción (`__schema`/`__type`, `GQL-005`), detector determinista de cambios destructivos (*breaking changes*) entre esquema SDL base y candidato (`GQL-006`) y documentación pública (`GQL-007`), con puntaje `puntajeGraphql` (0–100), compuerta CI bloqueante (`0`/`1`/`2`) y reporte Markdown.
18. **Auditor Estático de Migraciones SQL y Seguridad DDL (`SQL001`–`SQL007`):** Analizador léxico SQL sin dependencias consciente de comillas, identificadores escapados, bloques *dollar-quoted* (`$$...$$`) y comentarios (`--`, `/* ... */`) con detección de secciones `-- UP` / `-- DOWN` (`-- migrate:down`, `-- +goose Down`); audita operaciones destructivas irreversibles fuera de `DOWN` (`DROP TABLE`/`SCHEMA`/`DATABASE`, `TRUNCATE TABLE`, `DROP COLUMN`, `SQL001`), `ALTER TABLE ... ADD COLUMN ... NOT NULL` sin `DEFAULT` (`SQL002`), `CREATE [UNIQUE] INDEX` sin `CONCURRENTLY` configurable por motor (`postgres`/`mysql`/`sqlite`/`generico`, `SQL003`), cambios de tipo bloqueantes `ALTER COLUMN ... TYPE` / `MODIFY COLUMN` (`SQL004`), `UPDATE`/`DELETE FROM` sin `WHERE` de nivel superior (`SQL005`), múltiples sentencias DDL/DML fuera de `BEGIN`/`COMMIT`, ausencia de rollback (`requerirRollback`) y verificación secuencial de versiones en directorio (`verificarSecuencia`, `SQL006`), y credenciales en texto plano en DDL/DCL con redacción automática (`SQL007`), además de supresiones en línea (`-- qa-sql-ignore: SQL003`), puntaje `puntajeSql` (0–100), compuerta CI y reporte Markdown.
19. **Auditor de Migraciones SQL/JS (`MIG001`–`MIG006`):** Auditoría de migraciones SQL y JavaScript (`exports.up` / `exports.down`) cubriendo DDL/DML destructivo irreversible (`MIG001`), bloqueos largos sin `CONCURRENTLY` o `NOT VALID` (`MIG002`), ausencia de sección rollback `-- down` / `down()` (`MIG003`), estrechamiento de tipos en `ALTER COLUMN` (`MIG004`), idempotencia y uso inválido de `CONCURRENTLY` en transacciones (`MIG005`), y colisiones de prefijos de versión / privilegios excesivos / credenciales embebidas (`MIG006`), con compuerta CI y reporte Markdown.
20. **Orquestador Integral Multi-Pilar y Exportador SARIF 2.1.0 (`auditar-integral`):** Ejecuta en una sola pasada los pilares estáticos aplicables de un proyecto (`calidad-tests`, `privacidad`, `resiliencia-red`, `dependencias`, `migraciones`, `sql-migraciones`) más reportes externos opcionales (`graphql`, `openapi`, `i18n`, `trazas-http`), calcula un `puntajeGlobal` ponderado, evalúa una compuerta CI unificada (`evaluarCompuertaIntegral`) y exporta hallazgos normalizados con huellas deterministas SHA-256 al estándar **SARIF 2.1.0** (`application/sarif+json` compatible con GitHub Code Scanning).
21. **Auditor de Workflows GitHub Actions y Seguridad CI/CD (`CI001`–`CI006`):** Parser YAML sin dependencias para `.github/workflows/*.yml`; detecta inyecciones de expresiones no confiables en `run:` (`CI001`), actions de terceros sin pinneo a SHA-1 de 40 hex (`CI002`), triggers `pull_request_target` con checkout del PR (`CI003`), permisos `write-all` o ausencia de `permissions:` (`CI004`), jobs sin `timeout-minutes` (`CI005`) y secretos en scripts o falta de `concurrency` en PRs (`CI006`), con puntaje `puntajeSeguridadCi` (0–100), compuerta CI y reporte Markdown.

---

## 🏛️ Arquitectura Modular

```mermaid
flowchart TB
    CLI["CLI Ejecutable (src/cli.js)"] --> Barrel["API Publica (src/index.js)"]
    Barrel --> Gen["generador-datos.js<br/>SHA-256 + Mulberry32 PRNG<br/>Tablas BVA / EP ISTQB"]
    Barrel --> Con["validador-contratos.js<br/>JSON Schema Estricto<br/>Contratos HTTP + Latencia SLO"]
    Barrel --> Est["analizador-estabilidad.js<br/>Playwright JSON & JUnit XML<br/>Flip-Rate + Percentiles P50-P99"]
    Barrel --> Seg["auditor-seguridad-api.js<br/>Vectores OWASP API 2023<br/>Cabeceras HTTP + Anti-Leak SQL/Stack"]
    Barrel --> A11y["auditor-accesibilidad-web.js<br/>WCAG 2.1 AA & Ratios Contraste<br/>Semantica HTML & Formularios"]
    Barrel --> Cob["analizador-cobertura.js<br/>Parser LCOV + Ratchet Gate<br/>Umbrales Criticos & Markdown"]
    Barrel --> Comb["generador-combinatorio.js<br/>Algoritmo IPO Pairwise + Restricciones<br/>Compuerta 2-way, CSV & Markdown"]
    Barrel --> Rend["evaluador-rendimiento.js<br/>Percentiles P50-P99, RPS & Apdex<br/>Presupuesto SLA & Regresiones"]
    Barrel --> Cal["auditor-calidad-tests.js<br/>Lexer JS/TS + Resiliencia 0-100<br/>Tautologias, Flakiness & Gate"]
    Barrel --> Har["auditor-trazas-http.js<br/>Parser HAR 1.2 + N+1 & TTFB<br/>Compresion, Cache & Gate E2E"]
    Barrel --> OpenApi["auditor-openapi.js<br/>OpenAPI 3.x + Resolucion $ref<br/>Seguridad, Drift & Gate CI"]
    Barrel --> I18n["auditor-i18n.js<br/>Catalogos, ICU PluralRules<br/>Placeholders, Tags & Expansion"]
    Barrel --> Priv["auditor-privacidad.js<br/>Secretos, Shannon & PII (Luhn/CURP)<br/>Redactor Seguro & Gate CI"]
    Barrel --> Reg["priorizador-regresion.js<br/>Riesgo, Dependencias & Mochila DP<br/>Presupuesto CI & Gate PR"]
    Barrel --> Net["auditor-resiliencia-red.js<br/>Timeouts, Backoff Jitter & CB<br/>Idempotencia POST & Simulador"]
    Barrel --> Dep["auditor-dependencias.js<br/>Supply Chain DEP001-DEP006<br/>Lockfile, Licencias & Levenshtein"]
    Barrel --> Gql["auditor-graphql.js<br/>Parser SDL + Reglas GQL-001..007<br/>Breaking Changes, Depth & Gate CI"]
    Barrel --> Mig["auditor-migraciones.js<br/>Migraciones SQL/JS MIG001-MIG006<br/>Rollback, Locks & Gate CI"]
    Barrel --> Sql["auditor-sql-migraciones.js<br/>Lexer SQL + Reglas SQL001-SQL007<br/>DDL Locks, Rollback & Gate CI"]
    Barrel --> Int["auditor-integral.js<br/>Orquestador Multi-Pilar + SARIF 2.1.0<br/>Puntaje Ponderado & Gate CI"]
    Barrel --> Ci["auditor-configuracion-ci.js<br/>Workflows GitHub Actions CI001-CI006<br/>SHA Pinning, Permisos & Gate CI"]
```

> 📖 **Justificación arquitectónica:** Consulta [`docs/arquitectura/adr-001-contratos-y-datos-deterministas.md`](../docs/arquitectura/adr-001-contratos-y-datos-deterministas.md).

---

## 🚀 Ejecución Rápida

No requiere `npm install` ni descarga de paquetes de terceros:

```bash
cd herramientas-qa

# Ejecutar la suite completa de pruebas unitarias y de integracion CLI
npm test

# Consultar comandos disponibles en la CLI
node src/cli.js --help
```

---

## 💻 Uso por Línea de Comandos (CLI)

```bash
# 1. Generar tabla formal de Valores Limite [1, 200] (prevencion BUG-003 y BUG-004)
node src/cli.js limites-texto --min 1 --max 200

# 2. Generar credenciales deterministas a partir de un ID de corrida de CI
node src/cli.js credenciales --seed "run-98412" --email mixto --password fuerte

# 3. Validar una respuesta HTTP capturada contra el contrato canonico
node src/cli.js validar-contrato --contrato listaTareasPaginada --archivo ./respuesta.json

# 4. Evaluar compuerta de Cero Flakiness sobre un reporte JSON de Playwright o XML JUnit
node src/cli.js analizar-reporte --archivo ./playwright-report.json --max-flaky 0

# 5. Exportar vectores defensivos OWASP API Security Top 10 (2023)
node src/cli.js vectores-owasp --categoria "API1:2023-BOLA"

# 6. Auditar accesibilidad WCAG 2.1 AA de un fragmento o archivo HTML
node src/cli.js auditar-a11y --archivo ./plantilla.html

# 7. Calcular ratio de contraste WCAG y verificar cumplimiento AA / AAA
node src/cli.js calcular-contraste --fg "#3b82f6" --bg "#ffffff" --tamano normal

# 8. Auditar cobertura LCOV, regresiones contra linea base y emitir resumen Markdown
node src/cli.js auditar-cobertura --archivo ./coverage/lcov.info --min-lineas 85 --base ./base-lcov.info --markdown

# 9. Generar matriz minima Pairwise (All-Pairs / IPO) en JSON, CSV o Markdown
node src/cli.js matriz-pairwise --archivo ./modelo-qa.json --formato markdown --semilla "ci-run-2026"

# 10. Auditar cobertura 2-way y restricciones de una suite existente como compuerta CI
node src/cli.js auditar-pares --modelo ./modelo-qa.json --casos ./suite.json --min-cobertura 100 --sin-duplicados

# 11. Evaluar carga HTTP (JSON o CSV estilo k6), Apdex [T, 4T], presupuesto SLA y regresion contra linea base
node src/cli.js evaluar-rendimiento --archivo ./muestras.json --p95-max 250 --apdex-t 200 --base ./base.json --markdown

# 12. Auditar calidad, tautologias, flakiness y resiliencia a mutacion de una suite JS/TS
node src/cli.js auditar-tests --dir ./tests --min-puntaje 85 --markdown

# 13. Auditar trazas HTTP HAR 1.2 (errores, N+1, TTFB, compresion, cache y secretos URL)
node src/cli.js auditar-har --archivo ./e2e-trace.har --max-errores 0 --p95-max 1500 --markdown

# 14. Auditar especificacion OpenAPI 3.x y detectar cambios rupturistas contra version base
node src/cli.js auditar-openapi --archivo ./openapi.json --base ./openapi-base.json --min-puntaje 85 --markdown

# 15. Auditar catalogos i18n JSON (claves faltantes, placeholders, plurales ICU, etiquetas y expansion visual UI)
node src/cli.js auditar-i18n --base ./locales/en.json --dir ./locales --min-puntaje 85 --markdown

# 16. Auditar privacidad, secretos, PII (Luhn/CURP/RFC/IBAN/SSN) y fugas en logs, o redactar archivos sensibles
node src/cli.js auditar-privacidad --dir ./src --min-puntaje 85 --markdown
node src/cli.js auditar-privacidad --archivo ./logs-app.txt --redactar --estilo-redaccion etiqueta

# 17. Priorizar suite de regresion por riesgo dentro de presupuesto de tiempo CI
node src/cli.js priorizar-regresion --inventario ./tests-inventario.json --cambios ./git-diff.txt --dependencias ./deps.json --presupuesto-ms 30000 --estrategia optimo --markdown

# 18. Auditar resiliencia de red en clientes HTTP/politicas y simular backoff + jitter determinista
node src/cli.js auditar-resiliencia-red --dir ./src --simular-backoff --semilla "ci-2026" --markdown
node src/cli.js auditar-resiliencia-red --simular-backoff --intentos 5 --clientes 50 --semilla "ci-2026" --markdown

# 19. Auditar dependencias y supply chain (DEP001-DEP006) con licencias, lockfile y compuerta CI
node src/cli.js auditar-dependencias --ruta . --licencias-prohibidas GPL-3.0,AGPL-3.0 --puntaje-minimo 85 --formato markdown --compuerta

# 20. Auditar contratos GraphQL SDL, seguridad de consultas y breaking changes contra esquema base (GQL-001 a GQL-007)
node src/cli.js auditar-graphql --esquema ./schema.graphql --esquema-base ./schema-base.graphql --consulta ./query.graphql --profundidad-maxima 6 --max-aliases 10 --puntaje-minimo 85 --formato markdown --salida ./reporte-graphql.md

# 21. Auditar migraciones SQL y seguridad DDL (SQL001-SQL007) en archivo o directorio con compuerta CI
node src/cli.js auditar-sql --ruta ./migrations --motor postgres --requerir-rollback --verificar-secuencia --puntaje-minimo 85 --formato markdown --compuerta

# 22. Ejecutar auditoria integral multi-pilar con compuerta CI y exportar SARIF 2.1.0 para GitHub Code Scanning
node src/cli.js auditar-integral --ruta . --compuerta --formato sarif --salida ./qa-results.sarif

# 23. Auditar workflows GitHub Actions (CI001-CI006) con compuerta CI y reporte Markdown
node src/cli.js auditar-ci --dir ./.github/workflows --min-puntaje 85 --markdown
```

---

## 🧩 Uso Programático (ES Modules)

```javascript
import {
  crearGeneradorDeterminista,
  generarValoresLimiteTexto,
  generarFronterasNumericasAvanzadas,
  generarVectoresEntradaHostil,
  generarFechasLimiteCalendario,
  validarRespuestaHttp,
  CONTRATOS_GESTOR_TAREAS,
  auditarFugaInformacionError,
  calcularRatioContraste,
  evaluarContrasteWcag,
  auditarAccesibilidadHtml,
  generarMatrizPairwise,
  evaluarCompuertaCombinatoria,
  evaluarPresupuestoRendimiento,
  compararRendimientoContraLineaBase,
  formatearReporteRendimientoMarkdown,
  auditarCodigoTests,
  evaluarCompuertaCalidadTests,
  formatearResumenCalidadTestsMarkdown,
  auditarTrazasHttp,
  evaluarCompuertaTrazasHttp,
  formatearReporteTrazasHttpMarkdown,
  evaluarCompuertaOpenApi,
  formatearReporteOpenApiMarkdown,
  auditarCatalogoI18n,
  evaluarCompuertaI18n,
  formatearReporteI18nMarkdown,
  auditarTextoPrivacidad,
  redactarTextoSensible,
  evaluarCompuertaPrivacidad,
  formatearReportePrivacidadMarkdown,
  priorizarSuiteRegresion,
  evaluarCompuertaRegresion,
  formatearReporteRegresionMarkdown,
  auditarCodigoResilienciaRed,
  simularBackoffJitters,
  evaluarCompuertaResilienciaRed,
  formatearReporteResilienciaRedMarkdown,
  auditarDirectorioDependencias,
  evaluarCompuertaDependencias,
  formatearReporteDependenciasMarkdown,
  auditarEsquemaGraphql,
  auditarConsultaGraphql,
  compararEsquemasGraphql,
  evaluarCompuertaGraphql,
  formatearReporteGraphqlMarkdown,
  auditarSqlMigracion,
  auditarDirectorioSql,
  evaluarCompuertaSqlMigraciones,
  formatearReporteSqlMigracionesMarkdown,
  auditarProyectoIntegral,
  generarReporteSarif,
  evaluarCompuertaIntegral,
  formatearReporteIntegralMarkdown,
} from './src/index.js';

const rng = crearGeneradorDeterminista('semilla-reproducible-2026');
const fronterasTitulo = generarValoresLimiteTexto({ min: 1, max: 200 });
const fronterasMonto = generarFronterasNumericasAvanzadas({ min: 0, max: 5000, permitirDecimales: true });
const vectoresHostiles = generarVectoresEntradaHostil({ maxLongitud: 200, categorias: ['unicode', 'inyeccion'] });
const fechasLimite = generarFechasLimiteCalendario({ anioBase: 2026, zonaHoraria: 'America/Mazatlan' });

const veredictoContrato = validarRespuestaHttp(
  {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
    tiempoMs: 24,
    cuerpo: {
      id: rng.enteroEntre(1, 500),
      title: fronterasTitulo.find((c) => c.id === 'en-maximo').valor,
      done: false,
      created_at: '2026-11-02T09:30:00Z',
    },
  },
  CONTRATOS_GESTOR_TAREAS.tareaIndividual
);

const veredictoSeguridad = auditarFugaInformacionError({
  status: 401,
  cuerpo: { error: 'Token invalido o expirado' },
});

// Evaluacion de contraste WCAG 2.1 (Texto normal AA >= 4.5:1, AAA >= 7:1)
const { ratio, pasaAA, pasaAAA } = evaluarContrasteWcag('#1e3a8a', '#ffffff', false);

// Auditoria semantica HTML y de formularios
const veredictoA11y = auditarAccesibilidadHtml(`
  <html lang="es">
    <body>
      <h1>Gestor de Calidad</h1>
      <button aria-label="Guardar cambios">💾</button>
      <label for="titulo">Título de tarea</label>
      <input id="titulo" type="text" />
    </body>
  </html>
`);

// Diseno combinatorio Pairwise (IPO) con restricciones declarativas y compuerta 2-way
const modeloMatriz = {
  navegador: ['chromium', 'firefox', 'safari'],
  so: ['linux', 'windows', 'macos'],
  tema: ['claro', 'oscuro'],
};
const restricciones = [
  { navegador: 'safari', so: 'linux' },
  { navegador: 'safari', so: 'windows' },
];
const matriz = generarMatrizPairwise(modeloMatriz, { restricciones, semilla: 'ci-2026' });
const compuertaPares = evaluarCompuertaCombinatoria(modeloMatriz, matriz.casos, { restricciones });

// Evaluacion de carga, latencia P95/P99, Apdex [T, 4T] y regresion contra linea base
const compuertaPerf = evaluarPresupuestoRendimiento(
  {
    latenciasMs: [95, 110, 140, 180, 220],
    statusHttp: [200, 200, 200, 200, 200],
    timestampMs: [0, 100, 200, 300, 400],
  },
  { maxP95Ms: 250, minApdex: 0.9, umbralSatisfaccionMs: 200 }
);
const diffPerf = compararRendimientoContraLineaBase(compuertaPerf.metricas, [100, 115, 130, 150, 190], {
  umbralSatisfaccionMs: 200,
});
const reporteMd = formatearReporteRendimientoMarkdown({
  ...compuertaPerf,
  comparativaBase: diffPerf,
});

// Auditoria estatica de calidad y resiliencia a mutacion de pruebas JS/TS
const reporteCalidad = auditarCodigoTests(`
  describe('Modulo Pagos', () => {
    it('calcula total exacto', () => {
      assert.equal(calcularTotal(100, 2), 200);
    });
  });
`);
const compuertaTests = evaluarCompuertaCalidadTests(reporteCalidad, { minPuntaje: 85 });
const resumenTestsMd = formatearResumenCalidadTestsMarkdown(compuertaTests);

// Auditoria de trazas HTTP HAR 1.2 y cuellos de botella E2E
const compuertaHar = evaluarCompuertaTrazasHttp(harCapturado, { maxErroresHttp: 0, maxP95Ms: 1200 });
const reporteHarMd = formatearReporteTrazasHttpMarkdown(compuertaHar);

// Auditoria de especificaciones OpenAPI 3.x y deteccion de cambios rupturistas
const compuertaOpenApi = evaluarCompuertaOpenApi(specCandidata, {
  base: specBase,
  minPuntaje: 85,
  maxRupturistas: 0,
});
const reporteOpenApiMd = formatearReporteOpenApiMarkdown(compuertaOpenApi);

// Auditoria i18n de catalogos, placeholders, plurales ICU y expansion visual UI
const reporteI18n = auditarCatalogoI18n(catalogoBaseEn, catalogoEs, {
  localeBase: 'en',
  localeDestino: 'es',
  maxRatioExpansion: 1.6,
});
const compuertaI18n = evaluarCompuertaI18n(reporteI18n, { minCoberturaPorc: 100, minPuntaje: 85 });
const reporteI18nMd = formatearReporteI18nMarkdown(compuertaI18n);

// Auditoria de privacidad, secretos, PII (Luhn/CURP/RFC/IBAN) y redaccion segura
const compuertaPrivacidad = evaluarCompuertaPrivacidad({ directorio: './src' }, { minPuntaje: 85, maxCriticas: 0 });
const reportePrivacidadMd = formatearReportePrivacidadMarkdown(compuertaPrivacidad);
const textoSeguro = redactarTextoSensible('contacto: usuario@empresa.mx', { estilo: 'etiqueta' });

// Priorizacion de regresion basada en riesgo y presupuesto de tiempo CI
const planRegresion = priorizarSuiteRegresion(inventarioPruebas, {
  cambios: ['src/auth.js'],
  dependencias: { 'src/pagos.js': ['src/auth.js'] },
  presupuestoMs: 30000,
  estrategia: 'optimo',
});
const compuertaRegresion = evaluarCompuertaRegresion(planRegresion, { minCoberturaRiesgoPorc: 80 });
const reporteRegresionMd = formatearReporteRegresionMarkdown(compuertaRegresion);

// Auditoria de resiliencia de red (timeouts, backoff jitter, idempotencia y circuit-breaker)
const compuertaRed = evaluarCompuertaResilienciaRed({ directorio: './src' }, { minPuntaje: 85, maxCriticas: 0 });
const simBackoff = simularBackoffJitters({ intentos: 5, baseMs: 100, maxMs: 5000, semilla: 'ci-2026' });
const reporteRedMd = formatearReporteResilienciaRedMarkdown({ ...compuertaRed, simulacionBackoff: simBackoff });

// Auditoria de dependencias y supply chain (DEP001-DEP006: lifecycle scripts, lockfile, licencias y typosquatting)
const reporteDeps = auditarDirectorioDependencias('.', { licenciasProhibidas: ['GPL-3.0', 'AGPL-3.0'] });
const compuertaDeps = evaluarCompuertaDependencias(reporteDeps, { puntajeMinimo: 85, maxCriticas: 0 });
const reporteDepsMd = formatearReporteDependenciasMarkdown(reporteDeps, compuertaDeps);

// Auditoria de contratos GraphQL SDL, seguridad de consultas y breaking changes (GQL-001 a GQL-007)
const reporteGql = auditarEsquemaGraphql(sdlCandidato, {
  esquemaBase: sdlBase,
  consulta: consultaProduccion,
  profundidadMaxima: 6,
  maxAliases: 10,
});
const compuertaGql = evaluarCompuertaGraphql(reporteGql, { puntajeMinimo: 85, maxCriticos: 0, maxAltos: 0 });
const reporteGqlMd = formatearReporteGraphqlMarkdown(reporteGql, compuertaGql);

// Auditoria estatica de migraciones SQL y seguridad DDL (SQL001-SQL007)
const reporteSql = auditarDirectorioSql('./migrations', {
  motor: 'postgres',
  requerirRollback: true,
  verificarSecuencia: true,
});
const compuertaSql = evaluarCompuertaSqlMigraciones(reporteSql, {
  puntajeMinimo: 85,
  maxHallazgosCriticos: 0,
  maxHallazgosAltos: 0,
});
const reporteSqlMd = formatearReporteSqlMigracionesMarkdown(reporteSql, compuertaSql);

// Orquestador integral multi-pilar y exportacion SARIF 2.1.0
const reporteIntegral = auditarProyectoIntegral('./mi-proyecto');
const compuertaIntegral = evaluarCompuertaIntegral(reporteIntegral, { minPuntajeGlobal: 85 });
const reporteSarif = generarReporteSarif(compuertaIntegral);
const reporteIntegralMd = formatearReporteIntegralMarkdown(compuertaIntegral);

// Auditoria de workflows GitHub Actions (CI001-CI006)
const reporteCi = auditarDirectorioWorkflowsCi('./.github/workflows');
const compuertaCi = evaluarCompuertaWorkflowCi(reporteCi, { minPuntaje: 85, maxCriticas: 0, maxAltas: 0 });
const reporteCiMd = formatearReporteWorkflowCiMarkdown(compuertaCi);
```

---

## 🧪 Cobertura de Pruebas (`node:test`)

| Archivo de Prueba | Módulos y Reglas Verificadas |
|---|---|
| `tests/generador-datos.test.js` | Reproducibilidad PRNG por semilla, formato RFC 4122 UUIDv4, fronteras exactas de texto/enteros, fronteras numéricas IEEE-754, vectores hostiles sanitizados, límites bisiestos/zona horaria (`America/Mazatlan`) y fixtures de regresión (`BUG-001`, `BUG-003`, `BUG-004`, `BUG-005`, `BUG-007`). |
| `tests/validador-contratos.test.js` | Tipado estricto (`integer` vs `boolean` en `BUG-006`), `additionalProperties: false`, formatos (`jwt`, `uuid`, `email`, `iso-date-time`), códigos HTTP, `204` vacío y SLO de latencia. |
| `tests/analizador-estabilidad.test.js` | Interpolación de percentiles $P50\text{–}P99$, normalización recursiva de suites Playwright y JUnit XML, detección de *flip-rate* multicorrida y compuertas CI. |
| `tests/auditor-seguridad-api.test.js` | Inmutabilidad de las 5 categorías OWASP API 2023, evaluación de cabeceras HTTP/CORS/HSTS y detección de fugas de trazas V8 y errores `SQLITE_ERROR`. |
| `tests/auditor-accesibilidad-web.test.js` | Algoritmo WCAG 2.1 de luminancia relativa y ratio de contraste, validación AA/AAA (normal y grande), detección de `<img>` sin `alt`, `<input>` sin etiqueta/`aria-label`, saltos de jerarquía en encabezados `<h1>`-`<h6>`, falta de atributo `lang` y enlaces vacíos o ambiguos. |
| `tests/analizador-cobertura.test.js` | Parser LCOV detallado y resumido, agrupación de rangos descubiertos, evaluación ponderada global con umbrales en rutas críticas, comparativa anti-regresión contra línea base y formateo Markdown. |
| `tests/generador-combinatorio.test.js` | Normalización con tipado estricto, algoritmo IPO Pairwise (matrices simétricas, asimétricas y casos límite), solver de restricciones declarativas/predicados/acopladas, casos semilla, auditoría 2-way, compuerta CI y exportadores Markdown/CSV RFC 4180. |
| `tests/evaluador-rendimiento.test.js` | Parsing normalizado de muestras JSON, formatos columnares (`latenciasMs`, `statusHttp`, `timestampMs`), NDJSON y CSV k6; percentiles P50–P99 vía `calcularPercentil`, dispersión (desviación estándar y CV), RPS, Apdex `[T, 4T]` con fallos HTTP frustrados, compuerta SLA, regresiones contra línea base y reporte Markdown. |
| `tests/auditor-calidad-tests.test.js` | Tokenizador JS/TS resiliente a comentarios/cadenas/regex/plantillas, extracción de bloques y alcances, detección de aserciones vacías, `expect()` sin matcher, tautologías triviales, pruebas omitidas/exclusivas, títulos duplicados, riesgos de *flakiness* sin mock, puntaje de resiliencia, auditoría recursiva de directorios, compuerta CI y reporte Markdown. |
| `tests/auditor-trazas-http.test.js` | Parser HAR 1.2 y normalización de entradas de red, cálculo de percentiles $P50\text{–}P99$, detección de errores `4xx`/`5xx`/`status 0`, llamadas duplicadas N+1 en ventana temporal, payloads sin compresión, activos estáticos sin caché, TTFB lento, contenido mixto HTTP/HTTPS, cadenas de redirección, secretos en query URL, compuerta CI y reporte Markdown. |
| `tests/auditor-openapi.test.js` | Parser OpenAPI 3.x y resolución `$ref` local con detección de ciclos, auditoría de mutaciones sin seguridad, parámetros sin `schema`, `operationId` duplicado, esquemas laxos, detección de *breaking changes* contra versión base, compuerta CI y reporte Markdown. |
| `tests/auditor-i18n.test.js` | Aplanado seguro de catálogos JSON anidados, extracción de placeholders (`{{var}}`, `{0}`, `%s`, `%{var}`, `${var}`, `%1$s`), parser ICU `plural`/`select`/`selectordinal` con validación de categorías por locale vía `Intl.PluralRules`, paridad HTML/Markdown, control de expansión visual UI, auditoría multi-locale, compuerta CI y reporte Markdown. |
| `tests/auditor-privacidad.test.js` | Validadores de entropía Shannon, tarjetas vía Luhn, CURP con dígito RENAPO, RFC e IBAN Mod-97; detección de llaves PEM, tokens de nube, URIs con credenciales, JWT/Bearer, asignaciones literales y fugas en logs; allowlists/supresiones `privacidad-ignore`, redacción segura (`etiqueta`, `mascara`, `hash`), escaneo recursivo de directorios omitiendo binarios, compuerta CI y reporte Markdown. |
| `tests/priorizador-regresion.test.js` | Normalización de inventarios y diffs (`git diff --name-only`), puntuación de riesgo (impacto directo, grafo transitivo de dependencias con ciclos, criticidad, fallos recientes y *flakiness*), estrategias `eficiencia`, `riesgo` y `optimo` (mochila 0/1 DP), compuerta CI y reporte Markdown para PRs. |
| `tests/auditor-resiliencia-red.test.js` | Análisis estático de clientes HTTP (`fetch`, `axios`, `axios.create`, `http.request`, `got`, `ky`) y políticas JSON/JS; reglas de timeouts/AbortController, reintentos infinitos o excesivos, backoff sin jitter, `POST`/`PATCH` sin `Idempotency-Key`, *circuit breaker* y *fallback*; supresiones `resiliencia-ignore`, escaneo de directorios, simulador determinista `simularBackoffJitters`, compuerta CI y reporte Markdown. |
| `tests/auditor-dependencias.test.js` | Catálogo inmutable `DEP001`–`DEP006`, distancia exacta de Levenshtein, scripts de ciclo de vida riesgosos y `hasInstallScript`, rangos de versión inseguros y Git sin SHA, integridad/sincronización semver de `package-lock.json` (v1/v3), políticas de licencias SPDX, higiene del manifiesto, detección de *typosquatting*, escaneo de directorios, compuerta CI, reporte Markdown e integración CLI `auditar-dependencias`. |
| `tests/auditor-graphql.test.js` | Catálogo inmutable `GQL-001`–`GQL-007`, parser SDL ligero (`type`/`input`/`enum`/`interface`/`union`/`scalar`/`extend`/directivas/descripciones), paginación en listas, autorización en mutaciones y campos sensibles, `@deprecated` sin `reason`, auditoría de consultas (profundidad máxima, *alias batching*, ciclos en fragmentos e introspección `__schema`/`__type`), detector determinista de *breaking changes*, compuerta CI, reporte Markdown e integración CLI `auditar-graphql` (códigos `0`/`1`/`2`). |
| `tests/auditor-migraciones.test.js` | Catálogo `MIG001`–`MIG006`, detección de DDL destructivo, bloqueos sin `CONCURRENTLY`, ausencia de rollback `-- down`/`down()`, estrechamiento de tipos, colisiones de versión, compuerta CI y CLI `auditar-migraciones`. |
| `tests/auditor-sql-migraciones.test.js` | Catálogo inmutable `SQL001`–`SQL007`, divisor léxico SQL consciente de comillas/comentarios/*dollar-quotes* y secciones `UP`/`DOWN`, operaciones destructivas, `ADD COLUMN NOT NULL` sin `DEFAULT`, `CREATE INDEX` sin `CONCURRENTLY` por motor, `ALTER/MODIFY COLUMN`, `UPDATE`/`DELETE` sin `WHERE`, transacciones/rollback, credenciales DDL redactadas, supresiones `qa-sql-ignore`, escaneo de directorio con secuencia de versiones, compuerta CI, reporte Markdown e integración CLI `auditar-sql`. |
| `tests/auditor-integral.test.js` | Catálogo `PILARES_AUDITORIA`, normalización heterogénea de hallazgos y rutas Windows/POSIX, mapeo de severidad y huellas SHA-256 SARIF 2.1.0, orquestación multi-pilar en proyectos mixtos (incluyendo `.github/workflows` vía `configuracion-ci`), integración de reportes externos (GraphQL), compuerta integral (`minPuntajeGlobal`, `pilaresObligatorios`, `puntajeMinimoPorPilar`) y formato Markdown. |
| `tests/auditor-configuracion-ci.test.js` | Catálogo `REGLAS_CI_WORKFLOW` (`CI001`–`CI006`) con metadatos `nombre`/`categoria`, parser YAML sin dependencias para workflows GitHub Actions, inyección en `run:`, actions sin SHA-1 de 40 hex, `pull_request_target` con checkout del PR, permisos `write-all`/ausentes, jobs sin `timeout-minutes`, secretos/concurrency, filtrado `reglasDesactivadas`, `baseDir` relativo, escaneo de directorio, compuerta CI y reporte Markdown. |
| `tests/cli.test.js` | Pruebas de integración en subproceso real (`execFileSync`) verificando salida JSON/CSV/Markdown/SARIF y códigos de salida POSIX (`0` aprobado / `1` bloqueado) para todos los subcomandos, incluyendo `auditar-a11y`, `calcular-contraste`, `auditar-cobertura`, `matriz-pairwise`, `auditar-pares`, `evaluar-rendimiento`, `auditar-tests`, `auditar-har`, `auditar-openapi`, `auditar-i18n`, `auditar-privacidad`, `priorizar-regresion`, `auditar-resiliencia-red`, `auditar-migraciones`, `auditar-integral` y `auditar-ci`. |

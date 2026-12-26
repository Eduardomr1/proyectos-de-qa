# Portafolio de Ingeniería QA (`herramientas-qa`)

Suite de ingeniería de calidad sin dependencias externas para auditoría determinista de contratos, seguridad, rendimiento, accesibilidad, estabilidad, privacidad, resiliencia y arquitectura de pruebas.

## Language

### Auditoría y Gobernanza

**Pilar QA**:
Cada auditor o generador especializado de la suite enfocado en una dimensión de calidad independiente (valores límite, pairwise, contratos HTTP/OpenAPI/GraphQL, flakiness, OWASP, WCAG, LCOV, rendimiento, calidad de tests, trazas HAR, i18n, privacidad, resiliencia de red, dependencias, migraciones, configuración CI o auditoría integral).
_Avoid_: Módulo, plugin, herramienta, script

**Regla de Auditoría**:
Una verificación determinista catalogada con código prefijado (como `SEC`, `PRIV`, `DEP`, `GQL`, `MIG`, `CI`) y severidad explícita (`critico`, `alto`, `medio`, `bajo`).
_Avoid_: Chequeo, validación, lint

**Hallazgo**:
Una desviación concreta detectada por una **Regla de Auditoría** sobre un artefacto bajo evaluación, con ubicación, severidad, evidencia redactada y recomendación accionable.
_Avoid_: Error, bug, alerta, incidencia

**Compuerta CI**:
Evaluación binaria de aprobación o rechazo (`aprobada`) que confronta los **Hallazgos**, severidades y puntaje de un reporte contra umbrales configurados para bloquear integraciones defectuosas.
_Avoid_: Quality gate, filtro, validación final

**Auditoría Integral**:
Ejecución orquestada de múltiples **Pilares QA** sobre un proyecto completo que unifica hallazgos, calcula un veredicto global y exporta resultados en JSON, Markdown o **Reporte SARIF**.
_Avoid_: Escaneo total, suite maestra

**Reporte SARIF**:
Representación interoperable (SARIF 2.1.0) de **Hallazgos** de uno o varios **Pilares QA** consumible por GitHub Code Scanning y tableros de seguridad.
_Avoid_: Reporte JSON, salida CI

### Pruebas y Resiliencia

**Caso Pairwise**:
Combinación mínima de parámetros generada para cubrir el 100% de los pares válidos de valores de entrada respetando restricciones de dominio.
_Avoid_: Matriz de prueba, permutación

**Flakiness**:
Inestabilidad intermitente de un caso de prueba que alterna entre aprobación y fallo sin cambios de código, cuantificada por tasa de reintentos y *flip-rate* entre corridas.
_Avoid_: Inestabilidad, fallo aleatorio

**Deriva de Contrato**:
Incompatibilidad o cambio destructivo (*breaking change*) entre una especificación base (OpenAPI, JSON Schema o GraphQL SDL) y una versión candidata o respuesta HTTP observada.
_Avoid_: Diferencia de esquema, regresión de API

**Línea Base**:
Referencia histórica de cobertura, rendimiento o **Hallazgos** usada por compuertas *ratchet* para impedir regresiones sin exigir corregir deuda heredada de golpe.
_Avoid_: Snapshot, histórico, referencia

# 0001: Contrato Declarativo de Pilares QA, Scoring Ponderado y Derivación SARIF 2.1.0

`herramientas-qa` creció a 21 **Pilares QA** (24 subcomandos CLI), lo que había concentrado en `auditor-integral.js` y `cli.js` lógica duplicada de despacho por `switch`, verificación de aplicabilidad por directorio, construcción de descriptores de **Reporte SARIF** y texto de ayuda CLI. Decidimos centralizar el contrato de los 21 **Pilares QA** en un registro declarativo e inmutable (`src/registro-pilares.js`) y extraer la normalización y exportación **SARIF 2.1.0** a `src/sarif.js`, de modo que la **Auditoría Integral**, el catálogo de **Reglas de Auditoría**, los pesos de puntaje global y la ayuda CLI se deriven desde una sola fuente de verdad.

## Considered Options

- **Mantener `switch` manual en `auditor-integral.js` y ayuda estática en `cli.js`**: rechazado porque cada nuevo **Pilar QA** obligaba a editar 4 puntos distintos con riesgo de deriva entre comandos, reglas SARIF y aplicabilidad de directorio.
- **Carga dinámica de archivos desde disco (`readdir` + `import()` dinámico)**: rechazado porque rompe el determinismo estático sin dependencias externas, dificulta el análisis estático y oculta errores de contrato hasta tiempo de ejecución.
- **Registro declarativo estático e inmutable (`REGISTRO_PILARES`) con adaptadores por pilar** *(elegida)*: preserva cero dependencias externas, mantiene compatibilidad total con `PILARES_AUDITORIA` y `PILARES_DIRECTORIO_DEFECTO`, y permite verificar por pruebas la paridad 1-a-1 con `COMANDOS_CLI`.

## Consequences

- Incorporar un nuevo **Pilar QA** (p. ej. el pilar #22) solo requiere declarar su descriptor en `REGISTRO_PILARES` (id, categoría, peso por defecto, `campoPuntaje`, `reglas`, `verificarAplicabilidad`, `ejecutarDirectorio` y `comandosCli`) y registrar su handler en `COMANDOS_CLI`.
- El puntaje global ponderado en `auditarProyectoIntegral` se calcula exclusivamente sobre pilares con `estado: 'evaluado'` y `peso > 0`, omitiendo de forma uniforme los pilares sin artefactos aplicables sin penalizar el veredicto de la **Compuerta CI**.
- `src/sarif.js` resuelve los metadatos de cada **Regla de Auditoría** contra `REGISTRO_PILARES`, desacoplando la emisión de **Reporte SARIF 2.1.0** del orquestador integral mientras `src/auditor-integral.js` re-exporta las funciones públicas para compatibilidad retroactiva.

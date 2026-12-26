export {
  derivarEstadoSemilla,
  crearGeneradorDeterminista,
  generarValoresLimiteTexto,
  generarValoresLimiteEntero,
  generarFronterasNumericasAvanzadas,
  generarVectoresEntradaHostil,
  generarFechasLimiteCalendario,
  generarCredencialesPrueba,
  generarPayloadTarea,
} from './generador-datos.js';

export {
  detectarTipoJson,
  validarEsquema,
  validarRespuestaHttp,
  CONTRATOS_GESTOR_TAREAS,
} from './validador-contratos.js';

export {
  calcularPercentil,
  normalizarReportePlaywright,
  parsearReporteJUnitXml,
  analizarEstabilidadSuite,
  evaluarCompuertaCalidad,
} from './analizador-estabilidad.js';

export {
  obtenerVectoresOwasp,
  auditarCabecerasSeguridadHttp,
  auditarFugaInformacionError,
} from './auditor-seguridad-api.js';

export {
  hexARgb,
  calcularLuminanciaRelativa,
  calcularRatioContraste,
  evaluarContrasteWcag,
  auditarAccesibilidadHtml,
} from './auditor-accesibilidad-web.js';

export {
  agruparRangosLineas,
  parsearLcov,
  calcularResumenCobertura,
  evaluarCompuertaCobertura,
  compararCoberturaContraLineaBase,
  formatearResumenCoberturaMarkdown,
} from './analizador-cobertura.js';

export {
  normalizarModeloCombinatorio,
  validarRestriccionesCaso,
  generarMatrizPairwise,
  evaluarCoberturaPares,
  evaluarCompuertaCombinatoria,
  formatearMatrizCombinatoriaMarkdown,
  formatearMatrizCombinatoriaCsv,
} from './generador-combinatorio.js';

export {
  parsearMuestrasRendimiento,
  calcularApdex,
  analizarRendimiento,
  evaluarPresupuestoRendimiento,
  compararRendimientoContraLineaBase,
  formatearReporteRendimientoMarkdown,
} from './evaluador-rendimiento.js';

export {
  REGLAS_CALIDAD_TESTS,
  tokenizarCodigoTest,
  extraerBloquesPruebas,
  auditarCodigoTests,
  auditarArchivoTests,
  auditarDirectorioTests,
  evaluarCompuertaCalidadTests,
  formatearResumenCalidadTestsMarkdown,
} from './auditor-calidad-tests.js';

export {
  REGLAS_TRAZAS_HTTP,
  parsearTrazaHttp,
  auditarTrazasHttp,
  evaluarCompuertaTrazasHttp,
  formatearReporteTrazasHttpMarkdown,
} from './auditor-trazas-http.js';

export {
  REGLAS_I18N,
  aplanarCatalogoI18n,
  extraerPlaceholdersI18n,
  extraerEtiquetasFormatoI18n,
  auditarCatalogoI18n,
  auditarMultiplesLocalesI18n,
  evaluarCompuertaI18n,
  formatearReporteI18nMarkdown,
} from './auditor-i18n.js';

export {
  REGLAS_OPENAPI,
  METODOS_HTTP_OPENAPI,
  METODOS_MUTANTES_OPENAPI,
  resolverReferenciaLocal,
  resolverEsquemaOpenApi,
  parsearEspecificacionOpenApi,
  auditarEspecificacionOpenApi,
  compararEspecificacionesOpenApi,
  evaluarCompuertaOpenApi,
  formatearReporteOpenApiMarkdown,
} from './auditor-openapi.js';

export {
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
} from './auditor-privacidad.js';

export {
  REGLAS_CRITICIDAD_REGRESION,
  PESOS_RIESGO_POR_DEFECTO,
  normalizarInventarioPruebas,
  normalizarCambiosDiff,
  calcularPuntajeRiesgoPrueba,
  priorizarSuiteRegresion,
  evaluarCompuertaRegresion,
  priorizarDesdeArchivos,
  formatearReporteRegresionMarkdown,
} from './priorizador-regresion.js';

export {
  REGLAS_RESILIENCIA_RED,
  ESTRATEGIAS_BACKOFF_JITTER,
  auditarPoliticaResilienciaRed,
  auditarCodigoResilienciaRed,
  auditarArchivoResilienciaRed,
  auditarDirectorioResilienciaRed,
  simularBackoffJitters,
  evaluarCompuertaResilienciaRed,
  formatearReporteResilienciaRedMarkdown,
} from './auditor-resiliencia-red.js';

export {
  REGLAS_DEPENDENCIAS,
  calcularDistanciaLevenshtein,
  auditarDependencias,
  auditarDirectorioDependencias,
  evaluarCompuertaDependencias,
  formatearReporteDependenciasMarkdown,
} from './auditor-dependencias.js';

export {
  REGLAS_GRAPHQL,
  ARGUMENTOS_PAGINACION_DEFECTO,
  DIRECTIVAS_AUTORIZACION_DEFECTO,
  parsearEsquemaGraphql,
  auditarEsquemaGraphql,
  auditarConsultaGraphql,
  compararEsquemasGraphql,
  evaluarCompuertaGraphql,
  formatearReporteGraphqlMarkdown,
} from './auditor-graphql.js';

export {
  REGLAS_MIGRACIONES,
  auditarMigracion,
  auditarArchivoMigracion,
  auditarDirectorioMigraciones,
  evaluarCompuertaMigraciones,
  formatearReporteMigracionesMarkdown,
} from './auditor-migraciones.js';

export {
  REGLAS_SQL_MIGRACIONES,
  dividirSentenciasSql,
  auditarSqlMigracion,
  auditarDirectorioSql,
  evaluarCompuertaSqlMigraciones,
  formatearReporteSqlMigracionesMarkdown,
} from './auditor-sql-migraciones.js';

export {
  REGISTRO_PILARES,
  PILARES_AUDITORIA,
  PILARES_DIRECTORIO_DEFECTO,
  obtenerPilar,
  listarPilares,
  buscarMetaRegla,
  ejecutarPilarDirectorio,
  listarComandosCli,
  generarTextoAyudaCli,
} from './registro-pilares.js';

export {
  normalizarSeveridad,
  normalizarHallazgoSarif,
  generarReporteSarif,
} from './sarif.js';

export {
  auditarProyectoIntegral,
  evaluarCompuertaIntegral,
  formatearReporteIntegralMarkdown,
} from './auditor-integral.js';

export {
  REGLAS_CI_WORKFLOW,
  parsearWorkflowYaml,
  auditarWorkflowCi,
  auditarDirectorioWorkflowsCi,
  evaluarCompuertaWorkflowCi,
  formatearReporteWorkflowCiMarkdown,
} from './auditor-configuracion-ci.js';

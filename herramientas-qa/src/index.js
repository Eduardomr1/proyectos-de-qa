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

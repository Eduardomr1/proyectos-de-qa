import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGLAS_GRAPHQL,
  ARGUMENTOS_PAGINACION_DEFECTO,
  DIRECTIVAS_AUTORIZACION_DEFECTO,
  parsearEsquemaGraphql,
  auditarEsquemaGraphql,
  auditarConsultaGraphql,
  compararEsquemasGraphql,
  evaluarCompuertaGraphql,
  formatearReporteGraphqlMarkdown,
} from '../src/index.js';

const RUTA_CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function correrCli(argumentos) {
  try {
    const stdout = execFileSync(process.execPath, [RUTA_CLI, ...argumentos], {
      encoding: 'utf8',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}

const ESQUEMA_LIMPIO = `
directive @auth on FIELD_DEFINITION | OBJECT
directive @requiresRole(role: String!) on FIELD_DEFINITION | OBJECT

"""Raíz de consultas públicas del catálogo."""
type Query {
  """Obtiene un usuario por identificador."""
  user(id: ID!): User
  """Lista paginada de usuarios activos."""
  users(first: Int = 20, after: String): [User!]!
  """Conexión Relay de pedidos."""
  orders(first: Int = 10, after: String): OrderConnection!
}

"""Raíz de mutaciones autenticadas."""
type Mutation {
  """Crea un nuevo pedido para el cliente autenticado."""
  createOrder(input: CreateOrderInput!): Order! @auth
  """Elimina un pedido existente con rol de administrador."""
  deleteOrder(id: ID!): Boolean! @requiresRole(role: "ADMIN")
}

"""Representa un usuario del sistema."""
type User {
  id: ID!
  name: String!
  sessionId: String
  """Lista paginada de pedidos del usuario."""
  orders(limit: Int = 10): [Order!]!
  """Código legacy migrado."""
  legacyCode: String @deprecated(reason: "Usar el campo id en su lugar")
}

"""Pedido comercial confirmado."""
type Order {
  id: ID!
  status: OrderStatus!
  total: Float!
}

"""Conexión paginada de pedidos."""
type OrderConnection {
  edges: [OrderEdge!]!
  totalCount: Int!
}

"""Arista de pedido."""
type OrderEdge {
  cursor: String!
  node: Order!
}

"""Datos de entrada para crear pedidos."""
input CreateOrderInput {
  sku: String!
  quantity: Int! = 1
}

"""Estado del ciclo de vida del pedido."""
enum OrderStatus {
  PENDING
  PAID
  CANCELLED @deprecated(reason: "Usar REFUNDED para cancelaciones cerradas")
}
`;

const CONSULTA_LIMPIA = `
query ObtenerUsuariosYOrdenes($first: Int = 10) {
  users(first: $first) {
    __typename
    id
    name
    ...DatosOrdenes
  }
}

fragment DatosOrdenes on User {
  orders(limit: 5) {
    id
    status
  }
}
`;

describe('auditor-graphql · Catálogo inmutable y validación de entradas', () => {
  it('expone REGLAS_GRAPHQL (GQL-001 a GQL-007) y constantes congeladas', () => {
    assert.ok(Object.isFrozen(REGLAS_GRAPHQL));
    assert.ok(Object.isFrozen(ARGUMENTOS_PAGINACION_DEFECTO));
    assert.ok(Object.isFrozen(DIRECTIVAS_AUTORIZACION_DEFECTO));

    assert.deepEqual(Object.keys(REGLAS_GRAPHQL), [
      'GQL-001',
      'GQL-002',
      'GQL-003',
      'GQL-004',
      'GQL-005',
      'GQL-006',
      'GQL-007',
    ]);

    assert.equal(REGLAS_GRAPHQL['GQL-001'].severidad, 'alto');
    assert.equal(REGLAS_GRAPHQL['GQL-002'].severidad, 'critico');
    assert.equal(REGLAS_GRAPHQL['GQL-003'].severidad, 'medio');
    assert.equal(REGLAS_GRAPHQL['GQL-004'].severidad, 'alto');
    assert.equal(REGLAS_GRAPHQL['GQL-005'].severidad, 'alto');
    assert.equal(REGLAS_GRAPHQL['GQL-006'].severidad, 'critico');
    assert.equal(REGLAS_GRAPHQL['GQL-007'].severidad, 'bajo');

    for (const regla of Object.values(REGLAS_GRAPHQL)) {
      assert.ok(Object.isFrozen(regla));
      assert.equal(typeof regla.id, 'string');
      assert.equal(typeof regla.nombre, 'string');
      assert.equal(typeof regla.categoria, 'string');
      assert.equal(typeof regla.penalizacion, 'number');
      assert.equal(typeof regla.descripcion, 'string');
      assert.equal(typeof regla.sugerencia, 'string');
    }
  });

  it('rechaza entradas inválidas con TypeError, RangeError o SyntaxError', () => {
    assert.throws(() => parsearEsquemaGraphql(''), TypeError);
    assert.throws(() => parsearEsquemaGraphql('   '), TypeError);
    assert.throws(() => parsearEsquemaGraphql(null), TypeError);
    assert.throws(() => parsearEsquemaGraphql('type Roto { id: ID!'), SyntaxError);
    assert.throws(() => parsearEsquemaGraphql('"""sin cerrar'), SyntaxError);
    assert.throws(() => parsearEsquemaGraphql('type A { f: String @dir(x: "salto\nlinea") }'), SyntaxError);
    assert.throws(() => parsearEsquemaGraphql('enum Mal { true }'), SyntaxError);
    assert.throws(() => parsearEsquemaGraphql('desconocido Foo { id: ID }'), SyntaxError);
    assert.throws(() => parsearEsquemaGraphql('type A { a: . }'), SyntaxError);

    assert.throws(() => auditarEsquemaGraphql(123), TypeError);
    assert.throws(() => auditarEsquemaGraphql(ESQUEMA_LIMPIO, 'invalido'), TypeError);

    assert.throws(() => auditarConsultaGraphql(''), TypeError);
    assert.throws(() => auditarConsultaGraphql(null), TypeError);
    assert.throws(() => auditarConsultaGraphql('query { user { id }', {}), SyntaxError);
    assert.throws(() => auditarConsultaGraphql('{ id }', { profundidadMaxima: 0 }), RangeError);
    assert.throws(() => auditarConsultaGraphql('{ id }', { maxAliases: -1 }), RangeError);

    const limpio = auditarEsquemaGraphql(ESQUEMA_LIMPIO);
    assert.throws(() => evaluarCompuertaGraphql(null), TypeError);
    assert.throws(() => evaluarCompuertaGraphql(limpio, { puntajeMinimo: 101 }), RangeError);
    assert.throws(() => evaluarCompuertaGraphql(limpio, { maxCriticos: -1 }), RangeError);
    assert.throws(() => formatearReporteGraphqlMarkdown('invalido'), TypeError);
    assert.throws(() => formatearReporteGraphqlMarkdown(limpio, 'mal'), TypeError);
  });
});

describe('auditor-graphql · Parser SDL (tipos, directivas, descripciones y casos límite)', () => {
  it('parsea type, interface, input, enum, union, scalar, schema, extend, listas anidadas y descripciones', () => {
    const sdl = `
      # Comentario de archivo (no es descripción GraphQL)
      schema {
        query: RootQuery
        mutation: RootMutation
      }

      directive @hasScope(scopes: [String!]!) repeatable on FIELD_DEFINITION | OBJECT

      """Scalar de fecha ISO."""
      scalar DateTime

      """Contrato de entidad identificable."""
      interface Node {
        id: ID!
      }

      """Marca temporal."""
      interface Timestamped {
        createdAt: DateTime!
      }

      """Entidad de recurso con listas anidadas y valores por defecto."""
      type Resource implements Node & Timestamped @hasScope(scopes: ["read:res"]) {
        id: ID!
        createdAt: DateTime!
        matrix(filter: FilterInput = { active: true, tags: ["a", "b"] }): [[Int!]!]!
      }

      extend type Resource {
        extra: String
      }

      """Tipo sin cuerpo que implementa interfaz."""
      type EmptyNode implements Node

      """Entrada de filtrado."""
      input FilterInput {
        active: Boolean = true
        tags: [String!]
      }

      """Unión de resultados."""
      union SearchResult = | Resource | EmptyNode

      """Consultas raíz."""
      type RootQuery {
        search(first: Int = 10): [SearchResult!]!
      }

      """Mutaciones raíz."""
      type RootMutation {
        """Actualiza recurso."""
        updateResource(id: ID!): Resource! @hasScope(scopes: ["write:res"])
      }
    `;

    const ast = parsearEsquemaGraphql(sdl);
    assert.deepEqual(ast.operacionesRaiz, {
      query: 'RootQuery',
      mutation: 'RootMutation',
      subscription: 'Subscription',
    });
    assert.equal(ast.directivasPersonalizadas.length, 1);
    assert.equal(ast.directivasPersonalizadas[0].repeatable, true);
    assert.equal(ast.tipos.DateTime.categoria, 'scalar');
    assert.equal(ast.tipos.Node.categoria, 'interface');
    assert.deepEqual(ast.tipos.Resource.interfaces, ['Node', 'Timestamped']);
    assert.equal(ast.tipos.Resource.campos.length, 4); // incluye campo de `extend type Resource`
    assert.equal(ast.tipos.EmptyNode.campos.length, 0);
    assert.deepEqual(ast.tipos.SearchResult.miembros, ['Resource', 'EmptyNode']);

    const campoMatrix = ast.tipos.Resource.campos.find((c) => c.nombre === 'matrix');
    assert.equal(campoMatrix.tipo.esLista, true);
    assert.equal(campoMatrix.tipo.noNulo, true);
    assert.equal(campoMatrix.tipo.tipoBase, 'Int');
    assert.equal(campoMatrix.tipo.texto, '[[Int!]!]!');
    assert.deepEqual(campoMatrix.argumentos[0].valorPorDefecto.valor, {
      active: true,
      tags: ['a', 'b'],
    });

    // Block string con triple comilla escapada y saltos CRLF
    const sdlCrlf = '"""Doc con \\"""comillas\\""" internas."""\r\ntype Nota {\r\n  id: ID!\r\n}\r\n';
    const astCrlf = parsearEsquemaGraphql(sdlCrlf);
    assert.equal(astCrlf.tipos.Nota.descripcion, 'Doc con """comillas""" internas.');
    assert.equal(astCrlf.tipos.Nota.linea, 2);
  });

  it('otorga 100/100 a un esquema SDL limpio y bien documentado', () => {
    const reporte = auditarEsquemaGraphql(ESQUEMA_LIMPIO);
    assert.equal(reporte.puntajeGraphql, 100);
    assert.equal(reporte.clasificacion, 'excelente');
    assert.equal(reporte.seguro, true);
    assert.equal(reporte.resumenHallazgos.total, 0);
    assert.equal(reporte.esquema.totalMutaciones, 2);
  });
});

describe('auditor-graphql · Reglas SDL (GQL-001, GQL-002, GQL-003, GQL-007)', () => {
  it('GQL-001: detecta listas sin paginación y acepta first, limit, take, pageSize y after', () => {
    const sdl = `
      """Consultas."""
      type Query {
        sinPaginacion: [User!]!
        listaNullable: [String]
        conFirst(first: Int = 20): [User!]!
        conLimit(limit: Int): [User!]!
        conTake(take: Int): [User!]!
        conPageSize(pageSize: Int): [User!]!
        conAfter(after: String): [User!]!
      }
      """Usuario."""
      type User {
        id: ID!
        postsSinLimite: [String!]!
        postsPaginados(first: Int): [String!]!
      }
      """Mutaciones."""
      type Mutation {
        """Devuelve lote creado."""
        bulkCreate: [User!]! @auth
      }
      """Entrada."""
      input BulkInput {
        ids: [ID!]!
      }
    `;

    const reporte = auditarEsquemaGraphql(sdl);
    const gql001 = reporte.hallazgos.filter((h) => h.regla === 'GQL-001');
    assert.equal(gql001.length, 3);
    assert.deepEqual(
      gql001.map((h) => h.ubicacion),
      ['Query.listaNullable', 'Query.sinPaginacion', 'User.postsSinLimite']
    );
    assert.ok(gql001.every((h) => h.severidad === 'alto'));

    // Soporta argumentosPaginacion personalizados y desactivar exención Connection
    const sdlConexion = `
      """Q.""" type Query { items(perPage: Int): [String!]! }
      """C.""" type ItemConnection { edges: [String!]! }
    `;
    const repCustomPag = auditarEsquemaGraphql(sdlConexion, {
      argumentosPaginacion: ['perPage'],
      ignorarTiposConexion: false,
    });
    assert.deepEqual(
      repCustomPag.hallazgos.filter((h) => h.regla === 'GQL-001').map((h) => h.ubicacion),
      ['ItemConnection.edges']
    );
  });

  it('GQL-002: detecta mutaciones y campos sensibles sin autorización, y respeta directivas heredadas e inputs', () => {
    const sdl = `
      """Consultas."""
      type Query {
        publicProfile: User
        adminDashboard: String
        deleteCache: Boolean
        sessionStatus: String
      }

      """Usuario."""
      type User {
        id: ID!
        password: String
        accessToken: String
        clientSecret: String
        ssn: String
        user_ssn: String
        creditCard: String
        secretProtected: String @hasScope(scope: "secrets:read")
      }

      """Panel administrativo protegido a nivel tipo."""
      type AdminPanel @requiresRole(role: "ADMIN") {
        adminLogs: String
        apiToken: String
      }

      """Mutaciones."""
      type Mutation {
        """Mutación sin protección."""
        updateProfile(name: String!): User
        """Mutación sensible sin protección (sin duplicar hallazgo)."""
        deleteUser(id: ID!): Boolean
        """Mutación protegida con @authenticated."""
        rotateSecret: String @authenticated
      }

      """Entrada de login (los campos de input no requieren @auth)."""
      input LoginInput {
        email: String!
        password: String!
      }
    `;

    const reporte = auditarEsquemaGraphql(sdl);
    const gql002 = reporte.hallazgos.filter((h) => h.regla === 'GQL-002');
    const ubicaciones = gql002.map((h) => h.ubicacion);

    assert.deepEqual(ubicaciones, [
      'Mutation.deleteUser',
      'Mutation.updateProfile',
      'Query.adminDashboard',
      'Query.deleteCache',
      'User.accessToken',
      'User.clientSecret',
      'User.creditCard',
      'User.password',
      'User.ssn',
      'User.user_ssn',
    ]);
    assert.ok(gql002.every((h) => h.severidad === 'critico'));
    assert.ok(!ubicaciones.includes('Query.sessionStatus'));
    assert.ok(!ubicaciones.includes('User.secretProtected'));
    assert.ok(!ubicaciones.includes('AdminPanel.adminLogs'));
    assert.ok(!ubicaciones.includes('Mutation.rotateSecret'));
    assert.ok(!ubicaciones.includes('LoginInput.password'));

    // Permite allowlist de mutaciones públicas (ej. login) y directivas personalizadas
    const sdlCustomAuth = `
      """M.""" type Mutation {
        """Login público.""" login(email: String!): String
        """Operación interna.""" syncData: Boolean @guard
      }
    `;
    const repCustomAuth = auditarEsquemaGraphql(sdlCustomAuth, {
      mutacionesPublicas: ['login'],
      directivasAutorizacion: ['guard'],
    });
    assert.equal(repCustomAuth.conteoPorRegla['GQL-002'], 0);
  });

  it('GQL-003: detecta @deprecated sin reason o con reason vacío en campos, argumentos, inputs y enums', () => {
    const sdl = `
      """Consultas."""
      type Query {
        sinReason: String @deprecated
        conParensVacios: String @deprecated()
        conReasonVacio: String @deprecated(reason: "   ")
        conArgObsoleto(oldArg: String @deprecated): String
        correcto: String @deprecated(reason: "Usar campo nuevo")
      }

      """Entrada."""
      input Filtro {
        viejo: String @deprecated(reason: "")
      }

      """Estados."""
      enum Estado {
        ACTIVO
        OBSOLETO @deprecated
        MIGRADO @deprecated(reason: "Usar ACTIVO")
      }
    `;

    const reporte = auditarEsquemaGraphql(sdl);
    const gql003 = reporte.hallazgos.filter((h) => h.regla === 'GQL-003');
    assert.equal(gql003.length, 6);
    assert.deepEqual(
      gql003.map((h) => h.ubicacion),
      [
        'Estado.OBSOLETO',
        'Filtro.viejo',
        'Query.conArgObsoleto(oldArg)',
        'Query.conParensVacios',
        'Query.conReasonVacio',
        'Query.sinReason',
      ]
    );
    assert.ok(gql003.every((h) => h.severidad === 'medio'));
  });

  it('GQL-007: detecta tipos y mutaciones sin bloque de descripción ignorando comentarios #', () => {
    const sdl = `
      # Este comentario NO es una descripción GraphQL
      type Query {
        ping: String
      }

      type Mutation {
        # Tampoco cuenta como descripción
        resetState: Boolean @auth
      }

      enum Rol {
        USER
      }
    `;

    const repPublico = auditarEsquemaGraphql(sdl);
    const gql007 = repPublico.hallazgos.filter((h) => h.regla === 'GQL-007');
    assert.deepEqual(
      gql007.map((h) => h.ubicacion),
      ['Mutation', 'Mutation.resetState', 'Query', 'Rol']
    );
    assert.ok(gql007.every((h) => h.severidad === 'bajo'));

    // Desactivable en esquemas privados
    const repPrivado = auditarEsquemaGraphql(sdl, { esquemaPublico: false });
    assert.equal(repPrivado.conteoPorRegla['GQL-007'], 0);
  });
});

describe('auditor-graphql · Seguridad de Consultas (GQL-004 y GQL-005)', () => {
  it('aprueba consultas saludables, fragmentos en diamante y __typename', () => {
    const consultaDiamante = `
      query PerfilCompleto {
        user {
          __typename
          ...ParteA
          ...ParteB
          ... on Admin {
            role
          }
        }
      }
      fragment ParteA on User { ...Comun }
      fragment ParteB on User { ...Comun }
      fragment Comun on User { id name }
    `;

    const rep = auditarConsultaGraphql(consultaDiamante);
    assert.equal(rep.puntajeGraphql, 100);
    assert.equal(rep.seguro, true);
    assert.equal(rep.metricas.profundidadMaximaDetectada, 2);
    assert.equal(rep.metricas.totalFragmentosRecursivos, 0);
    assert.equal(rep.metricas.totalCamposIntrospeccion, 0);
  });

  it('GQL-004: detecta profundidad excesiva, abuso de aliases (alias batching) y ciclos en fragmentos', () => {
    // 1. Profundidad 7 > 6
    const consultaProfunda = `
      query Profunda {
        a { b { c { d { e { f { g } } } } } }
      }
    `;
    const repProf = auditarConsultaGraphql(consultaProfunda);
    assert.equal(repProf.metricas.profundidadMaximaDetectada, 7);
    assert.equal(repProf.conteoPorRegla['GQL-004'], 1);
    assert.match(repProf.hallazgos[0].detalle, /profundidad 7/i);

    // 2. Abuso de aliases (> 10 por defecto, incluyendo expansión vía fragmento)
    const aliasesBloque = Array.from({ length: 12 }, (_, i) => `u${i}: user(id: ${i}) { id }`).join('\n');
    const repAlias = auditarConsultaGraphql(`query Batch { ${aliasesBloque} }`);
    assert.equal(repAlias.metricas.totalAliases, 12);
    assert.equal(repAlias.conteoPorRegla['GQL-004'], 1);
    assert.match(repAlias.hallazgos[0].detalle, /12 aliases/i);

    // 3. Fragmentos mutuamente recursivos (A -> B -> A) sin loop infinito
    const consultaCiclica = `
      query Ciclica {
        user {
          ...FragA
        }
      }
      fragment FragA on User {
        id
        ...FragB
      }
      fragment FragB on User {
        name
        ...FragA
      }
    `;
    const repCiclo = auditarConsultaGraphql(consultaCiclica);
    assert.equal(repCiclo.metricas.totalFragmentosRecursivos, 1);
    assert.deepEqual(repCiclo.fragmentosRecursivos[0].ciclo, ['FragA', 'FragB', 'FragA']);
    assert.ok(repCiclo.hallazgos.some((h) => h.regla === 'GQL-004' && /recursivo cíclico/i.test(h.detalle)));

    // 4. Shorthand query + alias batching mediante fragmento repetido + auto-ciclo aislado
    const consultaBatchFrag = `
      {
        ...Lote
        ...Lote
        ...Lote
      }
      fragment Lote on Query {
        a1: ping
        a2: ping
        a3: ping
        a4: ping
      }
      fragment AutoCiclo on User {
        ...AutoCiclo
      }
    `;
    const repBatchFrag = auditarConsultaGraphql(consultaBatchFrag);
    assert.equal(repBatchFrag.metricas.totalAliases, 12);
    assert.equal(repBatchFrag.metricas.totalFragmentosRecursivos, 1);
    assert.equal(repBatchFrag.conteoPorRegla['GQL-004'], 2);
  });

  it('GQL-005: detecta __schema y __type (incluso con alias o en fragmentos) y respeta permitirIntrospeccion', () => {
    const consultaIntrospeccion = `
      query DumpSchema {
        meta: __schema {
          types { name }
        }
        ...DetalleTipo
      }
      fragment DetalleTipo on Query {
        __type(name: "User") {
          name
        }
      }
    `;

    const repBloqueada = auditarConsultaGraphql(consultaIntrospeccion);
    assert.equal(repBloqueada.conteoPorRegla['GQL-005'], 2);
    assert.equal(repBloqueada.metricas.totalCamposIntrospeccion, 2);
    assert.ok(repBloqueada.hallazgos.some((h) => h.evidencia === 'meta: __schema'));
    assert.ok(repBloqueada.hallazgos.some((h) => h.evidencia === '__type'));

    const repPermitida = auditarConsultaGraphql(consultaIntrospeccion, { permitirIntrospeccion: true });
    assert.equal(repPermitida.conteoPorRegla['GQL-005'], 0);
    assert.equal(repPermitida.metricas.totalCamposIntrospeccion, 2);
  });
});

describe('auditor-graphql · Detector de Breaking Changes (GQL-006)', () => {
  it('detecta todos los cambios destructivos entre esquema base y candidato', () => {
    const base = `
      interface Node { id: ID! }
      type LegacyType { id: ID! }
      type ChangedKind { x: String }
      enum Role { ADMIN MEMBER GUEST }
      union Entity = User | LegacyType

      input UpdateUserInput {
        email: String
        bio: String
      }

      type User implements Node {
        id: ID!
        name: String!
        score: Int!
        orders(first: Int = 10, filter: String): [String!]!
      }

      type Query {
        user(id: ID!): User
      }
    `;

    const candidato = `
      interface Node { id: ID! }
      input ChangedKind { x: String }
      enum Role { ADMIN MEMBER }
      union Entity = User

      input UpdateUserInput {
        email: String!
        mustProvide: ID!
      }

      type User {
        id: ID!
        name: String
        score: String!
        orders(first: Int!, requiredNew: Boolean!): [String]!
      }

      type Query {
        user(id: ID!): User
      }
    `;

    const diff = compararEsquemasGraphql(base, candidato);
    assert.equal(diff.compatible, false);
    assert.equal(diff.conteoPorRegla['GQL-006'], diff.totalCambiosDestructivos);

    const tiposDetectados = new Set(diff.cambiosDestructivos.map((c) => c.tipo));
    assert.ok(tiposDetectados.has('tipo-eliminado')); // LegacyType
    assert.ok(tiposDetectados.has('categoria-tipo-cambiada')); // ChangedKind
    assert.ok(tiposDetectados.has('valor-enum-eliminado')); // Role.GUEST
    assert.ok(tiposDetectados.has('miembro-union-eliminado')); // Entity.LegacyType
    assert.ok(tiposDetectados.has('interfaz-eliminada')); // User implements Node
    assert.ok(tiposDetectados.has('campo-eliminado')); // UpdateUserInput.bio
    assert.ok(tiposDetectados.has('campo-input-ahora-obligatorio')); // UpdateUserInput.email
    assert.ok(tiposDetectados.has('nuevo-campo-input-obligatorio')); // UpdateUserInput.mustProvide
    assert.ok(tiposDetectados.has('tipo-retorno-incompatible')); // User.name, User.score, User.orders
    assert.ok(tiposDetectados.has('argumento-eliminado')); // User.orders(filter)
    assert.ok(tiposDetectados.has('argumento-ahora-obligatorio')); // User.orders(first) perdió default
    assert.ok(tiposDetectados.has('nuevo-argumento-obligatorio')); // User.orders(requiredNew)
    assert.ok(diff.cambiosDestructivos.every((c) => c.regla === 'GQL-006' && c.severidad === 'critico'));
  });

  it('permite evoluciones compatibles y aditivas sin reportar breaking changes', () => {
    const base = `
      enum Role { ADMIN MEMBER }
      input UserFilter { query: String! }
      type Query {
        user(id: ID!): String
        users(first: Int = 10): [String]
      }
    `;

    const candidato = `
      enum Role { ADMIN MEMBER AUDITOR }
      input UserFilter {
        query: String
        active: Boolean
        limit: Int! = 25
      }
      type AuditLog { id: ID! }
      type Query {
        user(id: ID!, includeInactive: Boolean = false, locale: String): String!
        users(first: Int = 10, after: String): [String!]!
        auditLogs(first: Int = 20): [AuditLog!]!
      }
    `;

    const diff = compararEsquemasGraphql(base, candidato);
    assert.equal(diff.compatible, true);
    assert.equal(diff.totalCambiosDestructivos, 0);
    assert.ok(diff.totalCambiosNoRupturistas >= 6);
    assert.equal(diff.puntajeGraphql, 100);
  });
});

describe('auditor-graphql · Compuerta CI y Reporte Markdown', () => {
  it('evalúa compuerta aprobada/rechazada y formatea Markdown con todos los modos', () => {
    const resLimpio = auditarEsquemaGraphql(ESQUEMA_LIMPIO, {
      esquemaBase: ESQUEMA_LIMPIO,
      consulta: CONSULTA_LIMPIA,
    });
    const gateOk = evaluarCompuertaGraphql(resLimpio, { puntajeMinimo: 90 });
    assert.equal(gateOk.aprobada, true);
    assert.equal(gateOk.violaciones.length, 0);

    const mdOk = formatearReporteGraphqlMarkdown(resLimpio, gateOk);
    const mdOkUnArg = formatearReporteGraphqlMarkdown(gateOk);
    assert.equal(mdOk, mdOkUnArg);
    assert.match(mdOk, /Auditoría GraphQL SDL y Consultas — \*\*APROBADA\*\*/);
    assert.match(mdOk, /100\/100/);
    assert.match(mdOk, /Compatibilidad de contrato:\*\* Compatible/);
    assert.match(mdOk, /No se detectaron incumplimientos/);

    // Escenario fallido combinado (esquema + breaking change + consulta con introspección)
    const sdlBase = `"""Q.""" type Query { user(id: ID!): String! }`;
    const sdlRoto = `type Query { users: [String!]! } type Mutation { deleteAll: Boolean }`;
    const consultaMala = `query Intro { __schema { types { name } } }`;

    const resMalo = auditarEsquemaGraphql(sdlRoto, {
      esquemaBase: sdlBase,
      consulta: consultaMala,
    });
    const gateFail = evaluarCompuertaGraphql(resMalo, {
      puntajeMinimo: 80,
      maxCriticos: 0,
      maxAltos: 0,
    });
    assert.equal(gateFail.aprobada, false);
    assert.ok(gateFail.violaciones.length >= 3);

    const mdFail = formatearReporteGraphqlMarkdown(resMalo, gateFail);
    const mdSoloRes = formatearReporteGraphqlMarkdown(resMalo);
    assert.match(mdFail, /— \*\*RECHAZADA\*\*/);
    assert.match(mdFail, /### Violaciones de Compuerta/);
    assert.match(mdFail, /### Cambios Destructivos \(Breaking Changes\)/);
    assert.match(mdFail, /### Hallazgos Detectados/);
    assert.match(mdFail, /GQL-001/);
    assert.match(mdFail, /GQL-002/);
    assert.match(mdFail, /GQL-005/);
    assert.match(mdFail, /GQL-006/);
    assert.match(mdSoloRes, /— \*\*CON HALLAZGOS\*\*/);
  });
});

describe('auditor-graphql · Integración CLI (auditar-graphql, códigos 0/1/2)', () => {
  it('documenta auditar-graphql en --help y ejecuta escenarios con códigos de salida 0, 1 y 2', () => {
    const ayuda = correrCli(['--help']);
    assert.equal(ayuda.status, 0);
    assert.match(ayuda.stdout, /auditar-graphql/);
    assert.match(ayuda.stdout, /--esquema-base/);
    assert.match(ayuda.stdout, /--profundidad-maxima/);
    assert.match(ayuda.stdout, /--max-aliases/);
    assert.match(ayuda.stdout, /--salida/);

    const dir = mkdtempSync(join(tmpdir(), 'qa-graphql-cli-'));
    try {
      const rutaLimpio = join(dir, 'schema-limpio.graphql');
      const rutaBreaking = join(dir, 'schema-breaking.graphql');
      const rutaConsultaOk = join(dir, 'consulta-ok.graphql');
      const rutaConsultaMala = join(dir, 'consulta-mala.graphql');
      const rutaInvalido = join(dir, 'invalido.graphql');
      const rutaSalidaMd = join(dir, 'reportes', 'graphql-report.md');

      writeFileSync(rutaLimpio, ESQUEMA_LIMPIO, 'utf8');
      writeFileSync(
        rutaBreaking,
        ESQUEMA_LIMPIO.replace('status: OrderStatus!', 'status: String!'),
        'utf8'
      );
      writeFileSync(rutaConsultaOk, CONSULTA_LIMPIA, 'utf8');
      writeFileSync(
        rutaConsultaMala,
        `query Mala { __schema { types { name } } a { b { c { d { e } } } } }`,
        'utf8'
      );
      writeFileSync(rutaInvalido, 'type Roto { id: ', 'utf8');

      // 1. Código 0 (JSON): esquema limpio + base compatible + consulta limpia
      const resOkJson = correrCli([
        'auditar-graphql',
        '--esquema',
        rutaLimpio,
        '--esquema-base',
        rutaLimpio,
        '--consulta',
        rutaConsultaOk,
        '--puntaje-minimo',
        '95',
      ]);
      assert.equal(resOkJson.status, 0);
      const parsedOk = JSON.parse(resOkJson.stdout);
      assert.equal(parsedOk.aprobada, true);
      assert.equal(parsedOk.resultado.puntajeGraphql, 100);
      assert.equal(parsedOk.resultado.comparacion.compatible, true);

      // 2. Código 0 (Markdown + --salida): guarda reporte en disco
      const resOkMd = correrCli([
        'auditar-graphql',
        '--esquema',
        rutaLimpio,
        '--formato',
        'markdown',
        '--salida',
        rutaSalidaMd,
      ]);
      assert.equal(resOkMd.status, 0);
      assert.match(resOkMd.stdout, /Auditoría GraphQL SDL y Consultas — \*\*APROBADA\*\*/);
      const archivoEscrito = readFileSync(rutaSalidaMd, 'utf8');
      assert.equal(archivoEscrito, resOkMd.stdout);

      // 3. Código 1 (compuerta rechazada): breaking change vs --esquema-base en Markdown
      const resBreaking = correrCli([
        'auditar-graphql',
        '--esquema',
        rutaBreaking,
        '--esquema-base',
        rutaLimpio,
        '--formato',
        'markdown',
      ]);
      assert.equal(resBreaking.status, 1);
      assert.match(resBreaking.stdout, /— \*\*RECHAZADA\*\*/);
      assert.match(resBreaking.stdout, /GQL-006/);
      assert.match(resBreaking.stdout, /tipo-retorno-incompatible/);

      // 4. Código 1 (solo --consulta con profundidad e introspección)
      const resConsultaFail = correrCli([
        'auditar-graphql',
        '--consulta',
        rutaConsultaMala,
        '--profundidad-maxima',
        '3',
        '--max-aliases',
        '5',
      ]);
      assert.equal(resConsultaFail.status, 1);
      const parsedConsultaFail = JSON.parse(resConsultaFail.stdout);
      assert.equal(parsedConsultaFail.aprobada, false);
      assert.equal(parsedConsultaFail.resultado.conteoPorRegla['GQL-004'], 1);
      assert.equal(parsedConsultaFail.resultado.conteoPorRegla['GQL-005'], 1);

      // 5. Código 0 al permitir introspección y relajar umbrales (--max-criticos / --max-altos)
      const resConsultaRelajada = correrCli([
        'auditar-graphql',
        '--consulta',
        rutaConsultaMala,
        '--profundidad-maxima',
        '10',
        '--permitir-introspeccion',
      ]);
      assert.equal(resConsultaRelajada.status, 0);
      assert.equal(JSON.parse(resConsultaRelajada.stdout).aprobada, true);

      const resTolerante = correrCli([
        'auditar-graphql',
        '--consulta',
        rutaConsultaMala,
        '--profundidad-maxima',
        '3',
        '--puntaje-minimo',
        '50',
        '--max-criticos',
        '1',
        '--max-altos',
        '3',
      ]);
      assert.equal(resTolerante.status, 0);
      assert.equal(JSON.parse(resTolerante.stdout).aprobada, true);

      // 6. Código 2 (errores de uso, validación, I/O y sintaxis GraphQL)
      const sinInputs = correrCli(['auditar-graphql']);
      assert.equal(sinInputs.status, 2);
      assert.match(sinInputs.stderr, /--esquema/);

      const baseSinEsquema = correrCli([
        'auditar-graphql',
        '--esquema-base',
        rutaLimpio,
        '--consulta',
        rutaConsultaOk,
      ]);
      assert.equal(baseSinEsquema.status, 2);
      assert.match(baseSinEsquema.stderr, /--esquema-base requiere/);

      const formatoInvalido = correrCli([
        'auditar-graphql',
        '--esquema',
        rutaLimpio,
        '--formato',
        'xml',
      ]);
      assert.equal(formatoInvalido.status, 2);
      assert.match(formatoInvalido.stderr, /formato no soportado/i);

      const profundidadInvalida = correrCli([
        'auditar-graphql',
        '--consulta',
        rutaConsultaOk,
        '--profundidad-maxima',
        'abc',
      ]);
      assert.equal(profundidadInvalida.status, 2);
      assert.match(profundidadInvalida.stderr, /Valor numérico inválido/);

      const puntajeFueraRango = correrCli([
        'auditar-graphql',
        '--esquema',
        rutaLimpio,
        '--puntaje-minimo',
        '150',
      ]);
      assert.equal(puntajeFueraRango.status, 2);
      assert.match(puntajeFueraRango.stderr, /--puntaje-minimo/);

      const archivoInexistente = correrCli([
        'auditar-graphql',
        '--esquema',
        join(dir, 'no-existe.graphql'),
      ]);
      assert.equal(archivoInexistente.status, 2);
      assert.match(archivoInexistente.stderr, /Error:/);

      const sintaxisRota = correrCli(['auditar-graphql', '--esquema', rutaInvalido]);
      assert.equal(sintaxisRota.status, 2);
      assert.match(sintaxisRota.stderr, /Error:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

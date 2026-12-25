import { timingSafeEqual } from "node:crypto";
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { NoSchemaIntrospectionCustomRule } from "graphql";
import { createYoga, Plugin } from "graphql-yoga";
import { Pool } from "pg";
import { PrimaryWriter } from "./cluster";
import { BodyTooLarge, isJsonContentType, readBody } from "./body";
import { authenticate, handleAuth, sendInternalError } from "./auth/login";
import { LoginLimiter } from "./auth/limiter";
import { MigrationCheck } from "./migrations";
import { Loaders } from "./data/loaders";
import { QueryRunner } from "./data/queries";
import { createPgRepository } from "./data/repository";
import { EntityService } from "./data/service";
import { ModelDef } from "./models/types";
import { buildSchema, GraphQLContext } from "./schema";
import { aliasRule, depthRule, MAX_QUERY_TOKENS } from "./query-limits";

/** Paths answered without GraphQL (load balancer / platform probes). */
const LIVENESS_PATHS = new Set(["/", "/healthz"]);
const READINESS_PATH = "/readyz";
export const GRAPHQL_PATH = "/graphql";
/**
 * The frontend entries forward /api/* to this cloud's API without rewriting
 * the path, so every path is also served with this prefix.
 */
const API_PREFIX = "/api";
/** Header the frontend entries add (value: ORIGIN_VERIFY_TOKEN). */
export const ORIGIN_VERIFY_HEADER = "x-origin-verify";
/** Largest GraphQL request body (docs/books-app.md, section 8). */
const GRAPHQL_BODY_LIMIT = 100 * 1024;

/** Removes the /api prefix: "/api" -> "/", "/api/graphql?x" -> "/graphql?x". */
const stripApiPrefix = (url: string): string => {
  if (url === API_PREFIX || url.startsWith(`${API_PREFIX}?`)) {
    return `/${url.slice(API_PREFIX.length)}`;
  }
  return url.startsWith(`${API_PREFIX}/`) ? url.slice(API_PREFIX.length) : url;
};

const hasOriginToken = (req: IncomingMessage, token: Buffer): boolean => {
  const value = req.headers[ORIGIN_VERIFY_HEADER];
  if (typeof value !== "string") {
    return false;
  }
  const given = Buffer.from(value);
  return given.length === token.length && timingSafeEqual(given, token);
};

const sendJson = (
  res: ServerResponse,
  status: number,
  body: object,
  headers: Record<string, string> = {},
): void => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

/** Refuses a body that is too large. The connection closes; the rest of the body is dropped. */
const sendTooLarge = (res: ServerResponse): void =>
  sendJson(res, 413, { status: "payload too large" }, { connection: "close" });

/**
 * Extra checks as a plugin: the query limits always, introspection only when
 * GraphiQL is on (local development).
 */
const queryPolicy = (graphiql: boolean): Plugin => ({
  onParse({ parseFn, setParseFn }) {
    setParseFn((source, options) => parseFn(source, { ...options, maxTokens: MAX_QUERY_TOKENS }));
  },
  onValidate({ addValidationRule }) {
    addValidationRule(depthRule);
    addValidationRule(aliasRule);
    if (!graphiql) {
      addValidationRule(NoSchemaIntrospectionCustomRule);
    }
  },
});

/**
 * Builds the HTTP server:
 * - `/` and `/healthz`: liveness (the process is up; no DB access)
 * - `/readyz`: readiness (this cloud's database answers and has every
 *   migration of this version; the primary is not checked, so that reads
 *   keep being served while it is down)
 * - `/graphql`: the API
 * Every path is also served with the `/api` prefix (`/api/graphql`).
 *
 * `pool` is this cloud's database (reads); writes go through `writer`.
 * `version` (the build's commit) is returned by the health endpoints.
 * The GraphQL API is generated from `models` (models/*.yaml).
 * With `originVerifyToken`, every request except the GET health endpoints
 * must carry it in the X-Origin-Verify header (403 otherwise).
 * With `allowedOrigin`, every POST must carry exactly that Origin (403
 * otherwise), in both modes.
 * With `sessionSecret`, /auth/* is served (src/auth/login.ts) and every other
 * path except the health endpoints needs a session of an enabled user
 * (401 otherwise). Only POST /graphql is accepted (405 otherwise). The
 * session user is the actor of every write (WriteMeta.actor).
 * POST /graphql needs `application/json` (415) and a body of at most 100 KB
 * (413). The session is checked before the body is read.
 */
export const createAppServer = (
  models: readonly ModelDef[],
  pool: Pool,
  writer: PrimaryWriter,
  cloudId: string,
  graphiql: boolean,
  version: string,
  migrations: MigrationCheck,
  originVerifyToken?: string,
  sessionSecret?: string,
  allowedOrigin?: string,
): Server => {
  const token = originVerifyToken ? Buffer.from(originVerifyToken) : undefined;
  const queries = new QueryRunner(pool);
  // One limiter per server: its counters are kept in this process only.
  const limiter = new LoginLimiter();
  // Services per request: the write function is bound to the session's user.
  const servicesFor = (actor: string | undefined): Map<string, EntityService> =>
    new Map(
      models.map((model) => [
        model.name,
        new EntityService(
          model,
          createPgRepository(model, pool),
          (meta, fn) =>
            writer.transaction({ ...meta, actor }, (client) =>
              fn(createPgRepository(model, client)),
            ),
          cloudId,
        ),
      ]),
    );
  const yoga = createYoga<{ userId?: string }>({
    schema: buildSchema(models),
    graphqlEndpoint: GRAPHQL_PATH,
    graphiql,
    // No CORS headers: browsers reach the API through the frontend entry.
    cors: false,
    // One operation per request; an array body is refused.
    batching: false,
    plugins: [queryPolicy(graphiql)],
    // Loaders batch per request, so each request gets new ones.
    context: (initial): GraphQLContext => {
      const services = servicesFor(initial.userId);
      return { services, queries, loaders: new Loaders(services), cloudId };
    },
  });

  /** POST /graphql needs a JSON body; answers 415 and returns false otherwise. */
  const checkGraphqlMedia = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (isJsonContentType(req.headers["content-type"])) {
      return true;
    }
    sendJson(res, 415, { status: "unsupported media type" });
    return false;
  };

  /**
   * Reads the GraphQL body and passes it to yoga, which would otherwise read
   * the request itself. Refuses a Content-Length over the limit without
   * reading anything.
   */
  const runGraphql = async (req: IncomingMessage, res: ServerResponse, userId?: string): Promise<void> => {
    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > GRAPHQL_BODY_LIMIT) {
      sendTooLarge(res);
      return;
    }
    let body: Buffer;
    try {
      body = await readBody(req, GRAPHQL_BODY_LIMIT);
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        sendTooLarge(res);
        return;
      }
      throw error;
    }
    // yoga takes the body from this property when the stream is already read.
    (req as IncomingMessage & { body?: Buffer }).body = body;
    await yoga(req, res, { userId });
  };

  /** With SESSION_SECRET: /auth, the method rule and the session check. */
  const handleSecured = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    secret: string,
  ): Promise<void> => {
    if (path === "/auth" || path.startsWith("/auth/")) {
      await handleAuth(req, res, path, { pool, sessionSecret: secret, now: Date.now, limiter });
      return;
    }
    if (path === GRAPHQL_PATH && req.method !== "POST") {
      res.setHeader("allow", "POST");
      sendJson(res, 405, { status: "method not allowed" });
      return;
    }
    // Before the session check, and before the body is read.
    if (path === GRAPHQL_PATH && !checkGraphqlMedia(req, res)) {
      return;
    }
    let user: Awaited<ReturnType<typeof authenticate>>;
    try {
      user = await authenticate(pool, secret, req.headers.cookie, Date.now());
    } catch (error) {
      console.error("Session check failed:", (error as Error).message);
      sendJson(res, 503, { status: "unavailable" });
      return;
    }
    if (!user) {
      sendJson(res, 401, {
        errors: [{ message: "Not logged in", extensions: { code: "UNAUTHENTICATED" } }],
      });
      return;
    }
    if (path !== GRAPHQL_PATH) {
      sendJson(res, 404, { status: "not found" });
      return;
    }
    await runGraphql(req, res, user.id);
  };

  return createServer((req, res) => {
    req.url = stripApiPrefix(req.url ?? "/");
    const path = req.url.split("?")[0];
    if (req.method === "GET" && LIVENESS_PATHS.has(path)) {
      sendJson(res, 200, { status: "ok", cloud: cloudId, version });
      return;
    }
    if (req.method === "GET" && path === READINESS_PATH) {
      const unavailable = (): void =>
        sendJson(res, 503, { status: "unavailable", cloud: cloudId, version });
      migrations
        .missing()
        .then((missing) => {
          if (missing.length === 0) {
            sendJson(res, 200, { status: "ok", cloud: cloudId, version });
            return;
          }
          // Run scripts/migrate.sh (docs/operations.md, "Releases").
          console.error(`Readiness check failed: migrations not applied: ${missing.join(", ")}`);
          unavailable();
        })
        .catch((error: Error) => {
          console.error("Readiness check failed:", error.message);
          unavailable();
        });
      return;
    }
    // Load balancer and Route 53 health checks cannot add headers, so only
    // the endpoints above are answered without it.
    if (token && !hasOriginToken(req, token)) {
      sendJson(res, 403, { status: "forbidden" });
      return;
    }
    // Browsers send Origin on cross-site POSTs; a missing or other value is refused.
    if (allowedOrigin !== undefined && req.method === "POST" && req.headers.origin !== allowedOrigin) {
      sendJson(res, 403, { status: "forbidden" });
      return;
    }
    if (sessionSecret === undefined) {
      if (req.method === "POST" && path === GRAPHQL_PATH) {
        if (!checkGraphqlMedia(req, res)) {
          return;
        }
        runGraphql(req, res).catch((error: Error) => {
          console.error("Request failed:", error.message);
          sendInternalError(res);
        });
        return;
      }
      void yoga(req, res);
      return;
    }
    handleSecured(req, res, path, sessionSecret).catch((error: Error) => {
      console.error("Request failed:", error.message);
      sendInternalError(res);
    });
  });
};

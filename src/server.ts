import { timingSafeEqual } from "node:crypto";
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { createYoga } from "graphql-yoga";
import { Pool } from "pg";
import { PrimaryWriter } from "./cluster";
import { authenticate, handleAuth, sendInternalError } from "./auth/login";
import { MigrationCheck } from "./migrations";
import { Loaders } from "./data/loaders";
import { QueryRunner } from "./data/queries";
import { createPgRepository } from "./data/repository";
import { EntityService } from "./data/service";
import { ModelDef } from "./models/types";
import { buildSchema, GraphQLContext } from "./schema";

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

const sendJson = (res: ServerResponse, status: number, body: object): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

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
 * With `sessionSecret`, /auth/* is served (src/auth/login.ts) and every other
 * path except the health endpoints needs a session of an enabled user
 * (401 otherwise). Only POST /graphql is accepted (405 otherwise). The
 * session user is the actor of every write (WriteMeta.actor).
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
): Server => {
  const token = originVerifyToken ? Buffer.from(originVerifyToken) : undefined;
  const queries = new QueryRunner(pool);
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
    // Loaders batch per request, so each request gets new ones.
    context: (initial): GraphQLContext => {
      const services = servicesFor(initial.userId);
      return { services, queries, loaders: new Loaders(services), cloudId };
    },
  });

  /** With SESSION_SECRET: /auth, the method rule and the session check. */
  const handleSecured = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    secret: string,
  ): Promise<void> => {
    if (path === "/auth" || path.startsWith("/auth/")) {
      await handleAuth(req, res, path, { pool, sessionSecret: secret, now: Date.now });
      return;
    }
    if (path === GRAPHQL_PATH && req.method !== "POST") {
      res.setHeader("allow", "POST");
      sendJson(res, 405, { status: "method not allowed" });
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
    await yoga(req, res, { userId: user.id });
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
    if (sessionSecret === undefined) {
      void yoga(req, res);
      return;
    }
    handleSecured(req, res, path, sessionSecret).catch((error: Error) => {
      console.error("Request failed:", error.message);
      sendInternalError(res);
    });
  });
};

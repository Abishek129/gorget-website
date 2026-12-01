// HTTP API (spec 7.1): POST /check, GET /health, GET /ledger.
// Run: node --import tsx src/server.ts   (reads env; refuses to start on any misconfiguration)
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import { config as loadEnv } from "dotenv";
import { BadRequest, Gorget } from "./check.js";
import { loadConfig } from "./config.js";

export function buildServer(g: Gorget): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 512 * 1024 });

  app.post("/check", async (req, reply) => {
    try {
      return await g.check(req.body);
    } catch (e) {
      if (e instanceof BadRequest) return reply.code(400).send({ error: e.message });
      // Should not happen (the pipeline converts errors into BLOCK), but fail closed anyway.
      return reply.code(500).send({ decision: "block", reasons: [{ rule: "R1", message: "internal error" }] });
    }
  });
  app.get("/health", async () => g.health());
  app.get("/ledger", async (_req, reply) => {
    try { return await g.ledgerView(); } catch (e) {
      return reply.code(503).send({ error: `spending history unavailable: ${(e as Error).message.split("\n")[0]}` });
    }
  });
  // Malformed JSON etc.: answer 400 without echoing the body.
  app.setErrorHandler((err, _req, reply) => {
    const e = err as { statusCode?: number; message?: string };
    const code = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    void reply.code(code).send({ error: code === 500 ? "internal error" : (e.message ?? "bad request") });
  });
  return app;
}

async function main() {
  const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  loadEnv({ path: resolve(backendDir, "..", ".env"), quiet: true });
  const cfg = loadConfig(process.env, backendDir);
  const g = new Gorget(cfg);
  await g.init();
  const app = buildServer(g);
  await app.listen({ host: cfg.host, port: cfg.port });
  console.log(`Gorget listening on http://${cfg.host}:${cfg.port}  (Safe ${cfg.safe}, guard ${cfg.guard}, approver ${g.approver.address})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Gorget refused to start: ${(e as Error).message}`);
    process.exit(1);
  });
}

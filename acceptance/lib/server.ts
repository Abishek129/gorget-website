// Starts a Gorget backend as a SEPARATE PROCESS and talks to it over real HTTP.
// Which backend:
//   default                    → the Rust server gorget-rs/target/release/gorget (spec A18)
//   GORGET_SERVER=ts           → the TypeScript reference server in ../backend
//   GORGET_SERVER_CMD / _CWD   → any other implementation (JSON array command + working directory)
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "./localnet.js";

const RUST_BIN = join(REPO, "gorget-rs", "target", "release", process.platform === "win32" ? "gorget.exe" : "gorget");

function serverCommand(): { cmd: string[]; cwd: string; name: string } {
  if (process.env.GORGET_SERVER_CMD) {
    return { cmd: JSON.parse(process.env.GORGET_SERVER_CMD), cwd: process.env.GORGET_SERVER_CWD ?? REPO, name: "custom" };
  }
  if (process.env.GORGET_SERVER === "ts") {
    return { cmd: [process.execPath, "--import", "tsx", "src/server.ts"], cwd: join(REPO, "backend"), name: "TypeScript reference" };
  }
  if (!existsSync(RUST_BIN)) throw new Error(`Rust server not built: run "cargo build --release" in gorget-rs/ (${RUST_BIN})`);
  return { cmd: [RUST_BIN], cwd: join(REPO, "gorget-rs"), name: "Rust" };
}

export type Server = { url: string; name: string; output: string[]; stop(): Promise<void> };
export type HttpResult = { unreachable: true } | { unreachable: false; status: number; body: any };

/** Start Gorget and wait until /health says ok (default 60 s; the public-chain Gorget may need much longer). */
export async function startServer(env: Record<string, string>, port: number, o: { waitMs?: number } = {}): Promise<Server> {
  const { cmd, cwd, name } = serverCommand();
  const output: string[] = [];
  const child: ChildProcess = spawn(cmd[0]!, cmd.slice(1), {
    cwd, env: { ...process.env, ...env, HOST: "127.0.0.1", PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
  });
  const onData = (b: Buffer) => output.push(...b.toString().split(/\r?\n/).filter(Boolean));
  child.stdout!.on("data", onData);
  child.stderr!.on("data", onData);
  const kill = () => { if (child.exitCode === null) child.kill(); };
  process.once("exit", kill);
  const url = `http://127.0.0.1:${port}`;

  for (let i = 0; i < Math.ceil((o.waitMs ?? 60_000) / 250); i++) {
    if (child.exitCode !== null) throw new Error(`Gorget server exited (code ${child.exitCode}):\n${output.join("\n")}`);
    const h = await get(url, "/health");
    if (!h.unreachable && h.status === 200 && h.body?.status === "ok") {
      return {
        url, name, output,
        stop: () => new Promise<void>((res) => {
          process.removeListener("exit", kill); // don't pile up exit handlers across restarts
          if (child.exitCode !== null) return res();
          child.once("exit", () => res());
          kill();
        }),
      };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  kill();
  throw new Error(`Gorget server did not become healthy:\n${output.join("\n")}`);
}

export async function get(url: string, path: string): Promise<HttpResult> {
  try {
    const r = await fetch(url + path, { signal: AbortSignal.timeout(20_000) });
    return { unreachable: false, status: r.status, body: await r.json().catch(() => null) };
  } catch {
    return { unreachable: true };
  }
}

export async function post(url: string, path: string, body: unknown): Promise<HttpResult> {
  try {
    const r = await fetch(url + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    return { unreachable: false, status: r.status, body: await r.json().catch(() => null) };
  } catch {
    return { unreachable: true };
  }
}

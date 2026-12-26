// Step 48: run the whole live tracker as ONE program: the scanner (live.ts), the feed for the website (feed.ts) and the
// Telegram alert bot (alerts.ts). Used on Railway (one service, one volume) and works the same on a PC.
// usage: tsx scripts/run-all.ts [--public]
//   --public : the feed listens on all addresses (Railway forwards its HTTPS address to it). Without it: 127.0.0.1 only.
// Data: everything under DATA_DIR (default tracker/data; on Railway /data, the volume):
//   pc-live/ (scanner working files), pc-published/ (public files the feed serves), alerts/ (alerts.db).
// The feed starts only if TRACKER_FEED_TOKEN is set, the bot only if TELEGRAM_BOT_TOKEN is set.
// A program that stops is restarted after a growing pause (10 s, 20 s, … up to 5 min; reset after 10 min running).
// SIGTERM / SIGINT (Railway redeploy or stop, Ctrl+C): passed to all three, wait up to 20 s, then forced.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
try { process.loadEnvFile(join(root, ".env")); } catch { /* on Railway the variables come from its settings */ }
const DATA = resolve(process.env.DATA_DIR?.trim() || join(root, "data"));
const PUBLIC = process.argv.includes("--public");
const dirs = { live: join(DATA, "pc-live"), pub: join(DATA, "pc-published"), alerts: join(DATA, "alerts") };
for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (m: string) => console.log(`[${stamp()}] [run-all] ${m}`);

type Part = { name: string; script: string; args: string[]; env?: Record<string, string>; child: ChildProcess | null; restarts: number; startedAt: number; timer: NodeJS.Timeout | null };
const parts: Part[] = [
  { name: "live", script: "scripts/live.ts", args: ["--out", dirs.live, "--pub", dirs.pub], child: null, restarts: 0, startedAt: 0, timer: null },
];
if (process.env.TRACKER_FEED_TOKEN?.trim()) {
  parts.push({ name: "feed", script: "scripts/feed.ts", args: ["--pub", dirs.pub, "--alerts", join(dirs.alerts, "alerts.db")],
    env: PUBLIC ? { FEED_HOST: "0.0.0.0" } : {}, child: null, restarts: 0, startedAt: 0, timer: null });
} else log("feed off (no TRACKER_FEED_TOKEN): the website's /tracker page and \"✓ Subscribed\" won't get data");
if (process.env.TELEGRAM_BOT_TOKEN?.trim()) {
  parts.push({ name: "alerts", script: "scripts/alerts.ts", args: ["--live", dirs.live, "--state", dirs.alerts], child: null, restarts: 0, startedAt: 0, timer: null });
} else log("Telegram alerts off (no TELEGRAM_BOT_TOKEN)");

let stopping = false;

function start(p: Part) {
  p.timer = null;
  if (stopping) return;
  p.startedAt = Date.now();
  // Each line of output gets the program's name, so one log shows all three.
  const child = spawn(process.execPath, ["--import", "tsx", join(root, p.script), ...p.args], { cwd: root, env: { ...process.env, ...p.env }, stdio: ["ignore", "pipe", "pipe"] });
  p.child = child;
  const prefix = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream) => {
    let buf = "";
    stream.setEncoding?.("utf8");
    stream.on("data", (d: string) => { buf += d; const lines = buf.split("\n"); buf = lines.pop()!; for (const l of lines) out.write(`${p.name.padEnd(6)}| ${l}\n`); });
    stream.on("end", () => { if (buf) out.write(`${p.name.padEnd(6)}| ${buf}\n`); });
  };
  prefix(child.stdout!, process.stdout);
  prefix(child.stderr!, process.stderr);
  log(`started ${p.name} (pid ${child.pid})`);
  child.on("exit", (code, signal) => {
    p.child = null;
    if (stopping) return;
    if (Date.now() - p.startedAt > 10 * 60_000) p.restarts = 0; // ran fine for a while: start the pauses from the beginning
    p.restarts++;
    const wait = Math.min(300, 10 * 2 ** Math.min(p.restarts - 1, 5));
    log(`${p.name} stopped (${signal ?? `exit ${code}`}); restarting in ${wait}s (restart #${p.restarts})`);
    p.timer = setTimeout(() => start(p), wait * 1000);
  });
}

function shutdown(sig: string) {
  if (stopping) return;
  stopping = true;
  log(`${sig} received: stopping ${parts.filter((p) => p.child).map((p) => p.name).join(", ") || "nothing running"}`);
  for (const p of parts) { if (p.timer) clearTimeout(p.timer); p.child?.kill("SIGTERM"); }
  const force = setTimeout(() => {
    for (const p of parts) if (p.child) { log(`${p.name} didn't stop within 20 s; forcing`); p.child.kill("SIGKILL"); }
  }, 20_000);
  const check = setInterval(() => {
    if (parts.every((p) => !p.child)) { clearInterval(check); clearTimeout(force); log("all stopped"); process.exit(0); }
  }, 200);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

log(`data folder ${DATA}; feed ${PUBLIC ? "public (all addresses)" : "local only (127.0.0.1)"}; starting ${parts.map((p) => p.name).join(", ")}`);
for (const p of parts) start(p);

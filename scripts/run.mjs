// Runs the whole project:
//   node scripts/run.mjs dev     development
//   node scripts/run.mjs start   production (after `npm run build`)
//   node scripts/run.mjs build   build the website (starts the API for the content)
//
// backend/    Node.js API: CMS data + admin API, bookings, payments, media   :4000
// frontend/   Next.js website + admin panel (/admin)                         :3000
//
// The website reads its content from the API, so the API starts first and the
// website waits until it answers.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const mode = ["start", "build"].includes(process.argv[2])
  ? process.argv[2]
  : "dev";
const root = fileURLToPath(new URL("..", import.meta.url));
// One settings file for everything: <root>/.env (all three processes inherit it).
try {
  process.loadEnvFile(`${root}.env`);
} catch {
  console.warn("No .env in the project root — copy .env.example to .env");
}
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const API_HEALTH = `${process.env.BACKEND_URL ?? `http://localhost:${process.env.API_PORT ?? 4000}`}/api/health`;

const children = [];
let stopping = false;

function run(name, dir, script, color) {
  // Own process group, so shutdown stops npm *and* the server it started
  // (npm does not pass SIGTERM on to its child; orphans would keep the port).
  const child = spawn(npm, ["run", script], {
    cwd: root + dir,
    env: process.env,
    detached: process.platform !== "win32",
  });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    let buf = "";
    stream.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines)
        (stream === child.stderr ? process.stderr : process.stdout).write(
          tag + line + "\n",
        );
    });
  }
  children.push(child);
  return new Promise((resolve) =>
    child.on("exit", (code) => {
      if (!stopping) console.log(`${tag}exited (${code})`);
      resolve(code ?? 1);
    }),
  );
}

async function waitForApi() {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(API_HEALTH)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`API did not start (${API_HEALTH})`);
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) killGroup(c, "SIGTERM");
  setTimeout(() => {
    for (const c of children) killGroup(c, "SIGKILL");
    process.exit(code);
  }, 4000).unref();
}
function killGroup(c, signal) {
  try {
    if (process.platform === "win32") c.kill(signal);
    else process.kill(-c.pid, signal); // the whole group: npm, sh, node
  } catch {
    /* already gone */
  }
}
process.on("exit", () => {
  for (const c of children) killGroup(c, "SIGKILL");
});
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

const SITE_PORT = process.env.PORT ?? 3000;

if (mode === "build") {
  // The website is prerendered from the CMS content the API serves.
  run("backend ", "backend", "start", 36).then((code) => shutdown(code || 1));
  await waitForApi();
  const code = await run("frontend", "frontend", "build", 35);
  shutdown(code);
} else {
  run("backend ", "backend", mode, 36).then((code) => shutdown(code));
  await waitForApi();
  run("frontend", "frontend", mode, 35).then((code) => shutdown(code));
  console.log(
    `KYYBA ${mode}: site http://localhost:${SITE_PORT}  ·  admin http://localhost:${SITE_PORT}/admin/  ·  API ${API_HEALTH.replace("/api/health", "")}`,
  );
}

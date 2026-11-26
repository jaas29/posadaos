// Starts Next.js on this checkout's slot port. `--start` serves a production build.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { ROOT, readEnvFile, slotConfig } from "./lib/local-env.mjs";

const config = slotConfig();
const fileEnv = readEnvFile();
if (!fileEnv.NEXT_PUBLIC_SUPABASE_URL && !process.env.NEXT_PUBLIC_SUPABASE_URL) {
  console.error("Falta .env.local con NEXT_PUBLIC_SUPABASE_URL. Ejecute `pnpm db:start` primero.");
  process.exit(1);
}

const mode = process.argv.includes("--start") ? "start" : "dev";
const next = resolve(ROOT, "node_modules", ".bin", "next");
const child = spawn(next, [mode, "--hostname", "127.0.0.1", "--port", String(config.appPort)], {
  cwd: ROOT,
  stdio: "inherit",
  env: process.env,
});
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));

// Recreates ONLY this checkout's local disposable database (migrations + fictional seed).
// Refuses to run when the configured target is not local or the CLI is linked to a project.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, isLocalUrl, readEnvFile, slotConfig } from "./lib/local-env.mjs";

const env = { ...readEnvFile(), ...process.env };
const config = slotConfig();

function refuse(reason) {
  console.error(`demo:reset cancelado: ${reason}`);
  process.exit(1);
}

if (env.POSADA_ENV_MODE && env.POSADA_ENV_MODE !== "local") {
  refuse(`POSADA_ENV_MODE=${env.POSADA_ENV_MODE}; solo se permite "local".`);
}
for (const key of [
  "NEXT_PUBLIC_SUPABASE_URL",
  "POSADA_LOCAL_DB_URL",
  "SUPABASE_DB_URL",
  "DATABASE_URL",
]) {
  if (env[key] && !isLocalUrl(env[key])) refuse(`${key} apunta a un destino no local.`);
}
if (existsSync(resolve(ROOT, "supabase", ".temp", "project-ref"))) {
  refuse("la CLI está vinculada a un proyecto remoto (supabase/.temp/project-ref).");
}

console.log(`Restableciendo base local del slot ${config.slot} (${config.projectId})...`);
for (const args of [["cli", "db", "reset", "--local"], ["keys"]]) {
  const result = spawnSync(process.execPath, [resolve(ROOT, "scripts", "supabase.mjs"), ...args], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log("Base local restablecida con datos ficticios.");

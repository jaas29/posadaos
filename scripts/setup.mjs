// First-run checks for a fresh checkout. Usage: pnpm setup [--slot N]
// Creates .env.local with the slot (never secrets) and verifies local prerequisites.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { ENV_FILE, readEnvFile, slotConfig, updateEnvFile } from "./lib/local-env.mjs";

const slotArg = process.argv.indexOf("--slot");
if (slotArg > 0) process.env.POSADA_SLOT = process.argv[slotArg + 1];

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Node ${process.versions.node} no es compatible; se requiere >= 22.13.`);
  process.exit(1);
}

const docker = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
  encoding: "utf8",
});
if (docker.status !== 0) {
  console.error(
    "Docker no está disponible. Supabase local necesita un runtime de contenedores (Docker Desktop, colima u OrbStack).",
  );
  process.exit(1);
}

const config = slotConfig();
if (!existsSync(ENV_FILE) || readEnvFile().POSADA_SLOT !== String(config.slot)) {
  updateEnvFile({ POSADA_SLOT: String(config.slot), POSADA_ENV_MODE: "local" });
}

console.log(`Docker ${docker.stdout.trim()} disponible.`);
console.log(
  `Slot ${config.slot}: app http://127.0.0.1:${config.appPort}, Supabase API puerto ${config.apiPort}, DB puerto ${config.dbPort}.`,
);
console.log("Siguiente: pnpm db:start && pnpm demo:reset && pnpm dev");

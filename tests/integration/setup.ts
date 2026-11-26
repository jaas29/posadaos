import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Load this checkout's slot configuration written by `pnpm db:start`.
const envFile = resolve(import.meta.dirname, "..", "..", ".env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);
// Tests never call the paid model, even when .env.local enables it for local use.
process.env.POSADA_AI_PROVIDER = "auto";
delete process.env.ANTHROPIC_API_KEY;

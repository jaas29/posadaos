// Source inventory only. Reachability and state acceptance require the production browser audit.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const root = "docs/design/redesign-2026-11-13";
const manifest = JSON.parse(readFileSync(`${root}/route-manifest.json`, "utf8"));
function pages(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? pages(path) : entry.name === "page.tsx" ? [path] : [];
  });
}
const actual = pages("src/app");
const missing = manifest.filter((entry) => !existsSync(entry.source));
const unlisted = actual.filter((path) => !manifest.some((entry) => entry.source === path));
const report = {
  source: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  kind: "offline source inventory; not browser acceptance",
  planned: manifest.length,
  actual: actual.length,
  missing,
  unlisted,
  routes: manifest.map((entry) => ({
    ...entry,
    implemented: existsSync(entry.source),
    browserOutcome: "Not evaluated by source inventory; see independent route-outcomes.json",
  })),
};
writeFileSync(
  `${root}/proofs/RD10/route-source-audit.json`,
  JSON.stringify(report, null, 2) + "\n",
);
console.log(JSON.stringify({ planned: report.planned, actual: report.actual, missing, unlisted }));
if (missing.length || unlisted.length || manifest.length !== 48) process.exitCode = 1;

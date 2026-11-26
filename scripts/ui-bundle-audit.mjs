// Unique client-reference chunks per route, including shared runtime/shell. Not runtime latency.
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
const [phase, source] = process.argv.slice(2);
if (!phase || !source || !/^[a-z0-9-]+$/.test(phase)) throw Error("Pass phase and source commit");
const root = "docs/design/redesign-2026-11-13";
const routes = JSON.parse(readFileSync(`${root}/route-manifest.json`, "utf8"));
const results = routes.map(({ route, source: file }) => {
  const manifestPath = file
    .replace("src/app/", ".next/server/app/")
    .replace("page.tsx", "page_client-reference-manifest.js");
  const scope = {};
  runInNewContext(readFileSync(manifestPath, "utf8"), { globalThis: scope });
  const manifest = Object.values(scope.__RSC_MANIFEST)[0];
  const chunks = [
    ...new Set(Object.values(manifest.clientModules).flatMap((module) => module.chunks)),
  ].filter((chunk) => chunk.endsWith(".js"));
  return {
    route,
    bytes: chunks.reduce(
      (sum, chunk) => sum + statSync(".next" + chunk.replace("/_next", "")).size,
      0,
    ),
    gzipBytes: chunks.reduce(
      (sum, chunk) => sum + gzipSync(readFileSync(".next" + chunk.replace("/_next", ""))).length,
      0,
    ),
    chunks,
  };
});
writeFileSync(
  `${root}/proofs/RD10/bundle-${phase}.json`,
  JSON.stringify(
    {
      source,
      method:
        "Unique client-reference JS chunks per route; sum of independent gzip estimates; includes shared runtime/shell, not actual transferred bytes or latency",
      results,
    },
    null,
    2,
  ) + "\n",
);
console.log(`Measured ${results.length} route manifests (${phase}).`);

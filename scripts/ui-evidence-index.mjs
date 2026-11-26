import { readFileSync, writeFileSync } from "node:fs";
const root = "docs/design/redesign-2026-11-13/proofs/RD10";
const captures = JSON.parse(readFileSync(`${root}/captures.json`, "utf8"));
const routes = JSON.parse(readFileSync(`${root}/route-outcomes.json`, "utf8"));
const escape = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const style =
  "body{font:16px system-ui;margin:24px;color:#242724;background:#f6f5f2}a{color:#963724}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:10px;border-bottom:1px solid #85877f}img{max-width:100%;height:auto}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.grid figure{margin:0;background:white;padding:8px}.grid img{height:230px;object-fit:contain;object-position:top}figcaption{font-size:12px} @media(max-width:768px){.grid{grid-template-columns:1fr}}";
writeFileSync(
  `${root}/index.html`,
  `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>RD10 · Evidencia local</title><style>${style}</style><h1>RD10 · Evidencia local ficticia</h1><p>Aplicación compuesta; sin proveedores reales, sin gastos de IA ni aceptación del personal. Cada captura conserva ruta, fuente, tamaño y modo en <a href="captures.json">su manifiesto</a>.</p><p><a href="route-outcomes.json">Resultados de las 48 rutas</a> · <a href="connected-journey.json">Jornada conectada</a> · <a href="combined-itinerary.pdf">Itinerario impreso</a> · <a href="zoom-checks.json">Equivalente de zoom</a> · <a href="not-found-outcomes.json">Página no encontrada</a> · <a href="scorecard.json">Evaluación por familia</a> · <a href="bundle-final-deltas.json">Medición de JavaScript</a> · <a href="../../ACCEPTANCE.md">Criterios</a></p><h2>Rutas y resultados</h2><table><caption>Resultados reales de navegación como propietario; denegaciones separadas en permission-outcomes.json</caption><thead><tr><th scope="col">Ruta</th><th scope="col">Página / resultado</th><th scope="col">Captura</th></tr></thead><tbody>${routes.map((entry, index) => `<tr><td>${escape(entry.route)}</td><td>${escape(entry.heading)}<br>${escape(entry.outcome)}</td><td><a href="route-${index}-1366.png">1366 × 768</a></td></tr>`).join("")}</tbody></table><h2>Capturas por estado y tamaño</h2><ul>${captures.map((entry) => `<li><a href="${escape(entry.file)}">${escape(entry.file)}</a> · ${escape(entry.route)} · ${entry.viewport.width} × ${entry.viewport.height} · ${escape(entry.mode)}</li>`).join("")}</ul></html>`,
);
for (let batch = 0; batch < 4; batch++) {
  writeFileSync(
    `${root}/contact-${batch}.html`,
    `<!doctype html><html lang="es"><meta charset="utf-8"><title>RD10 rutas ${batch * 12}–${batch * 12 + 11}</title><style>${style}</style><h1>RD10 · Rutas ${batch * 12}–${batch * 12 + 11}</h1><div class="grid">${routes
      .slice(batch * 12, batch * 12 + 12)
      .map(
        (entry, index) =>
          `<figure><img src="route-${batch * 12 + index}-1366.png" alt="${escape(entry.route)}"><figcaption>${escape(entry.route)} · ${escape(entry.heading)}</figcaption></figure>`,
      )
      .join("")}</div></html>`,
  );
}
console.log(`Indexed ${routes.length} routes and ${captures.length} captures.`);

#!/usr/bin/env node
/**
 * Render an ai-native-audit.json findings file to a self-contained HTML report.
 * HTML generation lives in `lib/render-html.mjs` (`buildHtml`); this CLI reads
 * the JSON, writes the HTML, and exits.
 *
 * Usage:
 *   node scripts/render-report.mjs <findings.json> [output.html]
 *
 * If output.html is omitted, writes to the same directory as findings.json
 * with the same base name but .html extension.
 *
 * Exit codes:
 *   0 — HTML written successfully
 *   1 — bad arguments or file not found
 *   2 — JSON parse error
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname, basename, join } from "node:path";
import { buildHtml } from "./lib/render-html.mjs";

function usage() {
  console.error("Usage: node render-report.mjs <findings.json> [output.html]");
  process.exit(1);
}

const [, , inputArg, outputArg] = process.argv;
if (!inputArg) usage();

const inputPath = resolve(inputArg);
let raw;
try {
  raw = readFileSync(inputPath, "utf8");
} catch {
  console.error(`render-report: cannot read ${inputPath}`);
  process.exit(1);
}

let findings;
try {
  findings = JSON.parse(raw);
} catch (e) {
  console.error(`render-report: JSON parse error — ${e.message}`);
  process.exit(2);
}

const outputPath = outputArg
  ? resolve(outputArg)
  : join(
      dirname(inputPath),
      basename(inputPath).replace(/\.json$/, "") + ".html",
    );

const html = buildHtml(findings, { warn: (msg) => console.error(msg) });
writeFileSync(outputPath, html, "utf8");
console.log(`render-report: wrote ${outputPath}`);

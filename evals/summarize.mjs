#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { formatSummary, summarize } from "./lib/summary.mjs";

const resultsPath = process.argv[2];
if (!resultsPath) {
  console.error("usage: summarize.mjs <promptfoo-results.json>");
  process.exit(1);
}
const { results } = JSON.parse(readFileSync(resultsPath, "utf8")).results;
const summary = summarize(results);
console.log(`\n${formatSummary(summary)}`);
process.exit(summary.failures.length ? 1 : 0);

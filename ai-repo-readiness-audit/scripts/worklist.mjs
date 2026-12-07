#!/usr/bin/env node

import { readFileSync } from "node:fs";
import {
  FINAL_HEADER,
  OPEN_HEADER,
  finalLine,
  openCheckBlock,
  openSection,
  readRubrics,
} from "./lib/worklist.mjs";

const factsPath = process.argv[2];
if (!factsPath) {
  console.error("usage: worklist.mjs <facts.json>");
  process.exit(1);
}
const facts = JSON.parse(readFileSync(factsPath, "utf8"));
const verdicts = facts.verdicts ?? {};

const finals = [];
const open = [];
let openCount = 0;
for (const section of readRubrics()) {
  const openHere = [];
  for (const [id, check] of Object.entries(section.checks)) {
    const v = verdicts[id];
    if (v?.confidence === "final") finals.push(finalLine(id, check, v));
    else openHere.push(openCheckBlock(check, v));
  }
  openCount += openHere.length;
  if (openHere.length) open.push(openSection(section, openHere));
}

const out = [
  `# Worklist: ${finals.length} final verdicts to copy, ${openCount} open checks to score`,
];
if (facts.git_history?.warning) out.push(`\n${facts.git_history.warning}`);
out.push(`\n${FINAL_HEADER}\n`);
out.push(finals.join("\n"));
out.push(`\n${OPEN_HEADER}\n`);
out.push(open.join("\n\n"));
process.stdout.write(out.join("\n") + "\n");

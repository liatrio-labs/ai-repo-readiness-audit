#!/usr/bin/env node

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOC_PATH, render } from "./lib/supported-stack.mjs";

const path = join(
  resolve(fileURLToPath(import.meta.url), "../../.."),
  DOC_PATH,
);
const next = render();
if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(path, "utf8");
  } catch {
    /* missing counts as stale */
  }
  if (current !== next) {
    console.error(
      `${DOC_PATH} is out of date. Run: node .github/scripts/supported-stack.mjs`,
    );
    process.exit(1);
  }
} else {
  writeFileSync(path, next);
  console.log(`wrote ${DOC_PATH}`);
}

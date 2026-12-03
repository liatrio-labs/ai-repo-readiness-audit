#!/usr/bin/env node

import { appendFileSync, readFileSync } from "node:fs";
import {
  BUMPS,
  bump,
  bumpFromLog,
  bumpType,
  currentVersion,
} from "./lib/bump-version.mjs";

const output = (pairs) => {
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(pairs)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    );
};

try {
  const arg = process.argv[2];
  if (arg === "--current") {
    process.stdout.write(`${currentVersion()}\n`);
    process.exit(0);
  }
  if (arg === "--from-log") {
    const file = process.argv[3];
    if (!file) throw new Error("usage: bump-version.mjs --from-log <file>");
    const { from, to, bumps } = bumpFromLog(
      readFileSync(file, "utf8").split("\0"),
    );
    output({
      version: to,
      bump: bumps.join(",") || "none",
      changed: to !== from,
    });
    process.stderr.write(
      bumps.length
        ? `${bumps.join(", ")}: ${from} -> ${to}\n`
        : `nothing to release since ${from}\n`,
    );
    process.stdout.write(`${to}\n`);
    process.exit(0);
  }
  if (arg && !BUMPS.includes(arg))
    throw new Error(
      `usage: bump-version.mjs [${BUMPS.join("|")}|--current|--from-log <file>]`,
    );
  if (!arg && process.env.COMMIT_MESSAGE == null)
    throw new Error("give a bump (major|minor|patch) or set COMMIT_MESSAGE");
  const type = arg ?? bumpType(process.env.COMMIT_MESSAGE);
  const { from, to } = bump(type);
  output({ version: to, bump: type, changed: true });
  process.stderr.write(`${type}: ${from} -> ${to}\n`);
  process.stdout.write(`${to}\n`);
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}

#!/usr/bin/env node
/**
 * Serve an AI Native audit HTML report on localhost and accept "doesn't apply"
 * skips that write back to the sibling audit JSON.
 *
 * Usage:
 *   node scripts/serve-report.mjs <findings.json> [--port 8765] [--no-open]
 *
 * Binds 127.0.0.1 only. Ctrl+C stops the server.
 *
 * Exit codes:
 *   0 — server stopped cleanly
 *   1 — bad arguments or unreadable file
 *   2 — JSON parse error / cannot listen
 */

import { resolve } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  startReportServerAvailable,
  DEFAULT_PORT,
  htmlPathFor,
} from "./lib/serve-report.mjs";
import { buildHtml } from "./lib/render-html.mjs";

function usage() {
  console.error(
    "Usage: node serve-report.mjs <findings.json> [--port 8765] [--no-open]",
  );
  process.exit(1);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  let jsonArg = null;
  let port = DEFAULT_PORT;
  let openBrowser = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--no-open") {
      openBrowser = false;
      continue;
    }
    if (a === "--port") {
      const n = Number(args[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        console.error("serve-report: --port must be an integer 1–65535");
        process.exit(1);
      }
      port = n;
      continue;
    }
    if (a.startsWith("-")) {
      console.error(`serve-report: unknown flag ${a}`);
      usage();
    }
    if (jsonArg) usage();
    jsonArg = a;
  }
  if (!jsonArg) usage();
  return { jsonArg, port, openBrowser };
}

function openUrl(url) {
  const plat = process.platform;
  let cmd;
  let cmdArgs;
  if (plat === "darwin") {
    cmd = "open";
    cmdArgs = [url];
  } else if (plat === "win32") {
    cmd = "cmd";
    cmdArgs = ["/c", "start", "", url];
  } else {
    cmd = "xdg-open";
    cmdArgs = [url];
  }
  try {
    execFileSync(cmd, cmdArgs, { stdio: "ignore" });
  } catch {
    // Headless / no opener — URL is still printed.
  }
}

const { jsonArg, port, openBrowser } = parseArgs(process.argv);
const jsonPath = resolve(jsonArg);

if (!existsSync(jsonPath)) {
  console.error(`serve-report: cannot read ${jsonPath}`);
  process.exit(1);
}

let findings;
try {
  findings = JSON.parse(readFileSync(jsonPath, "utf8"));
} catch (e) {
  console.error(`serve-report: JSON parse error — ${e.message}`);
  process.exit(2);
}

// Ensure a sibling HTML exists for sharing even before the first request.
writeFileSync(htmlPathFor(jsonPath), buildHtml(findings), "utf8");

let started;
try {
  started = await startReportServerAvailable({ jsonPath, port });
} catch (e) {
  console.error(`serve-report: cannot listen — ${e.message}`);
  process.exit(2);
}

const { server, url } = started;
console.log(`serve-report: ${url}`);
console.log(`serve-report: writing skips to ${jsonPath}`);
console.log("serve-report: Ctrl+C to stop");

if (openBrowser) openUrl(url);

function shutdown() {
  server.close(() => process.exit(0));
  // Force exit if close hangs.
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

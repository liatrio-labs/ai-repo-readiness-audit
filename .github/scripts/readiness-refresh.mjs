#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  BRANCH,
  REPORTS,
  executionSummary,
  leaseArg,
  parseExecution,
  prBody,
  scoresChanged,
  staleReason,
  unexpectedChanges,
} from "./lib/readiness-refresh.mjs";

const AUDIT = "docs/ai-native-audit.json";
const SUMMARY = "ai-repo-readiness-audit/scripts/summary.mjs";
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", ...opts });
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const temp = (name) => join(need("RUNNER_TEMP"), name);
const nonEmpty = (file) => existsSync(file) && statSync(file).size > 0;

function snapshot() {
  let score = "No earlier report.";
  let audit = "{}";
  if (existsSync(AUDIT)) {
    try {
      score = run("node", [SUMMARY, AUDIT, "--opened"]);
    } catch {
      score = "No readable score.\n";
    }
    audit = readFileSync(AUDIT, "utf8");
  }
  writeFileSync(temp("score-before.txt"), score);
  writeFileSync(temp("audit-before.json"), audit);
}

function claudeLog() {
  const file = process.env.EXEC_FILE;
  if (!file || !nonEmpty(file)) {
    console.log(`No Claude execution file at ${file ?? ""}.`);
    return;
  }
  const { message, denied } = executionSummary(
    parseExecution(readFileSync(file, "utf8")),
  );
  // Stop workflow commands so the printed text can't act as one.
  const token = randomBytes(16).toString("hex");
  console.log(`::stop-commands::${token}`);
  if (process.env.JOB_STATUS !== "success") {
    console.log("Claude error text:");
    console.log(
      message ? message.slice(0, 2000) : "No error text in the execution file.",
    );
  }
  console.log("Denied tool calls:");
  console.log(denied.length ? denied.join("\n") : "none");
  console.log(`::${token}::`);
}

function verify() {
  const unexpected = unexpectedChanges(
    run("git", ["status", "--porcelain", "--untracked-files=all"]),
  );
  if (unexpected.length) {
    throw new Error(
      `The agent changed files outside the two reports:\n${unexpected.join("\n")}`,
    );
  }
  for (const report of REPORTS) {
    if (!nonEmpty(report)) throw new Error(`${report} is missing or empty.`);
  }
  const stale = staleReason(
    readJson(temp("audit-before.json")),
    readJson(AUDIT),
  );
  if (stale) throw new Error(stale);
}

function decide() {
  const changed = scoresChanged(
    readJson(temp("audit-before.json")),
    readJson(AUDIT),
  );
  console.log(
    changed
      ? "Scores or statuses changed."
      : "Scores and statuses unchanged, no PR.",
  );
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

function publish() {
  const token = need("GH_TOKEN");
  const repo = need("REPO");
  const server = need("SERVER_URL");
  const runUrl = `${server}/${repo}/actions/runs/${need("RUN_ID")}`;

  let online = false;
  try {
    online = readJson(".ai-readiness/facts.json").online?.requested === true;
  } catch {
    // No facts file: say "without".
  }
  const body = temp("pr-body.md");
  writeFileSync(
    body,
    prBody({
      before: readFileSync(temp("score-before.txt"), "utf8"),
      after: run("node", [SUMMARY, AUDIT, "--opened"]),
      online,
      runUrl,
    }),
  );

  const gh = (...args) =>
    run("gh", args, { env: { ...process.env, GH_TOKEN: token } }).trim();
  const git = (...args) => run("git", args).trim();

  const userId = gh("api", "/users/octo-sts%5Bbot%5D", "--jq", ".id");
  git("config", "user.name", "octo-sts[bot]");
  git(
    "config",
    "user.email",
    `${userId}+octo-sts[bot]@users.noreply.github.com`,
  );
  git(
    "remote",
    "set-url",
    "origin",
    `https://x-access-token:${token}@${server.replace(/^https:\/\//, "")}/${repo}.git`,
  );

  git("checkout", "-B", BRANCH, "origin/main");
  git("add", "--", ...REPORTS);
  git("commit", "-m", "docs(audit): refresh the readiness report");

  let remoteSha = null;
  try {
    git("fetch", "origin", BRANCH);
    remoteSha = git("rev-parse", `origin/${BRANCH}`);
  } catch {
    // No remote branch yet: the lease pushes only while it is still absent.
  }
  git("push", leaseArg(BRANCH, remoteSha), "origin", BRANCH);

  const open = gh(
    "pr",
    "list",
    "--repo",
    repo,
    "--head",
    BRANCH,
    "--base",
    "main",
    "--state",
    "open",
    "--json",
    "number",
    "--jq",
    ".[0].number // empty",
  );
  if (open) {
    gh("pr", "edit", open, "--repo", repo, "--body-file", body);
  } else {
    gh(
      "pr",
      "create",
      "--repo",
      repo,
      "--base",
      "main",
      "--head",
      BRANCH,
      "--title",
      "docs(audit): refresh the readiness report",
      "--body-file",
      body,
    );
  }
}

const COMMANDS = { snapshot, "claude-log": claudeLog, verify, decide, publish };

const name = process.argv[2];
if (!COMMANDS[name]) {
  console.error(
    `usage: readiness-refresh.mjs <${Object.keys(COMMANDS).join("|")}>`,
  );
  process.exit(2);
}
try {
  COMMANDS[name]();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

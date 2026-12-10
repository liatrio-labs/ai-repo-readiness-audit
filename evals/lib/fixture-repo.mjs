import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_SCRIPTS = fileURLToPath(
  new URL("../../ai-repo-readiness-audit/scripts/", import.meta.url),
);
const AUDIT = join(SKILL_SCRIPTS, "audit.mjs");
const FACTS_CACHE = fileURLToPath(new URL("../.cache/facts/", import.meta.url));
const COMMIT_DATE = "2026-11-20T10:00:00Z";

let scannerVersion;
function scannerHash() {
  if (!scannerVersion) {
    const hash = createHash("sha256");
    const files = readdirSync(SKILL_SCRIPTS, { recursive: true })
      .map(String)
      .filter((p) => p.endsWith(".mjs") || p.endsWith(".json"))
      .sort();
    for (const p of files)
      hash.update(p).update(readFileSync(join(SKILL_SCRIPTS, p)));
    scannerVersion = hash.digest("hex");
  }
  return scannerVersion;
}

function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

function buildRepo({ files, untracked }) {
  const root = mkdtempSync(join(tmpdir(), "readiness-eval-"));
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: COMMIT_DATE,
        GIT_COMMITTER_DATE: COMMIT_DATE,
      },
    });
  git(["init", "-q", "-b", "main"]);
  git(["config", "core.excludesFile", devNull]);
  git(["config", "user.email", "fixture@example.com"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "core.hooksPath", devNull]);
  writeFiles(root, files);
  git(["add", "-A"]);
  git(["commit", "-q", "--allow-empty", "--no-verify", "-m", "chore: fixture"]);
  writeFiles(root, untracked);
  return root;
}

function flagArgs(flags) {
  return Object.entries(flags).flatMap(([name, value]) => [
    `--${name}`,
    String(value),
  ]);
}

function runAudit(root, flags) {
  const env = { ...process.env };
  delete env.CI;
  delete env.AI_READINESS_UNATTENDED;
  execFileSync(process.execPath, [AUDIT, "--save", ...flagArgs(flags)], {
    cwd: root,
    stdio: "pipe",
    env,
  });
  return JSON.parse(
    readFileSync(join(root, ".ai-readiness", "facts.json"), "utf8"),
  );
}

export function auditFacts({ files = {}, untracked = {}, flags = {} }) {
  const key = createHash("sha256")
    .update(JSON.stringify({ files, untracked, flags, scanner: scannerHash() }))
    .digest("hex");
  const cached = join(FACTS_CACHE, `${key}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, "utf8"));

  const root = buildRepo({ files, untracked });
  try {
    const facts = runAudit(root, flags);
    mkdirSync(FACTS_CACHE, { recursive: true });
    writeFileSync(cached, JSON.stringify(facts));
    return facts;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

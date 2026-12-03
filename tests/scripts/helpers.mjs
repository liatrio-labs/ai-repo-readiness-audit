import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANSWER_KEYS,
  loadConfig,
  mergeAnswers,
  normalizeAnswer,
} from "../../ai-repo-readiness-audit/scripts/lib/config.mjs";
import { detectGit } from "../../ai-repo-readiness-audit/scripts/lib/detectors/utils.mjs";
import { gatherFacts } from "../../ai-repo-readiness-audit/scripts/lib/harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../..");
export const AUDIT = join(
  REPO_ROOT,
  "ai-repo-readiness-audit/scripts/audit.mjs",
);

const SCHEMA_VERSION = 30;

export const DEFAULT_COMMIT_DATE = new Date(
  Math.floor(Date.now() / 1000) * 1000 - 86_400_000,
).toISOString();
process.env.GIT_AUTHOR_DATE = DEFAULT_COMMIT_DATE;
process.env.GIT_COMMITTER_DATE = DEFAULT_COMMIT_DATE;
delete process.env.CI;
delete process.env.AI_READINESS_UNATTENDED;

export function makeRepo({
  files = {},
  symlinks = {},
  commits = ["chore: initial commit"],
  remote = null,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "ai-readiness-fixture-"));
  const git = (args, env) =>
    execFileSync("git", args, {
      cwd: root,
      stdio: "pipe",
      env: { ...process.env, ...env },
    });
  git(["init", "-q"]);
  git(["config", "core.excludesFile", devNull]);
  git(["config", "user.email", "fixture@example.com"]);
  git(["config", "user.name", "Fixture"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "core.hooksPath", "/dev/null"]);

  const write = (map) => {
    for (const [rel, content] of Object.entries(map)) {
      const p = join(root, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    }
  };
  write(files);
  for (const [rel, target] of Object.entries(symlinks)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    symlinkSync(target, p);
  }
  if (remote) git(["remote", "add", "origin", remote]);

  git(["add", "-A"]);
  for (const c of commits) {
    const {
      message,
      author,
      date,
      files: more = {},
    } = typeof c === "string" ? { message: c } : c;
    write(more);
    git(["add", "-A"]);
    const args = [
      "commit",
      "-q",
      "--allow-empty",
      "--no-verify",
      "-m",
      message,
      ...(author ? [`--author=${author}`] : []),
    ];
    git(args, date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {});
  }

  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function argValueFrom(args, name) {
  const idx = args.indexOf(`--${name}`);
  if (idx !== -1) {
    const v = args[idx + 1];
    return v && !v.startsWith("--") ? v : null;
  }
  const eqArg = args.find((a) => a.startsWith(`--${name}=`));
  return eqArg ? eqArg.slice(name.length + 3) : null;
}

function splitList(v) {
  const items = (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

function parseFlagAnswers(args) {
  const answers = {};
  for (const key of ANSWER_KEYS) {
    const raw = argValueFrom(args, key.replace(/_/g, "-"))?.trim();
    if (key === "harnesses" || key === "monorepo") {
      answers[key] =
        key === "harnesses"
          ? splitList(raw)
          : raw?.toLowerCase() === "no"
            ? "no"
            : splitList(raw);
    } else {
      answers[key] = normalizeAnswer(key, raw || null, () => {});
    }
  }
  return answers;
}

export function gatherInProcess(cwd, args = []) {
  const prev = process.cwd();
  process.chdir(cwd);
  const startDir = process.cwd();
  try {
    const git = detectGit();
    if (git.status !== "ok") {
      const detail = git.detail ? ` (${git.detail})` : "";
      throw new Error(`gatherInProcess: ${git.status}${detail}`);
    }
    process.chdir(git.root);
    const configArg = argValueFrom(args, "config");
    const config = loadConfig(git.root, configArg);
    const unattended = args.includes("--unattended");
    const trigger = unattended ? "flag" : null;
    const { answers, sources: answerSources } = mergeAnswers(
      parseFlagAnswers(args),
      config.answers,
      { unattended },
    );
    return gatherFacts({
      root: git.root,
      config,
      configSave: unattended
        ? {
            path: config.path,
            status: "unattended",
            found: config.found,
            created: false,
            saved: [],
            kept: [],
          }
        : null,
      answers,
      answerSources,
      unattended,
      trigger,
      schemaVersion: SCHEMA_VERSION,
      scriptPath: AUDIT,
      startDir,
      online: args.includes("--online"),
      remoteDir: argValueFrom(args, "remote-workflows"),
    });
  } finally {
    process.chdir(prev);
  }
}

export function runAudit(cwd, args = []) {
  const out = execFileSync(process.execPath, [AUDIT, ...args], {
    cwd,
    encoding: "utf8",
  });
  return JSON.parse(out);
}

export function lib(name) {
  return import(
    join(REPO_ROOT, `ai-repo-readiness-audit/scripts/lib/${name}.mjs`)
  );
}

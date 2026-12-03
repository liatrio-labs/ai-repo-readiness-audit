#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { detectGit, WORK_DIR } from "./lib/detectors/utils.mjs";
import {
  ANSWER_KEYS,
  CONFIG_FILE,
  ConfigError,
  configTemplate,
  loadConfig,
  mergeAnswers,
  normalizeAnswer,
  saveAnswers,
  writeTemplate,
} from "./lib/config.mjs";
import { gatherFacts } from "./lib/harness.mjs";

for (const v of [
  "GIT_LITERAL_PATHSPECS",
  "GIT_GLOB_PATHSPECS",
  "GIT_NOGLOB_PATHSPECS",
  "GIT_ICASE_PATHSPECS",
])
  delete process.env[v];

const SCHEMA_VERSION = 30;
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const START_DIR = process.cwd();

function argValue(name) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1) {
    const v = process.argv[idx + 1];
    return v && !v.startsWith("--") ? v : null;
  }
  const eqArg = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eqArg ? eqArg.slice(name.length + 3) : null;
}

function splitList(v) {
  const items = (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : null;
}

function parseAnswers() {
  const answers = {};
  const save = {};
  const warnings = [];
  const saveWarnings = [];
  for (const key of ANSWER_KEYS) {
    const flag = `--${key.replace(/_/g, "-")}`;
    const raw = argValue(flag.slice(2))?.trim();
    const warnTo = (list) => (msg) =>
      list.push(msg.replace(`answers.${key}`, flag));
    if (key === "harnesses" || key === "monorepo") {
      answers[key] =
        key === "harnesses"
          ? splitList(raw)
          : raw?.toLowerCase() === "no"
            ? "no"
            : splitList(raw);
      save[key] = normalizeAnswer(key, answers[key], (msg) =>
        warnTo(saveWarnings)(msg.replace("(ignored)", "(not saved)")),
      );
    } else {
      answers[key] = save[key] = normalizeAnswer(
        key,
        raw || null,
        warnTo(warnings),
      );
    }
  }
  return { answers, save, warnings, saveWarnings };
}

const off = (v) => /^(?:0|false|no|off)?$/i.test(String(v ?? "").trim());
function unattendedTrigger() {
  if (process.argv.includes("--unattended")) return "flag";
  const forced = process.env.AI_READINESS_UNATTENDED;
  if (forced != null && forced.trim() !== "")
    return off(forced) ? null : "env:AI_READINESS_UNATTENDED";
  return off(process.env.CI) ? null : "env:CI";
}

function savePath(root) {
  if (!process.argv.some((a) => a === "--save" || a.startsWith("--save=")))
    return null;
  const given = argValue("save");
  if (given) return { file: resolve(START_DIR, given), workDir: null };
  const workDir = join(root, WORK_DIR);
  return { file: join(workDir, "facts.json"), workDir };
}

const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

function saveFacts({ file, workDir }, json) {
  try {
    if (workDir) {
      if ([workDir, join(workDir, ".gitignore"), file].some(isLink))
        return `won't write to ${WORK_DIR}: it or a file in it is a symlink; pass --save <file> instead`;
      const tracked = execFileSync("git", ["ls-files", "-z", "--", WORK_DIR], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (tracked)
        return `won't write to ${WORK_DIR}: the repo commits files there; pass --save <file> instead`;
      mkdirSync(workDir, { recursive: true });
      try {
        writeFileSync(join(workDir, ".gitignore"), "*\n", { flag: "wx" });
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    } else {
      mkdirSync(dirname(file), { recursive: true });
    }
    writeFileSync(file, json);
    return null;
  } catch (err) {
    return `couldn't write ${file} (${err.code ?? err.message})`;
  }
}

function findRepo() {
  const git = detectGit();
  if (git.status === "no-git") {
    console.error(
      "ai-repo-readiness-audit/scripts/audit.mjs: git is not installed or not on PATH",
    );
    process.exit(3);
  }
  if (git.status === "not-a-repo") {
    console.error(
      `ai-repo-readiness-audit/scripts/audit.mjs: not inside a git repository (${git.detail})`,
    );
    process.exit(2);
  }
  return git;
}

function initConfig() {
  if (!process.argv.includes("--write")) {
    process.stdout.write(configTemplate());
    return;
  }
  const { root } = findRepo();
  if (!writeTemplate(root)) {
    console.error(
      `ai-repo-readiness-audit/scripts/audit.mjs: ${CONFIG_FILE} already exists at the repo root; not overwriting it`,
    );
    process.exit(6);
  }
  console.log(
    `ai-repo-readiness-audit/scripts/audit.mjs: wrote ${CONFIG_FILE} at the repo root`,
  );
}

function main() {
  if (process.argv.includes("--init-config")) return initConfig();
  const git = findRepo();
  const save = savePath(git.root);
  process.chdir(git.root);

  const configArg = argValue("config");
  const configOrExit = (fn) => {
    try {
      return fn();
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      console.error(
        `ai-repo-readiness-audit/scripts/audit.mjs: ${err.message}`,
      );
      process.exit(5);
    }
  };
  let config = configOrExit(() => loadConfig(git.root, configArg));
  const flags = parseAnswers();
  const trigger = unattendedTrigger();
  const unattended = trigger !== null;
  let configSave = null;
  if (unattended) {
    configSave = {
      path: config.path,
      status: "unattended",
      found: config.found,
      created: false,
      saved: [],
      kept: [],
    };
  } else if (process.argv.includes("--no-save-config")) {
    configSave = {
      path: config.path,
      status: "opted-out",
      found: config.found,
      created: false,
      saved: [],
      kept: [],
    };
  } else if (process.argv.includes("--save-config")) {
    configSave = configOrExit(() =>
      saveAnswers(git.root, configArg, flags.save),
    );
    if (configSave.status === "saved")
      config = configOrExit(() => loadConfig(git.root, configArg));
    config.warnings.push(...flags.saveWarnings);
  }
  config.warnings.push(...flags.warnings);
  const { answers, sources: answerSources } = mergeAnswers(
    flags.answers,
    config.answers,
    { unattended },
  );
  const remoteDir = argValue("remote-workflows");
  const out = gatherFacts({
    root: git.root,
    config,
    configSave,
    answers,
    answerSources,
    unattended,
    trigger,
    schemaVersion: SCHEMA_VERSION,
    scriptPath: SCRIPT_PATH,
    startDir: START_DIR,
    online: process.argv.includes("--online"),
    remoteDir,
  });

  const json = JSON.stringify(out, null, 2) + "\n";
  if (!save) return process.stdout.write(json);
  const error = saveFacts(save, json);
  if (error) {
    console.error(`ai-repo-readiness-audit/scripts/audit.mjs: --save ${error}`);
    process.exit(7);
  }
  process.stdout.write(save.file + "\n");
}

main();

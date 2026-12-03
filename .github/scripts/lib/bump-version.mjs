import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseSkillVersion,
  setSkillVersion,
} from "../../../ai-repo-readiness-audit/scripts/lib/skill-version.mjs";
import { writeManifests } from "./plugin-manifests.mjs";

export const REPO_ROOT = resolve(
  fileURLToPath(import.meta.url),
  "..",
  "..",
  "..",
  "..",
);
export const SKILL_FILES = ["ai-repo-readiness-audit/SKILL.md"];
export const BUMPS = ["major", "minor", "patch"];

export function bumpType(message) {
  const text = String(message ?? "");
  const header = text.split(/\r?\n/, 1)[0].trim();
  const m = header.match(/^(\w+)(?:\([^)]*\))?(!)?:\s/);
  if (m?.[2] || /^BREAKING[ -]CHANGE:/m.test(text)) return "major";
  if (m && m[1].toLowerCase() === "feat") return "minor";
  return "patch";
}

export function nextVersion(version, type) {
  const parts = String(version).split(".").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0))
    throw new Error(`not a MAJOR.MINOR.PATCH version: ${version}`);
  const [major, minor, patch] = parts;
  if (type === "major") return `${major + 1}.0.0`;
  if (type === "minor") return `${major}.${minor + 1}.0`;
  if (type === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`bump must be one of ${BUMPS.join(", ")}: ${type}`);
}

export const RELEASE_COMMIT = /^chore\(release\):/;

export function bumpForMessages(version, messages) {
  const merges = messages
    .map((m) => String(m ?? "").trim())
    .filter((m) => m && !RELEASE_COMMIT.test(m));
  const bumps = merges.map(bumpType);
  return { to: bumps.reduce(nextVersion, version), bumps };
}

export function currentVersion(root = REPO_ROOT) {
  const found = SKILL_FILES.map((f) => [
    f,
    parseSkillVersion(readFileSync(join(root, f), "utf8")),
  ]);
  const missing = found.filter(([, v]) => !v).map(([f]) => f);
  if (missing.length)
    throw new Error(`no metadata.version in ${missing.join(", ")}`);
  const versions = new Set(found.map(([, v]) => v));
  if (versions.size > 1)
    throw new Error(
      `SKILL.md versions differ: ${found.map(([f, v]) => `${f}=${v}`).join(", ")}`,
    );
  return found[0][1];
}

function writeVersion(to, root) {
  for (const f of SKILL_FILES) {
    const path = join(root, f);
    writeFileSync(path, setSkillVersion(readFileSync(path, "utf8"), to));
  }
  writeManifests(root);
}

export function bump(type, root = REPO_ROOT) {
  const from = currentVersion(root);
  const to = nextVersion(from, type);
  writeVersion(to, root);
  return { from, to, type };
}

export function bumpFromLog(messages, root = REPO_ROOT) {
  const from = currentVersion(root);
  const { to, bumps } = bumpForMessages(from, messages);
  if (to !== from) writeVersion(to, root);
  return { from, to, bumps };
}

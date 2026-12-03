import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compilePattern, ownerMatcher } from "./owners.mjs";
import { extractFrontmatterField } from "./skills.mjs";
import { readSafe, toPosix, trackedFiles } from "./utils.mjs";
import { currentContext } from "../runtime/context.mjs";

const ENGINE_NAMES = new Set([
  "ai-repo-readiness-audit",
  "ai-readiness",
  "ai-readiness-remediation",
]);
const INSTALLED_SKILL_RE = /(^|\/)\.[^/]+\/skills\/[^/]+\/SKILL\.md$/;

const ENGINE_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const ENGINE_LAYOUT = /^(SKILL\.md|references\/[^/]+\.md|scripts\/.+\.mjs)$/;
const RETIRED_ENGINE_RELS = new Set([
  "references/scope.md",
  "references/03-scope.md",
]);
const LEGACY_ENGINE_RELS = new Map([
  ["references/04-checks.md", "references/checks.md"],
  ["references/04-verdicts.md", "references/verdicts.md"],
  ["references/05-config.md", "references/config.md"],
  ["references/06-docs-judge.md", "references/docs-judge.md"],
  ["references/07-effort.md", "references/effort.md"],
]);
function isEngineRel(rel) {
  const rels = currentContext().engineRel;
  if (!rels.has(rel)) {
    if (RETIRED_ENGINE_RELS.has(rel)) {
      rels.set(rel, true);
    } else {
      const current = LEGACY_ENGINE_RELS.get(rel) ?? rel;
      rels.set(
        rel,
        ENGINE_LAYOUT.test(current) && existsSync(join(ENGINE_ROOT, current)),
      );
    }
  }
  return rels.get(rel);
}

export function engineCopies() {
  const c = currentContext();
  if (!c.engineCopies) {
    c.engineCopies = trackedFiles()
      .filter(
        (p) =>
          INSTALLED_SKILL_RE.test(p) &&
          ENGINE_NAMES.has(extractFrontmatterField(readSafe(p) ?? "", "name")),
      )
      .map((p) => p.slice(0, -"SKILL.md".length));
  }
  return c.engineCopies;
}

export function isEngineCopy(p) {
  const dir = engineCopies().find((d) => p.startsWith(d));
  return Boolean(dir) && isEngineRel(p.slice(dir.length));
}

export function runningEngine() {
  const rel = toPosix(relative(process.cwd(), ENGINE_ROOT));
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel + "/" : null;
}

export function isEngineFile(p) {
  const running = runningEngine();
  return (
    isEngineCopy(p) ||
    (Boolean(running) &&
      p.startsWith(running) &&
      isEngineRel(p.slice(running.length)))
  );
}

export function linguistPatterns() {
  const c = currentContext();
  if (c.linguist) return c.linguist;
  c.linguist = [];
  if (!trackedFiles().includes(".gitattributes")) return c.linguist;
  for (const line of (readSafe(".gitattributes") ?? "").split(/\r?\n/)) {
    const [pattern, ...attrs] = line.trim().split(/\s+/);
    if (!pattern || pattern.startsWith("#")) continue;
    for (const a of attrs) {
      const m = a.match(/^linguist-(generated|vendored)(=true)?$/);
      if (m)
        c.linguist.push({
          pattern,
          kind: m[1] === "generated" ? "generated" : "vendored",
        });
    }
  }
  return c.linguist;
}

export function isLinguistMarked(p) {
  const c = currentContext();
  if (!c.byLinguist) {
    const rules = linguistPatterns().map((l, i) => ({
      pattern: l.pattern,
      owners: [l.kind],
      line: i + 1,
      ...compilePattern(l.pattern),
    }));
    c.byLinguist = rules.length ? ownerMatcher(rules) : () => false;
  }
  return Boolean(c.byLinguist(p));
}

export const notSource = (p) => isEngineCopy(p) || isLinguistMarked(p);

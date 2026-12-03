import { notSource } from "../not-source.mjs";
import { isFile, listDir, trackedFiles } from "../utils.mjs";
import { currentContext } from "../../runtime/context.mjs";

export const VENDORED = [
  "node_modules/",
  "vendor/",
  "third_party/",
  "bower_components/",
];
export const FIXTURE = [
  "testdata/",
  "fixtures/",
  "__fixtures__/",
  "test-fixtures/",
];
export function underAny(p, dirs) {
  for (const d of dirs) {
    const i = p.indexOf(d);
    if (i === 0 || (i > 0 && p[i - 1] === "/")) return true;
  }
  return false;
}

export const LIMITS = {
  manifests: 20,
  languages: 15,
  projects: 200,
  runnerDirs: 50,
  workspaces: 25,
  members: 50,
};

export const base = (p) => p.slice(p.lastIndexOf("/") + 1);
export const dirOf = (p) =>
  p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".";
export const inDir = (dir, name) => (dir === "." ? name : `${dir}/${name}`);
export const depth = (dir) => (dir === "." ? 0 : dir.split("/").length);

export function trackedSet() {
  const c = currentContext();
  if (!c.invTrackedSet) c.invTrackedSet = new Set(trackedFiles());
  return c.invTrackedSet;
}

export function scanFiles() {
  const c = currentContext();
  if (c.invScan) return c.invScan;
  c.invScan = { tracked: [], code: [], clean: [] };
  const byDir = new Map();
  for (const p of trackedFiles()) {
    const dir = p.slice(0, p.lastIndexOf("/") + 1);
    let kind = byDir.get(dir);
    if (kind === undefined) {
      kind = underAny(dir, VENDORED) ? 0 : underAny(dir, FIXTURE) ? 1 : 2;
      byDir.set(dir, kind);
    }
    if (kind === 0) continue;
    c.invScan.tracked.push(p);
    if (notSource(p)) continue;
    c.invScan.code.push(p);
    if (kind > 1) c.invScan.clean.push(p);
  }
  return c.invScan;
}

// Root entries by exact on-disk name, so a case-insensitive filesystem
// doesn't report `makefile` when the file is `Makefile`. Covers untracked
// root files too.
export function existsExact(path) {
  if (trackedSet().has(path)) return true;
  if (path.includes("/")) return false;
  const c = currentContext();
  if (!c.invRootNames) {
    try {
      c.invRootNames = new Set(listDir("."));
    } catch {
      c.invRootNames = new Set();
    }
  }
  return c.invRootNames.has(path) && isFile(path);
}

export function globToRe(glob) {
  const g = glob.replace(/^\.\//, "").replace(/\/+$/, "");
  const src = g
    .split(/(\*\*\/?|\*|\?)/)
    .map((part) => {
      if (part === "**/" || part === "**") return "(?:.*/)?";
      if (part === "*") return "[^/]*";
      if (part === "?") return "[^/]";
      return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${src.replace(/\(\?:\.\*\/\)\?$/, ".*")}$`);
}

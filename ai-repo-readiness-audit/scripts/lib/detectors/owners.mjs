import { isDir, isFile, readSafe, toPosix, trackedFiles } from "./utils.mjs";
import { mergePaths } from "../config.mjs";

export const CODEOWNERS_PATHS = [
  ".github/CODEOWNERS",
  "CODEOWNERS",
  "docs/CODEOWNERS",
  ".gitlab/CODEOWNERS",
  ".bitbucket/CODEOWNERS",
];

const isOwnersFile = (p) => p === "OWNERS" || p.endsWith("/OWNERS");

export function configuredOwnership(entry) {
  const codeowners = [];
  const owners = [];
  for (const p of entry?.paths ?? []) {
    const files = isDir(p)
      ? ["CODEOWNERS", "OWNERS"]
          .map((n) => (p === "." ? n : `${p}/${n}`))
          .filter(isFile)
      : [p];
    for (const f of files)
      (isOwnersFile(f) ? owners : codeowners).push(toPosix(f));
  }
  return { codeowners, owners, replace: Boolean(entry?.replace) };
}

export function findCodeowners(
  entry,
  builtIn = CODEOWNERS_PATHS,
  exists = isFile,
) {
  const cfg = configuredOwnership(entry);
  const path = mergePaths(builtIn, {
    paths: cfg.codeowners,
    replace: cfg.replace,
  }).find(exists);
  if (!path) return null;
  return {
    path: toPosix(path),
    source: cfg.codeowners.includes(path) ? "config" : "built-in",
  };
}

export function ownersFilePaths(entry, tracked = trackedFiles()) {
  const cfg = configuredOwnership(entry);
  return cfg.replace
    ? cfg.owners
    : [...new Set([...tracked.filter(isOwnersFile), ...cfg.owners])];
}

const ALT_OWNERSHIP_CONFIGS = [".pullapprove.yml", ".pullapprove.yaml"];

const CATCH_ALL = new Set(["*", "**", "/**", "/"]);
const MAX_SAMPLE = 10;
const OWNER_RE = /^@@?[\w.-]+(?:\/[\w.-]+)*$|^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function segmentRe(seg) {
  let out = "";
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "\\" && i + 1 < seg.length)
      out += seg[++i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = seg.indexOf("]", i + 1);
      if (end === -1) out += "\\[";
      else {
        out += `[${seg
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else out += c.replace(/[.+^${}()|\]\\/]/g, "\\$&");
  }
  return out;
}

const GLOBSTAR = Symbol("**");

// Compile a CODEOWNERS pattern with GitHub's gitignore-style semantics:
//   - a slash at the start or middle anchors to the repo root, otherwise the
//     pattern matches at any depth;
//   - a literal last segment (`/apps/web`, `docs/`) owns everything under it;
//   - a wildcard last segment (`docs/*`, `*.js`) matches only at that level;
//   - `**` spans any number of directories.
export function compilePattern(pattern) {
  const dirOnly = pattern.endsWith("/");
  const body = pattern.replace(/^\//, "").replace(/\/+$/, "");
  const anchored = pattern.startsWith("/") || body.includes("/");
  if (body === "" || body === "**")
    return { segs: [GLOBSTAR], mode: "prefix", prefix: "" };

  const raw = body.split("/");
  const segs = raw.map((seg) => {
    if (seg === "**") return GLOBSTAR;
    if (!/[*?[\\]/.test(seg)) return seg;
    return new RegExp(`^${segmentRe(seg)}$`);
  });
  if (!anchored) segs.unshift(GLOBSTAR);
  const last = segs[segs.length - 1];
  const mode =
    dirOnly || last === GLOBSTAR
      ? "dir"
      : typeof last === "string"
        ? "prefix"
        : "exact";

  const literal = [];
  if (anchored) {
    for (const seg of segs) {
      if (typeof seg !== "string") break;
      literal.push(seg);
    }
    if (literal.length === segs.length && !dirOnly) literal.pop();
  }
  return { segs, mode, prefix: literal.join("/") };
}

function matchSegs(r, parts, asDir = false, pi = 0, si = 0) {
  if (pi === r.segs.length) {
    if (asDir) return r.mode !== "exact";
    return r.mode === "exact"
      ? si === parts.length
      : r.mode === "dir"
        ? si < parts.length
        : true;
  }
  const seg = r.segs[pi];
  if (seg === GLOBSTAR) {
    for (let k = si; k <= parts.length; k++)
      if (matchSegs(r, parts, asDir, pi + 1, k)) return true;
    return false;
  }
  if (si >= parts.length) return false;
  const ok = typeof seg === "string" ? seg === parts[si] : seg.test(parts[si]);
  return ok && matchSegs(r, parts, asDir, pi + 1, si + 1);
}

export function patternCovers(pattern, path) {
  const r = compilePattern(pattern.replace(/^\.\//, ""));
  const parts = path.split("/");
  return matchSegs(r, parts, true) || matchSegs(r, parts);
}

function parseLine(raw) {
  const line = raw.trim();
  if (!line || line.startsWith("#")) return null;
  const tokens = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) {
      cur += c + line[++i];
      continue;
    }
    if (/\s/.test(c)) {
      if (cur) tokens.push(cur);
      cur = "";
      continue;
    }
    if (c === "#" && !cur) break;
    cur += c;
  }
  if (cur) tokens.push(cur);
  if (tokens.length === 0) return null;
  return { pattern: tokens[0], owners: tokens.slice(1) };
}

// GitLab section header: `[Name]`, `^[Optional]`, `[Name][2]`, optionally
// followed by default owners for the section's entries.
const GITLAB_SECTION_RE = /^\^?\[[^\]]+\](?:\[\d+\])?\s*(.*)$/;

export function parseCodeowners(content) {
  const rules = [];
  let sectionOwners = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const section = trimmed.match(GITLAB_SECTION_RE);
    if (section) {
      sectionOwners = section[1]
        .split(/\s+/)
        .filter((t) => t && !t.startsWith("#"));
      continue;
    }
    const parsed = parseLine(lines[i]);
    if (!parsed || parsed.pattern.startsWith("!")) continue; // negation is unsupported
    const owners = parsed.owners.length ? parsed.owners : sectionOwners;
    rules.push({
      ...parsed,
      owners,
      line: i + 1,
      ...compilePattern(parsed.pattern),
    });
  }
  return rules;
}

export function ownerMatcher(rules) {
  const buckets = new Map();
  rules.forEach((r, idx) => {
    if (!buckets.has(r.prefix)) buckets.set(r.prefix, []);
    buckets.get(r.prefix).push(idx);
  });
  const byDir = new Map();
  const forDir = (dir) => {
    let entry = byDir.get(dir);
    if (entry) return entry;
    const candidates = [...(buckets.get("") ?? [])];
    let slash = dir ? dir.indexOf("/") : -1;
    while (dir) {
      const hit = buckets.get(slash === -1 ? dir : dir.slice(0, slash));
      if (hit) candidates.push(...hit);
      if (slash === -1) break;
      slash = dir.indexOf("/", slash + 1);
    }
    candidates.sort((a, b) => b - a);
    const dirParts = dir ? dir.split("/") : [];
    const dirHit =
      candidates.find((idx) => matchSegs(rules[idx], dirParts, true)) ?? -1;
    const fileRules = candidates.filter(
      (idx) => idx > dirHit && rules[idx].mode !== "dir",
    );
    entry = { dirHit, fileRules };
    byDir.set(dir, entry);
    return entry;
  };
  let lastDir = null;
  let lastEntry = null;
  return (path) => {
    const cut = path.lastIndexOf("/");
    const dir = cut === -1 ? "" : path.slice(0, cut);
    if (dir !== lastDir) {
      lastDir = dir;
      lastEntry = forDir(dir);
    }
    const { dirHit, fileRules } = lastEntry;
    const base = path.slice(cut + 1);
    for (const idx of fileRules) {
      const last = rules[idx].segs[rules[idx].segs.length - 1];
      if (
        typeof last === "string"
          ? last !== base
          : last !== GLOBSTAR && !last.test(base)
      )
        continue;
      if (matchSegs(rules[idx], path.split("/")))
        return rules[idx].owners.length > 0;
    }
    return dirHit !== -1 && rules[dirHit].owners.length > 0;
  };
}

function invalidLines(rules, tracked) {
  let split;
  const matchesAny = (r) => {
    split ??= tracked.map((p) => p.split("/"));
    const pre = r.prefix ? r.prefix + "/" : "";
    for (let i = 0; i < tracked.length; i++) {
      if (pre && tracked[i] !== r.prefix && !tracked[i].startsWith(pre))
        continue;
      if (matchSegs(r, split[i])) return true;
    }
    return false;
  };
  const out = [];
  for (const r of rules) {
    const bad = r.owners.find((o) => !OWNER_RE.test(o));
    if (bad)
      out.push({
        line: r.line,
        pattern: r.pattern,
        reason: `bad owner ${JSON.stringify(bad)}`,
      });
    else if (!CATCH_ALL.has(r.pattern) && !matchesAny(r))
      out.push({
        line: r.line,
        pattern: r.pattern,
        reason: "matches no tracked file",
      });
  }
  return out;
}

function spreadSample(paths, n) {
  const seen = new Set();
  const out = [];
  for (const p of paths) {
    const top = p.includes("/") ? p.slice(0, p.indexOf("/")) : "";
    if (seen.has(top)) continue;
    seen.add(top);
    out.push(p);
    if (out.length === n) return out;
  }
  for (const p of paths) {
    if (out.length === n) break;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function buildOwnership({ codeowners } = {}) {
  const found = findCodeowners(codeowners);
  const file = found?.path ?? null;
  const rules = file ? parseCodeowners(readSafe(file) ?? "") : [];
  const tracked = trackedFiles();
  const ownersPaths = ownersFilePaths(codeowners, tracked);
  const ownersDirs = new Set(
    ownersPaths.map((p) =>
      p === "OWNERS" ? "" : p.slice(0, -"/OWNERS".length),
    ),
  );
  const alternatives = ALT_OWNERSHIP_CONFIGS.filter((p) => isFile(p));

  const hasCatchAll =
    ownersDirs.has("") ||
    rules.some((r) => CATCH_ALL.has(r.pattern) && r.owners.length > 0);
  const result = {
    file,
    file_source: found?.source ?? null,
    rules_count: rules.length,
    has_catch_all: hasCatchAll,
    coverage_percent: null,
    tracked_files: tracked.length,
    owned_files: null,
    unowned_sample: [],
    owners_files: {
      count: ownersPaths.length,
      paths: ownersPaths.slice(0, MAX_SAMPLE),
    },
    alternatives,
    invalid_lines: [],
    invalid_count: 0,
  };
  if (!file && ownersPaths.length === 0) return result;
  const invalid = invalidLines(rules, tracked);
  result.invalid_lines = invalid.slice(0, MAX_SAMPLE);
  result.invalid_count = invalid.length;

  const matches = ownerMatcher(rules);
  const underOwners = (path) => {
    if (ownersDirs.size === 0) return false;
    if (ownersDirs.has("")) return true;
    let slash = path.lastIndexOf("/");
    while (slash !== -1) {
      if (ownersDirs.has(path.slice(0, slash))) return true;
      slash = path.lastIndexOf("/", slash - 1);
    }
    return false;
  };
  const unowned = [];
  let owned = 0;
  for (const p of tracked) {
    if (underOwners(p) || matches(p)) owned++;
    else unowned.push(p);
  }
  result.owned_files = owned;
  result.coverage_percent = tracked.length
    ? Math.floor((owned / tracked.length) * 1000) / 10
    : 0;
  result.unowned_sample = spreadSample(unowned, MAX_SAMPLE);
  return result;
}

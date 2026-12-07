import { execFileSync } from "node:child_process";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import {
  insideRepo,
  isDir,
  isFile,
  lineCount,
  listDir,
  literal,
  readSafe,
  toPosix,
  trackedFiles,
} from "./utils.mjs";
import { parseJsonc } from "./jsonc.mjs";
import { tomlEntries } from "./inventory.mjs";
import { mergePaths } from "../config.mjs";

// The dot folders whose skills/ some harness reads, per its docs (checked
// 2026-11): .agents (the shared folder most harnesses read), plus each
// harness's own (.agent is Factory Droid's alias, .clinerules Cline's).
const HARNESS_FOLDERS = [
  "agents",
  "claude",
  "github",
  "cursor",
  "gemini",
  "devin",
  "windsurf",
  "codex",
  "opencode",
  "kiro",
  "roo",
  "factory",
  "junie",
  "goose",
  "augment",
  "qwen",
  "cline",
  "clinerules",
  "warp",
  "copilot",
  "cognition",
  "codeium",
  "agent",
];
export const SKILL_SEARCH_ROOTS = [
  ".github/skills",
  ".claude/skills",
  "skills",
  ".agents/skills",
  ...HARNESS_FOLDERS.map((h) => `.${h}/skills`).filter(
    (d) => ![".github/skills", ".claude/skills", ".agents/skills"].includes(d),
  ),
];

// Skills checks: is organizational knowledge packaged as installable skills?
// Convention: skill packages live under `.agents/skills/<name>/SKILL.md` and
// Claude Code resolves them via `.claude/skills/` → `.agents/skills/` symlink
// (workaround for anthropics/claude-code#31005).

// A SKILL.md's YAML frontmatter and the body after it. Line endings are
// normalized first: a file saved on Windows has CRLF endings (or bare CR),
// and `.` won't match the `\r`.
function splitFrontmatter(content) {
  const text = content.replace(/\r\n?/g, "\n");
  const m = text.match(/^---\s*\n([\s\S]*?)\n---[^\n]*(?:\n|$)/);
  return m
    ? { yaml: m[1], body: text.slice(m[0].length) }
    : { yaml: null, body: text };
}

export function extractFrontmatterField(content, field) {
  const { yaml } = splitFrontmatter(content);
  if (yaml === null) return null;
  const lines = yaml.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const keyMatch = lines[i].match(new RegExp(`^${field}:\\s*(.*)$`));
    if (!keyMatch) continue;
    const raw = keyMatch[1].trim();
    if (/^[>|][+-]?$/.test(raw)) {
      const folded = raw.startsWith(">");
      const continuation = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s/.test(lines[j])) continuation.push(lines[j].trim());
        else break;
      }
      return folded ? continuation.join(" ") : continuation.join("\n");
    }
    return raw.replace(/^['"]|['"]$/g, "");
  }
  return null;
}

const FILLER_WORD_RE =
  /best practices|\bTODO\b|\bTBD\b|placeholder|coming soon/i;
const FILLER_LINE_RE =
  /^(?:(?:follow|use|apply)\s+)?(?:(?:the|our)\s+)?(?:\w+\s+)?(?:best practices|todo|tbd|placeholder|coming soon)$/i;
const NAMES_PATH_RE =
  /[\w-]+\/[\w./-]+|\w\.(?:md|mdx|json|ya?ml|toml|txt)\b|\]\(|https?:\/\//i;
const MAX_FILLER_CHARS = 60;
const isFiller = (line) => {
  const bare = line
    .replace(/^[-*>\s]+/, "")
    .replace(/[.:;!,\s]+$/, "")
    .trim();
  if (FILLER_LINE_RE.test(bare)) return true;
  return (
    FILLER_WORD_RE.test(line) &&
    line.length <= MAX_FILLER_CHARS &&
    !NAMES_PATH_RE.test(line)
  );
};
function skillBody(content) {
  const lines = splitFrontmatter(content)
    .body.split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^#{1,6}\s/.test(l));
  return {
    body_lines: lines.length,
    stub: lines.length === 0 || (lines.length <= 2 && lines.every(isFiller)),
  };
}

function isSymlinkPath(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function skillPackageRecord(skillMdPath, fromConfig) {
  const content = readSafe(skillMdPath) ?? "";
  const name = extractFrontmatterField(content, "name");
  const description = extractFrontmatterField(content, "description");
  return {
    path: toPosix(dirname(skillMdPath)),
    skill_md_path: toPosix(skillMdPath),
    skill_md_line_count: lineCount(skillMdPath),
    name,
    description,
    has_description: typeof description === "string" && description.length > 0,
    ...skillBody(content),
    ...(fromConfig ? { source: "config" } : {}),
  };
}

function noteSkillPackage(found, seenReal, skillMdPath, fromConfig = false) {
  const dir = toPosix(dirname(skillMdPath));
  if (found.has(dir)) return;
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    /* keep the lexical path */
  }
  if (seenReal.has(real)) return;
  seenReal.add(real);
  found.set(dir, skillPackageRecord(skillMdPath, fromConfig));
}

function orderedSkillSearchRoots(skills) {
  const searchRoots = mergePaths(SKILL_SEARCH_ROOTS, skills);
  return [
    ...searchRoots.filter((b) => !isSymlinkPath(b)),
    ...searchRoots.filter(isSymlinkPath),
  ];
}

function noteConfiguredSkillMdFiles(configured, note) {
  for (const p of configured)
    if (/(^|\/)SKILL\.md$/.test(p) && isFile(p)) note(p, true);
}

function noteSkillSubdirs(base, at, fromConfig, note) {
  try {
    const subs = listDir(base, { withFileTypes: true }).filter((e) =>
      e.isDirectory(),
    );
    for (const s of subs) {
      const skillMd = `${at}${s.name}/SKILL.md`;
      if (isFile(skillMd)) note(skillMd, fromConfig);
    }
  } catch {
    /* ignore */
  }
}

function scanSkillRootDirs(roots, configured, note) {
  for (const base of roots) {
    if (!isDir(base)) continue;
    const fromConfig = configured.has(base);
    const at = base === "." ? "" : `${base}/`;
    if (fromConfig && isFile(`${at}SKILL.md`)) note(`${at}SKILL.md`, true);
    noteSkillSubdirs(base, at, fromConfig, note);
  }
}

function isTopLevelSkillDir(name) {
  if (name.startsWith(".") && name !== ".github") return false;
  if (name === "node_modules" || name === "vendor") return false;
  return true;
}

function scanTopLevelSkillPackages(note) {
  try {
    const entries = listDir(".", { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || !isTopLevelSkillDir(e.name)) continue;
      const skillMd = `${e.name}/SKILL.md`;
      if (isFile(skillMd)) note(skillMd);
    }
  } catch {
    /* ignore */
  }
}

function noteShippedSkillPackages(skills, note) {
  for (const pkg of shippedPackagePaths({ skills })) {
    const skillMd = pkg === "." ? "SKILL.md" : `${pkg}/SKILL.md`;
    if (isFile(skillMd)) note(skillMd);
  }
}

export function detectSkillPackages({ skills } = {}) {
  const configured = new Set(skills?.paths ?? []);
  const found = new Map();
  const seenReal = new Set();
  const note = (skillMdPath, fromConfig = false) =>
    noteSkillPackage(found, seenReal, skillMdPath, fromConfig);

  noteConfiguredSkillMdFiles(configured, note);
  scanSkillRootDirs(orderedSkillSearchRoots(skills), configured, note);
  if (skills?.replace) return [...found.values()];

  scanTopLevelSkillPackages(note);
  noteShippedSkillPackages(skills, note);

  return [...found.values()];
}

export function checkSkillsDir({ skills: entry } = {}) {
  const AGENTS_SKILLS = ".agents/skills";
  const CLAUDE_SKILLS = ".claude/skills";
  const configured = (entry?.paths ?? []).filter(isDir);
  const dirs = mergePaths(
    [AGENTS_SKILLS],
    entry && { ...entry, paths: configured },
  ).filter(isDir);

  const agentsExists = dirs.length > 0;
  const skills = [];
  const seenReal = new Set();
  const add = (dir, skillMdPath) => {
    if (!isFile(skillMdPath)) return;
    let real = dir;
    try {
      real = realpathSync(dir);
    } catch {
      /* keep the lexical path */
    }
    if (seenReal.has(real)) return;
    seenReal.add(real);
    const content = readSafe(skillMdPath) ?? "";
    const name = extractFrontmatterField(content, "name");
    const description = extractFrontmatterField(content, "description");
    skills.push({
      path: toPosix(dir),
      name,
      description,
      has_description:
        typeof description === "string" && description.length > 0,
    });
  };
  for (const base of dirs) {
    if (configured.includes(base)) add(base, `${base}/SKILL.md`);
    try {
      for (const e of listDir(base, { withFileTypes: true })) {
        if (e.isDirectory())
          add(`${base}/${e.name}`, `${base}/${e.name}/SKILL.md`);
      }
    } catch {
      /* ignore */
    }
  }

  let claudeExists = false;
  let claudeIsSymlink = false;
  let claudeTarget = null;
  let claudePointsToAgentsSkills = false;
  try {
    const lst = lstatSync(CLAUDE_SKILLS);
    claudeExists = true;
    claudeIsSymlink = lst.isSymbolicLink();
    if (claudeIsSymlink) {
      const raw = readlinkSync(CLAUDE_SKILLS);
      claudeTarget = toPosix(raw);
      const resolved = toPosix(relative(".", resolve(".claude", raw)));
      claudePointsToAgentsSkills = mergePaths([AGENTS_SKILLS], entry).includes(
        resolved,
      );
    }
  } catch {
    /* doesn't exist */
  }

  const allHaveDescriptions =
    skills.length > 0 && skills.every((s) => s.has_description);

  return {
    shipped: shippedSkills({ skills: entry }),
    agents_skills_dir: {
      exists: agentsExists,
      path: dirs[0] ?? AGENTS_SKILLS,
      configured_paths: configured.filter((p) => dirs.includes(p)),
      skill_count: skills.length,
      all_have_descriptions: allHaveDescriptions,
      skills,
    },
    claude_skills_symlink: {
      exists: claudeExists,
      is_symlink: claudeIsSymlink,
      symlink_target: claudeTarget,
      points_to_agents_skills: claudePointsToAgentsSkills,
    },
  };
}

export const HARNESS_SKILL_DIRS = [
  ".agents/skills",
  ".claude/skills",
  ".github/skills",
  ".cursor/skills",
  ".gemini/skills",
  ".devin/skills",
  ".windsurf/skills",
];
const SKILL_FOLDER_RE = new RegExp(
  `(?:^|/)\\.(?:${HARNESS_FOLDERS.join("|")})/skills$|^skills$`,
);
const NOT_SKILL_DIR_RE =
  /(?:^|\/)(?:node_modules|vendor|third_party|tests?|__tests__|spec|fixtures?|testdata|examples?|samples?)\//;
// A local plugin: one harness's manifest, with skills under the plugin's skills/.
// .plugin is Copilot's legacy (OpenPlugin) location; .github/plugin holds its
// marketplace.json, not a manifest.
const PLUGIN_MANIFEST_RE =
  /(^|\/)(?:\.claude-plugin|\.codex-plugin|\.cursor-plugin|\.devin-plugin|\.factory-plugin|\.plugin)\/plugin\.json$/;
const AGENT_PLUGIN_RE = /(^|\/)plugin\.json$/;

function pluginSkillsDir(root) {
  return root === "." ? "skills" : `${root}/skills`;
}

function configuredSkillPkgs(entry) {
  return new Set(
    (entry?.paths ?? []).map((p) => p.replace(/\/?SKILL\.md$/, "") || "."),
  );
}

function skillMdEntries(tracked) {
  return tracked
    .filter((p) => /(^|\/)SKILL\.md$/.test(p))
    .map((p) => {
      const pkg = p.replace(/\/?SKILL\.md$/, "") || ".";
      return {
        pkg,
        parent: pkg.includes("/") ? pkg.slice(0, pkg.lastIndexOf("/")) : ".",
      };
    });
}

function addSeenPkg(map, seen, key, pkg) {
  if (seen.has(pkg)) return;
  seen.add(pkg);
  map.set(key, [...(map.get(key) ?? []), pkg]);
}

function collectPluginManifests(tracked, parents) {
  const manifests = new Map();
  for (const p of tracked) {
    const vendor = PLUGIN_MANIFEST_RE.test(p);
    if (!vendor && !AGENT_PLUGIN_RE.test(p)) continue;
    const root =
      p.replace(vendor ? PLUGIN_MANIFEST_RE : AGENT_PLUGIN_RE, "") || ".";
    if (!vendor && !parents.has(pluginSkillsDir(root))) continue;
    manifests.set(root, [...(manifests.get(root) ?? []), p]);
  }
  return manifests;
}

function folderRootForSkill(parent, roots) {
  return (
    roots.find((r) => parent === r) ??
    (SKILL_FOLDER_RE.test(parent) ? parent : null)
  );
}

function placeSkillMd(
  { pkg, parent },
  { pluginRoots, configuredPkgs, roots, folders, plugins, other, seen },
) {
  if (NOT_SKILL_DIR_RE.test(`${parent}/`)) return;
  const plugin = pluginRoots.find((r) => parent === pluginSkillsDir(r));
  if (plugin) {
    addSeenPkg(plugins, seen, plugin, pkg);
    return;
  }
  if (configuredPkgs.has(pkg)) {
    addSeenPkg(folders, seen, pkg, pkg);
    return;
  }
  const root = folderRootForSkill(parent, roots);
  if (root) {
    addSeenPkg(folders, seen, root, pkg);
    return;
  }
  if (!pkg.includes("/") && pkg !== ".") {
    addSeenPkg(folders, seen, ".", pkg);
    return;
  }
  if (!seen.has(pkg)) other.set(parent, [...(other.get(parent) ?? []), pkg]);
}

function classifySkillMds(skillMds, pluginRoots, configuredPkgs, roots) {
  const folders = new Map();
  const plugins = new Map();
  const other = new Map();
  const seen = new Set();
  const ctx = {
    pluginRoots,
    configuredPkgs,
    roots,
    folders,
    plugins,
    other,
    seen,
  };
  for (const skill of skillMds) placeSkillMd(skill, ctx);
  return { folders, plugins, other, seen };
}

function scanTracked(entry) {
  const tracked = trackedFiles();
  const roots = mergePaths(HARNESS_SKILL_DIRS, entry);
  const configuredPkgs = configuredSkillPkgs(entry);
  const skillMds = skillMdEntries(tracked);
  const parents = new Set(skillMds.map((s) => s.parent));
  const manifests = collectPluginManifests(tracked, parents);
  const pluginRoots = [...manifests.keys()];
  const { folders, plugins, other, seen } = classifySkillMds(
    skillMds,
    pluginRoots,
    configuredPkgs,
    roots,
  );
  return {
    tracked,
    roots,
    folders,
    plugins,
    other,
    seen,
    pluginRoots,
    manifests,
  };
}

export function shippedPackagePaths({ skills: entry } = {}) {
  return [...scanTracked(entry).seen];
}

function localPluginNames(manifests) {
  return new Set(
    [...manifests.values()]
      .flat()
      .map((m) => {
        try {
          return parseJsonc(readSafe(m) ?? "")?.name;
        } catch {
          return null;
        }
      })
      .filter((n) => typeof n === "string" && n),
  );
}

function settingsPluginIds(file, tracked) {
  if (!tracked.includes(file)) return [];
  let cfg = null;
  try {
    cfg = parseJsonc(readSafe(file) ?? "");
  } catch {
    /* unreadable */
  }
  const on = cfg?.enabledPlugins;
  if (Array.isArray(on)) return on;
  return Object.entries(on && typeof on === "object" ? on : {})
    .filter(([, v]) => v)
    .map(([id]) => id);
}

function codexPluginIds(tracked) {
  if (!tracked.includes(".codex/config.toml")) return [];
  const ids = [];
  for (const e of tomlEntries(readSafe(".codex/config.toml") ?? "")) {
    if (e.path[0] !== "plugins" || !e.path[1]) continue;
    const on =
      e.path.length === 3
        ? e.path[2] === "enabled" && e.value === "true"
        : e.path.length === 2 && /\benabled\s*=\s*true\b/.test(e.value);
    if (on) ids.push(e.path[1]);
  }
  return ids;
}

function marketplaceEntryIsLocal(p) {
  const src =
    typeof p.source === "string"
      ? p.source
      : (p.source?.url ?? p.source?.repo ?? null);
  const inRepo = (q) => {
    const n = posix.normalize(toPosix(q));
    return !/^(?:\/|~|[A-Za-z]:|\.\.(?:\/|$))/.test(n);
  };
  const path =
    typeof src === "string"
      ? src.startsWith("./")
        ? src
        : null
      : typeof p.source?.path === "string"
        ? p.source.path
        : null;
  return path != null
    ? inRepo(path)
    : typeof src !== "string" && p.source?.source === "local";
}

function marketplacePluginNames(tracked, localNames) {
  const file = ".agents/plugins/marketplace.json";
  if (!tracked.includes(file)) return [];
  let m = null;
  try {
    m = parseJsonc(readSafe(file) ?? "");
  } catch {
    /* unreadable */
  }
  return (Array.isArray(m?.plugins) ? m.plugins : [])
    .filter((p) => p && typeof p === "object")
    .filter((p) => p.name && !localNames.has(p.name))
    .filter((p) => !marketplaceEntryIsLocal(p))
    .map((p) => p.name);
}

function remotePlugins(tracked, manifests) {
  const localNames = localPluginNames(manifests);
  const enabled = (ids, source) =>
    ids
      .filter(
        (id) =>
          typeof id === "string" && id && !localNames.has(id.split("@")[0]),
      )
      .map((id) => ({ plugin: id, source }));
  const marketplaceFile = ".agents/plugins/marketplace.json";
  return [
    ...enabled(
      settingsPluginIds(".claude/settings.json", tracked),
      ".claude/settings.json",
    ),
    ...enabled(codexPluginIds(tracked), ".codex/config.toml"),
    ...marketplacePluginNames(tracked, localNames).map((plugin) => ({
      plugin,
      source: marketplaceFile,
    })),
  ];
}

export function shippedSkills({ skills: entry } = {}) {
  const {
    tracked,
    roots,
    folders,
    plugins,
    other,
    seen,
    pluginRoots,
    manifests,
  } = scanTracked(entry);
  const remote = remotePlugins(tracked, manifests);
  const list = (map) =>
    [...map].map(([dir, pkgs]) => ({
      dir,
      count: pkgs.length,
      packages: pkgs.slice(0, 10),
    }));
  return {
    submodules: skillSubmodules(tracked, roots),
    folders: list(folders),
    plugins: list(plugins),
    remote_plugins: remote.slice(0, 10),
    count: seen.size,
    other: list(other),
    other_count: [...other.values()].reduce((n, v) => n + v.length, 0),
    reach: skillReach(
      new Set([...seen, ...[...other.values()].flat()]),
      pluginRoots,
      tracked,
      folders,
    ),
  };
}

const REACH_DIRS = SKILL_SEARCH_ROOTS.filter((d) => d !== "skills");
const PLUGIN_KINDS_FOUND = [
  ".claude-plugin",
  ".codex-plugin",
  ".cursor-plugin",
  ".devin-plugin",
  ".factory-plugin",
  ".plugin",
];

function realPathInRepo(p) {
  return insideRepo(p)
    ? toPosix(relative(realpathSync("."), realpathSync(p))) || "."
    : null;
}

function isCommittedSkillEntry(trackedSet, dir, e) {
  if (trackedSet.has(`${dir}/${e}/SKILL.md`) || trackedSet.has(`${dir}/${e}`))
    return true;
  const parts = dir.split("/");
  return parts.some((_, i) => trackedSet.has(parts.slice(0, i + 1).join("/")));
}

function collectReachDirPkgs(dir, trackedSet, byName) {
  try {
    const pkgs = [];
    for (const e of listDir(dir)) {
      const pkg =
        isFile(`${dir}/${e}/SKILL.md`) &&
        isCommittedSkillEntry(trackedSet, dir, e) &&
        realPathInRepo(`${dir}/${e}`);
      if (!pkg) continue;
      pkgs.push(pkg);
      const name =
        extractFrontmatterField(
          readSafe(`${dir}/${e}/SKILL.md`) ?? "",
          "name",
        ) || e;
      byName.set(name, new Set([...(byName.get(name) ?? []), pkg]));
    }
    return pkgs;
  } catch {
    return [];
  }
}

function scanReachFolders(trackedSet) {
  const folders = {};
  const byName = new Map();
  for (const dir of REACH_DIRS) {
    if (!isDir(dir)) continue;
    const pkgs = collectReachDirPkgs(dir, trackedSet, byName);
    if (pkgs.length) folders[dir] = pkgs;
  }
  const copies = [...byName.values()]
    .filter((set) => set.size > 1)
    .map((set) => [...set].sort())
    .slice(0, 10);
  return { folders, copies };
}

function mergeShippedReachFolders(folders, shippedFolders) {
  for (const [dir, pkgs] of shippedFolders) {
    const suffix = dir.match(/\.[a-z]+\/skills$/)?.[0];
    if (!suffix || suffix === dir || !REACH_DIRS.includes(suffix)) continue;
    folders[suffix] = [
      ...new Set([
        ...(folders[suffix] ?? []),
        ...pkgs.map(realPathInRepo).filter(Boolean),
      ]),
    ];
  }
}

function pluginReachKinds(tracked, at) {
  return [
    ...PLUGIN_KINDS_FOUND.filter((k) =>
      tracked.includes(`${at}${k}/plugin.json`),
    ),
    ...(tracked.includes(`${at}plugin.json`) ? ["plugin.json"] : []),
  ];
}

function pluginReachEntry(root, shipped, tracked) {
  const at = root === "." ? "" : `${root}/`;
  return {
    dir: root,
    kinds: pluginReachKinds(tracked, at),
    packages: [...shipped]
      .filter((p) => p.startsWith(`${at}skills/`))
      .map(realPathInRepo)
      .filter(Boolean),
  };
}

function skillReach(shipped, pluginRoots, tracked, shippedFolders = new Map()) {
  const { folders, copies } = scanReachFolders(new Set(tracked));
  mergeShippedReachFolders(folders, shippedFolders);
  return {
    packages: [...new Set([...shipped].map(realPathInRepo).filter(Boolean))],
    folders,
    plugins: pluginRoots.map((root) =>
      pluginReachEntry(root, shipped, tracked),
    ),
    copies,
  };
}

// A submodule shows in `git ls-files` as one path, so a skills folder (or a
// skill in one) shared from another repo has no SKILL.md here to count.
function skillSubmodules(tracked, roots) {
  const isSkills = (d) => roots.includes(d) || SKILL_FOLDER_RE.test(d);
  const specs = new Set();
  for (const p of tracked) {
    if (NOT_SKILL_DIR_RE.test(`${p}/`)) continue;
    const parts = p.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const d = parts.slice(0, i).join("/");
      if (isSkills(d)) {
        specs.add(d);
        break;
      }
    }
  }
  if (!specs.size) return [];
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-s", "-z", "--", ...[...specs].map(literal)],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return out
      .split("\0")
      .filter((l) => l.startsWith("160000 "))
      .map((l) => toPosix(l.split("\t")[1]))
      .slice(0, 10);
  } catch {
    return [];
  }
}

function runGit(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function nulSeparatedPaths(output) {
  const paths = new Set();
  for (const p of output.split("\0")) {
    if (p) paths.add(toPosix(p));
  }
  return paths;
}

function trackedSkillMdSet(paths) {
  try {
    return nulSeparatedPaths(
      runGit(["ls-files", "-z", "--", ...paths.map(literal)]),
    );
  } catch {
    return new Set();
  }
}

function committedSkillMdSet(tracked) {
  if (tracked.length === 0) return new Set();
  try {
    return nulSeparatedPaths(
      runGit([
        "ls-tree",
        "-r",
        "-z",
        "--name-only",
        "HEAD",
        "--",
        ...tracked.map(literal),
      ]),
    );
  } catch {
    return new Set();
  }
}

function recordSkillLogLine(lastCommit, line, date) {
  if (line.startsWith("\0")) return line.slice(1).trim();
  if (line && date && !lastCommit.has(line))
    lastCommit.set(toPosix(line), date);
  return date;
}

function skillLastCommitMap(tracked) {
  const lastCommit = new Map();
  if (tracked.length === 0) return lastCommit;
  try {
    let date = null;
    for (const line of runGit([
      "log",
      "--format=%x00%cI",
      "--name-only",
      "--",
      ...tracked.map(literal),
    ]).split("\n")) {
      date = recordSkillLogLine(lastCommit, line, date);
      if (lastCommit.size === tracked.length) break;
    }
  } catch {
    return lastCommit;
  }
  return lastCommit;
}

export function enrichSkillsWithVcs(packages) {
  if (packages.length === 0) return [];
  const paths = packages.map((p) => p.skill_md_path);
  const trackedSet = trackedSkillMdSet(paths);
  const tracked = paths.filter((p) => trackedSet.has(p));
  const inHead = committedSkillMdSet(tracked);
  const lastCommit = skillLastCommitMap(tracked);
  return packages.map((pkg) => ({
    ...pkg,
    git_tracked: trackedSet.has(pkg.skill_md_path),
    committed: inHead.has(pkg.skill_md_path),
    last_commit_iso: lastCommit.get(pkg.skill_md_path) ?? null,
  }));
}

export function skillPackageFacts(
  found,
  { engineDirs = [], excludedFilesCount = null } = {},
) {
  const packages = found
    .filter((p) => p.git_tracked)
    .map((p) => ({ ...p, engine_copy: engineDirs.includes(`${p.path}/`) }));
  const untracked = found
    .filter((p) => !p.git_tracked)
    .map((p) => ({ path: p.path, name: p.name }));
  return {
    detected: packages.length > 0,
    packages,
    untracked,
    excluded_files_count: excludedFilesCount,
    all_have_descriptions:
      packages.length > 0 && packages.every((p) => p.has_description),
    all_git_tracked: packages.length > 0 && untracked.length === 0,
  };
}

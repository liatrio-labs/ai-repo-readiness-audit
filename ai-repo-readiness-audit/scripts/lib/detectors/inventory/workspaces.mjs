import { posix } from "node:path";
import { parseJsonc } from "../jsonc.mjs";
import { readSafe } from "../utils.mjs";
import { dirOf, existsExact, inDir, scanFiles } from "./paths.mjs";
import { tomlEntries, tomlStrings, yamlTopList } from "./formats.mjs";

function addWorkspace(out, file, tool, kind, members) {
  out.push({
    file,
    tool,
    kind,
    members: [...new Set(members.filter(Boolean))],
  });
}

function readRoot(path) {
  return existsExact(path) ? readSafe(path) : null;
}

function npmWorkspaces(out) {
  const pkg = parseJsonc(readRoot("package.json"));
  if (!pkg?.workspaces) return;
  const ws = Array.isArray(pkg.workspaces)
    ? pkg.workspaces
    : pkg.workspaces.packages;
  if (Array.isArray(ws))
    addWorkspace(out, "package.json", "npm-workspaces", "packages", ws);
}

function pnpmWorkspaces(out) {
  const pnpm = readRoot("pnpm-workspace.yaml");
  if (pnpm == null) return;
  addWorkspace(
    out,
    "pnpm-workspace.yaml",
    "pnpm",
    "packages",
    yamlTopList(pnpm, "packages"),
  );
}

function lernaWorkspaces(out) {
  const lerna = parseJsonc(readRoot("lerna.json"));
  if (!lerna) return;
  addWorkspace(
    out,
    "lerna.json",
    "lerna",
    "packages",
    Array.isArray(lerna.packages) ? lerna.packages : [],
  );
}

function rushWorkspaces(out) {
  const rush = parseJsonc(readRoot("rush.json"));
  if (!rush) return;
  addWorkspace(
    out,
    "rush.json",
    "rush",
    "packages",
    (rush.projects ?? []).map((p) => p?.projectFolder),
  );
}

function nxTurboWorkspaces(out) {
  for (const [file, tool] of [
    ["nx.json", "nx"],
    ["turbo.json", "turbo"],
  ]) {
    if (existsExact(file)) addWorkspace(out, file, tool, "packages", []);
  }
}

function goWorkWorkspaces(out) {
  const goWork = readRoot("go.work");
  if (goWork == null) return;
  const uses = [];
  for (const m of goWork.matchAll(
    /^\s*use\s*\(([\s\S]*?)\)|^\s*use\s+(\S+)/gm,
  )) {
    for (const u of (m[1] ?? m[2]).split(/\s+/))
      if (u && !u.startsWith("//")) uses.push(u.replace(/^\.\//, ""));
  }
  addWorkspace(out, "go.work", "go-work", "packages", uses);
}

function cargoWorkspaces(out) {
  const cargo = readRoot("Cargo.toml");
  if (cargo == null || !/^\[workspace\]/m.test(cargo)) return;
  const members = tomlEntries(cargo).find(
    (e) => e.path.join(".") === "workspace.members",
  );
  addWorkspace(
    out,
    "Cargo.toml",
    "cargo-workspace",
    "packages",
    members ? tomlStrings(members.value) : [],
  );
}

function uvWorkspaces(out) {
  const pyproject = readRoot("pyproject.toml");
  if (pyproject == null || !/^\[tool\.uv\.workspace\]/m.test(pyproject)) return;
  const members = tomlEntries(pyproject).find(
    (e) => e.path.join(".") === "tool.uv.workspace.members",
  );
  addWorkspace(
    out,
    "pyproject.toml",
    "uv-workspace",
    "packages",
    members ? tomlStrings(members.value) : [],
  );
}

function gradleWorkspaces(out) {
  for (const file of ["settings.gradle", "settings.gradle.kts"]) {
    const text = readRoot(file);
    if (text == null) continue;
    const mods = [];
    for (const line of text.split(/\r?\n/)) {
      if (!/^\s*include\b/.test(line)) continue;
      for (const s of line.matchAll(/["']([^"']+)["']/g))
        mods.push(s[1].replace(/^:/, "").replace(/:/g, "/"));
    }
    addWorkspace(out, file, "gradle", "build", mods);
  }
}

function mavenWorkspaces(out) {
  const pom = readRoot("pom.xml");
  if (pom == null || !/<modules>/.test(pom)) return;
  addWorkspace(
    out,
    "pom.xml",
    "maven",
    "build",
    [...pom.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)].map((m) =>
      m[1].replace(/\/$/, ""),
    ),
  );
}

function slnProjectDirs(sln) {
  const text = readSafe(sln) ?? "";
  const dir = dirOf(sln);
  return [...text.matchAll(/"([^"]+\.(?:cs|fs|vb)proj)"/g)].map((m) => {
    const rel = posix.normalize(inDir(dir, m[1].replace(/\\/g, "/")));
    return dirOf(rel);
  });
}

function dotnetSlnWorkspaces(out) {
  const slns = scanFiles().code.filter((p) => /\.slnx?$/i.test(p));
  for (const sln of slns.slice(0, 10)) {
    addWorkspace(out, sln, "dotnet-sln", "build", slnProjectDirs(sln));
  }
  return slns.length;
}

export function detectWorkspaces() {
  const out = [];
  npmWorkspaces(out);
  pnpmWorkspaces(out);
  lernaWorkspaces(out);
  rushWorkspaces(out);
  nxTurboWorkspaces(out);
  goWorkWorkspaces(out);
  cargoWorkspaces(out);
  uvWorkspaces(out);
  gradleWorkspaces(out);
  mavenWorkspaces(out);
  const sln_count = dotnetSlnWorkspaces(out);
  return { list: out, sln_count };
}

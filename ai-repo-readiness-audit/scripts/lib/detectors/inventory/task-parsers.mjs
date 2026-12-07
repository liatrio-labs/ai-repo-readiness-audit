import { parseJsonc } from "../jsonc.mjs";
import { readSafe } from "../utils.mjs";
import { existsExact, inDir } from "./paths.mjs";
import {
  iniSections,
  startsWithPath,
  tomlEntries,
  tomlStrings,
  tomlTasks,
} from "./formats.mjs";

function appendMakefileRecipe(targets, names, cmd) {
  for (const t of names) targets[t] += (targets[t] ? "\n" : "") + cmd;
}

function isMakefileSkipLine(line) {
  return (
    !line.trim() ||
    /^\s*#/.test(line) ||
    /^\s*(ifn?eq|ifn?def|else|endif)\b/.test(line)
  );
}

function matchMakefileRule(line) {
  return line
    .replace(/\s+#.*$/, "")
    .match(/^([^\s:=#][^:=#]*?)\s*::?(?!=)\s*([^=;#]*?)\s*(?:;\s*(.*?))?\s*$/);
}

function makefileTargetNames(raw) {
  return raw
    .split(/\s+/)
    .filter((n) => n && !n.startsWith(".") && !/[%$()]/.test(n));
}

function makefilePrereqs(raw) {
  return raw.split(/\s+/).filter((n) => n && !/[%$()]/.test(n));
}

function applyMakefileRule(targets, deps, names, m, prereqs) {
  for (const t of names) {
    if (!(t in targets)) targets[t] = "";
    if (m[3]) targets[t] += (targets[t] ? "\n" : "") + m[3];
    if (prereqs.length) deps[t] = [...(deps[t] ?? []), ...prereqs];
  }
}

export function parseMakefile(text) {
  const targets = {};
  const deps = {};
  let current = [];
  const lines = text.replace(/\\\r?\n/g, " ").split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("\t")) {
      const cmd = line.trim().replace(/^[@+-]+/, "");
      if (cmd && !cmd.startsWith("#"))
        appendMakefileRecipe(targets, current, cmd);
      continue;
    }
    if (isMakefileSkipLine(line)) continue;
    const m = matchMakefileRule(line);
    if (!m) {
      current = [];
      continue;
    }
    current = makefileTargetNames(m[1]);
    applyMakefileRule(targets, deps, current, m, makefilePrereqs(m[2]));
  }
  return { targets, deps };
}

export function parseJustfile(text) {
  const targets = {};
  const deps = {};
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s+\S/.test(line)) {
      if (current) {
        const cmd = line.trim().replace(/^[@-]+/, "");
        if (cmd && !cmd.startsWith("#"))
          targets[current] += (targets[current] ? "\n" : "") + cmd;
      }
      continue;
    }
    if (!line.trim() || line.startsWith("#") || line.startsWith("[")) continue;
    current = null;
    const alias = line.match(/^alias\s+([\w-]+)\s*:=\s*([\w-]+)/);
    if (alias) {
      deps[alias[1]] = [alias[2]];
      targets[alias[1]] = targets[alias[1]] ?? "";
      continue;
    }
    if (/^(set|export|import|mod)\b/.test(line)) continue;
    const m = line.match(/^@?([A-Za-z_][\w-]*)([^:]*?):(?!=)\s*(.*)$/);
    if (!m) continue;
    current = m[1];
    targets[current] = "";
    const d = m[3]
      .replace(/&&/g, " ")
      .replace(/[()]/g, " ")
      .split(/\s+/)
      .filter((n) => /^[A-Za-z_][\w-]*$/.test(n));
    if (d.length) deps[current] = d;
  }
  return { targets, deps };
}

export function parseTaskfile(text) {
  const targets = {};
  const deps = {};
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^tasks\s*:\s*(#.*)?$/.test(l));
  if (start === -1) return { targets, deps };
  let indent = null;
  let current = null;
  let block = [];
  const flush = () => {
    if (!current) return;
    const body = block.join("\n").trim();
    if (body) targets[current] += (targets[current] ? "\n" : "") + body;
    const d = [];
    const inlineDeps = body.match(/(?:^|\n)\s*deps\s*:\s*\[([^\]]*)\]/);
    if (inlineDeps)
      d.push(
        ...inlineDeps[1]
          .split(",")
          .map((s) => s.trim().replace(/^["']|["']$/g, "")),
      );
    for (const m of body.matchAll(/(?:^|\n)\s*-\s*task\s*:\s*["']?([\w:.-]+)/g))
      d.push(m[1]);
    const depBlock = body.match(
      /(?:^|\n)(\s*)deps\s*:\s*\n((?:\1\s+-[^\n]*\n?)+)/,
    );
    if (depBlock)
      for (const m of depBlock[2].matchAll(/-\s*["']?([\w:.-]+)["']?\s*$/gm))
        d.push(m[1]);
    if (d.filter(Boolean).length)
      deps[current] = [...new Set(d.filter(Boolean))];
  };
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      if (current) block.push("");
      continue;
    }
    const lead = line.match(/^\s*/)[0].length;
    if (lead === 0) break;
    if (indent === null) indent = lead;
    if (lead === indent) {
      const m = line.match(/^\s*["']?([\w:.-]+)["']?\s*:\s*(.*)$/);
      flush();
      current = m ? m[1] : null;
      block = [];
      if (current) {
        targets[current] = "";
        const inline = m[2]
          .replace(/\s+#.*$/, "")
          .trim()
          .replace(/^["']|["']$/g, "");
        if (inline && inline !== "|" && inline !== ">") block.push(inline);
      }
    } else if (current) block.push(line.slice(indent));
  }
  flush();
  return { targets, deps };
}

export function parseMise(text) {
  const entries = tomlEntries(text);
  return tomlTasks(
    entries,
    ["tasks"],
    ["run", "run_windows"],
    ["depends", "wait_for"],
  );
}

export function parsePyproject(text) {
  const entries = tomlEntries(text);
  const poe = tomlTasks(
    entries,
    ["tool", "poe", "tasks"],
    ["cmd", "shell", "script", "expr", "ref"],
    ["sequence", "deps"],
  );
  const scripts = {
    ...tomlTasks(entries, ["project", "scripts"], []).targets,
    ...tomlTasks(
      entries,
      ["tool", "poetry", "scripts"],
      ["callable", "reference"],
    ).targets,
  };
  const hatch = { targets: {} };
  const envs = new Set(
    entries
      .filter(
        (e) =>
          startsWithPath(e.path, ["tool", "hatch", "envs"]) &&
          e.path[4] === "scripts",
      )
      .map((e) => e.path[3]),
  );
  for (const env of envs) {
    const t = tomlTasks(entries, ["tool", "hatch", "envs", env, "scripts"], []);
    for (const [name, body] of Object.entries(t.targets))
      hatch.targets[env === "default" ? name : `${env}:${name}`] = body;
  }
  return [
    ["poe", poe],
    ["pyproject-scripts", { targets: scripts }],
    ["hatch", hatch],
    ["tox", parseToxToml(entries, ["tool", "tox"])],
  ];
}

export function parseTox(text) {
  const targets = {};
  for (const [section, kv] of Object.entries(iniSections(text))) {
    const m = section.match(/^testenv(?::(.+))?$/);
    if (!m) continue;
    targets[m[1] ? m[1].trim() : "testenv"] = (kv.commands ?? "").trim();
  }
  return { targets };
}

export function parseToxToml(entries, prefix) {
  const targets = {};
  const legacy = entries.find(
    (e) =>
      e.path.length === prefix.length + 1 &&
      startsWithPath(e.path, [...prefix, "legacy_tox_ini"]),
  );
  if (legacy)
    Object.assign(
      targets,
      parseTox(tomlStrings(legacy.value)[0] ?? "").targets,
    );
  const env = [...prefix, "env"];
  for (const e of entries) {
    if (!startsWithPath(e.path, env) || e.path.length < env.length + 2)
      continue;
    const name = e.path[env.length];
    targets[name] ??= "";
    if (e.path[env.length + 1] === "commands")
      targets[name] = tomlStrings(e.value).join(" ");
  }
  return { targets };
}

export function parseJsonScripts(text, key) {
  const obj = parseJsonc(text);
  const raw = obj && typeof obj === "object" ? obj[key] : null;
  const targets = {};
  const deps = {};
  if (!raw || typeof raw !== "object") return { targets };
  for (const [name, v] of Object.entries(raw)) {
    if (typeof v === "string") targets[name] = v;
    else if (Array.isArray(v))
      targets[name] = v.filter((s) => typeof s === "string").join("\n");
    else if (v && typeof v === "object") {
      targets[name] = typeof v.command === "string" ? v.command : "";
      if (Array.isArray(v.dependencies))
        deps[name] = v.dependencies.filter((s) => typeof s === "string");
    }
  }
  return { targets, deps };
}

export function parseCargoAliases(text) {
  const targets = {};
  for (const { path, value } of tomlEntries(text)) {
    if (path.length !== 2 || path[0] !== "alias") continue;
    const parts = tomlStrings(value);
    targets[path[1]] =
      "cargo " + (value.startsWith("[") ? parts.join(" ") : (parts[0] ?? ""));
  }
  return { targets };
}

// Candidate files per directory, grouped so only the first existing variant
// of a group is read (make's own lookup order).
const RUNNER_FILES = [
  {
    names: ["package.json"],
    parse: (t) => [["npm", parseJsonScripts(t, "scripts")]],
  },
  {
    names: ["GNUmakefile", "makefile", "Makefile"],
    parse: (t) => [["make", parseMakefile(t)]],
  },
  {
    names: ["justfile", "Justfile", ".justfile"],
    parse: (t) => [["just", parseJustfile(t)]],
  },
  {
    names: [
      "Taskfile.yml",
      "Taskfile.yaml",
      "taskfile.yml",
      "taskfile.yaml",
      "Taskfile.dist.yml",
    ],
    parse: (t) => [["task", parseTaskfile(t)]],
  },
  {
    names: ["mise.toml", ".mise.toml"],
    parse: (t) => [["mise", parseMise(t)]],
  },
  { names: ["pyproject.toml"], parse: parsePyproject },
  { names: ["tox.ini"], parse: (t) => [["tox", parseTox(t)]] },
  {
    names: ["tox.toml"],
    parse: (t) => [["tox", parseToxToml(tomlEntries(t), [])]],
  },
  {
    names: ["composer.json"],
    parse: (t) => [["composer", parseJsonScripts(t, "scripts")]],
  },
  {
    names: ["deno.json", "deno.jsonc"],
    parse: (t) => [["deno", parseJsonScripts(t, "tasks")]],
  },
  {
    names: [".cargo/config.toml", ".cargo/config"],
    parse: (t) => [["cargo", parseCargoAliases(t)]],
  },
];

export function taskRunnersIn(dir) {
  const out = [];
  for (const group of RUNNER_FILES) {
    const file = group.names.map((n) => inDir(dir, n)).find(existsExact);
    if (!file) continue;
    const text = readSafe(file);
    if (text == null) continue;
    for (const [runner, parsed] of group.parse(text)) {
      if (!parsed || Object.keys(parsed.targets).length === 0) continue;
      const entry = { file, runner, targets: parsed.targets };
      const deps = Object.fromEntries(
        Object.entries(parsed.deps ?? {}).filter(([, v]) => v.length),
      );
      if (Object.keys(deps).length) entry.deps = deps;
      out.push(entry);
    }
  }
  return out;
}

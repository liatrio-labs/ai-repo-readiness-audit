export function tomlStrings(raw) {
  const out = [];
  const re = /"""([\s\S]*?)"""|'''([\s\S]*?)'''|"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const v =
      m[1] ??
      m[2] ??
      m[4] ??
      m[3].replace(/\\(["\\])/g, "$1").replace(/\\n/g, "\n");
    out.push(v.trim());
  }
  return out;
}

export const bracketDelta = (s) => {
  const stripped = s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "");
  return (
    (stripped.match(/[[{]/g) || []).length -
    (stripped.match(/[\]}]/g) || []).length
  );
};

export function tomlKeyParts(key) {
  return (key.match(/"[^"]*"|'[^']*'|[^.\s]+/g) || []).map((p) =>
    p.replace(/^["']|["']$/g, ""),
  );
}

export function tomlEntries(text) {
  const out = [];
  let table = [];
  const lines = (text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith("#")) continue;
    const h = t.match(/^\[\[?\s*(.+?)\s*\]\]?\s*(?:#.*)?$/);
    if (h && !t.includes("=")) {
      table = tomlKeyParts(h[1]);
      continue;
    }
    const kv = t.match(
      /^((?:"[^"]*"|'[^']*'|[\w-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[\w-]+))*)\s*=\s*(.*)$/,
    );
    if (!kv) continue;
    let value = kv[2];
    const triple = value.match(/^("""|''')/);
    if (triple) {
      if (value.indexOf(triple[1], 3) === -1) {
        while (++i < lines.length) {
          value += "\n" + lines[i];
          if (lines[i].includes(triple[1])) break;
        }
      }
    } else {
      let bal = bracketDelta(value);
      while (bal > 0 && ++i < lines.length) {
        value += "\n" + lines[i];
        bal += bracketDelta(lines[i]);
      }
    }
    out.push({ path: [...table, ...tomlKeyParts(kv[1])], value: value.trim() });
  }
  return out;
}

export const startsWithPath = (path, prefix) =>
  prefix.every((p, i) => path[i] === p);

export function inlineField(raw, field) {
  const m = raw.match(
    new RegExp(
      `(?:^|[{,\\s])${field}\\s*=\\s*(\\[[\\s\\S]*?\\]|"""[\\s\\S]*?"""|"(?:[^"\\\\]|\\\\.)*"|'[^']*')`,
    ),
  );
  return m ? tomlStrings(m[1]) : null;
}

function appendTomlTaskStrings(targets, name, strings) {
  if (strings?.length)
    targets[name] += (targets[name] ? "\n" : "") + strings.join("\n");
}

function mergeTomlTaskDeps(deps, name, strings) {
  deps[name] = [...(deps[name] ?? []), ...strings];
}

function applyInlineTomlTask(
  value,
  name,
  bodyFields,
  depFields,
  targets,
  deps,
) {
  for (const f of bodyFields)
    appendTomlTaskStrings(targets, name, inlineField(value, f));
  for (const f of depFields) {
    const d = inlineField(value, f);
    if (d?.length) mergeTomlTaskDeps(deps, name, d);
  }
}

function applyTomlTaskEntry(
  path,
  value,
  prefix,
  bodyFields,
  depFields,
  targets,
  deps,
) {
  if (path.length <= prefix.length || !startsWithPath(path, prefix)) return;
  const name = path[prefix.length];
  const rest = path.slice(prefix.length + 1);
  if (rest.length > 1) return;
  if (!(name in targets)) targets[name] = "";
  if (rest.length === 0) {
    if (value.startsWith("{"))
      applyInlineTomlTask(value, name, bodyFields, depFields, targets, deps);
    else appendTomlTaskStrings(targets, name, tomlStrings(value));
  } else if (bodyFields.includes(rest[0]))
    appendTomlTaskStrings(targets, name, tomlStrings(value));
  else if (depFields.includes(rest[0]))
    mergeTomlTaskDeps(deps, name, tomlStrings(value));
}

export function tomlTasks(entries, prefix, bodyFields, depFields = []) {
  const targets = {};
  const deps = {};
  for (const { path, value } of entries)
    applyTomlTaskEntry(
      path,
      value,
      prefix,
      bodyFields,
      depFields,
      targets,
      deps,
    );
  return { targets, deps };
}

export function iniSections(text) {
  const out = {};
  let section = null;
  let key = null;
  for (const line of (text ?? "").split(/\r?\n/)) {
    if (/^\s*[#;]/.test(line) || !line.trim()) continue;
    const h = line.match(/^\[([^\]]+)\]\s*$/);
    if (h) {
      section = h[1].trim();
      out[section] = out[section] ?? {};
      key = null;
      continue;
    }
    if (!section) continue;
    if (/^\s/.test(line) && key) {
      out[section][key] += "\n" + line.trim();
      continue;
    }
    const kv = line.match(/^([\w.-]+)\s*[=:]\s*(.*)$/);
    if (kv) {
      key = kv[1];
      out[section][key] = kv[2].trim();
    }
  }
  return out;
}

export function yamlTopList(text, key) {
  const lines = (text ?? "").split(/\r?\n/);
  const unq = (s) =>
    s
      .replace(/\s+#.*$/, "")
      .trim()
      .replace(/^["']|["']$/g, "");
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(new RegExp(`^${key}\\s*:\\s*(.*)$`));
    if (!m) continue;
    const inline = m[1].replace(/\s+#.*$/, "").trim();
    if (inline.startsWith("["))
      return inline
        .slice(1, inline.lastIndexOf("]"))
        .split(",")
        .map(unq)
        .filter(Boolean);
    const items = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim() || /^\s*#/.test(l)) continue;
      if (!/^\s/.test(l) && !l.startsWith("-")) break;
      const item = l.match(/^\s*-\s+(.+)$/);
      if (item) items.push(unq(item[1]));
    }
    return items;
  }
  return [];
}

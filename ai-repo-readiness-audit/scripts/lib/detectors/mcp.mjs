import { isTracked, readSafe, toPosix, trackedFiles } from "./utils.mjs";
import { agentDocFiles, scanLines } from "./ci-access.mjs";
import { parseJsonc } from "./jsonc.mjs";

export const MCP_SETTINGS_PATHS = [
  {
    path: ".mcp.json",
    harness: "claude-code",
    key: "mcpServers",
    dedicated: true,
  },
  {
    path: ".cursor/mcp.json",
    harness: "cursor",
    key: "mcpServers",
    dedicated: true,
  },
  {
    path: ".vscode/mcp.json",
    harness: "vscode",
    key: "servers",
    dedicated: true,
  },
  {
    path: ".gemini/settings.json",
    harness: "gemini-cli",
    key: "mcpServers",
    dedicated: false,
  },
  { path: ".codex/config.toml", harness: "codex", key: null, dedicated: false },
  {
    path: ".github/mcp.json",
    harness: "copilot",
    key: "mcpServers",
    dedicated: true,
  },
  {
    path: ".devin/mcp_config.json",
    harness: "windsurf",
    key: "mcpServers",
    dedicated: true,
  },
  { path: "mcp.json", harness: "project", key: "mcpServers", dedicated: true },
];

export const CLAUDE_SETTINGS_PATHS = [
  ".claude/settings.json",
  ".claude/settings.local.json",
];

export { parseJsonc };

export function varRefs(values) {
  const out = new Set();
  for (const v of values) {
    if (typeof v !== "string") continue;
    for (const m of v.matchAll(/\$\{(?:env:)?([A-Za-z_]\w*)(?::-[^}]*)?\}/g))
      out.add(m[1]);
    for (const m of v.matchAll(/\$\{input:([\w.-]+)\}/g))
      out.add(`input:${m[1]}`);
  }
  return [...out];
}

const plainObject = (v) =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

function serverUrl(c) {
  return c.url ?? c.httpUrl ?? c.serverUrl ?? null;
}

function serverTransport(c, url) {
  return (
    c.type ?? c.transport ?? (url ? "http" : c.command != null ? "stdio" : null)
  );
}

function literalValueKeys(env, headers) {
  return [...Object.entries(env), ...Object.entries(headers)]
    .filter(
      ([, v]) => typeof v === "string" && v !== "" && varRefs([v]).length === 0,
    )
    .map(([k]) => k);
}

function toolFilters(c) {
  return {
    include: strList(c.includeTools ?? c.enabled_tools),
    exclude: strList(c.excludeTools ?? c.disabled_tools),
  };
}

function serverEnabled(c) {
  return c.enabled === false || c.enabled === "false" ? false : null;
}

export function describeServer(name, config, extraVarRefs = []) {
  const c = plainObject(config);
  const env = plainObject(c.env);
  const headers = plainObject(c.headers ?? c.http_headers);
  const url = serverUrl(c);
  const args = Array.isArray(c.args) ? c.args : [];
  const refValues = [
    c.command,
    url,
    ...args,
    ...Object.values(env),
    ...Object.values(headers),
  ];
  return {
    name,
    command: c.command != null ? String(c.command) : null,
    transport: serverTransport(c, url),
    env_keys: Object.keys(env),
    header_keys: Object.keys(headers),
    var_refs: [...new Set([...varRefs(refValues), ...extraVarRefs])],
    literal_value_keys: literalValueKeys(env, headers),
    tool_filters: toolFilters(c),
    tools_allowlist: Array.isArray(c.tools) ? strList(c.tools) : null,
    always_load: typeof c.alwaysLoad === "boolean" ? c.alwaysLoad : null,
    defer_tools: typeof c.deferTools === "string" ? c.deferTools : null,
    disabled: c.disabled === true,
    enabled: serverEnabled(c),
    read_only: readOnly(headers, args, url, env),
  };
}

function readOnly(headers, args, url, env) {
  const on = (v) => /^(true|1|yes)$/i.test(String(v ?? "").trim());
  if (
    Object.entries(headers).some(
      ([k, v]) => /^x-mcp-read-?only$/i.test(k) && on(v),
    )
  )
    return true;
  if (Object.entries(env).some(([k, v]) => /read_?only/i.test(k) && on(v)))
    return true;
  if (
    args.some((a) => typeof a === "string" && /^--read-?only(=true)?$/i.test(a))
  )
    return true;
  return typeof url === "string" && /[?&]read_?only=(true|1)\b/i.test(url);
}

const strList = (v) =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];

function stripTomlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

const unquote = (s) =>
  s.trim().replace(/^"(.*)"$|^'(.*)'$/, (_, a, b) => a ?? b);
const tomlStrings = (s) =>
  [...s.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
const bracketDepth = (s) => {
  const bare = s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "");
  return (
    (bare.match(/[[{]/g) || []).length - (bare.match(/[\]}]/g) || []).length
  );
};

function tomlInlineTable(s) {
  const out = {};
  for (const m of s.matchAll(
    /("[^"]*"|'[^']*'|[\w-]+)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^,}]+)/g,
  )) {
    out[unquote(m[1])] = unquote(m[2]);
  }
  return out;
}

const tomlKeyParts = (s) =>
  [...s.matchAll(/"([^"]*)"|'([^']*)'|([^.\s"']+)/g)].map(
    (m) => m[1] ?? m[2] ?? m[3],
  );

function joinMultilineToml(lines, startIndex, startValue) {
  let value = startValue;
  let i = startIndex;
  while (bracketDepth(value) > 0 && i + 1 < lines.length)
    value += " " + stripTomlComment(lines[++i]).trim();
  return { value, index: i };
}

function applyNestedTomlKey(cur, sub, key, value) {
  const cfg = cur.config;
  if (sub === "env") cfg.env[key] = unquote(value);
  else if (sub === "http_headers") cfg.http_headers[key] = unquote(value);
  else if (sub === "env_http_headers") {
    cfg.http_headers[key] = "";
    cur.var_names.push(unquote(value));
  }
}

function applyServerTomlKey(cur, key, value) {
  const cfg = cur.config;
  if (key === "command" || key === "url" || key === "enabled")
    cfg[key] = unquote(value);
  else if (key === "args") cfg.args = tomlStrings(value);
  else if (key === "env") Object.assign(cfg.env, tomlInlineTable(value));
  else if (key === "http_headers")
    Object.assign(cfg.http_headers, tomlInlineTable(value));
  else if (key === "env_http_headers") {
    for (const [h, v] of Object.entries(tomlInlineTable(value))) {
      cfg.http_headers[h] = "";
      cur.var_names.push(v);
    }
  } else if (key === "bearer_token_env_var") cur.var_names.push(unquote(value));
  else if (key === "env_vars") cur.var_names.push(...tomlStrings(value));
  else if (key === "enabled_tools" || key === "disabled_tools")
    cfg[key] = tomlStrings(value);
}

function applyTomlServerPath(cur, path, value) {
  const sub = path.length === 4 ? path[2] : null;
  const key = path[path.length - 1];
  if (sub) applyNestedTomlKey(cur, sub, key, value);
  else applyServerTomlKey(cur, key, value);
}

export function parseCodexMcpServers(content) {
  const servers = new Map();
  const get = (name) => {
    if (!servers.has(name))
      servers.set(name, {
        name,
        config: { env: {}, http_headers: {} },
        var_names: [],
      });
    return servers.get(name);
  };
  let table = [];
  const lines = (content ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripTomlComment(lines[i]).trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      const header = line.match(/^\[([^[\]]+)\]$/);
      table = header ? tomlKeyParts(header[1]) : ["[["];
      continue;
    }
    if (table.length && table[0] !== "mcp_servers") continue;
    const kv = line.match(
      /^((?:"[^"]*"|'[^']*'|[\w-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[\w-]+))*)\s*=\s*(.*)$/,
    );
    if (!kv) continue;
    const path = [...table, ...tomlKeyParts(kv[1])];
    if (path[0] !== "mcp_servers" || path.length < 2 || path.length > 4)
      continue;
    const cur = get(path[1]);
    const joined = joinMultilineToml(lines, i, kv[2]);
    i = joined.index;
    if (path.length === 2) {
      if (joined.value.trim().startsWith("{"))
        inlineServer(joined.value.trim().slice(1, -1), cur);
      continue;
    }
    applyTomlServerPath(cur, path, joined.value);
  }
  return [...servers.values()];
}

function inlineServer(body, cur) {
  const cfg = cur.config;
  const Q = `"(?:[^"\\\\]|\\\\.)*"|'[^']*'`;
  const sub = (k) =>
    body.match(
      new RegExp(`(?:^|,)\\s*${k}\\s*=\\s*\\{((?:${Q}|[^}"'])*)\\}`),
    )?.[1];
  const arr = (k) =>
    body.match(
      new RegExp(`(?:^|,)\\s*${k}\\s*=\\s*\\[((?:${Q}|[^\\]"'])*)\\]`),
    )?.[1];
  const flat = body
    .replace(new RegExp(`\\{(?:${Q}|[^}"'])*\\}`, "g"), "{}")
    .replace(new RegExp(`\\[(?:${Q}|[^\\]"'])*\\]`, "g"), "[]");
  for (const [k, v] of Object.entries(tomlInlineTable(`{${flat}}`))) {
    if (k === "command" || k === "url" || k === "enabled") cfg[k] = v;
    else if (k === "bearer_token_env_var") cur.var_names.push(v);
  }
  if (arr("args") != null) cfg.args = tomlStrings(arr("args"));
  for (const k of ["enabled_tools", "disabled_tools"])
    if (arr(k) != null) cfg[k] = tomlStrings(arr(k));
  if (sub("env") != null)
    Object.assign(cfg.env, tomlInlineTable(`{${sub("env")}}`));
  if (sub("http_headers") != null)
    Object.assign(
      cfg.http_headers,
      tomlInlineTable(`{${sub("http_headers")}}`),
    );
}

export function readFrontmatter(content) {
  const m = (content ?? "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const out = {};
  let cur = null;
  for (const line of m[1].split(/\r?\n/)) {
    const top = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (top) {
      cur = out[top[1]] = { inline: top[2].trim(), block: [] };
    } else if (cur && /^(\s+|-\s)/.test(line) && line.trim()) {
      cur.block.push(line);
    }
  }
  return out;
}

const stripQuotes = (s) => s.trim().replace(/^["']|["']$/g, "");

export function frontmatterList(entry) {
  if (!entry) return [];
  if (entry.inline && !/^[>|]/.test(entry.inline)) {
    return entry.inline
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map(stripQuotes)
      .filter(Boolean);
  }
  return entry.block
    .filter((l) => /^\s*-\s/.test(l))
    .map((l) => stripQuotes(l.replace(/^\s*-\s+/, "")));
}

function frontmatterServers(entry) {
  if (!entry) return [];
  if (entry.inline)
    return frontmatterList(entry).map((name) => ({ name, inline: false }));
  if (entry.block.length === 0) return [];
  const depth = (l) => l.match(/^\s*/)[0].length;
  const indent = Math.min(...entry.block.map(depth));
  const isList = entry.block.some(
    (l) => depth(l) === indent && /^\s*-\s/.test(l),
  );
  const out = [];
  for (const l of entry.block) {
    if (depth(l) === indent) {
      if (isList) {
        if (!/^\s*-\s/.test(l)) continue;
        const item = l.replace(/^\s*-\s+/, "");
        const named = item.match(/^name\s*:\s*(\S+)/);
        out.push({
          name: stripQuotes(named ? named[1] : item.replace(/:.*$/, "")),
          inline: !!named || item.includes(":"),
          lines: [item],
        });
      } else {
        const m = l.trim().match(/^["']?([^"':]+)["']?\s*:/);
        if (m) out.push({ name: m[1], inline: true, lines: [l] });
      }
    } else if (out.length) {
      out[out.length - 1].lines.push(l);
    }
  }
  return out;
}

function inlineCredentialKeys(lines) {
  const keys = new Set(
    varRefs(lines)
      .map((k) => k.replace(/^input:/, ""))
      .filter((k) => CREDENTIAL_RE.test(k)),
  );
  for (const l of lines) {
    const k = l
      .trim()
      .replace(/^-\s+/, "")
      .match(/^["']?([\w-]+)["']?\s*:\s*\S/)?.[1];
    if (k && CREDENTIAL_RE.test(k) && !NON_CREDENTIAL_HEADER_RE.test(k))
      keys.add(k);
  }
  return [...keys];
}

const MCP_TOOL_RE = /^mcp__(.+?)(?:__.*)?$/;

function serversFromTools(tools) {
  const servers = new Map();
  for (const t of tools) {
    const m = t.match(MCP_TOOL_RE);
    if (!m) continue;
    if (!servers.has(m[1]))
      servers.set(m[1], {
        name: m[1],
        command: null,
        source: "tools",
        inline: false,
        tool_entries: [],
      });
    servers.get(m[1]).tool_entries.push(t);
  }
  return servers;
}

function mergeMcpServers(servers, entry) {
  for (const { name, inline, lines } of frontmatterServers(entry)) {
    const creds = inline
      ? { credential_keys: inlineCredentialKeys(lines) }
      : {};
    if (servers.has(name))
      Object.assign(servers.get(name), {
        source: "tools+mcpServers",
        inline,
        ...creds,
      });
    else
      servers.set(name, {
        name,
        command: null,
        source: "mcpServers",
        inline,
        tool_entries: [],
        ...creds,
      });
  }
}

function agentFrontmatterName(fm, file) {
  const fmName = fm && fm.name ? stripQuotes(fm.name.inline) : "";
  return fmName || file.split("/").pop().replace(/\.md$/i, "");
}

function agentFrontmatterDescription(fm) {
  const desc =
    fm && fm.description
      ? stripQuotes(fm.description.inline || fm.description.block.join(" "))
          .replace(/\s+/g, " ")
          .trim()
      : "";
  return desc ? desc.slice(0, 160) : null;
}

function parseAgentFile(file, harness) {
  const fm = readFrontmatter(readSafe(file) ?? "");
  const tools = fm ? frontmatterList(fm.tools) : [];
  const servers = serversFromTools(tools);
  if (fm) mergeMcpServers(servers, fm.mcpServers);
  return {
    path: toPosix(file),
    harness,
    agent_name: agentFrontmatterName(fm, file),
    description: agentFrontmatterDescription(fm),
    parse_ok: fm !== null,
    // Without `tools:` a subagent inherits every tool, MCP servers included.
    tools_specified: !!(fm && fm.tools),
    tools,
    mcp_server_count: servers.size,
    mcp_servers: [...servers.values()],
  };
}

function readClaudeSettings(path) {
  const parsed = parseJsonc(readSafe(path) ?? "");
  const p = plainObject(parsed);
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  const perms = plainObject(p.permissions);
  const mcpRules = (v) => list(v).filter((r) => r.startsWith("mcp__"));
  const env = plainObject(p.env);
  return {
    path: toPosix(path),
    parse_ok: parsed !== null,
    // Tool search (deferred MCP tools) is on by default; `ENABLE_TOOL_SEARCH`
    // in `env` or a `ToolSearch` deny rule changes that.
    tool_search_env:
      env.ENABLE_TOOL_SEARCH != null ? String(env.ENABLE_TOOL_SEARCH) : null,
    tool_search_denied: list(perms.deny).includes("ToolSearch"),
    enabled_mcpjson_servers: list(p.enabledMcpjsonServers),
    disabled_mcpjson_servers: list(p.disabledMcpjsonServers),
    enable_all_project_mcp_servers: p.enableAllProjectMcpServers === true,
    mcp_permission_rules: {
      allow: mcpRules(perms.allow),
      deny: mcpRules(perms.deny),
      ask: mcpRules(perms.ask),
    },
    // Claude Code ignores `mcpServers` here; listed so the audit can flag it.
    ignored_mcp_servers: Object.keys(plainObject(p.mcpServers)),
  };
}

const TOOL_LIST_FILES =
  /^\.github\/(chatmodes\/.+\.chatmode\.md|prompts\/.+\.prompt\.md|agents\/.+\.agent\.md)$/;

export function detectToolLists() {
  const out = [];
  for (const p of trackedFiles()) {
    if (!TOOL_LIST_FILES.test(p)) continue;
    const fm = readFrontmatter(readSafe(p) ?? "");
    if (fm && fm.tools)
      out.push({ path: p, tools_count: frontmatterList(fm.tools).length });
    if (out.length >= 20) break;
  }
  return out;
}

const CREDENTIAL_RE =
  /token|key|secret|passw|pat\b|auth|credential|bearer|cookie|session|private|client_id|account/i;
const NON_CREDENTIAL_HEADER_RE =
  /^(content-type|accept|user-agent|x-mcp-[\w-]+)$/i;

export function credentialKeys(server) {
  const keys = new Set();
  for (const k of [...server.env_keys, ...server.var_refs]) {
    const name = k.replace(/^input:/, "");
    if (CREDENTIAL_RE.test(name)) keys.add(name);
  }
  for (const k of server.header_keys)
    if (!NON_CREDENTIAL_HEADER_RE.test(k)) keys.add(k);
  return [...keys];
}

const esc = (k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function nameRe(name) {
  const e = esc(name);
  const n = `(?<![\\w-])${e}(?![\\w-])`;
  const gap = "(?:\\s+[\\w.-]+){0,2}\\s+";
  return new RegExp(
    `\`${e}\`|mcp__${e}(?:__|(?![\\w-]))|${n}${gap}mcp\\b|\\bmcp${gap}${n}|${n}\\s+server\\b`,
    "i",
  );
}

const AGENT_FILE_RE = /^\.(claude|gemini)\/agents\//;

export function mcpServerDocs(servers, agentsName, paths = {}) {
  if (servers.length === 0) return { files_scanned: 0, servers: [] };
  const files = agentDocFiles(agentsName, { paths });
  const patterns = {};
  for (const s of servers) {
    const re = nameRe(s.name);
    patterns[`s:${s.name}`] = {
      test: (l) => re.test(l) && !DOC_SETUP_RE.test(l),
    };
    for (const k of s.credential_keys)
      patterns[`k:${k}`] ??= new RegExp(`(?<![\\w-])${esc(k)}(?![\\w-])`);
  }
  const hits = scanLines(files, patterns, 10);
  const fmEnd = new Map();
  const inFrontmatter = (h) => {
    if (!AGENT_FILE_RE.test(h.file)) return false;
    if (!fmEnd.has(h.file)) {
      const m = (readSafe(h.file) ?? "").match(/^---\r?\n[\s\S]*?\r?\n---/);
      fmEnd.set(h.file, m ? m[0].split(/\r?\n/).length : 0);
    }
    return h.line <= fmEnd.get(h.file);
  };
  return {
    files_scanned: files.length,
    servers: servers.map((s) => ({
      ...s,
      mentions: hits[`s:${s.name}`]
        .filter((h) => !inFrontmatter(h))
        .slice(0, 3),
      credential_docs: s.credential_keys
        .map((k) => [k, hits[`k:${k}`].find((h) => !inFrontmatter(h))])
        .filter(([, h]) => h)
        .map(([k, h]) => ({ key: k, file: h.file, line: h.line })),
    })),
  };
}

const DOC_SETUP_RE =
  /\bmcp add\b|--add-mcp\b|\bmcpServers\b|\bmcp_servers\b|\bmcp(?:_config|-config)?\.json\b|--mcp-config\b/i;

const DOC_HARNESS_HINTS = [
  [
    "claude-code",
    /\bclaude mcp\b|(?:^|[\s`'"(])\.mcp\.json\b|\bclaude\b.*--mcp-config\b/i,
  ],
  [
    "copilot",
    /(?:^|[\s`'"(])\.mcp\.json\b|\.vscode\/mcp\.json|\.github\/mcp\.json|--add-mcp\b|\bcopilot\b/i,
  ],
  ["codex", /\bcodex mcp\b|\.codex\/config\.toml|\bmcp_servers\b/i],
  ["cursor", /\.cursor\/mcp\.json/i],
  ["gemini", /\bgemini mcp\b|\.gemini\/settings\.json/i],
  ["windsurf", /mcp_config\.json|\bwindsurf\b/i],
];

const VALUE_FLAGS = new Set([
  "-t",
  "--transport",
  "-s",
  "--scope",
  "-e",
  "--env",
  "-H",
  "--header",
  "--url",
  "--bearer-token-env-var",
]);

export function setupServerName(text) {
  const vs = text.match(/--add-mcp\s+['"]?\{[^}]*"name"\s*:\s*"([\w.@/-]+)"/);
  if (vs) return vs[1];
  const m = text.match(/\bmcp add\s+(.*)$/);
  if (!m) return null;
  const words = m[1].replace(/[`'"]/g, " ").split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--") return null;
    if (w.startsWith("-")) {
      if (VALUE_FLAGS.has(w)) i++;
      continue;
    }
    return /^[\w.@-]+$/.test(w) ? w : null;
  }
  return null;
}

function docSetupLines(files) {
  return scanLines(files, { mcp: DOC_SETUP_RE }, 20).mcp.map((h) => {
    const named = DOC_HARNESS_HINTS.filter(([, re]) => re.test(h.text)).map(
      ([n]) => n,
    );
    return {
      ...h,
      harnesses: named.length ? named : null,
      server: setupServerName(h.text),
    };
  });
}

function parseMcpSettingsServers(content, key) {
  if (key === null) {
    const codex = parseCodexMcpServers(content);
    return {
      parsed: codex,
      servers: codex.map((s) => describeServer(s.name, s.config, s.var_names)),
    };
  }
  const parsed = parseJsonc(content);
  const block = parsed && parsed[key];
  const servers =
    block && typeof block === "object"
      ? Object.entries(block).map(([name, config]) =>
          describeServer(name, config),
        )
      : [];
  return { parsed, servers };
}

function keepMcpSettingsFile(dedicated, parsed, servers) {
  return dedicated || parsed === null || servers.length > 0;
}

function geminiServerFilters(parsed) {
  const m = plainObject(plainObject(parsed).mcp);
  return {
    allowed: strList(m.allowed),
    excluded: strList(m.excluded),
  };
}

function mergeUniqueServers(globalServers, servers) {
  for (const entry of servers) {
    if (!globalServers.find((g) => g.name === entry.name))
      globalServers.push(entry);
  }
}

function collectMcpSettingsFiles() {
  const settingsFiles = [];
  const globalServers = [];
  for (const { path, harness, key, dedicated } of MCP_SETTINGS_PATHS) {
    if (!isTracked(path)) continue;
    const content = readSafe(path) ?? "";
    const { parsed, servers } = parseMcpSettingsServers(content, key);
    if (!keepMcpSettingsFile(dedicated, parsed, servers)) continue;
    mergeUniqueServers(globalServers, servers);
    const file = {
      path: toPosix(path),
      harness,
      parse_ok: parsed !== null,
      mcp_server_count: servers.length,
      mcp_servers: servers,
    };
    if (harness === "gemini-cli")
      file.server_filters = geminiServerFilters(parsed);
    settingsFiles.push(file);
  }
  return { settingsFiles, globalServers };
}

const AGENT_CONFIG_DIRS = [
  [".claude/agents", "claude-code"],
  [".gemini/agents", "gemini-cli"],
];

function collectAgentConfigs() {
  const agentConfigs = [];
  for (const [dir, harness] of AGENT_CONFIG_DIRS) {
    for (const f of agentFiles(dir))
      agentConfigs.push(parseAgentFile(f, harness));
  }
  return agentConfigs;
}

function uniqueNamedServers() {
  const seen = new Set();
  const items = [];
  return {
    items,
    add(s) {
      if (!seen.has(s.name)) {
        seen.add(s.name);
        items.push(s);
      }
    },
  };
}

function configOriginServer(g) {
  return {
    name: g.name,
    origin: "config",
    credential_keys: credentialKeys(g),
    read_only: g.read_only,
    description: null,
  };
}

function subagentOriginServer(a, s) {
  return {
    name: s.name,
    origin: "subagent",
    harness: a.harness,
    credential_keys: s.credential_keys ?? [],
    description: a.description ? { path: a.path, text: a.description } : null,
  };
}

function docsOriginServer(l) {
  return {
    name: l.server,
    origin: "docs",
    harnesses: l.harnesses,
    credential_keys: [],
    description: null,
  };
}

function collectDocServers(globalServers, agentConfigs, setupLines) {
  const { items, add } = uniqueNamedServers();
  for (const g of globalServers) add(configOriginServer(g));
  for (const a of agentConfigs) {
    for (const s of a.mcp_servers.filter((x) => x.inline))
      add(subagentOriginServer(a, s));
  }
  for (const l of setupLines) if (l.server) add(docsOriginServer(l));
  return items;
}

export function detectMcp(agentsName = null, paths = {}) {
  const { settingsFiles, globalServers } = collectMcpSettingsFiles();
  const claudeSettings =
    CLAUDE_SETTINGS_PATHS.filter(isTracked).map(readClaudeSettings);
  const agentConfigs = collectAgentConfigs();
  const agentsDirExists = trackedFiles().some((p) =>
    p.startsWith(".claude/agents/"),
  );
  const docFiles = agentDocFiles(agentsName, { paths });
  const setupLines = docSetupLines(
    docFiles.filter((f) => !AGENT_FILE_RE.test(f)),
  );
  const docServers = collectDocServers(globalServers, agentConfigs, setupLines);

  return {
    settings_files: settingsFiles,
    global_server_count: globalServers.length,
    global_servers: globalServers,
    claude_settings: claudeSettings,
    agent_configs_dir_exists: agentsDirExists,
    agent_configs: agentConfigs,
    tool_lists: detectToolLists(),
    doc_setup_lines: setupLines,
    server_docs: mcpServerDocs(docServers, agentsName, paths),
  };
}

function agentFiles(dir) {
  const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}/([^/]+/)?[^/]+\\.md$`, "i");
  return trackedFiles()
    .filter((p) => re.test(p))
    .sort();
}

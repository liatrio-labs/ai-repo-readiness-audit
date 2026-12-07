import { RANK, list, verdict, isClaude } from "./helpers.mjs";

// What each harness reads and honors, so a check scores only settings the
// targeted harness acts on. Checked 2026-11; harnesses change this often, so
// re-check it here rather than asking the audit's model, which may be running
// in another harness.
//
// defers: whether MCP tool definitions load on demand by default (the model
// sees tool names first and loads a full schema only when it needs the tool).
//   true   claude-code: tool search is on by default (code.claude.com/docs/en/mcp);
//          ENABLE_TOOL_SEARCH=false or a ToolSearch deny turns it off, `auto` keeps it on;
//          `alwaysLoad: true` loads one server upfront.
//          codex: MCP tools sit behind tool_search by default (openai/codex#29486, Jun 2026).
//          cursor: only tool names stay in context, for all models (cursor.com/blog/dynamic-context-discovery,
//          Jan 2026); "Agents discover and load MCPs only when needed" (2.4 changelog).
//          copilot: tool search is on by default in Copilot CLI (docs.github.com) and for
//          Claude models in VS Code (1.118 release notes); GPT models in VS Code opt in with
//          github.copilot.chat.responsesApi.toolSearchTool.enabled. `deferTools: "never"`
//          loads one server upfront. Copilot CLI reads .mcp.json and .github/mcp.json.
//   false  gemini: no deferral found; includeTools/excludeTools and subagent servers load less.
//          windsurf: no deferral, tool filters or subagent servers
//          (docs.devin.ai/cli/extensibility/mcp/configuration); `disabled: true` switches a server off.
//   null   not scored. aider has no native MCP; other is an unknown agent.
// files: the settings files the harness reads. agents: the
// `mcp.agent_configs[].harness` value of its subagents. filters: the
// per-server key that drops tools (`tool_filters` = includeTools/excludeTools
// or Codex enabled_tools/disabled_tools; `tools_allowlist` = Copilot `tools`).
// upfront: a per-server key that loads its tools upfront despite deferral.
// off: a per-server key that switches the server off.
export const MCP_HARNESSES = {
  "claude-code": {
    defers: true,
    files: [".mcp.json"],
    agents: "claude-code",
    upfront: (s) => s.always_load === true,
    upfrontKey: "alwaysLoad: true",
  },
  codex: {
    defers: true,
    files: [".codex/config.toml"],
    filters: "tool_filters",
    off: (s) => s.enabled === false,
  },
  cursor: { defers: true, files: [".cursor/mcp.json"] },
  copilot: {
    defers: true,
    files: [".vscode/mcp.json", ".github/mcp.json", ".mcp.json"],
    filters: "tools_allowlist",
    upfront: (s) => s.defer_tools === "never",
    upfrontKey: 'deferTools: "never"',
  },
  gemini: {
    defers: false,
    files: [".gemini/settings.json"],
    agents: "gemini-cli",
    filters: "tool_filters",
  },
  windsurf: {
    defers: false,
    files: [".devin/mcp_config.json"],
    off: (s) => s.disabled,
  },
  aider: { defers: null, files: [] },
  other: { defers: null, files: ["mcp.json"], why: "agent not known" },
};

export function harnessKey(h) {
  const s = h
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (isClaude(s)) return "claude-code";
  if (/^codex/.test(s)) return "codex";
  if (/^gemini/.test(s)) return "gemini";
  if (/^cursor/.test(s)) return "cursor";
  if (/copilot|^vs-?code/.test(s)) return "copilot";
  if (/^(windsurf|devin|cascade)/.test(s)) return "windsurf";
  if (/^aider/.test(s)) return "aider";
  return "other";
}

export function targetsOf(harnesses, suggested = []) {
  const fallback = suggested?.length ? suggested : ["claude-code", "other"];
  return [...new Set((harnesses ?? fallback).map(harnessKey))];
}

// Servers a Claude Code `mcp__` deny rule narrows. Like a tool filter, a deny
// removes the tool from context. Rules with parentheses are ignored by
// Claude Code, so they don't count.
function claudeDenied(mcp) {
  return new Set(
    mcp.claude_settings
      .flatMap((c) => c.mcp_permission_rules.deny)
      .filter((r) => !r.includes("("))
      .map((r) => r.match(/^mcp__(.+?)(?:__|$)/)?.[1])
      .filter(Boolean),
  );
}

const OFF_VALUES = new Set(["false", "0"]);

export function filtered(s, spec) {
  if (spec.filters === "tool_filters")
    return !!(s.tool_filters?.include.length || s.tool_filters?.exclude.length);
  if (spec.filters === "tools_allowlist")
    return Array.isArray(s.tools_allowlist) && !s.tools_allowlist.includes("*");
  return false;
}

export function activeServers(mcp, h) {
  const spec = MCP_HARNESSES[h];
  const servers = [];
  let off = 0;
  for (const f of mcp.settings_files.filter((x) =>
    spec.files.includes(x.path),
  )) {
    for (const s of f.mcp_servers) {
      if (servers.some((x) => x.name === s.name)) continue;
      if (switchedOff(mcp, h, f, s)) off++;
      else servers.push(s);
    }
  }
  return { servers, off };
}

function switchedOff(mcp, h, file, s) {
  const spec = MCP_HARNESSES[h];
  if (spec.off?.(s)) return true;
  if (h === "claude-code" && file.path === ".mcp.json") {
    for (const c of mcp.claude_settings) {
      if (c.disabled_mcpjson_servers.includes(s.name)) return true;
      if (
        c.enabled_mcpjson_servers.length &&
        !c.enabled_mcpjson_servers.includes(s.name)
      )
        return true;
    }
  }
  const g = file.server_filters;
  return !!(
    g &&
    (g.excluded.includes(s.name) ||
      (g.allowed.length && !g.allowed.includes(s.name)))
  );
}

export function subagentServers(mcp, h) {
  const spec = MCP_HARNESSES[h];
  if (!spec.agents) return [];
  return [
    ...new Set(
      mcp.agent_configs
        .filter((a) => a.harness === spec.agents)
        .flatMap((a) =>
          a.mcp_servers.filter((s) => s.inline).map((s) => s.name),
        ),
    ),
  ];
}

export const docLinesFor = (mcp, h) =>
  (mcp.doc_setup_lines ?? []).filter(
    (l) => !l.harnesses || l.harnesses.includes(h),
  );

function toolSearchOff(mcp) {
  const c = mcp.claude_settings.find(
    (x) =>
      x.tool_search_denied ||
      OFF_VALUES.has(String(x.tool_search_env).toLowerCase()),
  );
  return c
    ? `${c.path} ${c.tool_search_denied ? "denies ToolSearch" : `sets ENABLE_TOOL_SEARCH=${c.tool_search_env}`}`
    : null;
}

const tier = (n) => (n <= 3 ? "Pass" : n <= 5 ? "Partial" : "Fail");

function docsOnlyLoading(docs, deferring, servers, own) {
  const docsOnly = !servers.length && !own.length;
  if (!docsOnly || deferring)
    return { count: null, docsNote: null, candidate: false };
  const named = [...new Set(docs.map((l) => l.server).filter(Boolean))];
  const at = `${docs[0].file}:${docs[0].line}`;
  return {
    count: named.length,
    docsNote: named.length
      ? `MCP set up only in docs (${at})`
      : `the docs set up servers the script can't count (${at}); count them by hand`,
    candidate: true,
  };
}

function narrowedServer(s, spec, h, denied) {
  return filtered(s, spec) || (h === "claude-code" && denied.has(s.name));
}

function scoreLoadingTarget(mcp, h, denied, notes, unscored) {
  const spec = MCP_HARNESSES[h];
  const { servers, off } = activeServers(mcp, h);
  const own = subagentServers(mcp, h);
  const docs = docLinesFor(mcp, h);
  if (!servers.length && !own.length && !docs.length) return null;
  if (spec.defers === null) {
    if (spec.why) unscored.push(`${h} (${spec.why})`);
    return null;
  }
  const defeat = h === "claude-code" ? toolSearchOff(mcp) : null;
  const deferring = spec.defers && !defeat;
  const loaded = (
    deferring ? servers.filter((s) => spec.upfront?.(s)) : servers
  ).filter((s) => !narrowedServer(s, spec, h, denied));
  const docsLoad = docsOnlyLoading(docs, deferring, servers, own);
  if (off) notes.push(`${h}: ${off} switched-off server(s) don't count`);
  if (h === "copilot")
    notes.push(
      "copilot: GPT models in VS Code defer only with github.copilot.chat.responsesApi.toolSearchTool.enabled",
    );
  return {
    candidate: docsLoad.candidate,
    per: {
      h,
      spec,
      deferring,
      defeat,
      loaded,
      count: docsLoad.count ?? loaded.length,
      total: servers.length,
      docsNote: docsLoad.docsNote,
    },
  };
}

function emptyMcpLoadingVerdict(mcp, targets, notes, candidate) {
  const why =
    mcp.settings_files.length || mcp.agent_configs.length
      ? `No MCP servers for the targeted harnesses (${list(targets)})`
      : "No MCP config in the repo and no MCP setup in AGENTS.md or the docs";
  const v = verdict(
    "N/A",
    `${why}${notes.length ? `; ${notes.join("; ")}` : ""}.`,
  );
  return candidate ? { ...v, confidence: "candidate" } : v;
}

function loadingSays(p) {
  const names = p.loaded.length
    ? ` (${list(
        p.loaded.map((s) => s.name),
        3,
      )})`
    : "";
  if (p.deferring)
    return `${p.h} defers MCP tools; ${p.count} of ${p.total} server(s) load upfront${names}`;
  if (p.docsNote) return `${p.h}: ${p.docsNote}`;
  return `${p.h} loads ${p.count} server(s) upfront${names}${p.defeat ? ` (${p.defeat})` : ""}`;
}

function loadingFix(p) {
  if (p.defeat)
    return `Drop ${p.defeat.includes("denies") ? "the ToolSearch deny rule" : "ENABLE_TOOL_SEARCH=false"} so Claude Code defers MCP tools`;
  if (p.deferring)
    return `Remove ${p.spec.upfrontKey} from ${list(
      p.loaded.map((s) => s.name),
      3,
    )} so ${p.h} defers their tools`;
  if (p.h === "windsurf")
    return "Windsurf loads every tool of every enabled server: set disabled: true on servers your workflows don't need";
  return `Cut ${p.h}'s always-loaded servers to 3: filter their tools (includeTools/excludeTools) or define them in the subagents that use them`;
}

function maybeCandidate(v, candidate) {
  return candidate ? { ...v, confidence: "candidate" } : v;
}

export function scoreMcpLoading(mcp, harnesses, suggested) {
  const targets = targetsOf(harnesses, suggested);
  const denied = claudeDenied(mcp);
  const broken = mcp.settings_files
    .filter((f) => f.parse_ok === false)
    .map((f) => f.path);
  const notes = [];
  const unscored = [];
  const per = [];
  let candidate = broken.length > 0;
  for (const h of targets) {
    const row = scoreLoadingTarget(mcp, h, denied, notes, unscored);
    if (!row) continue;
    if (row.candidate) candidate = true;
    per.push(row.per);
  }
  if (broken.length)
    notes.push(`could not parse ${list(broken, 2)}; count its servers by hand`);
  if (unscored.length) notes.push(`not scored: ${list(unscored)}`);
  if (!per.length)
    return emptyMcpLoadingVerdict(mcp, targets, notes, candidate);

  const status = per.reduce(
    (w, p) => (RANK[tier(p.count)] > RANK[w] ? tier(p.count) : w),
    "Pass",
  );
  const evidence = [...per.map(loadingSays), ...notes].join("; ") + ".";
  const remediation =
    per
      .filter((p) => tier(p.count) !== "Pass")
      .map(loadingFix)
      .join("; ") + ".";
  return maybeCandidate(verdict(status, evidence, remediation), candidate);
}

function scopingAgentLists(mcp, h, spec) {
  return [
    ...mcp.agent_configs
      .filter((a) => a.harness === spec.agents && a.tools_specified)
      .map((a) => a.path),
    ...(h === "copilot" ? (mcp.tool_lists ?? []).map((t) => t.path) : []),
  ];
}

function scoreScopingTarget(mcp, h, denied, skipped) {
  const spec = MCP_HARNESSES[h];
  if (spec.defers === null) return null;
  const { servers } = activeServers(mcp, h);
  const own = subagentServers(mcp, h);
  if (!servers.length && !own.length) return null;
  if (!(spec.filters || spec.agents || h === "copilot")) {
    skipped.push(h);
    return null;
  }
  const narrowed = servers
    .filter((s) => narrowedServer(s, spec, h, denied))
    .map((s) => s.name);
  const noAgents =
    !!spec.agents && !mcp.agent_configs.some((a) => a.harness === spec.agents);
  return {
    h,
    servers,
    own,
    narrowed,
    agentLists: scopingAgentLists(mcp, h, spec),
    noAgents,
  };
}

function emptyMcpScopingVerdict(mcp, targets, skipped) {
  const off = targets
    .filter((h) => MCP_HARNESSES[h].defers !== null)
    .reduce((n, h) => n + activeServers(mcp, h).off, 0);
  const docs = targets.some((h) => docLinesFor(mcp, h).length);
  const why = skipped.length
    ? `${list(skipped)} can neither filter MCP tools nor scope servers to subagents`
    : [
        `No MCP servers in the repo's settings or subagents for ${list(targets)}`,
        off ? `${off} switched-off server(s) don't count` : null,
        docs ? "servers the docs install are user-scoped" : null,
      ]
        .filter(Boolean)
        .join("; ");
  return verdict("N/A", `${why}.`);
}

function scopingSays(p) {
  return [
    `${p.h}: ${p.narrowed.length}/${p.servers.length} repo-wide server(s) narrowed${p.narrowed.length ? ` (${list(p.narrowed, 2)})` : ""}`,
    p.own.length ? `subagents define ${list(p.own, 2)}` : null,
    p.agentLists.length
      ? `${p.agentLists.length} agent(s) with tools: lists (main session still loads all)`
      : null,
    p.noAgents && p.narrowed.length < p.servers.length
      ? "no subagents: judge the filter half"
      : null,
  ]
    .filter(Boolean)
    .join(", ");
}

function scopingStatus(per) {
  if (per.every((p) => p.narrowed.length === p.servers.length)) return "Pass";
  if (per.some((p) => p.narrowed.length > 0 || p.own.length > 0))
    return "Partial";
  return "Fail";
}

function scopingEvidence(per, skipped) {
  return (
    [
      ...per.map(scopingSays),
      skipped.length ? `N/A for ${list(skipped)}` : null,
    ]
      .filter(Boolean)
      .join("; ") + "."
  );
}

export function scoreMcpScoping(mcp, harnesses, suggested) {
  const targets = targetsOf(harnesses, suggested);
  const denied = claudeDenied(mcp);
  const per = [];
  const skipped = [];
  for (const h of targets) {
    const row = scoreScopingTarget(mcp, h, denied, skipped);
    if (row) per.push(row);
  }
  if (!per.length) return emptyMcpScopingVerdict(mcp, targets, skipped);
  return verdict(
    scopingStatus(per),
    scopingEvidence(per, skipped),
    "Move servers only some workflows need into the subagents that run them (not ones that need the user mid-task), and filter repo-wide servers to the tools the repo uses.",
  );
}

export function docServers(mcp, harnesses, suggested) {
  const targets = targetsOf(harnesses, suggested);
  const names = new Set(
    targets.flatMap((h) => activeServers(mcp, h).servers.map((s) => s.name)),
  );
  const agents = new Set(
    targets.map((h) => MCP_HARNESSES[h].agents).filter(Boolean),
  );
  return mcp.server_docs.servers.filter((s) =>
    s.origin === "config"
      ? names.has(s.name)
      : s.origin === "subagent"
        ? agents.has(s.harness)
        : !s.harnesses || s.harnesses.some((h) => targets.includes(h)),
  );
}

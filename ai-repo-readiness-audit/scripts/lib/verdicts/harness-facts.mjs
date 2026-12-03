import { harnessKey } from "./mcp-harness.mjs";

// Per-harness facts shared by the skills and guardrail checks, from official
// docs on 2026-11-10.
// Harnesses change these often: re-check here before relying on a row.

// Skills: the repo folders each harness reads skill packages from.
// .agents/skills is the shared folder (agentskills.io client guide: "a
// widely-adopted convention for cross-client skill sharing"); Claude Code and
// Kiro are the harnesses that don't read it.
//   claude-code: .claude/skills only; a whole-folder or per-skill symlink to
//     .agents/skills works (code.claude.com/docs/en/skills; 2.1.178 changelog;
//     anthropics/claude-code#31005 asks for .agents/skills).
//   codex: .agents/skills (learn.chatgpt.com/docs/build-skills).
//   gemini: .gemini/skills and its .agents/skills alias (geminicli.com/docs/cli/skills).
//   cursor: .agents, .cursor, .claude, .codex (cursor.com/docs/skills).
//   copilot: .github, .claude, .agents (docs.github.com, Copilot CLI add-skills;
//     code.visualstudio.com agent-skills).
//   windsurf (Devin Desktop, Devin): .devin, .agents, legacy .windsurf
//     (docs.devin.ai/desktop/cascade/skills); Devin cloud reads more.
//   opencode: .opencode, .claude, .agents (opencode.ai/docs/skills).
//   amp: .agents, .claude (ampcode.com/manual/agent-skills).
//   goose: .agents, legacy .goose and .claude (goose-docs.ai, using-skills).
//   roo: .roo, .agents (Roo Code docs, features/skills).
//   factory (Droid): .factory, .agents, .agent (docs.factory.com/harness/skills).
//   junie: .junie, .agents (junie.jetbrains.com/docs/agent-skills).
//   zed: .agents only (zed.dev/docs/ai/skills).
//   cline: .cline, .clinerules, .claude (docs.cline.bot/customization/skills).
//   augment: .augment, .claude, .agents (docs.augmentcode.com/cli/skills).
//   warp: .agents and nine harness folders (docs.warp.dev, warp-agents/skills).
//   qwen: .qwen, .agents (qwen-code-docs, features/skills).
//   kiro: .kiro only (kiro.dev/docs/skills).
//   other: an unknown agent, assumed to read the shared .agents/skills.
//   aider: no skills support, so it isn't scored.
export const SKILL_DIRS = {
  "claude-code": [".claude/skills"],
  codex: [".agents/skills"],
  gemini: [".gemini/skills", ".agents/skills"],
  cursor: [
    ".agents/skills",
    ".cursor/skills",
    ".claude/skills",
    ".codex/skills",
  ],
  copilot: [".github/skills", ".claude/skills", ".agents/skills"],
  windsurf: [".devin/skills", ".agents/skills", ".windsurf/skills"],
  opencode: [".opencode/skills", ".claude/skills", ".agents/skills"],
  amp: [".agents/skills", ".claude/skills"],
  goose: [".agents/skills", ".goose/skills", ".claude/skills"],
  roo: [".roo/skills", ".agents/skills"],
  factory: [".factory/skills", ".agents/skills", ".agent/skills"],
  junie: [".junie/skills", ".agents/skills"],
  zed: [".agents/skills"],
  cline: [".cline/skills", ".clinerules/skills", ".claude/skills"],
  augment: [".augment/skills", ".claude/skills", ".agents/skills"],
  warp: [
    ".agents/skills",
    ".warp/skills",
    ".claude/skills",
    ".codex/skills",
    ".cursor/skills",
    ".gemini/skills",
    ".copilot/skills",
    ".factory/skills",
    ".github/skills",
    ".opencode/skills",
  ],
  qwen: [".qwen/skills", ".agents/skills"],
  kiro: [".kiro/skills"],
  other: [".agents/skills"],
};
// Guardrails (Check destructive-action-guardrails): committed config that denies or asks before
// destructive commands, per harness.
//   rules: files with deny/ask lists the script reads, by format; each
//   counts only when committed:
//     claude-settings  .claude/settings{,.local}.json permissions.deny|ask Bash(...)
//                      (code.claude.com docs: "not a security boundary")
//     deny-list        .cursor/cli.json and .devin/config.json permissions.deny (CLI only)
//     gemini-exclude   .gemini/settings.json tools.exclude (legacy excludeTools)
//                      run_shell_command(...), the bare tool (all commands), or a
//                      tools.core allow-list (geminicli docs, tools/shell.md;
//                      workspace policy files are disabled, so they don't count)
//   confirm: hooks and rule files the model confirms (what they block isn't
//     machine-readable): Claude PreToolUse hooks; Codex .codex/rules/*.rules
//     prefix_rule(... decision="forbidden"|"prompt") (experimental, trusted projects
//     only); Gemini BeforeTool hooks (trusted folders only); Cursor
//     beforeShellExecution hooks; Copilot .github/hooks preToolUse; Devin
//     hooks.v1.json PreToolUse.
//   trust: committed config is ignored until the folder is trusted.
export const GUARD_SOURCES = {
  "claude-code": {
    rules: [".claude/settings.json", ".claude/settings.local.json"],
    confirm: [".claude/settings{,.local}.json#hooks.PreToolUse"],
  },
  codex: { rules: [], confirm: [".codex/rules/*.rules"], trust: true },
  gemini: {
    rules: [".gemini/settings.json"],
    confirm: [".gemini/settings.json#hooks.BeforeTool"],
    trust: true,
  },
  cursor: {
    rules: [".cursor/cli.json"],
    confirm: [".cursor/hooks.json#beforeShellExecution"],
  },
  copilot: { rules: [], confirm: [".github/hooks/*.json#preToolUse"] },
  windsurf: {
    rules: [".devin/config.json"],
    confirm: [".devin/hooks.v1.json#PreToolUse"],
  },
};

// Check no-go-zones: where each harness keeps agents out of no-go paths.
// `enforce` blocks edits (Claude Code deny or ask Edit/Write rules;
// Devin/Windsurf ignore files: "cannot be viewed, edited or created"); `best` is the strongest committed option where nothing blocks
// edits (Cursor and Gemini ignore files filter reads/context only). With
// neither (Codex, Copilot: content exclusion lives in GitHub settings), an
// AGENTS.md boundaries section is the best available. `hook` is the
// pre-tool hook the model confirms. Sources: each harness's docs.
export const NO_GO_SOURCES = {
  "claude-code": {
    enforce: [".claude/settings.json", ".claude/settings.local.json"],
    best: [],
    hook: true,
  },
  codex: { enforce: [], best: [] },
  gemini: { enforce: [], best: [".geminiignore"], hook: true },
  cursor: { enforce: [], best: [".cursorignore"] },
  copilot: { enforce: [], best: [], hook: true },
  windsurf: {
    enforce: [".devinignore", ".windsurfignore", ".codeiumignore"],
    best: [],
    hook: true,
  },
  other: { enforce: [], best: [] },
};

// Harnesses that load a local plugin's skills/<name>/SKILL.md. The manifest
// format doesn't decide whether they load: Claude Code (--plugin-dir and a
// marketplace install) and Cursor (--plugin-dir) loaded skills from plugins
// with the Agent Plugins plugin.json, their own manifest, another vendor's, or
// none (tested 2026-11-11). It decides Pass or Partial in Check skills-in-every-harness: the
// Agent Plugins plugin.json at the plugin root (agent-plugins.org/specification)
// is the shared one.
//   claude-code: tested above; its manifest is optional
//     (code.claude.com/docs/en/plugins-reference).
//   cursor: tested above (cursor.com/docs/plugins/building).
//   codex: plugin.json, with .codex-plugin as a fallback
//     (developers.openai.com/codex/plugins/build).
//   copilot: plugin.json, .plugin and .claude-plugin (GitHub's Copilot CLI
//     plugin reference; code.visualstudio.com agent-plugin-reference).
//   windsurf (Devin): .devin-plugin, then .claude-plugin, then plugin.json
//     (docs.devin.ai/cli/extensibility/plugins/overview).
//   factory: .factory-plugin, and Claude Code layouts
//     (docs.factory.com/cli/configuration/plugins).
//   gemini: extensions install outside the repo; the others document no
//     plugins with skills.
export const PLUGIN_HARNESSES = new Set([
  "claude-code",
  "cursor",
  "codex",
  "copilot",
  "windsurf",
  "factory",
]);

// The committed files that switch a marketplace plugin on for the repo, and
// the harnesses that read each.
//   .claude/settings.json enabledPlugins: Claude Code
//     (code.claude.com/docs/en/settings-reference).
//   .codex/config.toml [plugins."<id>"] enabled = true, and the repo
//     marketplace .agents/plugins/marketplace.json: Codex
//     (developers.openai.com/codex/plugins/build).
// No docs found for Copilot reading .claude/settings.json or
// .github/copilot/settings.json, so neither counts for it.
export const PLUGIN_SETTINGS = {
  ".claude/settings.json": ["claude-code"],
  ".codex/config.toml": ["codex"],
  ".agents/plugins/marketplace.json": ["codex"],
};

export function skillHarness(h) {
  const s = h
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  const own = [
    [/^open-?code/, "opencode"],
    [/^amp\b/, "amp"],
    [/^goose/, "goose"],
    [/^roo/, "roo"],
    [/^(factory|droid)/, "factory"],
    [/^junie/, "junie"],
    [/^zed/, "zed"],
    [/^cline/, "cline"],
    [/^(augment|auggie)/, "augment"],
    [/^warp/, "warp"],
    [/^qwen/, "qwen"],
    [/^kiro/, "kiro"],
  ].find(([re]) => re.test(s));
  return own ? own[1] : harnessKey(h);
}

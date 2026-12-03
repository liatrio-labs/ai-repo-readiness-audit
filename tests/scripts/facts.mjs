import { lib } from "./helpers.mjs";

const { buildVerdicts } = await lib("verdicts");

export const CLAUDE = { harnesses: ["claude-code"], monorepo: "no" };

export function verdictFor(check, facts, answers = CLAUDE) {
  return buildVerdicts({ ...facts }, answers)[check];
}
export const st = (n, f, answers) => verdictFor(n, f, answers)?.status;

function patched(f, patch) {
  for (const [path, value] of Object.entries(patch)) {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((o, k) => o[k], f)[last] = value;
  }
  return f;
}

export const blocks = (count, lines = 3) => ({
  count,
  max_lines: count ? lines : 0,
  longest_at: count ? 10 : null,
  blocks: Array.from({ length: Math.min(count, 10) }, (_, i) => ({
    start: 10 + i * 10,
    end: 11 + i * 10 + lines,
    lines,
    lang: "bash",
  })),
});
export const doc = (path, extra = {}) => ({
  path,
  line_count: 80,
  under_500_lines: true,
  placeholder_hits: [],
  code_blocks: blocks(0),
  ...extra,
});
export const briefing = (o = {}) => ({
  file: "AGENTS.md",
  state: "read",
  reason: "AGENTS.md is the only instruction file",
  setup: {
    kind: "agents_only",
    agents: "AGENTS.md",
    canonical: true,
    claude: [],
  },
  harnesses: ["claude-code"],
  harness_source: "answers",
  harness_dependent: false,
  exists: true,
  actual_name: "AGENTS.md",
  line_count: 50,
  imports: [],
  unresolved_imports: [],
  total_lines: 50,
  ...o,
});
const LINKED = [
  {
    path: "CLAUDE.md",
    role: "link",
    via: "symlink",
    exact: true,
    import_line: null,
    extra_count: 0,
    extra_lines: [],
    is_copy: false,
  },
];
export const instruction = (dir, agents, claude) => ({
  kind: agents
    ? claude
      ? "linked"
      : "agents_only"
    : claude
      ? "claude_only"
      : "none",
  agents: agents ? `${dir}/AGENTS.md` : null,
  canonical: agents,
  hidden_by: null,
  claude: claude ? LINKED.map((c) => ({ ...c, path: `${dir}/CLAUDE.md` })) : [],
});
export const project = (dir, agents, claude, member = true) => ({
  dir,
  workspace_member: member,
  agents_md: { exists: agents, canonical_casing: agents },
  claude_md: { points_to_agents_md: claude, loads_agents_md: claude },
  instruction: instruction(dir, agents, claude),
});

export function agentsFacts(patch = {}) {
  return patched(
    {
      agents_md: {
        exists: true,
        actual_name: "AGENTS.md",
        canonical_casing: true,
        line_count: 50,
        imports: [],
        unresolved_imports: [],
        total_lines: 50,
      },
      briefing: briefing(),
      claude_md: {
        exists: true,
        canonical_casing: true,
        is_symlink: true,
        symlink_target: "AGENTS.md",
        matches_agents_md: true,
        matches_agents_md_case_insensitive: true,
        is_regular_file_copy: false,
        actual_name: "CLAUDE.md",
        imports_agents_md: false,
        imports_agents_md_case_insensitive: false,
        import_line: null,
      },
      documentation_set: {
        files: [doc("docs/ARCHITECTURE.md"), doc("docs/DEVELOPMENT.md")],
      },
      agents_md_references: {
        all_refs: ["docs/ARCHITECTURE.md", "docs/DEVELOPMENT.md"],
        same_repo_url_refs: [],
        referenced_paths: ["docs/ARCHITECTURE.md", "docs/DEVELOPMENT.md"],
        broken_refs: [],
        broken_same_repo_urls: [],
      },
      agents_md_hygiene: {
        code_fence_lines: 0,
        code_blocks: blocks(0),
        placeholder_hits: [],
      },
      inventory: {
        projects: {
          suggested_monorepo: false,
          suggested_monorepo_reason: "no project roots below the repo root",
          truncated: false,
          list: [],
        },
      },
      agents_md_signals: {
        discoverable: { offender_count: 0, offenders: [], linters: [] },
        glossary: {
          file: "AGENTS.md",
          line: 9,
          heading: "## Glossary",
          terms: 4,
        },
        conventions: {
          commit_lines: [{ line: 20, text: "Conventional commits" }],
          branch_lines: [{ line: 22, text: "feature/<x>" }],
          configs: [],
          recent_subjects: 10,
          conventional_subjects: 10,
          conventional_rate: 1,
        },
        docs_upkeep: [
          {
            line: 24,
            text: "Update docs/ARCHITECTURE.md when structure changes.",
          },
        ],
        destructive: {
          file: "AGENTS.md",
          prose_hits: [
            { line: 37, command: "git push --force" },
            { line: 38, command: "rm -rf" },
          ],
          prose_commands: ["git push --force", "rm -rf"],
          harness_guards: {
            rules: { ".claude/settings.json": ["git push --force", "rm -rf"] },
            confirm: [],
          },
        },
        tool_directions: {
          count: 2,
          hits: [
            { line: 43, kind: "skill", name: "audit" },
            { line: 44, kind: "phrase" },
          ],
        },
        monorepo_packages: null,
      },
      doc_signals: {
        architecture: [
          {
            path: "docs/ARCHITECTURE.md",
            heading_count: 3,
            headings: [{ line: 3, text: "## Overview" }],
          },
        ],
        adr_dirs: [],
        development: [
          {
            path: "docs/DEVELOPMENT.md",
            command_count: 4,
            resolved_count: 4,
            resolved_samples: [],
            unresolved: [],
            unresolved_count: 0,
          },
        ],
      },
    },
    patch,
  );
}

export const tools = (o = {}) => ({
  lint: [],
  format: [],
  typecheck: [],
  test: [],
  ...o,
});
export const eco = (name, typecheck, dep = []) => ({
  name,
  typecheck,
  dep_audit_tools: dep,
});

export function guardrailFacts({
  pc = {},
  ci = {},
  ecos = [eco("node", "optional")],
  langs = ["TypeScript"],
  cov,
  tests,
  hooks,
  runners = [],
} = {}) {
  const pre = {
    detected: true,
    frameworks: [],
    tools: tools(),
    pre_push_only: tools(),
    compile: {},
    compile_pre_push: {},
    ...pc,
  };
  const ciw = { detected: true, tools: tools(), ...ci };
  return {
    inventory: {
      ecosystems: {
        detected: ecos,
        languages: langs.map((language) => ({ language })),
      },
      task_runners: runners,
    },
    guardrails: {
      pre_commit: pre,
      ci_workflows: ciw,
      coverage: cov,
      tests,
      agent_hooks: hooks,
    },
  };
}

export function securityFacts({
  access = {},
  ci = true,
  sast,
  ecos,
  depAudit = false,
  sca = false,
} = {}) {
  return {
    inventory: ecos ? { ecosystems: { detected: ecos } } : undefined,
    guardrails: { ci_workflows: { detected: ci } },
    ci_access: {
      files_scanned: 3,
      read_commands: [],
      trigger_commands: [],
      push_ci_lines: [],
      push_lines: [],
      host_cli_mentions: [],
      ci_mentions: [],
      ci_mcp_servers: [],
      manual_triggers: [],
      ...access,
    },
    security_gates: {
      sast: sast ?? { detected: false, tools: [], sources: [] },
      sca: { detected: sca, tools: sca ? ["osv-scanner"] : [], sources: [] },
      dependency_audit: {
        detected: depAudit,
        tools: depAudit ? ["npm audit"] : [],
        sources: depAudit ? [{ source: "ci", path: "ci.yml" }] : [],
      },
    },
  };
}
export const hit = (file, line, text = "x") => ({ file, line, text });

export const OWNED = {
  file: ".github/CODEOWNERS",
  rules_count: 3,
  has_catch_all: false,
  coverage_percent: 92.5,
  tracked_files: 40,
  owned_files: 37,
  unowned_sample: ["scripts/a.sh"],
  owners_files: { count: 0, paths: [] },
  alternatives: [],
};
export function reviewFacts(patch = {}) {
  return patched(
    {
      agents_md: { exists: true, actual_name: "AGENTS.md" },
      briefing: briefing(),
      code_review: {
        pr_template: {
          exists: true,
          path: ".github/pull_request_template.md",
          template_paths: [".github/pull_request_template.md"],
          intent_prompts: [
            {
              path: ".github/pull_request_template.md",
              line: 3,
              text: "## Why",
            },
          ],
          change_prompts: [
            {
              path: ".github/pull_request_template.md",
              line: 1,
              text: "## What changed",
            },
          ],
          sections: {
            summary: {
              path: ".github/pull_request_template.md",
              line: 1,
              text: "What changed",
            },
            testing: {
              path: ".github/pull_request_template.md",
              line: 5,
              text: "Testing",
            },
            risk: {
              path: ".github/pull_request_template.md",
              line: 7,
              text: "Risk",
            },
          },
        },
        ai_review_inferred: { configured: true },
        review_dimensions: {
          sources_scanned: [".coderabbit.yaml"],
          dimensions: ["security", "testing"],
          hits: {
            security: { path: ".coderabbit.yaml", line: 4 },
            testing: { path: ".coderabbit.yaml", line: 5 },
          },
        },
        ownership: OWNED,
      },
      specs: {
        detected: true,
        root: "docs/specs",
        subdir_count: 2,
        tool: "liatrio",
        planning_mentions: [
          {
            file: "AGENTS.md",
            line: 7,
            match: "spec-driven",
            text: "We use spec-driven development.",
          },
        ],
        planning_files_read: 3,
      },
    },
    patch,
  );
}

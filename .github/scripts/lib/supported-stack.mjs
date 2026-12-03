import { ECOSYSTEMS } from "../../../ai-repo-readiness-audit/scripts/lib/detectors/inventory.mjs";
import {
  CANONICAL_CI_PATHS,
  CI_FILENAME_PATTERNS,
  CI_HINT_DIRS,
  TOOL_PATTERNS,
} from "../../../ai-repo-readiness-audit/scripts/lib/detectors/guardrails.mjs";
import {
  PARSED_CI,
  SECURITY_TOOL_PATTERNS,
} from "../../../ai-repo-readiness-audit/scripts/lib/detectors/security.mjs";
import {
  HOSTED_CHECK_APPS,
  ONLINE_CLIS,
} from "../../../ai-repo-readiness-audit/scripts/lib/detectors/online.mjs";
import { MCP_SETTINGS_PATHS } from "../../../ai-repo-readiness-audit/scripts/lib/detectors/mcp.mjs";
import { SKILL_DIRS } from "../../../ai-repo-readiness-audit/scripts/lib/verdicts/harness-facts.mjs";

export const DOC_PATH = "docs/SUPPORTED-STACK.md";

const code = (s) => `\`${s}\``;
const codes = (list) => (list.length ? list.map(code).join(", ") : "none");
const uniq = (list) => [...new Set(list)];
const tool = (s) =>
  !s ? "none" : /^the /.test(s) ? s : s.split(" or ").map(code).join(" or ");

const CI_NAMES = {
  "github-actions": "GitHub Actions",
  "gitlab-ci": "GitLab CI",
  circleci: "CircleCI",
  "azure-pipelines": "Azure Pipelines",
  jenkins: "Jenkins",
  "bitbucket-pipelines": "Bitbucket Pipelines",
  drone: "Drone",
  woodpecker: "Woodpecker",
};
const SECURITY_NAMES = {
  sast: "Static analysis (SAST)",
  sca: "Dependency and image scanning (SCA)",
  secrets: "Secret scanning",
  dep_audit: "Dependency audit",
  dast: "Dynamic scanning (DAST)",
};
const TOOL_NAMES = {
  lint: "Linters",
  format: "Formatters",
  typecheck: "Type checkers",
  test: "Test runners",
};
const HOSTS = {
  github: [
    "GitHub",
    "github.com, GitHub Enterprise Cloud (`*.ghe.com`) and GitHub Enterprise Server (any host with `github` in its name)",
  ],
  gitlab: [
    "GitLab",
    "gitlab.com and self-managed GitLab (any host with `gitlab` in its name)",
  ],
  "azure-devops": ["Azure DevOps", "dev.azure.com and `*.visualstudio.com`"],
};
const KINDS = {
  "code-health": "code health",
  "ai-review": "AI review",
  security: "security",
};

function named(map, key, what) {
  if (!(key in map))
    throw new Error(
      `${DOC_PATH}: no description for ${what} "${key}" in .github/scripts/lib/supported-stack.mjs`,
    );
  return map[key];
}

function ecosystemRows() {
  const rows = [
    "| Ecosystem | Detected from | Linters | Formatter | Type check | Dependency audit |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const e of Object.values(ECOSYSTEMS)) {
    const from = [
      ...e.manifests.map(code),
      ...(e.by_extension || !e.manifests.length ? ["source files"] : []),
    ].join(", ");
    const linters = uniq([
      ...(e.lint_tools ?? []),
      ...(e.linter ? [e.linter] : []),
    ]);
    rows.push(
      `| ${e.languages.join(", ")} | ${from} | ${codes(linters)} | ${tool(e.formatter)} | ${tool(e.typechecker)} | ${codes(e.dep_audit_tools ?? [])} |`,
    );
  }
  return rows;
}

function ciLines() {
  const files = new Map([["github-actions", [".github/workflows/*.yml"]]]);
  for (const [path, provider] of CANONICAL_CI_PATHS)
    files.set(provider, [...(files.get(provider) ?? []), path]);
  for (const { re, provider } of CI_FILENAME_PATTERNS)
    files.set(provider, [
      ...(files.get(provider) ?? []),
      `files matching \`${re.source}\``,
    ]);
  return [...files].map(([provider, paths]) => {
    const triggers = PARSED_CI.has(provider)
      ? "triggers parsed"
      : "found, triggers not parsed";
    return `- **${named(CI_NAMES, provider, "CI provider")}:** ${paths.map((p) => (p.startsWith("files ") ? p : code(p))).join(", ")} (${triggers})`;
  });
}

export function render() {
  const lines = [
    "# Supported stack",
    "",
    "What the audit recognises: the languages, tools, CI systems, Git hosts and agent harnesses its checks look for. A repo outside this list still gets audited; a check that finds nothing it knows reports what it saw, and the agent's judgment fills the gaps.",
    "",
    "This page is generated from the detectors' own tables by `node .github/scripts/supported-stack.mjs`, and the tests fail if it falls behind the code. Edit the tables, not this page.",
    "",
    "## Languages and ecosystems",
    "",
    "An ecosystem is detected from its manifest files, or from its source files where the table says so. The tools listed are the ones the lint, format, type-check and dependency-audit checks credit and suggest for it.",
    "",
    ...ecosystemRows(),
    "",
    "## Lint, format, type-check and test commands",
    "",
    "The feedback-loop checks look for these commands in pre-commit hooks, package scripts, task runners and CI.",
    "",
    ...Object.entries(TOOL_PATTERNS).map(
      ([k, v]) =>
        `- **${named(TOOL_NAMES, k, "tool category")}:** ${codes(uniq(v))}`,
    ),
    "",
    "## CI systems",
    "",
    ...ciLines(),
    "",
    `YAML files under ${codes(CI_HINT_DIRS)} are also read, and recognised by their content as GitHub Actions, Azure Pipelines, Tekton or Argo Workflows.`,
    "",
    "## Security scanners",
    "",
    "The security checks look for these names in CI configuration, pre-commit hooks and package scripts.",
    "",
    ...Object.entries(SECURITY_TOOL_PATTERNS).map(
      ([k, v]) =>
        `- **${named(SECURITY_NAMES, k, "security category")}:** ${codes(uniq(v))}`,
    ),
    "",
    "## Git hosts for `--online`",
    "",
    "With `--online`, the audit reads branch protection, CI runs and check results from the host through its CLI, signed in as you. Other hosts, such as Bitbucket, are audited from the local clone only.",
    "",
    ...Object.entries(ONLINE_CLIS).map(([p, cli]) => {
      const [name, hosts] = named(HOSTS, p, "host");
      return `- **${name}:** ${hosts}, read with ${code(cli)}`;
    }),
    "",
    "On GitHub it also recognises these apps' check runs:",
    "",
    ...HOSTED_CHECK_APPS.map(
      (a) => `- ${a.name} (${named(KINDS, a.kind, "app kind")})`,
    ),
    "",
    "## Agent harnesses",
    "",
    "The skills checks know where each harness reads project skills:",
    "",
    ...Object.entries(SKILL_DIRS).map(
      ([h, dirs]) =>
        `- ${h === "other" ? "any other harness" : code(h)}: ${codes(dirs)}`,
    ),
    "",
    "The MCP checks read these project config files:",
    "",
    ...MCP_SETTINGS_PATHS.map((m) => `- ${code(m.path)} (${m.harness})`),
    "",
  ];
  return lines.join("\n");
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { lib, makeRepo, gatherInProcess } from "./helpers.mjs";

const { buildVerdicts } = await lib("verdicts");
const { checkOf } = await lib("checks");

const CLAUDE = { harnesses: ["claude-code"], monorepo: "no" };
const CURSOR = { harnesses: ["cursor"], monorepo: "no" };

function baseFacts() {
  const pkg = (path) => ({
    path,
    has_description: true,
    git_tracked: true,
    last_commit_iso: "2026-10-01T00:00:00Z",
  });
  const none = { exists: false, path: null };
  return {
    generated_at: "2026-10-28T00:00:00.000Z",
    repo_first_commit_iso: "2024-01-01T00:00:00Z",
    agents_md: {
      exists: true,
      actual_name: "AGENTS.md",
      canonical_casing: true,
      line_count: 50,
      imports: [],
      unresolved_imports: [],
      total_lines: 50,
    },
    briefing: {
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
    },
    claude_md: {
      exists: true,
      canonical_casing: true,
      is_symlink: true,
      symlink_target: "AGENTS.md",
      matches_agents_md: true,
      matches_agents_md_case_insensitive: true,
      is_regular_file_copy: false,
      actual_name: "CLAUDE.md",
    },
    skill_packages: {
      detected: true,
      packages: [pkg("skills/a"), pkg("skills/b")],
      all_have_descriptions: true,
      all_git_tracked: true,
    },
    skills_directory: {
      agents_skills_dir: { exists: true, skill_count: 2 },
      shipped: {
        folders: [
          {
            dir: ".agents/skills",
            count: 2,
            packages: [".agents/skills/a", ".agents/skills/b"],
          },
        ],
        plugins: [],
        remote_plugins: [],
        count: 2,
        reach: {
          packages: [".agents/skills/a", ".agents/skills/b"],
          folders: {
            ".agents/skills": [".agents/skills/a", ".agents/skills/b"],
            ".claude/skills": [".agents/skills/a", ".agents/skills/b"],
          },
          plugins: [],
        },
      },
      claude_skills_symlink: {
        exists: true,
        is_symlink: true,
        symlink_target: "../.agents/skills",
        points_to_agents_skills: true,
      },
    },
    documentation_set: {
      files: [
        {
          path: "docs/ARCHITECTURE.md",
          line_count: 80,
          under_500_lines: true,
          placeholder_hits: [],
        },
      ],
    },
    agents_md_references: {
      all_refs: ["docs/ARCHITECTURE.md"],
      same_repo_url_refs: [],
      referenced_paths: ["docs/ARCHITECTURE.md"],
      broken_refs: [],
      broken_same_repo_urls: [],
    },
    agents_md_hygiene: { code_fence_lines: 0, placeholder_hits: [] },
    mcp: {
      settings_files: [{ path: ".mcp.json" }],
      global_server_count: 2,
      global_servers: [{ name: "github" }, { name: "playwright" }],
    },
    guardrails: {
      pre_commit: {
        detected: true,
        frameworks: [
          { name: "pre-commit", config_path: ".pre-commit-config.yaml" },
        ],
      },
      ci_workflows: { detected: true },
    },
    security_gates: {
      ci_lifecycle: {
        providers: ["github-actions"],
        union_events: ["push", "pull_request"],
        has_push: true,
        has_pull_request: true,
        workflows: [
          {
            path: ".github/workflows/ci.yml",
            provider: "github-actions",
            normalized_events: ["push", "pull_request"],
          },
        ],
      },
      sca: { detected: true, tools: ["osv-scanner"], sources: [] },
      secrets_scanning: {
        detected: true,
        tools: ["gitleaks"],
        sources: [{ source: "pre_commit", path: ".pre-commit-config.yaml" }],
      },
      dependency_audit: {
        detected: true,
        tools: ["npm audit"],
        sources: [{ source: "ci", path: ".github/workflows/ci.yml" }],
      },
      required_checks_signals: {
        codeowners: { exists: true, path: ".github/CODEOWNERS" },
        github_settings_yml: none,
        dependabot_config: { exists: true, path: ".github/dependabot.yml" },
        renovate_config: none,
      },
    },
    online: {
      requested: true,
      host: "github.com",
      provider: "github",
      status: "answered",
      complete: true,
      default_branch: "main",
      required_checks: {
        kind: "status-checks",
        contexts: ["test"],
        required_jobs: ["test"],
        not_required_jobs: [],
        unknown_contexts: [],
      },
      reviews: { approving_review_count: 1, code_owner_reviews: true },
    },
    code_review: {
      pr_template: {
        exists: true,
        path: ".github/pull_request_template.md",
        sections: Object.fromEntries(
          ["summary", "testing", "risk"].map((k, i) => [
            k,
            { path: ".github/pull_request_template.md", line: i + 1, text: k },
          ]),
        ),
      },
      ownership: {
        file: ".github/CODEOWNERS",
        rules_count: 1,
        has_catch_all: true,
        coverage_percent: 100,
        tracked_files: 10,
        owned_files: 10,
        unowned_sample: [],
        owners_files: { count: 0, paths: [] },
        alternatives: [],
      },
    },
  };
}

function facts(patch = {}) {
  const f = baseFacts();
  for (const [path, value] of Object.entries(patch)) {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((o, k) => o[k], f)[last] = value;
  }
  return f;
}

const status = (check, patch, answers = CLAUDE) =>
  buildVerdicts(facts(patch), answers)[check]?.status;

test("harness-gated checks are candidates until harnesses are answered", () => {
  const open = buildVerdicts(baseFacts(), { harnesses: null, monorepo: null });
  assert.equal(open["long-form-doc-references"].confidence, "candidate");
  assert.equal(open["skills-in-every-harness"].confidence, "candidate");
  assert.equal(open["agents-md-under-100-lines"].confidence, "final");
  assert.equal(open["pre-commit-framework"].confidence, "final");
  const settled = buildVerdicts(baseFacts(), CLAUDE);
  assert.equal(settled["long-form-doc-references"].confidence, "final");
  assert.equal(settled["skills-in-every-harness"].confidence, "final");
  assert.equal(
    buildVerdicts(baseFacts(), { harnesses: ["Claude Code"], monorepo: "no" })[
      "skills-in-every-harness"
    ].status,
    "Pass",
  );
});

test("check long-form-doc-references: long-form doc references, scored per harness", () => {
  const urls = {
    "agents_md_references.same_repo_url_refs": ["docs/ARCHITECTURE.md"],
  };
  const broken = { "agents_md_references.broken_refs": ["docs/GONE.md"] };
  const empty = {
    "agents_md_references.all_refs": [],
    "agents_md_references.referenced_paths": [],
  };
  const outsideDocSet = {
    "agents_md_references.all_refs": ["README.md"],
    "agents_md_references.referenced_paths": [],
  };
  assert.equal(status("long-form-doc-references", urls), "Partial");
  assert.equal(status("long-form-doc-references", broken), "Partial");
  assert.equal(status("long-form-doc-references", empty), "Fail");
  assert.equal(status("long-form-doc-references", outsideDocSet), "Partial");
  assert.equal(status("long-form-doc-references", urls, CURSOR), "Pass");
  assert.equal(status("long-form-doc-references", broken, CURSOR), "Partial");
  assert.equal(status("long-form-doc-references", empty, CURSOR), "Fail");
  assert.equal(
    status("long-form-doc-references", outsideDocSet, CURSOR),
    "Partial",
  );
});

test("check skill-descriptions: mixed packages are Partial; none is N/A", () => {
  const f = facts({ "skill_packages.all_have_descriptions": false });
  f.skill_packages.packages[0].has_description = false;
  assert.equal(
    buildVerdicts(f, CLAUDE)["skill-descriptions"].status,
    "Partial",
  );
  f.skill_packages.packages[1].has_description = false;
  assert.equal(buildVerdicts(f, CLAUDE)["skill-descriptions"].status, "Fail");
  assert.equal(
    status("skill-descriptions", {
      "skill_packages.detected": false,
      "skill_packages.packages": [],
    }),
    "N/A",
  );
});

test("check sca: SCA scanner and dependency update bot", () => {
  assert.equal(status("sca", {}), "Pass");
  const noBot = { exists: false, path: null };
  const noSca = { detected: false, tools: [], sources: [] };
  assert.equal(
    status("sca", {
      "security_gates.required_checks_signals.dependabot_config": noBot,
    }),
    "Partial",
  );
  assert.equal(status("sca", { "security_gates.sca": noSca }), "Partial");
  assert.equal(
    status("sca", {
      "security_gates.sca": noSca,
      "security_gates.required_checks_signals.dependabot_config": noBot,
    }),
    "Fail",
  );
});

test("null facts produce no verdicts for checks that need them", () => {
  assert.equal(
    buildVerdicts(facts({ code_review: null }), CLAUDE)["code-owners"],
    undefined,
  );
});

test("every verdict keeps evidence within 200 chars and remediation null on Pass/N/A (a recommended check's N/A keeps its tip)", () => {
  const long = "x".repeat(300);
  const many = Array.from({ length: 40 }, (_, i) => ({
    path: `docs/${long}-${i}.md`,
    line_count: 900,
    under_500_lines: false,
    placeholder_hits: [{ line: i, match: "TODO", text: "" }],
  }));
  const variants = [
    baseFacts(),
    facts({
      "documentation_set.files": many,
      "agents_md.exists": false,
      "claude_md.exists": false,
      "claude_md.is_symlink": false,
    }),
    facts({
      "security_gates.sca": { detected: false, tools: [], sources: [] },
      "mcp.global_server_count": 9,
    }),
    facts({
      "mcp.settings_files": [],
      "skill_packages.detected": false,
      "skill_packages.packages": [],
    }),
  ];
  for (const f of variants) {
    for (const answers of [
      CLAUDE,
      CURSOR,
      { harnesses: null, monorepo: null },
    ]) {
      for (const [n, v] of Object.entries(buildVerdicts(f, answers))) {
        assert.ok(
          ["Pass", "Partial", "Fail", "N/A"].includes(v.status),
          `check ${n}`,
        );
        assert.ok(
          v.evidence.length > 0 && v.evidence.length <= 200,
          `check ${n} evidence length ${v.evidence.length}`,
        );
        if (v.status === "Pass" || (v.status === "N/A" && !checkOf(n)?.tip))
          assert.equal(v.remediation, null, `check ${n}`);
        else
          assert.ok(
            v.remediation.length > 0 && v.remediation.length <= 200,
            `check ${n} remediation`,
          );
        assert.ok(
          Array.isArray(v.inputs) && v.inputs.length > 0,
          `check ${n} inputs`,
        );
      }
    }
  }
  const glossary = buildVerdicts(
    facts({ agents_md_signals: { glossary: null } }),
    CLAUDE,
  )["domain-glossary"];
  assert.equal(glossary.status, "N/A");
  assert.equal(glossary.remediation, checkOf("domain-glossary").tip);
});

test("buildVerdicts copies inputs so mutating a verdict cannot change the registry", async () => {
  const { REGISTRY } = await lib("verdicts");
  const scored = buildVerdicts(facts(), CLAUDE);
  const id = Object.keys(scored).find(
    (n) =>
      !checkOf(n)?.briefing &&
      !REGISTRY[n].inputs &&
      REGISTRY[n].needs?.length &&
      scored[n].inputs?.length,
  );
  assert.ok(id, "fixture needs a non-briefing check that aliases needs");
  const needsBefore = [...REGISTRY[id].needs];
  assert.deepEqual(scored[id].inputs, needsBefore);
  scored[id].inputs.push("mutated");
  assert.deepEqual(REGISTRY[id].needs, needsBefore);
  assert.deepEqual(buildVerdicts(facts(), CLAUDE)[id].inputs, needsBefore);
});

test("answers.secret_scanning maps push-protection, scanning and no to Pass, Partial and Fail", () => {
  const none = { detected: false, tools: [], sources: [] };
  const v = (answer) =>
    buildVerdicts(facts({ "security_gates.secrets_scanning": none }), {
      ...CLAUDE,
      secret_scanning: answer,
    })["secrets-scanning"];
  for (const [a, want] of [
    ["push-protection", "Pass"],
    ["scanning", "Partial"],
    ["no", "Fail"],
  ]) {
    const r = v(a);
    assert.deepEqual([r.status, r.confidence], [want, "final"], a);
    assert.match(r.evidence, new RegExp(`answers\\.secret_scanning: "${a}"`));
  }
});

function claudeRepo() {
  return makeRepo({
    files: {
      "AGENTS.md": "# Agents\n",
      ".agents/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo skill.\n---\n",
    },
    symlinks: {
      "CLAUDE.md": "AGENTS.md",
      ".claude/skills": "../.agents/skills",
    },
  });
}

test("--harnesses cursor: check skills-in-every-harness sees .agents/skills; check agents-md-only-instruction-file scores CLAUDE.md for any harness", (t) => {
  const repo = claudeRepo();
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root, ["--harnesses", "cursor"]);
  const hm = ({ harnesses, monorepo }) => ({ harnesses, monorepo });
  assert.deepEqual(hm(out.answers), {
    harnesses: ["cursor"],
    monorepo: null,
  });
  assert.deepEqual(
    [
      out.verdicts["skills-in-every-harness"].status,
      out.verdicts["skills-in-every-harness"].confidence,
    ],
    ["Pass", "final"],
  );
  assert.deepEqual(
    [
      out.verdicts["agents-md-only-instruction-file"].status,
      out.verdicts["agents-md-only-instruction-file"].confidence,
    ],
    ["Partial", "final"],
  );
  const claude = gatherInProcess(repo.root, [
    "--harnesses=claude-code,cursor",
    "--monorepo=no",
  ]);
  assert.deepEqual(hm(claude.answers), {
    harnesses: ["claude-code", "cursor"],
    monorepo: "no",
  });
  assert.equal(
    claude.verdicts["agents-md-only-instruction-file"].status,
    "Partial",
  );
  assert.equal(claude.verdicts["skills-in-every-harness"].status, "Pass");
  const unanswered = gatherInProcess(repo.root);
  assert.deepEqual(hm(unanswered.answers), { harnesses: null, monorepo: null });
  assert.equal(
    unanswered.verdicts["skills-in-every-harness"].confidence,
    "candidate",
  );
});

test("--monorepo accepts globs", (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  assert.deepEqual(
    gatherInProcess(repo.root, ["--monorepo", "packages/*, apps/*"]).answers
      .monorepo,
    ["packages/*", "apps/*"],
  );
});

test("repo_first_commit_iso feeds check skills-versioned", (t) => {
  const repo = makeRepo({
    files: {
      ".agents/skills/demo/SKILL.md":
        "---\nname: demo\ndescription: Demo skill.\n---\n",
    },
  });
  t.after(repo.cleanup);
  const out = gatherInProcess(repo.root);
  assert.match(out.repo_first_commit_iso, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(out.verdicts["skills-versioned"].status, "Pass");
});

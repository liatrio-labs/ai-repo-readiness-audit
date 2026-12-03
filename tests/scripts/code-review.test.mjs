import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lib } from "./helpers.mjs";

const { detectCodeReview, AI_REVIEW_CONTENT_PATTERNS } = await lib(
  "detectors/code-review",
);

const START = process.cwd();

function inDir(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-code-review-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  process.chdir(dir);
  t.after(() => {
    process.chdir(START);
    rmSync(dir, { recursive: true, force: true });
  });
}

function review(t, files, workflows = []) {
  inDir(t, files);
  return detectCodeReview({ workflows: workflows.map((path) => ({ path })) });
}

const SINGLE_TEMPLATES = [
  ".github/pull_request_template.md",
  "docs/pull_request_template.md",
  "pull_request_template.md",
  ".azuredevops/pull_request_template.md",
  ".vsts/pull_request_template.md",
];

test("each single-file PR template location is found on its own", (t) => {
  for (const path of SINGLE_TEMPLATES) {
    const pt = review(t, { [path]: "## Why\n" }).pr_template;
    assert.equal(pt.exists, true, path);
    assert.equal(pt.path, path);
    assert.equal(pt.multiple_templates_dir, false, path);
    assert.deepEqual(pt.template_paths, [path]);
  }
});

test("PR template names match case-insensitively and keep their on-disk casing", (t) => {
  const pt = review(t, {
    ".github/PULL_REQUEST_TEMPLATE.md": "## Why\n",
  }).pr_template;
  assert.equal(pt.path, ".github/PULL_REQUEST_TEMPLATE.md");
});

test("with several single-file templates, the first in priority order is the path", (t) => {
  const files = Object.fromEntries(
    SINGLE_TEMPLATES.map((p) => [p, "## Why\n"]),
  );
  const pt = review(t, files).pr_template;
  assert.equal(pt.path, ".github/pull_request_template.md");
  assert.deepEqual(pt.template_paths, SINGLE_TEMPLATES);

  delete files[".github/pull_request_template.md"];
  assert.equal(
    review(t, files).pr_template.path,
    "docs/pull_request_template.md",
  );
  delete files["docs/pull_request_template.md"];
  assert.equal(review(t, files).pr_template.path, "pull_request_template.md");
});

test("each PR template directory holds .md and .markdown templates, ignoring other files", (t) => {
  for (const dir of [
    ".github/PULL_REQUEST_TEMPLATE",
    "docs/pull_request_template",
    "pull_request_template",
    ".gitlab/merge_request_templates",
  ]) {
    const pt = review(t, {
      [`${dir}/feature.md`]: "## Why\n",
      [`${dir}/bug.markdown`]: "## Problem\n",
      [`${dir}/notes.txt`]: "not a template\n",
      [`${dir}/config.yml`]: "blank_issues_enabled: false\n",
    }).pr_template;
    assert.equal(pt.exists, true, dir);
    assert.equal(pt.path, dir);
    assert.equal(pt.multiple_templates_dir, true, dir);
    assert.deepEqual(
      pt.template_paths,
      [`${dir}/bug.markdown`, `${dir}/feature.md`],
      dir,
    );
  }
});

test("a template directory with no .md or .markdown files is no template", (t) => {
  const pt = review(t, {
    ".github/PULL_REQUEST_TEMPLATE/notes.txt": "x\n",
  }).pr_template;
  assert.deepEqual([pt.exists, pt.path, pt.template_paths], [false, null, []]);
});

test("a single-file template wins the path over a template directory, and both are listed", (t) => {
  const pt = review(t, {
    "docs/pull_request_template.md": "## Why\n",
    ".github/pull_request_template/feature.md": "## Feature\n",
  }).pr_template;
  assert.equal(pt.path, "docs/pull_request_template.md");
  assert.equal(pt.multiple_templates_dir, false);
  assert.deepEqual(pt.template_paths, [
    "docs/pull_request_template.md",
    ".github/pull_request_template/feature.md",
  ]);
});

test("no PR template at all", (t) => {
  const pt = review(t, { "README.md": "# r\n" }).pr_template;
  assert.deepEqual(
    [pt.exists, pt.path, pt.multiple_templates_dir, pt.template_paths],
    [false, null, false, []],
  );
});

test("each AI review config path is detected as its tool, with different-model separation", (t) => {
  const configs = [
    [".coderabbit.yaml", "coderabbit"],
    [".coderabbit.yml", "coderabbit"],
    [".coderabbit.json", "coderabbit"],
    ["reviewpad.yml", "reviewpad"],
    [".reviewpad.yml", "reviewpad"],
    [".ellipsis.yml", "ellipsis"],
    [".ellipsis.yaml", "ellipsis"],
  ];
  for (const [path, tool] of configs) {
    const out = review(t, { [path]: "reviews: {}\n" });
    assert.deepEqual(out.ai_review_tools, [{ tool, path }], path);
    assert.deepEqual(
      out.ai_review_inferred,
      {
        configured: true,
        model_separation: "different",
        model_evidence: `${tool} (${path})`,
        needs_user_confirmation: false,
      },
      path,
    );
  }
});

const WF = ".github/workflows/ai-review.yml";
const workflowReview = (t, content) => review(t, { [WF]: content }, [WF]);

test("workflow content patterns give the tool and model separation", (t) => {
  const cases = [
    ["uses: anthropics/claude-code-action@v1", "claude-code", "same"],
    ["model: claude-sonnet-4", "claude-api", "different"],
    ["ANTHROPIC_API_KEY: ${{ secrets.KEY }}", "anthropic", "different"],
    ["uses: openai/codex-action@v1", "openai", "different"],
    ["model: gemini-2.5-pro", "google-ai", "different"],
    ["run: ollama run llama3", "open-source-llm", "different"],
    ["uses: aws-actions/bedrock-review", "aws-bedrock", "different"],
    ["uses: coderabbitai/ai-pr-reviewer@latest", "coderabbit", "different"],
    ["uses: ellipsis-dev/action", "ellipsis", "different"],
    ["uses: reviewpad/action@v3", "reviewpad", "different"],
    ["uses: github/copilot-review", "github-copilot", "different"],
    ["uses: qodo-ai/pr-agent@main", "qodo", "different"],
    ["uses: SonarSource/sonarcloud-github-action", "sonarcloud", "different"],
    ["uses: deepsourcelabs/action", "deepsource", "different"],
  ];
  for (const [line, tool, separation] of cases) {
    const out = workflowReview(
      t,
      `on: pull_request\njobs:\n  r:\n    steps:\n      - ${line}\n`,
    );
    assert.deepEqual(
      out.ai_review_workflows,
      [
        {
          path: WF,
          tool_hint: tool,
          model_separation: separation,
          model_source: "content-pattern",
          reviewers: [{ line: 5, tool_hint: tool, separation }],
        },
      ],
      line,
    );
    assert.equal(out.ai_review_inferred.model_separation, separation, line);
    assert.equal(out.ai_review_inferred.needs_user_confirmation, false, line);
    assert.deepEqual(out.ai_review_tools, [], line);
  }
  assert.deepEqual(
    [...new Set(cases.map((c) => c[1]))].sort(),
    AI_REVIEW_CONTENT_PATTERNS.map((p) => p.tool_hint).sort(),
  );
});

test("a Claude reviewer that mentions OpenAI still counts as claude-code", (t) => {
  const out = workflowReview(
    t,
    "steps:\n  - uses: anthropics/claude-code-action@v1\n  - run: echo compare with openai\n",
  );
  assert.equal(out.ai_review_workflows[0].tool_hint, "claude-code");
  assert.equal(out.ai_review_inferred.model_separation, "same");
});

test("a review-named workflow with no known tool needs review activity, then asks the user", (t) => {
  assert.deepEqual(
    workflowReview(
      t,
      "on: pull_request\njobs:\n  lint:\n    steps:\n      - run: npm run lint\n",
    ).ai_review_workflows,
    [],
  );

  const out = workflowReview(
    t,
    "steps:\n  - run: ./bot.sh post a comment on the pull request\n",
  );
  assert.deepEqual(out.ai_review_workflows, [
    {
      path: WF,
      tool_hint: "unknown",
      model_separation: "unknown",
      model_source: "filename-only",
      reviewers: [],
    },
  ]);
  assert.equal(out.ai_review_inferred.configured, true);
  assert.equal(out.ai_review_inferred.model_separation, "unknown");
  assert.equal(out.ai_review_inferred.needs_user_confirmation, true);
});

test("only review-named workflows are read", (t) => {
  const ci = ".github/workflows/ci.yml";
  const out = review(
    t,
    { [ci]: "steps:\n  - uses: anthropics/claude-code-action@v1\n" },
    [ci],
  );
  assert.deepEqual(out.ai_review_workflows, []);
});

test("a same-model signal outweighs a different-model one", (t) => {
  const out = review(
    t,
    {
      ".coderabbit.yaml": "reviews: {}\n",
      [WF]: "uses: anthropics/claude-code-action@v1\n",
    },
    [WF],
  );
  assert.equal(out.ai_review_inferred.model_separation, "same");
  assert.equal(
    out.ai_review_inferred.model_evidence,
    `coderabbit (.coderabbit.yaml), claude-code (${WF})`,
  );
  assert.equal(out.ai_review_inferred.needs_user_confirmation, false);
});

test("a known reviewer plus an unknown review workflow doesn't ask the user", (t) => {
  const bot = ".github/workflows/pr-review.yml";
  const unknown =
    "steps:\n  - run: ./bot.sh post a comment on the pull request\n";
  const different = review(
    t,
    { ".coderabbit.yaml": "reviews: {}\n", [bot]: unknown },
    [bot],
  );
  assert.equal(different.ai_review_inferred.model_separation, "different");
  assert.equal(different.ai_review_inferred.needs_user_confirmation, false);
  const same = review(
    t,
    { [WF]: "uses: anthropics/claude-code-action@v1\n", [bot]: unknown },
    [WF, bot],
  );
  assert.equal(same.ai_review_inferred.model_separation, "same");
  assert.equal(same.ai_review_inferred.needs_user_confirmation, false);
});

test("with no file evidence the user is asked (Copilot and org-level CodeRabbit leave no file)", (t) => {
  const out = review(t, { "README.md": "# r\n" });
  assert.deepEqual(out.ai_review_tools, []);
  assert.deepEqual(out.ai_review_workflows, []);
  assert.deepEqual(out.ai_review_inferred, {
    configured: false,
    model_separation: null,
    model_evidence: null,
    needs_user_confirmation: true,
  });
});

test("missing or empty ciWorkflows is no workflows", (t) => {
  inDir(t, {});
  for (const ci of [null, undefined, {}]) {
    assert.deepEqual(detectCodeReview(ci).ai_review_workflows, [], String(ci));
  }
});

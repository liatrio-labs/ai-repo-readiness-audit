import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lib } from "./helpers.mjs";

const { detectCodeReview } = await lib("detectors/code-review");

const START = process.cwd();
const WF = ".github/workflows/ai-review.yml";

function reviewWorkflow(t, content, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ai-readiness-review-sep-"));
  for (const [path, body] of Object.entries({ [WF]: content, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  process.chdir(dir);
  t.after(() => {
    process.chdir(START);
    rmSync(dir, { recursive: true, force: true });
  });
  return detectCodeReview({ workflows: [{ path: WF }] });
}

const workflow = (...steps) =>
  [
    "name: AI review",
    "on: pull_request",
    "jobs:",
    "  review:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...steps,
    "",
  ].join("\n");
const tools = (w) => w.reviewers.map((r) => r.tool_hint);

test("a claude-code-action reviewer with openai in a comment is same-model", (t) => {
  const out = reviewWorkflow(
    t,
    workflow(
      "      - uses: anthropics/claude-code-action@v1  # also see openai docs",
    ),
  );
  const [w] = out.ai_review_workflows;
  assert.equal(w.tool_hint, "claude-code");
  assert.equal(w.model_separation, "same");
  assert.deepEqual(w.reviewers, [
    { tool_hint: "claude-code", separation: "same", line: 7 },
  ]);
  assert.equal(out.ai_review_inferred.model_separation, "same");
  assert.equal(out.ai_review_inferred.needs_user_confirmation, false);
});

test("a workflow running a different model is different", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - uses: actions/checkout@v4",
      "      - uses: openai/codex-action@v1",
      "        with:",
      "          model: gpt-4o",
    ),
  ).ai_review_workflows;
  assert.deepEqual(
    [w.tool_hint, w.model_separation, tools(w)],
    ["openai", "different", ["openai"]],
  );
});

test("a model id or provider key in a step's with or env names the reviewer", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - uses: some-org/pr-review-bot@v2",
      "        env:",
      "          GEMINI_API_KEY: ${{ secrets.GEMINI }}",
    ),
  ).ai_review_workflows;
  assert.deepEqual(
    [w.tool_hint, w.model_separation],
    ["google-ai", "different"],
  );
});

test("a workflow running both reports both, and the same-model one decides", (t) => {
  const claude = "      - uses: anthropics/claude-code-action@v1";
  const codex = [
    "      - run: npx @openai/codex exec review",
    "        env:",
    "          OPENAI_API_KEY: ${{ secrets.OPENAI }}",
  ];
  for (const steps of [
    [claude, ...codex],
    [...codex, claude],
  ]) {
    const [w] = reviewWorkflow(t, workflow(...steps)).ai_review_workflows;
    assert.deepEqual(tools(w).sort(), ["claude-code", "openai"]);
    assert.equal(w.model_separation, "same");
    assert.equal(w.tool_hint, "claude-code");
  }
});

test("mentions in comments or outside the steps don't count", (t) => {
  const out = reviewWorkflow(
    t,
    [
      "# Compare with openai and gemini reviewers some day.",
      "name: AI review",
      "on: pull_request",
      "env:",
      "  OPENAI_API_KEY: ${{ secrets.OPENAI }}",
      "jobs:",
      "  review:",
      "    steps:",
      "      # - uses: openai/codex-action@v1",
      "      - uses: anthropics/claude-code-action@v1 # not gpt-4",
      "",
    ].join("\n"),
  );
  assert.deepEqual(tools(out.ai_review_workflows[0]), ["claude-code"]);
});

test("a # inside quotes is not a comment", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - uses: some-org/pr-review-bot@v2",
      "        with:",
      '          prompt: "Review PR #1 with gpt-4o"',
    ),
  ).ai_review_workflows;
  assert.deepEqual(tools(w), ["openai"]);
});

test("steps listed at the same indent as `steps:` are read", (t) => {
  const [w] = reviewWorkflow(
    t,
    "jobs:\n  review:\n    steps:\n    - uses: actions/checkout@v4\n    - uses: anthropics/claude-code-action@v1\n",
  ).ai_review_workflows;
  assert.deepEqual([tools(w), w.reviewers[0].line], [["claude-code"], 5]);
});

test("a file with no steps (another CI format) is read as one block", (t) => {
  const [w] = reviewWorkflow(
    t,
    "review:\n  script:\n    - npx @openai/codex exec review\n",
  ).ai_review_workflows;
  assert.deepEqual([w.tool_hint, w.model_separation], ["openai", "different"]);
});

test("a review workflow with activity but no known reviewer stays unknown and asks", (t) => {
  const out = reviewWorkflow(
    t,
    workflow(
      "      - run: ./bot.sh post a comment on the pull request # uses openai",
    ),
  );
  const [w] = out.ai_review_workflows;
  assert.deepEqual(
    [w.tool_hint, w.model_separation, w.model_source, w.reviewers],
    ["unknown", "unknown", "filename-only", []],
  );
  assert.equal(out.ai_review_inferred.needs_user_confirmation, true);
});

test("a job-level reusable-workflow uses: names its reviewer beside jobs with steps", (t) => {
  const [w] = reviewWorkflow(
    t,
    [
      "on: pull_request",
      "jobs:",
      "  lint:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: npm run lint",
      "  review:",
      "    uses: acme/shared/.github/workflows/claude-code-review.yml@main",
      "    secrets: inherit",
      "",
    ].join("\n"),
  ).ai_review_workflows;
  assert.deepEqual(
    [w.tool_hint, w.model_separation, w.reviewers[0].line],
    ["claude-code", "same", 8],
  );
});

test("with no reviewer in any step, a job-level env key names it", (t) => {
  const [w] = reviewWorkflow(
    t,
    [
      "on: pull_request",
      "jobs:",
      "  review:",
      "    env:",
      "      OPENAI_API_KEY: ${{ secrets.OPENAI }}",
      "    steps:",
      "      - run: node scripts/review-pr.mjs --post-comment",
      "",
    ].join("\n"),
  ).ai_review_workflows;
  assert.deepEqual([w.tool_hint, w.model_separation], ["openai", "different"]);
});

test("an apostrophe in a plain value doesn't hide a comment", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - uses: anthropics/claude-code-action@v1",
      "      - run: echo don't  # TODO switch to openai later",
    ),
  ).ai_review_workflows;
  assert.deepEqual(tools(w), ["claude-code"]);
});

test("a reusable job's with/env/secrets name its reviewer, whatever their order", (t) => {
  const job = (...keys) =>
    [
      "on: pull_request",
      "jobs:",
      "  second-opinion:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: openai/codex-action@v1",
      "  review:",
      ...keys,
      "",
    ].join("\n");
  const uses = "    uses: acme/shared/.github/workflows/review.yml@main";
  const withKeys = ["    with:", "      tool: claude-code"];
  for (const content of [
    job(uses, ...withKeys, "    secrets: inherit"),
    job(...withKeys, uses),
  ]) {
    const [w] = reviewWorkflow(t, content).ai_review_workflows;
    assert.deepEqual(
      [w.tool_hint, w.model_separation, tools(w).sort()],
      ["claude-code", "same", ["claude-code", "openai"]],
    );
  }
});

test("a # in a block scalar is text, not a comment", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - uses: some-org/pr-review-bot@v2",
      "        with:",
      "          prompt: |",
      "            ## Review with gpt-4o # strict",
      "            Flag risky changes.",
    ),
  ).ai_review_workflows;
  assert.deepEqual(tools(w), ["openai"]);
});

test("a steps: line inside a run block doesn't start a new list", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - run: |",
      "          cat <<'YAML' > ci.yml",
      "          steps:",
      "          YAML",
      "      - uses: anthropics/claude-code-action@v1",
    ),
  ).ai_review_workflows;
  assert.deepEqual([tools(w), w.reviewers[0].line], [["claude-code"], 11]);
});

test("a step's keys after its run block are YAML again, so their comments are dropped", (t) => {
  const [w] = reviewWorkflow(
    t,
    workflow(
      "      - run: |",
      "          ./bot.sh post a comment on the pull request",
      "        env:",
      "          MODEL: house-model # was gpt-4o",
    ),
  ).ai_review_workflows;
  assert.deepEqual([w.tool_hint, w.reviewers], ["unknown", []]);
});

test("shell comments in a run block don't count", (t) => {
  const out = reviewWorkflow(
    t,
    workflow(
      "      - uses: some-org/pr-review-bot@v2",
      "      - run: |",
      "          # we used openai before",
      "          ./bot.sh post a comment on the pull request  # not gemini either",
      '          echo "args: $#"',
    ),
  );
  const [w] = out.ai_review_workflows;
  assert.deepEqual([w.tool_hint, w.reviewers], ["unknown", []]);
  assert.equal(out.ai_review_inferred.needs_user_confirmation, true);
});

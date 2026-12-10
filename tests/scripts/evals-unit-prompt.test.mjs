import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const { unitPrompt } = await import(join(REPO_ROOT, "evals/prompts/unit.mjs"));
const { format, judgment } = await import(
  join(REPO_ROOT, "evals/lib/assert-changes.mjs")
);

const { rubricFactPaths, sliceFacts } = await import(
  join(REPO_ROOT, "evals/lib/facts-slice.mjs")
);

const SKILL = (name, body) =>
  `---\nname: ${name}\ndescription: Use when working on ${name}.\n---\n\n${body}\n`;

test("a case's prompt holds Step 3, the shipped rubric and the facts the real scanner wrote", () => {
  const [system, user] = unitPrompt({
    vars: {
      check: "skills-cover-org-knowledge",
      files: {
        ".agents/skills/stubby/SKILL.md": SKILL(
          "stubby",
          "Follow best practices.",
        ),
      },
      untracked: { ".claude/skills/local/SKILL.md": SKILL("local", "Local.") },
    },
  });
  assert.equal(system.role, "system");
  assert.match(system.content, /### Step 3 — Score the checks/);
  assert.match(system.content, /### Step 4 — Write the audit JSON/);
  assert.match(user.content, /`skills-cover-org-knowledge` \(`judgment`\)/);
  assert.match(user.content, /No script verdict: judge it\./);
  assert.match(
    user.content,
    /^ships-agent-skills Pass — The repo ships agent skills/m,
  );
  const facts = JSON.parse(user.content.match(/```json\n([\s\S]*?)\n```/)[1]);
  assert.deepEqual(Object.keys(facts), ["skill_packages"]);
  assert.equal(facts.skill_packages.packages[0].stub, true);
  assert.deepEqual(facts.skill_packages.untracked, [
    { path: ".claude/skills/local", name: "local" },
  ]);
  assert.match(user.content, /=== \.agents\/skills\/stubby\/SKILL\.md ===/);
});

test("the facts slice keeps only the keys a rubric names, without repeating a parent's children", () => {
  const facts = {
    skill_packages: { detected: true, packages: [{ name: "a" }], extra: 1 },
    inventory: { projects: [] },
    verdicts: { x: {} },
  };
  const paths = rubricFactPaths(
    "Read `skill_packages.packages[]` and `skill_packages`, not `stub`, `verdicts` or `missing.key`.",
    facts,
  );
  assert.deepEqual(paths, [["skill_packages"]]);
  assert.deepEqual(
    sliceFacts(facts, [["skill_packages", "detected"], ["inventory"]]),
    { skill_packages: { detected: true }, inventory: { projects: [] } },
  );
});

const factsOf = (message) =>
  JSON.parse(message.content.match(/```json\n([\s\S]*?)\n```/)[1]);

test("the facts slice adds the facts a check's scorer reads and the answers that gate it", () => {
  const [, review] = unitPrompt({
    vars: {
      check: "independent-ai-review",
      files: { ".coderabbit.yaml": "reviews:\n  profile: chill\n" },
    },
  });
  assert.deepEqual(factsOf(review), {
    answers: { ai_review_model: null, ai_review: null },
    code_review: {
      ai_review_inferred: {
        configured: true,
        model_separation: "different",
        model_evidence: "coderabbit (.coderabbit.yaml)",
        needs_user_confirmation: false,
      },
    },
  });

  const [, scoping] = unitPrompt({
    vars: { check: "monorepo-skill-scoping", flags: { monorepo: "no" } },
  });
  assert.equal(factsOf(scoping).answers.monorepo, "no");
});

const vars = {
  check: "skills-cover-org-knowledge",
  expect_status: "Partial",
  expect_cite: "api-conventions",
};
const reply = (entry) =>
  "```json\n" + JSON.stringify({ [vars.check]: entry }) + "\n```";

const goodEntry = [
  "Partial",
  "deploy-billing-api is tied to the repo; api-conventions is a stub",
  "Fill in api-conventions with the API's own rules.",
];

test("a correct, short entry passes both judgment and format", () => {
  for (const assertion of [judgment, format]) {
    const result = assertion(reply(goodEntry), { vars });
    assert.equal(result.pass, true, result.reason);
  }
});

test("judgment fails a wrong status or a missing citation, whatever the format", () => {
  const result = judgment(reply(["Pass", "skills look fine", null]), { vars });
  assert.equal(result.pass, false);
  assert.match(result.reason, /status Pass, expected Partial/);
  assert.match(result.reason, /doesn't cite/);
});

test("format allows 50 characters over Step 4's 200 and fails beyond that", () => {
  const evidenceOf = (length) =>
    `api-conventions is a stub ${"x".repeat(length - 26)}`;
  const at = (length) =>
    format(reply(["Partial", evidenceOf(length), "Fill it in."]), { vars });
  assert.equal(at(250).pass, true, at(250).reason);
  assert.match(at(251).reason, /evidence is 251 chars/);
});

test("format fails a check named by ID and a remediation on Pass", () => {
  const result = format(
    reply(["Pass", "ships-agent-skills covers it", "Add more skills."]),
    { vars },
  );
  assert.equal(result.pass, false);
  assert.match(result.reason, /Pass with a remediation/);
  assert.match(result.reason, /names checks by ID: ships-agent-skills/);
});

test("a keep case passes only when the model leaves the script's verdict alone", () => {
  const keep = { ...vars, expect_status: "keep" };
  assert.equal(judgment("{}", { vars: keep }).pass, true);
  assert.equal(judgment(reply(["Fail", "x", "y"]), { vars: keep }).pass, false);
});

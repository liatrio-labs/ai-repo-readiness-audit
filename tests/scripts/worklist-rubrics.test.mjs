import { test } from "node:test";
import assert from "node:assert/strict";
import { lib } from "./helpers.mjs";

const { CHECK_IDS } = await lib("checks");
const { openCheckBlock, parseRubrics, readRubrics } = await lib("worklist");

test("checks.md has exactly one rubric for every check ID", () => {
  const ids = readRubrics().flatMap((s) => Object.keys(s.checks));
  assert.deepEqual([...ids].sort(), [...CHECK_IDS].sort());
});

test("a rubric keeps its indented Confirm lines and stops at the next bullet", () => {
  const [section] = parseRubrics(
    [
      "## Section 1 — Foundations",
      "",
      "Notes for the section.",
      "",
      "- **First check** `first-check` (`candidate`). Rule.",
      "  Confirm: read it.",
      "- **Second check** `second-check` (`judgment`). Other rule.",
    ].join("\n"),
  );
  assert.deepEqual(Object.keys(section.checks), [
    "first-check",
    "second-check",
  ]);
  assert.equal(
    openCheckBlock(section.checks["first-check"], {
      status: "Pass",
      evidence: "README.md:1",
      remediation: null,
    }),
    "- **First check** `first-check` (`candidate`). Rule.\n  Confirm: read it.\n  Script candidate: Pass. Evidence: README.md:1",
  );
  assert.match(
    openCheckBlock(section.checks["second-check"], undefined),
    /No script verdict: judge it\.$/,
  );
});

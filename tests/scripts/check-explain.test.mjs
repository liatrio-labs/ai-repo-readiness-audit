import { test } from "node:test";
import assert from "node:assert/strict";
import {
  enrichCheck,
  methodLabel,
  normalizeMethod,
} from "../../ai-repo-readiness-audit/scripts/lib/check-explain.mjs";

test("explicit method wins over checks.json", () => {
  assert.equal(
    enrichCheck({ id: "front-door-readme", method: "ai", evidence: "x" })
      .method,
    "ai",
  );
  assert.equal(normalizeMethod("Script + AI", "front-door-readme"), "hybrid");
});

test("runtime candidate confidence/reason maps to hybrid before registry", () => {
  assert.equal(
    enrichCheck({
      id: "long-form-doc-references",
      confidence: "candidate",
      evidence: "x",
    }).method,
    "hybrid",
  );
  assert.equal(
    enrichCheck({
      id: "reproducible-workspace",
      reason: "candidate",
      evidence: "x",
    }).method,
    "hybrid",
  );
});

test("enrichCheck does not publish inputs on the check row", () => {
  const c = enrichCheck({
    id: "front-door-readme",
    evidence: "x",
    inputs: ["foundations.readme"],
  });
  assert.equal(c.inputs, undefined);
  assert.match(c.checked, /README/i);
});

test("deterministic-style explicit script wins over AI catalog default", () => {
  assert.equal(
    enrichCheck({ id: "docs-match-code", method: "script", evidence: "x" })
      .method,
    "script",
  );
});

test("fills why from checks.json, and checked, found, verdict_why from the row", () => {
  const c = enrichCheck({
    id: "front-door-readme",
    title: "Front-door README",
    status: "Pass",
    evidence: "README.md: 18 non-blank lines.",
  });
  assert.match(c.why, /front door/i);
  assert.match(c.checked, /^Facts: foundations\.readme\./);
  assert.equal(c.found, "README.md: 18 non-blank lines.");
  assert.equal(c.verdict_why, "Pass based on: README.md: 18 non-blank lines.");
  assert.equal(
    enrichCheck({ id: "sast", why: "Own reason.", evidence: "x" }).why,
    "Own reason.",
  );
  assert.equal(
    enrichCheck({ id: "no-such-check", evidence: "x" }).why,
    "",
    "an unknown ID has no why",
  );
});

test("methodLabel marks AI and hybrid with sparkle", () => {
  assert.equal(methodLabel("script").sparkle, false);
  assert.equal(methodLabel("ai").sparkle, true);
  assert.equal(methodLabel("hybrid").text, "Script + AI");
});

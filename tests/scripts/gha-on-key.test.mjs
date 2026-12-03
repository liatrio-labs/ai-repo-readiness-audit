import { test } from "node:test";
import assert from "node:assert/strict";
import { lib } from "./helpers.mjs";

const { extractTriggers } = await lib("detectors/security");
const { sniffCiYaml } = await lib("detectors/guardrails");
const { ghReleaseTriggers } = await lib("handoff");

// The trigger key may be quoted (yamllint's truthy rule asks for it) or
// written as `true`, which YAML 1.1 parsers turn a bare `on` into.
const KEYS = ["on", '"on"', "'on'", "true"];

test("GitHub Actions trigger key: bare, quoted or true", () => {
  for (const key of KEYS) {
    const want = {
      raw_events: ["push", "pull_request"],
      normalized_events: ["push", "pull_request"],
    };
    assert.deepEqual(
      extractTriggers(`${key}: [push, pull_request]\n`, "github-actions"),
      want,
      key,
    );
    assert.deepEqual(
      extractTriggers(`${key}:\n  push:\n  pull_request:\n`, "github-actions"),
      want,
      key,
    );
    assert.equal(
      sniffCiYaml(`${key}: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n`),
      "github-actions",
      key,
    );
    assert.deepEqual(
      ghReleaseTriggers(`${key}:\n  release:\n`, ["main"]),
      ["release"],
      key,
    );
  }
});

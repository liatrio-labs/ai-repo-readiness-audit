import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bandFrom,
  sizeFromBand,
  deriveEffort,
  isEffortGated,
  applyEffortToChecks,
} from "../../ai-repo-readiness-audit/scripts/lib/effort.mjs";
import {
  pickEasyWins,
  compareEasyWins,
} from "../../ai-repo-readiness-audit/scripts/lib/report-data.mjs";

test("matrix: low×low → <1h → S; high×high → multi-day → XL", () => {
  assert.equal(bandFrom("low", "low"), "<1h");
  assert.equal(sizeFromBand("<1h"), "S");
  assert.equal(bandFrom("high", "high"), "multi-day");
  assert.equal(sizeFromBand("multi-day"), "XL");
});

test("deriveEffort fills band/size from matrix", () => {
  const e = deriveEffort({
    scope: "medium",
    friction: "low",
    why: "One package, husky already present.",
  });
  assert.deepEqual(e, {
    scope: "medium",
    friction: "low",
    band: "half-day",
    size: "M",
    why: "One package, husky already present.",
  });
});

test("deriveEffort rejects band mismatch without Override:", () => {
  assert.throws(
    () =>
      deriveEffort({
        scope: "low",
        friction: "low",
        why: "tiny",
        band: "multi-day",
        size: "XL",
      }),
    /matrix|Override/,
  );
});

test("deriveEffort allows Override: band mismatch", () => {
  const e = deriveEffort({
    scope: "low",
    friction: "low",
    why: "Override: org blocks new hooks; needs security review (multi-day).",
    band: "multi-day",
    size: "XL",
  });
  assert.equal(e.band, "multi-day");
  assert.equal(e.size, "XL");
});

test("deriveEffort treats Override: after leading whitespace as an override and trims why", () => {
  const e = deriveEffort({
    scope: "low",
    friction: "low",
    why: "  Override: needs review.  ",
    band: "multi-day",
    size: "XL",
  });
  assert.equal(e.size, "XL");
  assert.equal(e.why, "Override: needs review.");
});

test("isEffortGated: Fail/Partial + remediation, not skipped", () => {
  assert.equal(
    isEffortGated({ status: "Fail", remediation: "Do X", skip: null }),
    true,
  );
  assert.equal(isEffortGated({ status: "Pass", remediation: null }), false);
  assert.equal(
    isEffortGated({
      status: "Fail",
      remediation: "Do X",
      skip: { reason: "later" },
    }),
    false,
  );
  assert.equal(isEffortGated({ status: "Fail", remediation: null }), false);
});

test("applyEffortToChecks merges and warns on missing gated checks", () => {
  const checks = [
    {
      id: "agents-md-only-instruction-file",
      number: 10,
      status: "Fail",
      remediation: "Add AGENTS.md",
    },
    { id: "front-door-readme", number: 1, status: "Pass", remediation: null },
  ];
  const { checks: out, warnings } = applyEffortToChecks(checks, {
    "agents-md-only-instruction-file": {
      scope: "low",
      friction: "low",
      why: "Empty root; one new file.",
    },
  });
  assert.equal(out[0].effort.size, "S");
  assert.equal(out[1].effort, undefined);
  assert.deepEqual(warnings, []);
  const miss = applyEffortToChecks(checks, {});
  assert.ok(
    miss.warnings.some((w) =>
      /check agents-md-only-instruction-file: gated but missing/.test(w),
    ),
  );
});

test("compareEasyWins: S before XL; unsized before sized when anySized", () => {
  const s = {
    number: 80,
    status: "Fail",
    remediation: "x",
    effort: { size: "S", band: "<1h" },
  };
  const xl = {
    number: 90,
    status: "Fail",
    remediation: "long........",
    effort: { size: "XL", band: "multi-day" },
  };
  const bare = { number: 47, status: "Fail", remediation: "yy" };
  const opts = { anySized: true };
  assert.ok(compareEasyWins(s, xl, opts) < 0);
  assert.ok(
    compareEasyWins(bare, s, opts) < 0,
    "unsized (e.g. section re-audit) surfaces before sized",
  );
});

test("pickEasyWins: no effort anywhere → length heuristic (existing behavior)", () => {
  const list = [
    { number: 2, status: "Fail", remediation: "aaaaaaaaaa" },
    { number: 1, status: "Fail", remediation: "bb" },
  ];
  const wins = pickEasyWins(list, 2);
  assert.equal(wins[0].number, 1);
  assert.equal(wins[1].number, 2);
});

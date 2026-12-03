import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";

const BIN = join(REPO_ROOT, "ai-repo-readiness-audit/scripts/apply-effort.mjs");
const run = (args, cwd) =>
  spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", cwd });

function setup(t, audit, changes) {
  const dir = mkdtempSync(join(tmpdir(), "apply-effort-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const auditPath = join(dir, "audit.json");
  const changesPath = join(dir, "effort.json");
  if (audit !== undefined)
    writeFileSync(
      auditPath,
      typeof audit === "string" ? audit : JSON.stringify(audit),
    );
  if (changes !== undefined)
    writeFileSync(
      changesPath,
      typeof changes === "string" ? changes : JSON.stringify(changes),
    );
  return { dir, auditPath, changesPath };
}

const sampleAudit = (version = 1) => ({
  schema_version: version,
  checks: [
    {
      id: "agents-md-only-instruction-file",
      number: 10,
      status: "Fail",
      remediation: "Add AGENTS.md",
      title: "AGENTS.md",
    },
    {
      id: "front-door-readme",
      number: 1,
      status: "Pass",
      remediation: null,
      title: "README",
    },
  ],
});
const goodChanges = {
  effort: {
    "agents-md-only-instruction-file": {
      scope: "low",
      friction: "low",
      why: "Root has no AGENTS.md.",
    },
  },
};

test("apply-effort merges effort without changing schema_version", (t) => {
  const { auditPath, changesPath } = setup(t, sampleAudit(), goodChanges);
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(readFileSync(auditPath, "utf8"));
  assert.equal(out.checks[0].effort.size, "S");
  assert.equal(out.schema_version, 1);
});

test("apply-effort exit 2 on invalid enums", (t) => {
  const { auditPath, changesPath } = setup(
    t,
    {
      schema_version: 1,
      checks: [
        {
          id: "agents-md-only-instruction-file",
          number: 10,
          status: "Fail",
          remediation: "x",
        },
      ],
    },
    {
      effort: {
        "agents-md-only-instruction-file": {
          scope: "tiny",
          friction: "low",
          why: "nope",
        },
      },
    },
  );
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /agents-md-only-instruction-file|scope/i);
});

test("apply-effort lists every invalid check and leaves the audit untouched", (t) => {
  const audit = {
    schema_version: 1,
    checks: [
      {
        id: "agents-md-only-instruction-file",
        number: 10,
        status: "Fail",
        remediation: "x",
      },
      {
        id: "agents-md-under-100-lines",
        number: 11,
        status: "Partial",
        remediation: "y",
      },
    ],
  };
  const { auditPath, changesPath } = setup(t, audit, {
    effort: {
      "agents-md-only-instruction-file": {
        scope: "tiny",
        friction: "low",
        why: "nope",
      },
      "agents-md-under-100-lines": {
        scope: "low",
        friction: "huge",
        why: "nope",
      },
    },
  });
  const before = readFileSync(auditPath, "utf8");
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /check agents-md-only-instruction-file: .*scope/);
  assert.match(r.stderr, /check agents-md-under-100-lines: .*friction/);
  assert.equal(readFileSync(auditPath, "utf8"), before);
});

test("apply-effort --out writes elsewhere and leaves the input alone", (t) => {
  const { dir, auditPath, changesPath } = setup(t, sampleAudit(), goodChanges);
  const outPath = join(dir, "out.json");
  const before = readFileSync(auditPath, "utf8");
  const r = run([auditPath, changesPath, "--out", outPath]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(auditPath, "utf8"), before);
  assert.equal(
    JSON.parse(readFileSync(outPath, "utf8")).checks[0].effort.size,
    "S",
  );
});

test("apply-effort preserves an existing schema_version", (t) => {
  for (const version of [1, 2, 3]) {
    const { auditPath, changesPath } = setup(
      t,
      sampleAudit(version),
      goodChanges,
    );
    assert.equal(run([auditPath, changesPath]).status, 0);
    assert.equal(
      JSON.parse(readFileSync(auditPath, "utf8")).schema_version,
      version,
    );
  }
});

test("apply-effort leaves schema_version absent when the audit has none", (t) => {
  const { schema_version: _v, ...audit } = sampleAudit();
  const { auditPath, changesPath } = setup(t, audit, goodChanges);
  assert.equal(run([auditPath, changesPath]).status, 0);
  assert.equal(
    "schema_version" in JSON.parse(readFileSync(auditPath, "utf8")),
    false,
  );
});

test("apply-effort prints warnings to stderr and still exits 0", (t) => {
  const { auditPath, changesPath } = setup(t, sampleAudit(), {
    effort: {
      ...goodChanges.effort,
      "front-door-readme": { scope: "low", friction: "low", why: "not gated" },
    },
  });
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /check front-door-readme: not gated/);
});

test("apply-effort exit 2 when an effort key is not an audit check", (t) => {
  const { auditPath, changesPath } = setup(t, sampleAudit(), {
    effort: {
      ...goodChanges.effort,
      "no-such-check": { scope: "low", friction: "low", why: "typo" },
    },
  });
  const before = readFileSync(auditPath, "utf8");
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /check no-such-check: not in audit/);
  assert.equal(readFileSync(auditPath, "utf8"), before);
});

test("apply-effort exit 2 when the effort file keys a check by number", (t) => {
  const { auditPath, changesPath } = setup(t, sampleAudit(), {
    effort: {
      10: { scope: "low", friction: "low", why: "Root has no AGENTS.md." },
    },
  });
  const before = readFileSync(auditPath, "utf8");
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /check 10: key checks by ID .*not number/);
  assert.equal(readFileSync(auditPath, "utf8"), before);
});

test("apply-effort keeps prior effort and skips missing-effort warnings for other gated checks", (t) => {
  const audit = {
    schema_version: 1,
    checks: [
      {
        id: "agents-md-only-instruction-file",
        number: 10,
        status: "Fail",
        remediation: "Add AGENTS.md",
        effort: {
          scope: "low",
          friction: "low",
          band: "<1h",
          size: "S",
          why: "prior",
        },
      },
      {
        id: "agents-md-under-100-lines",
        number: 11,
        status: "Fail",
        remediation: "Wire CLAUDE.md",
      },
    ],
  };
  const { auditPath, changesPath } = setup(t, audit, {
    effort: {
      "agents-md-under-100-lines": {
        scope: "low",
        friction: "low",
        why: "Symlink only.",
      },
    },
  });
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(
    r.stderr,
    /check agents-md-only-instruction-file: gated but missing/,
  );
  const out = JSON.parse(readFileSync(auditPath, "utf8"));
  assert.equal(out.checks[0].effort.size, "S");
  assert.equal(out.checks[1].effort.size, "S");
});

test("apply-effort warns about a gated check with no effort", (t) => {
  const { auditPath, changesPath } = setup(t, sampleAudit(), { effort: {} });
  const r = run([auditPath, changesPath]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stderr,
    /check agents-md-only-instruction-file: gated but missing effort/,
  );
});

test("apply-effort exit 1 on bad arguments or missing files", (t) => {
  const { dir, auditPath, changesPath } = setup(t, sampleAudit(), goodChanges);
  assert.equal(run([]).status, 1);
  assert.equal(run([auditPath]).status, 1);
  assert.equal(run([auditPath, changesPath, "--bogus"]).status, 1);
  assert.equal(run([auditPath, changesPath, "--out"]).status, 1);
  assert.equal(run([join(dir, "nope.json"), changesPath]).status, 1);
  assert.equal(run([auditPath, join(dir, "nope.json")]).status, 1);
});

test("apply-effort exit 2 on JSON parse errors and bad shapes", (t) => {
  const bad = setup(t, "{not json", goodChanges);
  assert.equal(run([bad.auditPath, bad.changesPath]).status, 2);
  const badChanges = setup(t, sampleAudit(), "{not json");
  assert.equal(run([badChanges.auditPath, badChanges.changesPath]).status, 2);
  const noEffort = setup(t, sampleAudit(), { nope: {} });
  assert.equal(run([noEffort.auditPath, noEffort.changesPath]).status, 2);
  const noChecks = setup(t, { schema_version: 1 }, goodChanges);
  assert.equal(run([noChecks.auditPath, noChecks.changesPath]).status, 2);
});

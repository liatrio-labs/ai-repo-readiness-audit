import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, lib } from "./helpers.mjs";

const {
  CHECKS,
  CHECK_IDS,
  PHASES,
  SECTIONS,
  byOrder,
  checkOf,
  isCheck,
  numberOf,
  sectionOf,
} = await lib("checks");
const { armOf, phaseIndexOf } = await lib("arm-phases");
const { GATES, REGISTRY } = await lib("verdicts");
const manifest = JSON.parse(
  readFileSync(
    join(REPO_ROOT, "ai-repo-readiness-audit/scripts/lib/checks.json"),
    "utf8",
  ),
);
const rubric = () =>
  readFileSync(
    join(REPO_ROOT, "ai-repo-readiness-audit/references/checks.md"),
    "utf8",
  );
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

test("checks.json: every listed ID has an entry, and every entry is listed exactly once", () => {
  const listed = manifest.phases.flatMap((p) =>
    p.criteria.flatMap((cr) => cr.checks),
  );
  assert.equal(new Set(listed).size, listed.length, "an ID is listed twice");
  assert.deepEqual([...listed].sort(), Object.keys(manifest.checks).sort());
  assert.deepEqual(CHECK_IDS, listed);
});

test("checks.json: kebab-case check IDs and unique kebab-case phase slugs", () => {
  for (const id of CHECK_IDS) assert.match(id, KEBAB, id);
  const slugs = manifest.phases.map((p) => p.slug);
  for (const s of slugs) assert.match(s, KEBAB, s);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.deepEqual(SECTIONS, slugs);
});

test("checks.json: required fields, known values and no unknown fields", () => {
  const keys = (o) => Object.keys(o).sort();
  const sub = (o, allowed) =>
    assert.deepEqual(
      keys(o).filter((k) => !allowed.includes(k)),
      [],
      JSON.stringify(o).slice(0, 80),
    );
  assert.deepEqual(keys(manifest), ["checks", "phases"]);
  for (const p of manifest.phases) {
    sub(p, ["slug", "name", "tagline", "criteria"]);
    for (const k of ["slug", "name", "tagline"])
      assert.ok(typeof p[k] === "string" && p[k], `${p.slug}.${k}`);
    assert.ok(p.criteria.length > 0, p.slug);
    for (const cr of p.criteria) {
      sub(cr, ["name", "checks"]);
      assert.ok(typeof cr.name === "string" && cr.name, `${p.slug} criterion`);
      assert.ok(Array.isArray(cr.checks), cr.name);
    }
  }
  for (const [id, c] of Object.entries(manifest.checks)) {
    sub(c, ["title", "method", "why", "gate", "briefing", "tip"]);
    assert.ok(typeof c.title === "string" && c.title, `${id} title`);
    assert.ok(
      ["script", "hybrid", "ai"].includes(c.method),
      `${id} method ${c.method}`,
    );
    assert.ok(
      typeof c.why === "string" &&
        /^\S.*\.$/.test(c.why) &&
        !c.why.includes("\n"),
      `${id} why`,
    );
    if ("gate" in c) assert.ok(GATES.includes(c.gate), `${id} gate ${c.gate}`);
    if ("briefing" in c) assert.equal(c.briefing, true, `${id} briefing`);
    if ("tip" in c) assert.ok(typeof c.tip === "string" && c.tip, `${id} tip`);
  }
});

test("every script and hybrid check is a discovered module, and every module is a check", () => {
  const root = join(REPO_ROOT, "ai-repo-readiness-audit/scripts/lib/checks");
  const seen = new Set();
  for (const name of readdirSync(root)) {
    if (!name.endsWith(".mjs") || name === "load.mjs") continue;
    const id = name.replace(/\.mjs$/, "");
    assert.equal(seen.has(id), false, `duplicate check module ${id}`);
    seen.add(id);
    assert.equal(REGISTRY[id]?.id, id, id);
    assert.ok(sectionOf(id), `${id} has a phase in checks.json`);
  }
  for (const name of readdirSync(join(root, "lib"))) {
    if (!name.endsWith(".mjs")) continue;
    const id = name.replace(/\.mjs$/, "");
    assert.equal(REGISTRY[id], undefined, `${id} is a helper, not a check`);
    assert.equal(
      seen.has(id),
      false,
      `${id} must not sit beside check modules`,
    );
  }
  for (const c of CHECKS) {
    if (c.method === "ai" && !REGISTRY[c.id]) continue;
    assert.ok(seen.has(c.id), c.id);
  }
  assert.deepEqual([...seen].sort(), Object.keys(REGISTRY).sort());
});

test("every scorer is a check; script and hybrid checks have one, and only the answer-decided ai checks do", () => {
  assert.deepEqual(
    Object.keys(REGISTRY).filter((id) => !isCheck(id)),
    [],
  );
  assert.deepEqual(
    CHECKS.filter((c) => c.method !== "ai" && !REGISTRY[c.id]).map((c) => c.id),
    [],
  );
  assert.deepEqual(
    CHECKS.filter((c) => c.method === "ai" && REGISTRY[c.id]).map((c) => c.id),
    ["ai-code-review", "independent-ai-review", "human-review"],
  );
});

test("each check's rubric bullet has its title, sits under its phase's heading in report order, and tags its method", () => {
  const WORD = { script: "final", hybrid: "candidate", ai: "judgment" };
  const bullets = [];
  let heading = null;
  for (const line of rubric().split("\n")) {
    const h = line.match(/^## Section (\d+) — (.+?)\s*$/);
    if (h) {
      heading = { num: Number(h[1]), name: h[2] };
      continue;
    }
    const b = line.match(/^- \*\*(.+?)\*\* `([a-z0-9-]+)` \(([^)]*)\)/);
    if (b)
      bullets.push({
        id: b[2],
        title: b[1].replace(/`/g, ""),
        tag: b[3],
        heading,
      });
  }
  assert.deepEqual(
    bullets.map((b) => b.id),
    CHECK_IDS,
    "rubric bullets in report order",
  );
  for (const b of bullets) {
    const c = checkOf(b.id);
    const i = PHASES.findIndex((p) => p.slug === c.phase);
    assert.equal(b.title, c.title, `${b.id} title`);
    assert.deepEqual(
      b.heading,
      { num: i + 1, name: PHASES[i].name },
      `${b.id} heading`,
    );
    assert.ok(
      b.tag.includes(WORD[c.method]),
      `${b.id}: ${c.method} tag should say ${WORD[c.method]}: ${b.tag}`,
    );
  }
});

test("rubric bullets carry no check numbers", () => {
  assert.deepEqual(
    rubric()
      .split("\n")
      .filter((l) => /^- \*\*\d+\./.test(l)),
    [],
  );
});

test("the report number is a check's place in the list, from 1, with no gaps", () => {
  assert.deepEqual(
    CHECK_IDS.map(numberOf),
    CHECK_IDS.map((_, i) => i + 1),
  );
  assert.equal(numberOf("front-door-readme"), 1);
  assert.equal(numberOf(CHECK_IDS.at(-1)), CHECK_IDS.length);
  assert.equal(numberOf("no-such-check"), null);
  assert.equal(numberOf(1), null, "numbers aren't IDs");
  assert.equal(sectionOf("no-such-check"), null);
  assert.equal(isCheck("7"), false);
});

test("byOrder sorts IDs and rows by report order; unknown IDs go last", () => {
  assert.deepEqual(["sast", "nope", "front-door-readme"].sort(byOrder), [
    "front-door-readme",
    "sast",
    "nope",
  ]);
  assert.deepEqual(
    [{ id: "sast" }, { id: "smoke-tests" }].sort(byOrder).map((c) => c.id),
    ["smoke-tests", "sast"],
  );
});

test("sectionOf, armOf and phaseIndexOf name a check's one phase and criterion", () => {
  assert.equal(sectionOf("strict-types"), "tight-loops");
  assert.deepEqual(armOf("front-door-readme"), {
    phase: "foundations",
    criterion: "Front-door README",
  });
  assert.deepEqual(armOf("smoke-tests"), {
    phase: "foundations",
    criterion: "Clone-to-running path",
  });
  assert.deepEqual(armOf("sca"), {
    phase: "safe-passage",
    criterion: "Dependency hygiene",
  });
  assert.equal(armOf("no-such-check"), null);
  assert.equal(phaseIndexOf({ id: "agents-in-history" }), 5);
  assert.equal(
    phaseIndexOf({ id: "nope", arm: { phase: "foundations" } }),
    -1,
    "rows are placed by ID only",
  );
});

test("check IDs are never renamed or reused: every released ID is a check or recorded as removed", () => {
  const { ids, removed } = JSON.parse(
    readFileSync(
      join(REPO_ROOT, "tests/scripts/fixtures/check-ids.json"),
      "utf8",
    ),
  );
  assert.equal(new Set(ids).size, ids.length, "an ID is recorded twice");
  const recorded = new Set(ids);
  assert.deepEqual(
    ids.filter((id) => !isCheck(id) && !(id in removed)),
    [],
    "released check IDs are gone: IDs are never renamed, so put them back; list one in removed only if its check was deleted on purpose",
  );
  assert.deepEqual(
    Object.keys(removed).filter(isCheck),
    [],
    "a removed ID is never reused",
  );
  assert.deepEqual(
    Object.keys(removed).filter((id) => !recorded.has(id)),
    [],
    "removed IDs stay in ids",
  );
  assert.deepEqual(
    CHECK_IDS.filter((id) => !recorded.has(id)),
    [],
    "new check IDs: add them to ids in check-ids.json",
  );
});

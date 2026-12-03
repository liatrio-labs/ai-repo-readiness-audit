import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./helpers.mjs";
import {
  startReportServer,
  htmlPathFor,
  resolveRepoRoot,
} from "../../ai-repo-readiness-audit/scripts/lib/serve-report.mjs";

const FIXTURE = join(
  REPO_ROOT,
  "tests/scripts/fixtures/render-report/audit.json",
);

function gitInit(dir) {
  execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
}

function tmpAudit(t) {
  const dir = mkdtempSync(join(tmpdir(), "serve-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const jsonPath = join(dir, "ai-native-audit.json");
  const findings = JSON.parse(readFileSync(FIXTURE, "utf8"));
  gitInit(dir);
  writeFileSync(jsonPath, JSON.stringify(findings, null, 2) + "\n");
  return { jsonPath, dir };
}

async function withServer(t, fn) {
  const { jsonPath, dir } = tmpAudit(t);
  // Ephemeral port
  const { server, url } = await startReportServer({
    jsonPath,
    port: 0,
  });
  t.after(
    () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
      }),
  );
  return fn({ jsonPath, dir, base: url });
}

async function req(base, path, opts = {}) {
  const res = await fetch(new URL(path, base), opts);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* html or empty */
  }
  return { res, text, json };
}

test("resolveRepoRoot prefers the report's git root over cwd", () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-report-anc-"));
  try {
    gitInit(dir);
    mkdirSync(join(dir, "docs"));
    const jsonPath = join(dir, "docs", "ai-native-audit.json");
    writeFileSync(jsonPath, "{}\n");
    const other = mkdtempSync(join(tmpdir(), "serve-report-cwd-"));
    try {
      gitInit(other);
      const prev = process.cwd();
      process.chdir(other);
      try {
        const root = resolveRepoRoot(jsonPath);
        assert.equal(root, realpathSync(dir));
      } finally {
        process.chdir(prev);
      }
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveRepoRoot is the git root even with a nested docs folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-report-nested-"));
  try {
    gitInit(dir);
    mkdirSync(join(dir, "docs", "docs"), { recursive: true });
    const jsonPath = join(dir, "docs", "ai-native-audit.json");
    writeFileSync(jsonPath, "{}\n");
    assert.equal(resolveRepoRoot(jsonPath), realpathSync(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveRepoRoot returns null outside a git repo is identifiable", () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-report-orphan-"));
  try {
    const jsonPath = join(dir, "ai-native-audit.json");
    writeFileSync(jsonPath, "{}\n");
    assert.equal(resolveRepoRoot(jsonPath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("capabilities endpoint unlocks interactive skips", async (t) => {
  await withServer(t, async ({ base }) => {
    const { res, json } = await req(base, "/api/capabilities");
    assert.equal(res.status, 200);
    assert.deepEqual(json, { skips: true });
  });
});

test("GET / serves HTML rebuilt from the audit JSON", async (t) => {
  await withServer(t, async ({ base }) => {
    const { res, text } = await req(base, "/");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/);
    assert.match(text, /AI Native Repo Audit/);
    assert.match(text, /data-check-id="strict-types"/);
  });
});

test("POST /api/skips writes skip to JSON, config, and rebuilds HTML", async (t) => {
  await withServer(t, async ({ base, jsonPath, dir }) => {
    const { res, json } = await req(base, "/api/skips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "strict-types",
        reason: "Client: types enforced at the org level.",
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.number, 44);
    assert.equal(json.config?.status, "saved");
    const saved = JSON.parse(readFileSync(jsonPath, "utf8"));
    const check = saved.checks.find((c) => c.id === "strict-types");
    assert.equal(check.skip.reason, "Client: types enforced at the org level.");
    assert.equal(saved.summary.skipped, 1);
    const html = readFileSync(htmlPathFor(jsonPath), "utf8");
    assert.match(html, /is-skipped/);
    assert.match(html, /Client: types enforced at the org level/);
    const cfgPath = join(dir, ".ai-readiness.jsonc");
    assert.ok(existsSync(cfgPath));
    assert.match(
      readFileSync(cfgPath, "utf8"),
      /"strict-types":\s*\{\s*"reason":\s*"Client: types enforced at the org level\."/,
    );
  });
});

test("POST rejects empty reason and unknown id", async (t) => {
  await withServer(t, async ({ base, jsonPath }) => {
    const empty = await req(base, "/api/skips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "strict-types", reason: "  " }),
    });
    assert.equal(empty.res.status, 400);
    const missing = await req(base, "/api/skips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "not-a-check", reason: "x" }),
    });
    assert.equal(missing.res.status, 404);
    const saved = JSON.parse(readFileSync(jsonPath, "utf8"));
    assert.equal(
      saved.checks.find((c) => c.id === "strict-types").skip,
      undefined,
    );
  });
});

test("POST fails when repo root cannot be resolved for config", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "serve-report-norooot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const jsonPath = join(dir, "ai-native-audit.json");
  const findings = JSON.parse(readFileSync(FIXTURE, "utf8"));
  writeFileSync(jsonPath, JSON.stringify(findings, null, 2) + "\n");
  const { server, url } = await startReportServer({ jsonPath, port: 0 });
  t.after(
    () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
      }),
  );
  const { res, json } = await req(url, "/api/skips", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "strict-types", reason: "should fail" }),
  });
  assert.equal(res.status, 500);
  assert.match(json.error || "", /repo root/i);
  const saved = JSON.parse(readFileSync(jsonPath, "utf8"));
  assert.equal(
    saved.checks.find((c) => c.id === "strict-types").skip,
    undefined,
  );
});

test("DELETE /api/skips/:id clears the skip", async (t) => {
  await withServer(t, async ({ base, jsonPath }) => {
    await req(base, "/api/skips", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "strict-types", reason: "temp" }),
    });
    const { res, json } = await req(base, "/api/skips/strict-types", {
      method: "DELETE",
    });
    assert.equal(res.status, 200);
    assert.equal(json.ok, true);
    const saved = JSON.parse(readFileSync(jsonPath, "utf8"));
    assert.equal(
      saved.checks.find((c) => c.id === "strict-types").skip,
      undefined,
    );
  });
});

test("server binds 127.0.0.1 only", async (t) => {
  const { jsonPath } = tmpAudit(t);
  const { server } = await startReportServer({ jsonPath, port: 0 });
  t.after(
    () =>
      new Promise((resolveClose) => {
        server.close(() => resolveClose());
      }),
  );
  const addr = server.address();
  assert.equal(addr.address, "127.0.0.1");
});

test("serve-report CLI exits 1 without args", () => {
  const r = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "ai-repo-readiness-audit/scripts/serve-report.mjs")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 1);
});

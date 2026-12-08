import { RANK, list, rollUp, verdict } from "../../verdicts/helpers.mjs";
import { UNSURE_E2E_ENTRY } from "../../tight-loops.mjs";
import { commandAt as at } from "./evidence.mjs";

export { at };

export const label = (dir) => (dir === "." ? "root" : dir);
export const worstOf = (vs) =>
  [...vs].sort((a, b) => RANK[b.status] - RANK[a.status])[0];

export function perApp(score) {
  return (facts) => {
    const v = perAppRollUp(score)(facts);
    const apps = facts["tight-loops"].apps.map((a) => ({
      dir: a.dir,
      ...score(a),
    }));
    if (!v || !apps.some((r) => r.confidence === "candidate")) return v;
    const naCandidates =
      v.status === "N/A"
        ? []
        : apps.filter(
            (r) => r.status === "N/A" && r.confidence === "candidate",
          );
    const confirm = naCandidates.map((r) => label(r.dir)).join(", ");
    return {
      ...v,
      evidence: confirm
        ? `Confirm these have nothing runnable: ${confirm}. ${v.evidence}`
        : v.evidence,
      confidence: "candidate",
    };
  };
}
export function perAppRollUp(score) {
  return ({ "tight-loops": tl }) => {
    const all = tl.apps.map((a) => ({ dir: a.dir, ...score(a) }));
    const scored = all.filter((r) => r.status !== "N/A");
    const tag = (r, s) => (r.dir === "." ? s : `${r.dir}: ${s}`);
    if (scored.length === 0) {
      const r = all[0];
      return verdict(
        "N/A",
        all.length === 1
          ? tag(r, r.evidence)
          : `No app applies (${all.length} apps); ${tag(r, r.evidence)}`,
      );
    }
    if (scored.length === 1) {
      const r = scored[0];
      return verdict(
        r.status,
        tag(r, r.evidence),
        r.remediation && tag(r, r.remediation),
      );
    }
    const pass = scored.filter((r) => r.status === "Pass");
    if (pass.length === scored.length) {
      return verdict(
        "Pass",
        `All ${scored.length} apps pass (${list(scored.map((r) => label(r.dir)))}); ${tag(scored[0], scored[0].evidence)}`,
      );
    }
    const worst = worstOf(scored);
    const status = rollUp(scored);
    return verdict(
      status,
      `${pass.length}/${scored.length} apps pass; ${label(worst.dir)}: ${worst.evidence}`,
      `${label(worst.dir)}: ${worst.remediation}`,
    );
  };
}

export const STRICT_HINT = {
  node: 'tsconfig "strict": true',
  python: "mypy strict = true or pyright strict mode",
  ruby: "# typed: strict sigils",
  php: "phpstan level max",
};

export function typeScore(app) {
  if (!app.types.length) {
    return verdict(
      "N/A",
      `No type-checked language (ecosystems: ${list(app.ecosystems) || "none"}; JS without TS and Ruby without Sorbet excluded).`,
    );
  }
  const per = app.types.map((e) => {
    const h = e.escape_hatches;
    const hatches = h
      ? `; ${h.per_kloc}/1k-line escape hatches (${h.count})`
      : "";
    const evidence = `${e.ecosystem} ${e.strict ? `strict (${e.strict_source})` : "not strict"}; CI ${e.ci ?? "none"}${hatches}`;
    if (!e.ci) {
      return verdict(
        "Fail",
        evidence,
        e.checker === "compiler"
          ? `Build the ${e.ecosystem} code in CI so compile errors block merges.`
          : `Run \`${e.checker}\` in CI so type errors block merges.`,
      );
    }
    if (!e.strict)
      return verdict(
        "Partial",
        evidence,
        `Turn on strict type checking (${STRICT_HINT[e.ecosystem] ?? "strictest setting"}).`,
      );
    if (h && h.per_kloc >= 1)
      return verdict(
        "Partial",
        evidence,
        `Cut type escape hatches below 1 per 1,000 lines (e.g. ${h.samples[0]}).`,
      );
    return verdict("Pass", evidence);
  });
  const worst = worstOf(per);
  return verdict(
    worst.status,
    per.map((v) => v.evidence).join("; "),
    worst.remediation,
  );
}

export function testScore(app) {
  const t = app.tests;
  if (t.test_files === 0)
    return verdict(
      "Fail",
      "No test files.",
      "Add unit tests and document the one command that runs them.",
    );
  if (!t.commands.length) {
    return verdict(
      "Fail",
      `${t.test_files} test files, but no test command in AGENTS.md, README or the dev guides.`,
      "Document one command that runs the tests (e.g. `npm test`) in AGENTS.md or docs/DEVELOPMENT.md.",
    );
  }
  const real = t.commands.filter((c) => c.runs_tests);
  if (!real.length) {
    const c = t.commands[0];
    const why = c.stub
      ? 'npm\'s default "no test specified" stub'
      : !c.resolves
        ? `no ${c.target} target`
        : `recipe runs no test runner (${c.recipe})`;
    return verdict(
      "Fail",
      `${at(c)}: ${why}.`,
      "Point the documented test command at a real test runner.",
    );
  }
  const single = real.find((c) => c.single_file);
  const example = t.single_test_examples[0];
  if (single || example) {
    return verdict(
      "Pass",
      `${t.test_files} test files; ${at(single ?? real[0])} runs tests${single ? " and takes a file path" : `; single-test example ${example}`}.`,
    );
  }
  const c = real[0];
  const why =
    c.via === "fan-out"
      ? "it fans out across workspaces"
      : c.recipe
        ? `the recipe chains steps or drops arguments (${c.recipe})`
        : "the runner takes no file path";
  return verdict(
    "Partial",
    `${at(c)} runs tests, but one file can't be run through it: ${why}.`,
    "End the test recipe in the runner (no chained steps) or document how to run a single test file.",
  );
}

export const NEED_TEXT = {
  docker: "Docker",
  service: "a running service",
  login: "a login",
};
export const LINK_RE = /\s+link\b/;
export const needText = (n) =>
  n.source === "ci"
    ? `a running service (CI provides ${n.text}, ${n.where})`
    : `${n.kind === "login" && LINK_RE.test(n.text) ? "a linked account" : NEED_TEXT[n.kind]} (\`${n.text}\` in the ${n.source === "docs" ? "docs" : "recipe"}, ${n.where})`;

function blockingNeeds(c) {
  return c.needs.filter((n) => !(c.scoped && n.source === "ci"));
}

function findCleanHeadlessCommand(commands, setup, env) {
  return commands.find(
    (c) => !blockingNeeds(c).length && (c.scoped || (!setup && !env)),
  );
}

function headlessPassWhy(setup, env, clean) {
  const ci = clean.needs.find((n) => n.source === "ci");
  if (setup)
    return `it leaves out the suites that use ${setup.text} (${setup.where})`;
  if (ci)
    return `it leaves out the suites that use CI's ${ci.text} (${ci.where})`;
  if (env)
    return `it leaves out the suites that read ${env.text} (${env.where})`;
  return "the test setup starts no containers";
}

function headlessPassWhat(clean, cleanBuild) {
  if (cleanBuild)
    return `${at(clean)} and ${at(cleanBuild)} need no Docker, service or login in their recipes or the steps before them`;
  return `${at(clean)} needs no Docker, service or login in its recipe or the steps before it`;
}

function headlessPassVerdict(clean, cleanBuild, setup, env) {
  return verdict(
    "Pass",
    `${headlessPassWhat(clean, cleanBuild)}; ${headlessPassWhy(setup, env, clean)}.`,
  );
}

function commandNeedLine(c, setup, env) {
  const reasons = blockingNeeds(c).map(needText);
  if (!c.scoped && setup)
    reasons.push(`Docker (${setup.text} in the tests, ${setup.where})`);
  if (!reasons.length && env)
    reasons.push(`a running service (tests read ${env.text}, ${env.where})`);
  return `${at(c)} needs ${list(reasons, 2)}`;
}

function moreDocumentedNote(total, shown, kind) {
  return total > shown
    ? `; +${total - shown} more documented ${kind} commands`
    : "";
}

function uncleanTestsEvidence(h, setup, env, buildOk, opt) {
  const n = buildOk ? 3 : 1;
  const shown = h.commands
    .slice(0, n)
    .map((c) => commandNeedLine(c, setup, env))
    .join("; ");
  const optNote = opt
    ? ` Undocumented \`${opt.command}\` (${opt.where}) needs none.`
    : "";
  return `Tests: ${shown}${moreDocumentedNote(h.commands.length, n, "test")}.${optNote}`;
}

function uncleanTestsFix(opt) {
  return opt
    ? `Name \`${opt.command}\`, which runs the tests without Docker or a login, in AGENTS.md as the test command for agents.`
    : "Give agents a test target that runs without Docker, a running service or a login (unit suites, or in-process fakes), and name it in AGENTS.md.";
}

function uncleanBuildEvidence(builds, clean) {
  const n = clean ? 3 : 1;
  const shown = builds
    .slice(0, n)
    .map((b) => `${at(b)} needs ${list(b.needs.map(needText), 2)}`)
    .join("; ");
  return `Build: ${shown}${moreDocumentedNote(builds.length, n, "build")}.`;
}

function recipeCertain(cmds) {
  return cmds.every((x) => x.needs.some((n) => n.source === "recipe"));
}

function headlessPartialConfidence(v, clean, buildOk, commands, builds) {
  return (!clean && recipeCertain(commands)) ||
    (!buildOk && recipeCertain(builds))
    ? v
    : { ...v, confidence: "candidate" };
}

function headlessPartialVerdict(h, state) {
  const { clean, builds, cleanBuild, buildOk, setup, env } = state;
  const opt = h.opt_outs[0];
  const fix = [];
  let tests = clean ? `Tests: ${at(clean)} needs none.` : "";
  if (!clean) {
    tests = uncleanTestsEvidence(h, setup, env, buildOk, opt);
    fix.push(uncleanTestsFix(opt));
  }
  let build = cleanBuild ? `Build: ${at(cleanBuild)} needs none.` : "";
  if (!buildOk) {
    build = uncleanBuildEvidence(builds, clean);
    fix.push(
      "Give agents a build command that runs without Docker, a running service or a login (keep image builds and publishing behind their own targets), and name it in AGENTS.md.",
    );
  }
  const both =
    "Give agents a build command and a test target that run without Docker, a running service or a login, and name them in AGENTS.md.";
  const v = verdict(
    "Partial",
    (clean ? [build, tests] : [tests, build]).filter(Boolean).join(" "),
    fix.length > 1 ? both : fix[0],
  );
  return headlessPartialConfidence(v, clean, buildOk, h.commands, builds);
}

export function headlessScore(app) {
  const t = app.tests;
  const h = app.headless;
  if (t.test_files === 0)
    return verdict(
      "N/A",
      "No test files (Checks readable-test-cases and one-command-tests cover that).",
    );
  if (!h.commands.length) {
    return verdict(
      "Fail",
      `${t.test_files} test files, but no documented command that runs them.`,
      "Document one command that runs the tests without Docker, a running service or a login (e.g. `npm test`) in AGENTS.md.",
    );
  }
  const setup = h.setup[0];
  const env = setup ? null : h.env_services?.[0];
  const clean = findCleanHeadlessCommand(h.commands, setup, env);
  const builds = h.builds ?? [];
  const cleanBuild = builds.find((b) => !b.needs.length);
  const buildOk = !builds.length || Boolean(cleanBuild);
  if (clean && buildOk)
    return headlessPassVerdict(clean, cleanBuild, setup, env);
  return headlessPartialVerdict(h, {
    clean,
    builds,
    cleanBuild,
    buildOk,
    setup,
    env,
  });
}

export const suiteText = (s) =>
  s.kind === "dir" ? `${s.path}/` : `${s.kind} ${s.path}`;

function e2eNothingRunnable(app, skills) {
  return (
    !app.run?.entry_points?.length &&
    !app.run?.start_commands?.length &&
    !skills &&
    !app.e2e.functions?.length
  );
}

function e2eNoSuiteFail(skills) {
  return verdict(
    "Fail",
    `No e2e/integration suite (e2e dirs, browser or device test tools, testcontainers, *IT/*E2ETest, pytest marker${skills ? ", or skill evals" : ""}).`,
    skills
      ? `Add evals for the ${skills} skill package${skills > 1 ? "s" : ""} (e.g. promptfoo or an evals/ suite) and run them in CI.`
      : "Add an integration or end-to-end suite for the main user journeys and run it in CI.",
  );
}

function e2eUnsureNoSuite(app) {
  return (
    !app.run?.start_commands?.length &&
    !app.e2e.functions?.length &&
    app.run.entry_points.every((p) => UNSURE_E2E_ENTRY.test(p))
  );
}

function asE2eCandidate(v, note) {
  return {
    ...v,
    confidence: "candidate",
    evidence: `${v.evidence} ${note}`,
  };
}

function e2eNoSuitesScore(app) {
  const skills = app.e2e.skills ?? 0;
  if (e2eNothingRunnable(app, skills)) {
    return {
      ...verdict(
        "N/A",
        "Nothing runnable to test end to end (no entry point, start command, function manifest or skill package): a library or docs repo. Confirm the repo has no app to run.",
      ),
      confidence: "candidate",
    };
  }
  const fail = e2eNoSuiteFail(skills);
  if (skills)
    return asE2eCandidate(
      fail,
      "Confirm no skill evals exist under another name.",
    );
  return e2eUnsureNoSuite(app)
    ? asE2eCandidate(
        fail,
        "Confirm this stack has no e2e suite under its own convention.",
      )
    : fail;
}

function shapeOnly(ss) {
  return ss.length > 0 && ss.every((s) => s.kind === "evals dir");
}

function depOnly(ss) {
  return ss.length > 0 && ss.every((s) => s.no_e2e_files);
}

function confirmE2e(v, ss) {
  if (shapeOnly(ss))
    return asE2eCandidate(
      v,
      `Confirm ${list(
        ss.map((s) => s.path),
        2,
      )} holds agent or skill evals, not code or fixtures.`,
    );
  if (depOnly(ss))
    return asE2eCandidate(
      v,
      "No e2e test file found: confirm the suite exists and CI runs it.",
    );
  return v;
}

function e2eSuitesScore(suites) {
  const run =
    suites.find((s) => s.ci && !s.no_e2e_files) ?? suites.find((s) => s.ci);
  if (run)
    return confirmE2e(
      verdict("Pass", `${suiteText(run)} runs in CI (${run.ci}).`),
      [run],
    );
  return confirmE2e(
    verdict(
      "Partial",
      `${list(suites.map(suiteText), 2)}; no CI step runs them.`,
      "Run the integration / e2e suite in CI on every pull request.",
    ),
    suites,
  );
}

export function e2eScore(app) {
  const suites = app.e2e.suites;
  if (!suites.length) return e2eNoSuitesScore(app);
  return e2eSuitesScore(suites);
}

export const threshold = (t) =>
  `${t.tool} ${t.metric}: ${t.value} (${t.source})`;

export const COVERAGE = { pass: 75, partial: 0, weak: "Partial" };

export function coverageScore(app) {
  const c = app.coverage;
  const { pass, partial, weak } = COVERAGE;
  const raise = `Raise the coverage floor to at least ${pass}%.`;
  const enforced = c.thresholds.filter((t) => t.ci);
  // Codecov `target: auto` is a ratchet against the base commit, not a
  // floor (a repo at 20% passes it), and a patch target covers only the
  // changed lines. Neither alone is a floor: Partial.
  // A numeric project or overall threshold decides.
  const patch = (t) => t.tool === "codecov" && /^patch\b/.test(t.metric ?? "");
  const floors = enforced.filter((t) => t.value !== "auto" && !patch(t));
  if (floors.length) {
    const low = floors.reduce((m, t) => (t.value < m.value ? t : m));
    if (low.value >= pass)
      return verdict("Pass", `${threshold(low)}; CI runs it (${low.ci}).`);
    return verdict(
      low.value >= partial ? "Partial" : weak,
      `${threshold(low)}: below ${pass}%; CI runs it (${low.ci}).`,
      raise,
    );
  }
  if (enforced.length) {
    const t = enforced.find((x) => !patch(x)) ?? enforced[0];
    const why = patch(t)
      ? "covers changed lines, not the whole codebase"
      : "a ratchet, not a floor";
    return verdict(
      "Partial",
      `${threshold(t)}: ${why}; CI runs it (${t.ci}).`,
      `Set a fixed overall coverage floor of at least ${pass}% (Codecov project target: ${pass}%).`,
    );
  }
  if (c.thresholds.length) {
    const low = c.thresholds[0];
    return verdict(
      weak,
      `${threshold(low)}; no CI step runs ${low.tool}.`,
      `Run ${low.tool} with coverage in CI so the floor is enforced, at ${pass}% or more.`,
    );
  }
  if (c.collects_in_ci || c.collect_configured.length) {
    const where = c.collects_in_ci
      ? `CI (${c.collects_in_ci})`
      : list(c.collect_configured);
    return verdict(
      weak,
      `Coverage is collected in ${where} with no threshold.`,
      `Set a minimum coverage threshold (${pass}% or more) in the coverage tool.`,
    );
  }
  return verdict(
    "Fail",
    "No coverage threshold and no coverage step in CI.",
    `Configure coverage with a minimum threshold (${pass}% or more) and run it in CI.`,
  );
}

export function runScore(app) {
  const r = app.run;
  if (!r.entry_points.length && !r.start_commands.length) {
    return verdict(
      "N/A",
      "No entry point (Dockerfile, main file, bin or start script) and no start command: a library.",
    );
  }
  const start = r.start_commands.find((s) => s.resolves);
  if (!start) {
    const evidence = r.start_commands.length
      ? `${at(r.start_commands[0])} doesn't resolve to a target.`
      : `Entry points ${list(r.entry_points, 2)}, but no documented start command.`;
    return verdict(
      "Fail",
      evidence,
      "Document how to install, log in, start the app and try one real interaction.",
    );
  }
  const output = r.cli ? r.output_docs?.[0] : null;
  const interaction =
    r.visit_docs[0] ??
    (output ? `${output} (command and its output)` : undefined);
  const steps = [
    ["install", r.install_commands[0]],
    ["interaction", interaction],
  ];
  const missing = steps.filter(([, v]) => !v).map(([k]) => k);
  const found = [...steps, ["login", r.auth_docs[0]]]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k} ${v}`);
  const login = r.auth_docs.length
    ? ""
    : "; login isn't scored (only an app with auth needs one)";
  const evidence = `start ${at(start)}${found.length ? `; ${found.join("; ")}` : ""}${login}`;
  if (!missing.length) return verdict("Pass", `${evidence}.`);
  const how = r.cli
    ? "a command an agent can run, with its expected output"
    : "the running app";
  return verdict(
    "Partial",
    `${evidence}; no ${missing.join(", ")} step.`,
    `Document the ${missing.join(", ")} step${missing.length > 1 ? "s" : ""} so an agent can exercise ${how}.`,
  );
}

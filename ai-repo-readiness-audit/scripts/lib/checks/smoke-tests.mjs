import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "smoke-tests",

  needs: ["guardrails.tests.smoke_signals"],
  inputs: [
    "guardrails.tests.smoke_signals",
    "guardrails.tests.smoke_directories",
    "guardrails.tests.e2e_directories",
    "inventory.task_runners[].targets",
    "foundations.start_commands",
  ],
  score: (f) => {
    const t = f.guardrails.tests;
    const s = t.smoke_signals;
    const targets = (f.inventory?.task_runners ?? []).flatMap((r) =>
      Object.keys(r.targets).map((n) => `${r.file}:${n}`),
    );
    const named = (re) =>
      targets.filter((n) => re.test(n.slice(n.indexOf(":") + 1)));
    const launch = [
      ...t.smoke_directories.map((d) => `smoke dir ${d}`),
      ...s.smoke_test_files.sample.slice(0, 2),
      ...named(/(^|[:_-])smoke([:_-]|$)/i)
        .slice(0, 2)
        .map((n) => `target ${n}`),
      ...s.playwright_configs
        .filter((p) => p.web_server)
        .map((p) => `${p.path} webServer`),
      ...s.ci_probes.slice(0, 2).map((p) => `CI probe ${p}`),
      ...(s.doc_commands?.smoke ?? []).map(
        (h) => `documented ${h.file}:${h.line}`,
      ),
    ];
    const e2e = [
      ...t.e2e_directories.map((d) => `e2e dir ${d}`),
      ...named(/(^|[:_-])e2e([:_-]|$)/i)
        .slice(0, 2)
        .map((n) => `target ${n}`),
      ...s.playwright_configs.filter((p) => !p.web_server).map((p) => p.path),
      ...s.cypress_configs.slice(0, 2),
      ...s.healthchecks.slice(0, 2).map((h) => `HEALTHCHECK ${h}`),
      ...(f.foundations?.start_commands ?? [])
        .filter((c) => c.resolves)
        .slice(0, 2)
        .map((c) => `run command ${c.file}:${c.line}`),
    ];
    if (launch.length)
      return verdict("Pass", `App-launch signals: ${list(launch, 3)}.`);
    if (e2e.length) {
      return verdict(
        "Partial",
        `Only e2e, healthcheck or run-command signals: ${list(e2e, 3)}.`,
        "Add a smoke test (or documented command) that starts the app and checks it responds.",
      );
    }
    return verdict(
      "Fail",
      "No smoke/e2e dirs, smoke tests, smoke/e2e targets, Playwright/Cypress configs, healthchecks, CI server probes or documented run commands.",
      "Add a smoke test that starts the app and checks it responds, and document the command.",
    );
  },
};

function caseName(result) {
  return result.testCase?.description ?? result.vars?.fixture ?? "(unnamed)";
}

function metricResults(result) {
  const components = result.gradingResult?.componentResults ?? [];
  if (result.error && !components.length)
    return [{ metric: "error", pass: false, reason: result.error }];
  return components.map((c) => ({
    metric: c.assertion?.metric ?? c.assertion?.type ?? "assertion",
    pass: c.pass,
    reason: c.reason,
  }));
}

export function summarize(results) {
  const cases = new Map();
  const metrics = [];
  const failures = [];
  for (const result of results) {
    const name = caseName(result);
    const counts = cases.get(name) ?? {};
    cases.set(name, counts);
    for (const { metric, pass, reason } of metricResults(result)) {
      if (!metrics.includes(metric)) metrics.push(metric);
      counts[metric] ??= { passed: 0, runs: 0 };
      counts[metric].runs++;
      if (pass) counts[metric].passed++;
      else failures.push({ name, metric, reason });
    }
  }
  const totals = Object.fromEntries(
    metrics.map((metric) => {
      const all = [...cases.values()].map(
        (c) => c[metric] ?? { passed: 0, runs: 0 },
      );
      return [
        metric,
        {
          passed: all.reduce((n, c) => n + c.passed, 0),
          runs: all.reduce((n, c) => n + c.runs, 0),
        },
      ];
    }),
  );
  return { metrics, cases, totals, failures };
}

function groupedFailures(failures) {
  const runs = new Map();
  for (const f of failures) {
    const label = `${f.name} · ${f.metric}: ${f.reason}`;
    runs.set(label, (runs.get(label) ?? 0) + 1);
  }
  return runs;
}

const ratio = (c) => (c ? `${c.passed}/${c.runs}` : "-");

export function formatSummary({ metrics, cases, totals, failures }) {
  const names = [...cases.keys(), "Total"];
  const width = Math.max(...names.map((n) => n.length)) + 2;
  const cell = (text) => text.padEnd(Math.max(10, text.length + 2));
  const line = (name, values) =>
    `${name.padEnd(width)}${values.map(cell).join("")}`.trimEnd();
  const out = [
    line("Case", metrics),
    ...[...cases].map(([name, counts]) =>
      line(
        name,
        metrics.map((m) => ratio(counts[m])),
      ),
    ),
    line(
      "Total",
      metrics.map((m) => ratio(totals[m])),
    ),
  ];
  if (failures.length) {
    out.push("", "Failures");
    for (const [label, runs] of groupedFailures(failures))
      out.push(`  ${label}${runs > 1 ? ` (${runs} runs)` : ""}`);
  }
  return out.join("\n");
}

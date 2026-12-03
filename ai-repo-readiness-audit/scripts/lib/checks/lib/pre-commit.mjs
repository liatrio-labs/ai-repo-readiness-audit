import { q, list, verdict } from "../../verdicts/helpers.mjs";
import { ECOSYSTEMS } from "../../detectors/inventory.mjs";

export const toolMap = (key) =>
  Object.fromEntries(
    Object.entries(ECOSYSTEMS)
      .filter(([, d]) => d[key])
      .map(([e, d]) => [e, d[key]]),
  );
export const LINTERS = toolMap("linter");
export const FORMATTERS = toolMap("formatter");
export const TYPECHECKERS = toolMap("typechecker");

export const ecosystems = (f) => f.inventory?.ecosystems?.detected ?? [];
export const ecoNames = (ecos) => ecos.map((e) => e.name);

export function typedEcosystems(f) {
  const langs = (f.inventory?.ecosystems?.languages ?? []).map(
    (l) => l.language,
  );
  const tools = [
    ...(f.guardrails.pre_commit.tools?.typecheck ?? []),
    ...(f.guardrails.ci_workflows?.tools?.typecheck ?? []),
  ];
  return ecosystems(f).filter((e) => {
    if (e.typecheck === "none") return false;
    if (e.name === "node") return langs.includes("TypeScript");
    if (e.name === "ruby") return tools.includes("sorbet");
    return true;
  });
}

export const LINT_TOOL_ECOSYSTEM = Object.fromEntries(
  Object.entries(ECOSYSTEMS).flatMap(([e, d]) =>
    (d.lint_tools ?? []).map((t) => [t, e]),
  ),
);
export const NON_CODE_LINTERS = new Set([
  "markdownlint",
  "yamllint",
  "hadolint",
  "actionlint",
]);

export const pushOnly = (pc, cat) =>
  pc.tools[cat].length > 0 &&
  pc.tools[cat].every((t) => pc.pre_push_only?.[cat]?.includes(t));

export const coverageText = (cov) =>
  Object.entries(cov)
    .map(([c, s]) => `${c} ${s.pre_commit ? "pc" : "-"}/${s.ci ? "ci" : "-"}`)
    .join(", ");

export function preCommitTool(cat, known, noun) {
  return (f) => {
    const pc = f.guardrails.pre_commit;
    const tools = pc.tools[cat];
    const ecos = ecosystems(f).filter((e) => known[e.name]);
    const names = ecoNames(ecos);
    const hints = [...new Set(ecos.map((e) => known[e.name]))];
    if (tools.length && pushOnly(pc, cat)) {
      return verdict(
        "Partial",
        `pre_commit.tools.${cat}: ${list(tools)} — pre-push only (pre_commit.pre_push_only.${cat}).`,
        `Move ${list(tools, 2)} to the pre-commit stage so every commit is checked, not just pushes.`,
      );
    }
    if (tools.length) {
      const evidence = `pre_commit.tools.${cat}: ${list(tools)}.`;
      if (cat !== "lint" || ecos.length === 0) return verdict("Pass", evidence);
      const code = tools.filter(
        (t) =>
          !NON_CODE_LINTERS.has(t) &&
          (!LINT_TOOL_ECOSYSTEM[t] || names.includes(LINT_TOOL_ECOSYSTEM[t])),
      );
      if (code.length) return verdict("Pass", evidence);
      return verdict(
        "Partial",
        `pre_commit.tools.lint: ${list(tools)} — none lint the detected ecosystems (${list(names)}).`,
        `Add ${list(hints, 2)} to the pre-commit config so the code itself is linted.`,
      );
    }
    if (ecos.length === 0) {
      return verdict(
        "N/A",
        `pre_commit.tools.${cat}: []; no detected ecosystem has a common ${noun} (ecosystems: ${q(ecoNames(ecosystems(f)))}).`,
      );
    }
    const evidence = `pre_commit.detected: ${pc.detected}; pre_commit.tools.${cat}: []; ecosystems: ${list(ecos.map((e) => `${e.name} (${known[e.name]})`))}.`;
    return verdict(
      "Fail",
      evidence,
      pc.detected
        ? `Add ${list(hints, 2)} to the pre-commit config so every commit is ${noun === "linter" ? "linted" : "formatted"}.`
        : `Add a pre-commit framework that runs ${list(hints, 2)}.`,
    );
  };
}

export function withSuppressions(v, s) {
  if (v.status !== "Pass" || !s || s.per_kloc < 1) return v;
  return verdict(
    "Partial",
    `${v.evidence} lint_suppressions: ${s.per_kloc} per 1k lines (${s.count}, e.g. ${s.samples[0]}).`,
    "Fix the suppressed lint findings (or relax the rule) so suppressions stay under 1 per 1,000 lines.",
  );
}

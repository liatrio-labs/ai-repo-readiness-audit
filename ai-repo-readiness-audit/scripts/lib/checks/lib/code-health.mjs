import {
  candidate,
  final,
  list,
  uniq,
  verdict,
} from "../../verdicts/helpers.mjs";

export const day = (iso) => iso?.slice(0, 10);

export const AREA_LABELS = {
  complexity: "complexity",
  duplication: "duplication",
  unused_code: "unused code",
  unused_deps: "unused deps",
};
export const areaText = (areas) =>
  areas.map((a) => AREA_LABELS[a]).join(", ") || "none";
export const HEALTH_HINTS = {
  node: "ESLint complexity + knip",
  python: "ruff C90 + vulture",
  go: "golangci-lint gocyclo + dupl",
  rust: "clippy cognitive_complexity + cargo-machete",
  jvm: "PMD + CPD",
  ruby: "RuboCop Metrics + jscpd",
};

export const OVERLAP_HINT = {
  python:
    "`pytest --cov-context=test` with `coverage html --show-contexts`, or mutmut",
  node: "Stryker",
  jvm: "PIT",
  dotnet: "Stryker.NET",
  rust: "cargo-mutants",
  go: "Gremlins",
  ruby: "mutant",
  php: "Infection",
};

export function overlapScore(o, ecos) {
  if (!o.test_files)
    return final(verdict("N/A", "No test files: nothing to find overlap in."));
  const where = (c) => `${c.file}:${c.line} \`${c.command}\``;
  const runs = (c) => (c.tools.length ? ` runs ${list(c.tools, 2)}` : "");
  const known = o.commands.filter((c) => c.tools.length);
  const named = o.commands.filter((c) => !c.tools.length);
  const done = known.find((c) => c.docs.length);
  if (done)
    return final(
      verdict(
        "Pass",
        `${where(done)}${runs(done)}; named in ${list(done.docs, 2)}.`,
      ),
    );
  const guess = named.find((c) => c.docs.length);
  const cmd = known[0] ?? named.find((c) => c !== guess);
  const cfg = o.configured[0];
  if (guess) {
    const otherwise = cmd || cfg ? "Partial" : "Fail";
    return candidate(
      verdict(
        "Pass",
        `${where(guess)}, named in ${list(guess.docs, 2)}, runs no known tool: confirm it writes a per-test coverage or mutation report; ${otherwise} if not.`,
        `Make \`${guess.command}\` write a per-test coverage or mutation report.`,
      ),
    );
  }
  if (cmd) {
    return final(
      verdict(
        "Partial",
        `${where(cmd)}${runs(cmd)}, but no doc names it (${o.docs_scanned} docs read).`,
        `Name \`${cmd.command}\` in AGENTS.md or the development guide, and say it finds tests that cover the same code.`,
      ),
    );
  }
  if (cfg) {
    return final(
      verdict(
        "Partial",
        `${cfg.tool} is set up (${cfg.file}:${cfg.line}), but no target, script or CI step runs it.`,
        `Add a target such as \`make test-overlap\` that runs ${cfg.tool} and writes a report, and name it in AGENTS.md.`,
      ),
    );
  }
  const hint = uniq(ecos.map((e) => OVERLAP_HINT[e]).filter(Boolean))[0];
  const n = o.test_files;
  return final(
    verdict(
      "Fail",
      `${n} test file${n === 1 ? "" : "s"}, but no per-test coverage or mutation testing tool and no target for one.`,
      `Add a target such as \`make test-overlap\` that runs per-test coverage or mutation testing${hint ? ` (${hint})` : ""} and writes a report, and name it in AGENTS.md.`,
    ),
  );
}

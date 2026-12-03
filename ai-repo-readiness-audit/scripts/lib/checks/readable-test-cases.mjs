import { q, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "readable-test-cases",

  needs: ["guardrails.tests.files"],
  inputs: [
    "guardrails.tests.files.total",
    "guardrails.tests.files.avg_name_words",
    "guardrails.tests.files.names",
    "guardrails.tests.test_directories",
  ],
  score: ({ guardrails: { tests } }) => {
    const t = tests.files;
    const samples = t.names.slice(0, 5).map((n) => n.name.slice(0, 40));
    const evidence = `tests.files.total: ${t.total}; avg_name_words: ${t.avg_name_words}; e.g. ${q(samples)}.`;
    if (t.total === 0) {
      if (tests.test_directories.length) {
        return verdict(
          "Partial",
          `tests.files.total: 0 but test dirs ${q(tests.test_directories)} exist — no files match naming conventions.`,
          "Name test files by the ecosystem convention so tests are discoverable.",
        );
      }
      return verdict(
        "Fail",
        "tests.files.total: 0 and no test directories.",
        "Add tests with descriptive names an agent can verify changes against.",
      );
    }
    if (t.avg_name_words != null && t.avg_name_words >= 3)
      return verdict("Pass", evidence);
    return verdict(
      "Partial",
      evidence,
      "Give tests descriptive names (behaviour + expectation) so a failure explains the broken contract.",
    );
  },
};

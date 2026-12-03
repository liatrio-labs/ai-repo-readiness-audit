import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "sensitive-data-care",

  needs: ["safe-passage.sensitive_data"],
  inputs: [
    "safe-passage.sensitive_data.app_count",
    "safe-passage.sensitive_data.apps",
    "safe-passage.sensitive_data.written_rules",
  ],
  score: ({ "safe-passage": { sensitive_data: sd } }) => {
    const pd = sd.apps.filter((a) => a.personal_data.length);
    const plural = (n) => (n === 1 ? "" : "s");
    if (!pd.length)
      return verdict(
        "N/A",
        `No personal-data fields in schema or model files across ${sd.app_count} app${plural(sd.app_count)}.`,
      );
    const rules = sd.written_rules[0];
    const scored = pd.map((a) => [
      a.dir,
      [
        a.redaction.length && "redaction",
        a.synthetic_data.length && "fake data",
        rules && "rules",
      ].filter(Boolean),
    ]);
    const first = pd[0].personal_data[0];
    const evidence =
      `${pd.length} app${plural(pd.length)} with personal data (e.g. ${first.path}:${first.line} ${first.field}); ` +
      `${list(
        scored.map(([dir, has]) => `${dir}: ${has.join("+") || "none"}`),
        2,
      )}${rules ? `; rules ${rules.file}:${rules.line}` : ""}.`;
    if (scored.every(([, has]) => has.length === 3))
      return verdict("Pass", evidence);
    return verdict(
      scored.some(([, has]) => has.length) ? "Partial" : "Fail",
      evidence,
      "Redact personal fields in logs, build test data with a faker library, and add a data-handling (PII) section to AGENTS.md.",
    );
  },
};

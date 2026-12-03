import { at, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "declared-configuration",

  needs: ["foundations.config"],
  score: ({ foundations: { config: c } }) => {
    if (c.code_var_count === 0) {
      const secrets = c.secret_var_count
        ? `; ${c.secret_var_count} secret-looking ones are Check env-only-configuration's`
        : "";
      return verdict(
        "N/A",
        `No app environment variables read in code (${c.files_scanned} source files scanned)${secrets}.`,
      );
    }
    const sources = [
      ...c.samples,
      ...c.doc_tables.map((t) => at(t.path, t.line)),
    ];
    if (!sources.length) {
      return verdict(
        "Fail",
        `${c.code_var_count} vars read in code (e.g. ${list(
          c.code_vars.map((v) => v.name),
          3,
        )}); no .env.example or variables table.`,
        "Commit a .env.example listing every variable the code reads, with safe defaults.",
      );
    }
    const missing = c.undeclared.map(
      (v) => `${v.name} (${at(v.file, v.line)})`,
    );
    const evidence =
      `${list(sources, 2)} declare ${c.code_var_count - c.undeclared_count}/${c.code_var_count} vars read in code` +
      `${missing.length ? `; missing ${list(missing, 2)}` : ""}.`;
    if (c.undeclared_count === 0) return verdict("Pass", evidence);
    return verdict(
      "Partial",
      evidence,
      `Add ${list(
        c.undeclared.map((v) => v.name),
        3,
      )} to ${sources[0].replace(/:\d+$/, "")}.`,
    );
  },
};

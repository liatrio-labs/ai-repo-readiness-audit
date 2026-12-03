import { at, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "env-only-configuration",

  needs: ["foundations.auth"],
  score: ({ foundations: { auth: a } }) => {
    const consumers = a.consumer_count
      ? `; ${a.consumer_count} for people installing the package left out (${at(a.consumer_steps[0].file, a.consumer_steps[0].line)})`
      : "";
    if (!a.step_count && !a.secret_var_count) {
      return verdict(
        "N/A",
        `No login or secret-file steps for developing the repo and no secret-looking variables read in code (${a.files_scanned} docs, scripts and CI files scanned)${consumers}.`,
      );
    }
    const name = (s) => (s.kind === "login" ? s.command : s.secret_file);
    const unbacked = a.steps.filter((s) => !s.env_path);
    const backed = a.steps.filter((s) => s.env_path);
    const parts = [];
    if (a.step_count) {
      parts.push(
        `${a.step_count - a.unbacked_count}/${a.step_count} login or secret-file steps have an env path`,
      );
      if (unbacked.length)
        parts.push(
          `none for ${list(
            unbacked.map((s) => `${name(s)} (${at(s.file, s.line)})`),
            2,
          )}`,
        );
      else
        parts.push(
          `e.g. ${list(
            backed.map(
              (s) =>
                `${name(s)} (${s.env_path === "inline" ? `inline at ${at(s.file, s.line)}` : `${s.env.name} at ${at(s.env.file, s.env.line)}`})`,
            ),
            2,
          )}`,
        );
    }
    if (a.secret_var_count) {
      const missing = a.undeclared_secret_vars.map(
        (v) => `${v.name} (${at(v.file, v.line)})`,
      );
      parts.push(
        `${a.secret_var_count - a.undeclared_secret_count}/${a.secret_var_count} secret-looking vars declared${missing.length ? `, missing ${list(missing, 2)}` : ""}`,
      );
    }
    const evidence = `${parts.join("; ")}${consumers}.`;
    if (!a.unbacked_count && !a.undeclared_secret_count)
      return verdict("Pass", evidence);
    const fixes = [];
    if (unbacked.length) {
      const s = unbacked[0];
      const more =
        a.unbacked_count > 1 ? ", and one for each other step listed" : "";
      fixes.push(
        s.alternatives.length
          ? `Document ${s.alternatives[0].replace(/\*$/, "<HOST>")} beside ${name(s)} (${at(s.file, s.line)})${more}, and read it in scripts`
          : `Replace ${name(s)} (${at(s.file, s.line)}) with a documented env var${more}`,
      );
    }
    if (a.undeclared_secret_count)
      fixes.push(
        `declare ${list(
          a.undeclared_secret_vars.map((v) => v.name),
          2,
        )} in .env.example`,
      );
    const fix = `${fixes.join("; ")}; have tooling warn, not crash, when an API is unreachable.`;
    const remediation = fix[0].toUpperCase() + fix.slice(1);
    if (a.unbacked_count === a.step_count && !a.secret_var_count)
      return verdict("Fail", evidence, remediation);
    return verdict("Partial", evidence, remediation);
  },
};

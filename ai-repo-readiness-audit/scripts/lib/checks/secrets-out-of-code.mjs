import { list, verdict } from "../verdicts/helpers.mjs";
import { sentence } from "./lib/evidence.mjs";
import { pathAt as at } from "./lib/evidence.mjs";

export const check = {
  id: "secrets-out-of-code",

  needs: ["safe-passage.secrets"],
  inputs: [
    "safe-passage.secrets.committed_files",
    "safe-passage.secrets.token_hits",
    "safe-passage.secrets.tracked_env_files",
    "safe-passage.secrets.env_ignored",
    "safe-passage.secrets.managers",
    "safe-passage.scan.truncated",
  ],
  score: ({ "safe-passage": { secrets: s, scan } }) => {
    const hits = [
      ...s.committed_files.map((f) => ({
        text: `${at(f)} (${f.kind})`,
        test: f.in_test_path,
      })),
      ...s.token_hits.map((h) => ({
        text: `${at(h)} (${h.type})`,
        test: h.in_test_path,
      })),
    ];
    if (hits.length) {
      const more =
        s.token_hit_count > s.token_hits.length
          ? `; ${s.token_hit_count} token hits`
          : "";
      const v = verdict(
        "Fail",
        `Committed secrets: ${list(
          hits.map((h) => h.text),
          2,
        )}${more}.`,
        "Remove the secret files and tokens, rotate those credentials (git history keeps them), and load secrets from a manager or CI secrets.",
      );
      return hits.every((h) => h.test) ? { ...v, confidence: "candidate" } : v;
    }
    const mgr = s.managers.length
      ? `secrets via ${list(
          s.managers.map((m) => `${m.name} (${m.path}:${m.line})`),
          2,
        )}`
      : null;
    const gaps = [
      s.tracked_env_files.length
        ? `tracked env files: ${list(s.tracked_env_files, 2)}`
        : null,
      s.env_ignored.ignored ? null : ".gitignore doesn't cover .env",
      mgr ? null : "no secrets manager, encrypted secrets or CI secret refs",
    ].filter(Boolean);
    const v = gaps.length
      ? verdict(
          "Partial",
          `No committed secret files or tokens; ${[...gaps, mgr].filter(Boolean).join("; ")}.`,
          sentence([
            s.tracked_env_files.length
              ? "untrack the env files (`git rm --cached`)"
              : null,
            s.env_ignored.ignored
              ? null
              : "add `.env*` (with `!.env.example`) to .gitignore",
            mgr
              ? null
              : "keep secrets in a manager (SOPS, Vault, a cloud secret store) or CI secrets",
          ]),
        )
      : verdict(
          "Pass",
          `No committed secret files or tokens; .env ignored at ${s.env_ignored.source}; ${mgr}.`,
        );
    return scan.truncated ? { ...v, confidence: "candidate" } : v;
  },
};

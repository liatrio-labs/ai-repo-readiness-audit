import { list, verdict } from "../verdicts/helpers.mjs";
import { harnessSlug, sandboxFix } from "./lib/sandbox.mjs";

export const check = {
  id: "agent-sandbox",

  needs: ["safe-passage.sandbox"],
  inputs: [
    "safe-passage.sandbox.claude",
    "safe-passage.sandbox.codex",
    "safe-passage.sandbox.gemini",
    "safe-passage.sandbox.devcontainer",
    "safe-passage.sandbox.docs",
    "safe-passage.sandbox.docker",
  ],
  score: ({ "safe-passage": { sandbox: s } }, ctx) => {
    const names = ["sandbox", "network", "credentials"];
    const dc = s.devcontainer;
    const docker = s.docker ?? [];
    const claudeOn = s.claude.filter((c) => c.sandbox_enabled);
    const enforced = claudeOn.some((c) => c.fail_if_unavailable);
    const levels = (h) => {
      const d = {
        sandbox: dc.configs.length ? "configured" : null,
        network: dc.firewall.length ? "configured" : null,
        credentials: null,
      };
      const set = (n, level) => {
        d[n] ??= level;
      };
      const slug = harnessSlug(h);
      if (slug === "claude") {
        // The Claude Code sandbox restricts network egress by default.
        if (claudeOn.length)
          for (const n of ["sandbox", "network"])
            set(n, enforced ? "configured" : "advisory");
        if (
          s.claude.some((c) => c.secret_deny_rules.length) &&
          !s.claude.some((c) => c.default_mode === "bypassPermissions")
        )
          set("credentials", "configured");
      } else if (slug === "codex" && s.codex) {
        const mode = s.codex.sandbox_mode;
        if (mode === "read-only" || mode === "workspace-write")
          set("sandbox", "configured");
        if (
          mode === "read-only" ||
          (mode === "workspace-write" && s.codex.network_access !== "true")
        )
          set("network", "configured");
      } else if (slug === "gemini" && s.gemini?.sandbox != null) {
        set("sandbox", "configured");
      }
      for (const n of names) if (s.docs[n].length) set(n, "documented");
      return d;
    };
    const met = (n, level) =>
      level === "configured" || (n === "credentials" && level === "documented");
    const per = (ctx.harnesses ?? ["claude-code"]).map((h) => [h, levels(h)]);
    const tag = { advisory: " (advisory)", documented: " (docs only)" };
    const found = [
      dc.configs.length
        ? `devcontainer ${dc.configs[0]}${dc.firewall.length ? ` + ${dc.firewall[0]}` : ""}`
        : null,
      ...s.claude
        .filter((c) => c.sandbox_enabled || c.secret_deny_rules.length)
        .map(
          (c) =>
            `${c.path} sandbox ${c.sandbox_enabled}${c.sandbox_enabled && !c.fail_if_unavailable ? " without failIfUnavailable" : ""}, ${c.secret_deny_rules.length} secret deny rules`,
        ),
      s.codex?.sandbox_mode
        ? `codex sandbox_mode ${s.codex.sandbox_mode}`
        : null,
      s.gemini?.sandbox ? `gemini sandbox ${s.gemini.sandbox}` : null,
      ...names
        .filter((n) => s.docs[n].length)
        .map((n) => `${n} doc ${s.docs[n][0].file}:${s.docs[n][0].line}`),
    ].filter(Boolean);
    const missing = per
      .map(([h, d]) => [
        h,
        names.filter((n) => !met(n, d[n])).map((n) => `${n}${tag[d[n]] ?? ""}`),
      ])
      .filter(([, m]) => m.length);
    const evidence =
      (found.length
        ? list(found, 2)
        : "No sandbox, egress limit, secret deny rule or written approach") +
      (missing.length
        ? `; missing: ${list(
            missing.map(([h, m]) => `${h} ${m.join("/")}`),
            2,
          )}`
        : "") +
      ".";
    if (!missing.length) return verdict("Pass", evidence);
    const any = per.some(([, d]) => names.some((n) => d[n]));
    return verdict(any ? "Partial" : "Fail", evidence, sandboxFix(per, docker));
  },
};

import { isClaude, list, verdict } from "../../verdicts/helpers.mjs";

export const DROP_CLAUDE =
  "Claude Code v2.1.277+ reads AGENTS.md when there's no CLAUDE.md";
export function scoreSetup(s, harnesses) {
  const claude = harnesses.some(isClaude);
  const others = harnesses.filter((h) => !isClaude(h));
  const files = s.claude.map((c) => c.path);
  const out = (status, short, evidence, remediation = null) => ({
    ...verdict(status, evidence, remediation),
    short,
  });
  switch (s.kind) {
    case "none":
      return out(
        "Fail",
        "no AGENTS.md",
        "No AGENTS.md or CLAUDE.md.",
        "Create AGENTS.md with the agent instructions.",
      );
    case "agents_only":
      if (s.hidden_by && claude) {
        return out(
          "Fail",
          `hidden by ${s.hidden_by}`,
          `${s.agents} is hidden from Claude Code by ${s.hidden_by}, which it reads instead.`,
          `Move ${s.hidden_by} into the root AGENTS.md and delete it, so Claude Code reads each AGENTS.md.`,
        );
      }
      if (s.canonical)
        return out(
          "Pass",
          "AGENTS.md only",
          `${s.agents} is the only instruction file.`,
        );
      return out(
        "Partial",
        `named ${s.agents}`,
        `The only instruction file is ${s.agents}; harnesses look for AGENTS.md, which case-sensitive filesystems miss.`,
        `Rename ${s.agents} to AGENTS.md.`,
      );
    case "linked": {
      const how = s.claude
        .map((c) =>
          c.via === "symlink"
            ? `${c.path} is a symlink to AGENTS.md`
            : c.via === "agents_symlink"
              ? `${s.agents} is a symlink to ${c.path}`
              : `${c.path} only imports AGENTS.md`,
        )
        .join("; ");
      const fix = s.claude.some((c) => c.via === "agents_symlink")
        ? `Make ${s.agents} the real file (move ${list(files, 2)} into it) and delete ${list(files, 2)}; ${DROP_CLAUDE}.`
        : `Delete ${list(files, 2)}; ${DROP_CLAUDE}.`;
      return out(
        "Partial",
        "CLAUDE.md only links",
        `${how}; AGENTS.md alone is enough: ${DROP_CLAUDE}.`,
        fix,
      );
    }
    case "claude_only": {
      const fix = `Rename ${files[0]} to AGENTS.md, so every harness reads it.`;
      if (claude && !others.length)
        return out(
          "Partial",
          "CLAUDE.md only",
          `Only ${list(files, 2)}, and Claude Code is the only harness.`,
          fix,
        );
      return out(
        "Fail",
        "CLAUDE.md only",
        `Only ${list(files, 2)}, which ${list(others, 2)} ${others.length > 1 ? "don't" : "doesn't"} read.`,
        fix,
      );
    }
    case "import_extra": {
      const c = s.claude.find((x) => x.role === "import_extra");
      return out(
        "Fail",
        "CLAUDE.md adds lines",
        `${c.path}:${c.import_line} imports AGENTS.md and adds ${c.extra_count} line${c.extra_count === 1 ? "" : "s"} of its own (${c.path}:${c.extra_lines.join(", ")}).`,
        `Move ${c.path}'s own lines into AGENTS.md and delete ${c.path}.`,
      );
    }
    default: {
      const c = s.claude.find((x) => x.role === "unlinked");
      const evidence = c.is_copy
        ? `${c.path} is a copy of ${s.agents}, which drifts.`
        : `${s.agents} and ${c.path} aren't linked, so harnesses read different instructions.`;
      return out(
        "Fail",
        c.is_copy ? "CLAUDE.md is a copy" : "CLAUDE.md not linked",
        evidence,
        `Merge ${c.path} into ${s.agents} and delete ${c.path}.`,
      );
    }
  }
}

export function scorePackages(rows, harnesses, label, unlisted = 0) {
  const scored = rows.map((r) => ({ dir: r.dir, ...scoreSetup(r, harnesses) }));
  const bad = scored.filter((r) => r.status !== "Pass");
  const total = scored.length + unlisted;
  const passed = total - bad.length;
  const evidence = `${label}; ${passed}/${total} packages pass${
    bad.length
      ? `; ${list(
          bad.map((r) => `${r.dir} (${r.short})`),
          2,
        )}`
      : ""
  }.`;
  if (!bad.length) return verdict("Pass", evidence);
  const status =
    passed === 0 && bad.every((r) => r.status === "Fail") ? "Fail" : "Partial";
  return verdict(
    status,
    evidence,
    `Give each package listed in Evidence an AGENTS.md and no CLAUDE.md (${bad[0].dir}: ${bad[0].remediation})`,
  );
}

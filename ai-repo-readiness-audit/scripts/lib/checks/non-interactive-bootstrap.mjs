import { at, q, list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "non-interactive-bootstrap",

  needs: ["foundations.bootstrap", "foundations.workspace"],
  inputs: [
    "foundations.bootstrap",
    "foundations.workspace.toolchain",
    "foundations.workspace.devcontainer",
    "foundations.workspace.containers",
    "foundations.run_path.best",
  ],
  score: ({ foundations: { bootstrap: b, workspace: w, run_path: rp } }) => {
    const fix =
      "Add script/setup that installs the toolchain with no prompts (-y flags, no logins or read -p), name it in the README and call it from a cloud-agent config (e.g. a SessionStart hook).";
    const native = b.entries.filter((e) => !e.docker);
    const usable = native.filter((e) =>
      e.cloud_agent ? e.calls_setup.length : e.named_by.length,
    );
    const where = (e) =>
      e.cloud_agent
        ? at(e.path, e.line)
        : `${at(e.path, e.line)}, named at ${at(e.named_by[0].file, e.named_by[0].line)}`;
    const prompt = (e) =>
      `${e.label} prompts (${e.markers
        .map((m) => `${q(m.marker)} at ${at(m.file, m.line)}`)
        .slice(0, 2)
        .join(", ")})`;
    if (usable.length) {
      const flagged = usable.filter((e) => e.markers.length);
      if (!flagged.length) {
        const full = usable.find((e) => !e.missing.length && !e.mac_only);
        if (full)
          return verdict(
            "Pass",
            `No prompts in ${list(
              usable.map((e) => `${e.label} (${where(e)})`),
              2,
            )}.`,
          );
        const mac = usable.find((e) => e.mac_only);
        if (mac) {
          const m = mac.mac_only;
          return verdict(
            "Partial",
            `macOS-only setup: ${mac.label} (${where(mac)}) installs only with brew (${at(m.file, m.line)}${m.text ? ` ${q(m.text)}` : ""}) and never checks the OS; cloud agents run Linux.`,
            `Branch ${mac.label} on the OS (uname or $OSTYPE) and install with apt-get -y (or the toolchain's own installer) on Linux.`,
          );
        }
        const e = usable.reduce((m, x) =>
          x.missing.length < m.missing.length ? x : m,
        );
        return {
          ...verdict(
            "Partial",
            `${e.label} (${where(e)}) installs ${e.installs.length ? list(e.installs, 4) : "no detected toolchain"}, not ${list(e.missing, 4)} (inventory.ecosystems.detected).`,
            `Install ${list(e.missing, 4)} in ${e.label} too, with no prompts.`,
          ),
          confidence: "candidate",
        };
      }
      const v = verdict(
        "Partial",
        `${list(flagged.map(prompt), 1)}; a cloud agent has no terminal to answer.`,
        `Make ${flagged[0].label} non-interactive: add -y / --yes, drop interactive logins (use a token from the environment) and read -p prompts.`,
      );
      return flagged.every((e) => e.guarded)
        ? {
            ...v,
            evidence: `${v.evidence.slice(0, -1)}; the script checks for a terminal or CI, so confirm the prompt is skipped headless.`,
            confidence: "candidate",
          }
        : v;
    }
    const unnamed = native.filter((e) => !e.cloud_agent);
    if (unnamed.length) {
      const e = unnamed[0];
      return verdict(
        "Partial",
        `${e.label} (${at(e.path, e.line)}) installs the toolchain, but no README, dev guide, AGENTS.md or cloud-agent config names it${e.markers.length ? `; ${prompt(e)}` : ""}.`,
        `Name ${e.label} in the README's setup steps and call it from a cloud-agent config, such as a SessionStart hook in .claude/settings.json.`,
      );
    }
    if (native.length) {
      const e = native[0];
      return verdict(
        "Partial",
        `Setup lives only in ${list(
          native.map((x) => `${x.label} (${at(x.path, x.line)})`),
          2,
        )}, which ${native.length > 1 ? "call" : "calls"} no tracked setup script or setup target; other harnesses can't call it${e.markers.length ? `; ${prompt(e)}` : ""}.`,
        `Move the install steps into script/setup (no prompts), call it from ${e.label} and name it in the README.`,
      );
    }
    if (!w.toolchain.length)
      return verdict(
        "N/A",
        "No manifests, build files or source files in a known language (inventory.ecosystems.detected: []).",
      );
    const inDocker = b.entries.filter((e) => e.docker);
    const docker = [
      ...inDocker.map((e) => `${e.label} (${at(e.path, e.line)})`),
      ...[...w.devcontainer, ...w.containers].filter(
        (p) => !inDocker.some((e) => e.path === p),
      ),
    ];
    if (docker.length)
      return verdict(
        "Partial",
        `Setup only through Docker (${list(docker, 2)}); no setup script or cloud-agent config runs it outside a container.`,
        fix,
      );
    const step = rp?.best?.steps?.[0];
    if (step)
      return verdict(
        "Fail",
        `Setup only as documented commands (${at(rp.best.path, step.line)} ${q(step.command)}); no tracked setup script, setup target or cloud-agent config.`,
        fix,
      );
    return verdict(
      "Fail",
      `Toolchain ${list(w.toolchain, 3)} but no setup script, setup target, cloud-agent config or documented setup steps.`,
      fix,
    );
  },
};

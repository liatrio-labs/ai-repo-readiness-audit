import { list, verdict } from "../verdicts/helpers.mjs";
import {
  SKILL_DIRS,
  PLUGIN_HARNESSES,
  PLUGIN_SETTINGS,
  skillHarness,
} from "../verdicts/harness-facts.mjs";

const CLAUDE_LINK = "ln -s ../.agents/skills .claude/skills";

const verbs = (hs, one, many) => `${list(hs, 3)} ${hs.length > 1 ? many : one}`;

function targetHarnesses(ctx, inventory) {
  const suggested = inventory?.harness_files?.suggested_harnesses;
  const named =
    ctx.harnesses ?? (suggested?.length ? suggested : ["claude-code", "other"]);
  const targets = [...new Set(named.map(skillHarness))].filter(
    (h) => SKILL_DIRS[h],
  );
  return { named, targets };
}

function submoduleReads(h, sub) {
  return SKILL_DIRS[h].some(
    (d) => sub === d || sub.startsWith(`${d}/`) || sub.endsWith(`/${d}`),
  );
}

function scoreSubmodulesOnly(s, targets) {
  const missed = targets.filter(
    (h) => !s.submodules.some((sub) => submoduleReads(h, sub)),
  );
  return {
    ...verdict(
      "N/A",
      `No committed skill packages here, but ${list(s.submodules, 2)} ${s.submodules.length > 1 ? "are submodules" : "is a submodule"} in a skills folder${missed.length ? `; ${verbs(missed, "doesn't", "don't")} read that folder` : ""}. Confirm each targeted harness can find its skills.`,
    ),
    confidence: "candidate",
  };
}

function pluginSettingFile(h) {
  return Object.keys(PLUGIN_SETTINGS).find((f) =>
    PLUGIN_SETTINGS[f].includes(h),
  );
}

function scoreRemotePluginsOnly(s, targets, named) {
  if (!targets.length)
    return verdict(
      "N/A",
      `No targeted agent tool loads skills (${list(named, 3)}).`,
    );
  const readers = new Set(
    s.remote_plugins.flatMap((p) => PLUGIN_SETTINGS[p.source] ?? []),
  );
  const missed = targets.filter((h) => !readers.has(h));
  const enabled = `${list(
    s.remote_plugins.map((p) => `${p.plugin} (${p.source})`),
    2,
  )} ${s.remote_plugins.length > 1 ? "are" : "is"} enabled`;
  if (!missed.length)
    return {
      ...verdict(
        "Pass",
        `No committed skill packages, but ${enabled} where every targeted harness reads it. Confirm the plugin ships skills.`,
      ),
      confidence: "candidate",
    };
  const files = missed.map(pluginSettingFile).filter(Boolean);
  return {
    ...verdict(
      "Fail",
      `No committed skill packages, but ${enabled}; ${verbs(missed, "doesn't", "don't")} read that file. Confirm the plugin ships skills.`,
      `${files.length ? `Enable the plugin in ${list([...new Set(files)], 3)} too, or commit` : "Commit"} its skills to .agents/skills${missed.includes("claude-code") ? ` and link .claude/skills to it (${CLAUDE_LINK})` : ""}.`,
    ),
    confidence: "candidate",
  };
}

function scoreNoPackages(s, targets, named) {
  if (s.submodules?.length) return scoreSubmodulesOnly(s, targets);
  if (s.remote_plugins?.length)
    return scoreRemotePluginsOnly(s, targets, named);
  return verdict(
    "N/A",
    "No committed skill packages for an agent tool to find.",
  );
}

function skillUnits(r) {
  const pluginPkgs = new Set(
    r.plugins.filter((p) => p.kinds.length).flatMap((p) => p.packages),
  );
  const folderPkgs = new Set(Object.values(r.folders).flat());
  const loose = r.packages.filter(
    (p) => !pluginPkgs.has(p) && !folderPkgs.has(p),
  );
  const copies = (r.copies ?? []).filter((g) =>
    g.every((p) => r.packages.includes(p)),
  );
  const unit = new Map(
    copies.flatMap((g, i) => g.map((p) => [p, `copy ${i}`])),
  );
  const key = (p) => unit.get(p) ?? p;
  const members = new Map();
  for (const p of r.packages.filter((p) => !loose.includes(p)))
    members.set(key(p), [...(members.get(key(p)) ?? []), p]);
  return {
    pluginPkgs,
    loose,
    copies,
    unit,
    key,
    members,
    skills: [...members.keys()],
  };
}

function harnessRows(targets, r, pluginPkgs, key, skills) {
  return targets.map((h) => {
    const seen = new Set(
      [
        ...SKILL_DIRS[h].flatMap((d) => r.folders[d] ?? []),
        ...(PLUGIN_HARNESSES.has(h) ? [...pluginPkgs] : []),
      ].map(key),
    );
    return { h, missing: skills.filter((k) => !seen.has(k)) };
  });
}

function isStandardPath(p, shared, configured) {
  return (
    /(^|\/)\.agents\/skills\/[^/]+$/.test(p) ||
    shared.has(p) ||
    configured.some((c) => p.startsWith(`${c}/`))
  );
}

function offStandardSkills(skills, members, unit, shared, configured) {
  return skills.filter(
    (k) =>
      !unit.has(members.get(k)[0]) &&
      !members.get(k).every((p) => isStandardPath(p, shared, configured)),
  );
}

function folderFixForHarness(h) {
  return SKILL_DIRS[h].includes(".agents/skills")
    ? ".agents/skills"
    : SKILL_DIRS[h][0];
}

function pushFolderFixes(fixes, hs, ctx) {
  const { skills, members, inPlugin, standard } = ctx;
  if (hs.includes("claude-code"))
    fixes.push(
      `For Claude Code, ${skills.filter((k) => !inPlugin(k)).every((k) => members.get(k).every(standard)) ? "link .claude/skills to .agents/skills" : "move the skills to .agents/skills and link .claude/skills to it"} (${CLAUDE_LINK}).`,
    );
  const others = hs.filter((h) => h !== "claude-code");
  const viaAgents = others.filter((h) =>
    SKILL_DIRS[h].includes(".agents/skills"),
  );
  if (viaAgents.length)
    fixes.push(
      `Move the skills to .agents/skills, which ${verbs(viaAgents, "reads", "read")}.`,
    );
  for (const h of others.filter((x) => !viaAgents.includes(x)))
    fixes.push(`Link ${SKILL_DIRS[h][0]} to .agents/skills for ${h}.`);
}

function pushPluginFixes(fixes, hs) {
  const dirs = [...new Set(hs.map(folderFixForHarness))];
  fixes.push(
    `${verbs(hs, "doesn't", "don't")} load plugins: symlink the plugin's skills into ${list(dirs, 3)}.`,
  );
}

function shortHarnessFixes(fixes, short, ctx) {
  const { inPlugin } = ctx;
  for (const plugin of [false, true]) {
    const hs = short
      .filter((x) => x.missing.some((k) => inPlugin(k) === plugin))
      .map((x) => x.h);
    if (!hs.length) continue;
    if (!plugin) pushFolderFixes(fixes, hs, ctx);
    else pushPluginFixes(fixes, hs);
  }
}

function offPathFixes(fixes, off, inPlugin, r, claude) {
  if (off.some((k) => !inPlugin(k)))
    fixes.push(
      `Move the skills to .agents/skills, the folder most harnesses read${claude ? `, and link .claude/skills to it (${CLAUDE_LINK})` : ""}.`,
    );
  if (off.some(inPlugin)) {
    const claudeManifest = r.plugins.some(
      (p) =>
        p.kinds.includes(".claude-plugin") && !p.kinds.includes("plugin.json"),
    );
    fixes.push(
      `Add an Agent Plugins plugin.json at the plugin root${claudeManifest ? "; if .claude-plugin/plugin.json holds only metadata, make it a symlink to that file" : ""}.`,
    );
  }
}

function buildFixes(ctx) {
  const { copies, rows, inPlugin, off, r, claude } = ctx;
  const fixes = [];
  if (copies.length)
    fixes.push(
      `Keep one copy of each skill in .agents/skills and replace the others with links${claude ? ` (${CLAUDE_LINK})` : ""}.`,
    );
  const short = rows.filter((x) => x.missing.length);
  shortHarnessFixes(fixes, short, ctx);
  if (!short.length && !copies.length && off.length)
    offPathFixes(fixes, off, inPlugin, r, claude);
  return { fixes, short };
}

function reachEvidence(parts) {
  const { n, rows, copies, short, off, offPaths, looseNote } = parts;
  return (
    `${n} skill${n > 1 ? "s" : ""}; found by ${rows.map((x) => `${x.h} ${n - x.missing.length}/${n}`).join(", ")}.` +
    (copies.length
      ? ` Copied, not linked: ${list(
          copies.map((g) => g.join(" and ")),
          2,
        )}.`
      : "") +
    (!short.length && !copies.length && off.length
      ? ` Not in .agents/skills or an Agent Plugins plugin: ${list(offPaths, 2)}.`
      : "") +
    looseNote
  );
}

function reachStatus(short, copies, off) {
  if (short.length || copies.length) return "Fail";
  if (off.length) return "Partial";
  return "Pass";
}

function scorePackages(r, targets, d) {
  const { pluginPkgs, loose, copies, unit, key, members, skills } =
    skillUnits(r);
  const looseNote = loose.length
    ? ` Outside every skills folder and plugin: ${list(loose, 2)}.`
    : "";
  const looseFix = loose.length
    ? ` If agents here should use ${list(loose, 2)}, move ${loose.length > 1 ? "them" : "it"} to .agents/skills.`
    : "";
  const n = skills.length;
  if (!n) {
    return {
      ...verdict(
        "Fail",
        `No skill package is in a skills folder or plugin.${looseNote}`,
        looseFix.trim(),
      ),
      confidence: "candidate",
    };
  }
  const rows = harnessRows(targets, r, pluginPkgs, key, skills);
  const inPlugin = (k) => members.get(k).some((p) => pluginPkgs.has(p));
  const shared = new Set(
    r.plugins
      .filter((p) => p.kinds.includes("plugin.json"))
      .flatMap((p) => p.packages),
  );
  const configured = d?.configured_paths ?? [];
  const standard = (p) => isStandardPath(p, shared, configured);
  const off = offStandardSkills(skills, members, unit, shared, configured);
  const claude = targets.includes("claude-code");
  const { fixes, short } = buildFixes({
    copies,
    rows,
    skills,
    members,
    inPlugin,
    off,
    r,
    claude,
    standard,
  });
  const offPaths = off.flatMap((k) => members.get(k));
  const evidence = reachEvidence({
    n,
    rows,
    copies,
    short,
    off,
    offPaths,
    looseNote,
  });
  const status = reachStatus(short, copies, off);
  const v = verdict(
    status,
    evidence,
    status === "Pass"
      ? looseFix.trim() || null
      : (fixes.join(" ") + looseFix).trim(),
  );
  return loose.length ? { ...v, confidence: "candidate" } : v;
}

export const check = {
  id: "skills-in-every-harness",

  needs: ["skills_directory.shipped"],
  inputs: [
    "skills_directory.shipped.reach",
    "skills_directory.shipped.submodules",
    "skills_directory.shipped.remote_plugins",
    "skills_directory.agents_skills_dir.configured_paths",
    "inventory.harness_files.suggested_harnesses",
  ],
  score: (
    { skills_directory: { shipped: s, agents_skills_dir: d }, inventory },
    ctx,
  ) => {
    const r = s.reach;
    const { named, targets } = targetHarnesses(ctx, inventory);
    if (!r?.packages?.length) return scoreNoPackages(s, targets, named);
    if (!targets.length)
      return verdict(
        "N/A",
        `No targeted agent tool loads skills (${list(named, 3)}).`,
      );
    return scorePackages(r, targets, d);
  },
};

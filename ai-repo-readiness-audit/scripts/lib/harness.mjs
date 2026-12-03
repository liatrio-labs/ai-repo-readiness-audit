import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { createRunContext, runWithContext } from "./runtime/context.mjs";
import {
  configureRemoteWorkflows,
  getEngineCommit,
  getHeadCommit,
  getRepoIdentity,
  ignoreTrackedPaths,
  trackedFiles,
} from "./detectors/utils.mjs";
import { CONFIG_FILE, appliedConfig } from "./config.mjs";
import {
  checkAgentsMd,
  checkClaudeMd,
  agentsMdReferences,
  agentsMdHygiene,
  agentsMdSignals,
  rootInstructionSetup,
  selectBriefing,
} from "./detectors/agents-md.mjs";
import {
  detectSkillPackages,
  checkSkillsDir,
  enrichSkillsWithVcs,
  skillPackageFacts,
} from "./detectors/skills.mjs";
import { engineCopies } from "./detectors/not-source.mjs";
import {
  detectSpecs,
  planningMentions,
  planningReadOrder,
  trackedSpecFiles,
} from "./detectors/specs.mjs";
import {
  buildDocumentationSet,
  classifyDocs,
  docRefDirs,
  docSignals,
} from "./detectors/docs.mjs";
import { buildGuardrails } from "./detectors/guardrails.mjs";
import { buildSecurityGates } from "./detectors/security.mjs";
import { detectMcp } from "./detectors/mcp.mjs";
import { buildCiAccess } from "./detectors/ci-access.mjs";
import { detectCodeReview } from "./detectors/code-review.mjs";
import { detectOnline, isGitHubHost } from "./detectors/online.mjs";
import { remoteWorkflowReader } from "./detectors/remote-workflows.mjs";
import { buildVerdicts, unattendedAnswers } from "./verdicts.mjs";
import { CHECKS } from "./checks.mjs";
import { buildInventory } from "./detectors/inventory.mjs";
import { readSkillVersion } from "./skill-version.mjs";
import { buildFoundations, buildVsCi } from "./foundations.mjs";
import { buildWayfinding, lintConventions } from "./wayfinding.mjs";
import { buildTightLoops, lintSuppressions } from "./tight-loops.mjs";
import { buildSafePassage } from "./safe-passage.mjs";
import { buildHandoff } from "./handoff.mjs";
import { buildMomentum } from "./momentum.mjs";
import { armOf } from "./arm-phases.mjs";
import { answerDiscrepancies } from "./answer-checks.mjs";
import { gitHistory, isShallow } from "./detectors/history.mjs";

function planningFacts(briefing, specs, imports) {
  const tracked = trackedFiles();
  const importPaths = imports
    .map((x) => (typeof x === "string" ? x : x?.path))
    .filter(Boolean);
  const files = [
    briefing.file,
    ...importPaths,
    "AGENTS.md",
    "CLAUDE.md",
    ...planningReadOrder(tracked),
  ].filter((f) => f && tracked.includes(f));
  const { mentions, files_read, files_unread } = planningMentions(
    files,
    specs.root,
  );
  return {
    planning_mentions: mentions,
    planning_files_read: files_read,
    planning_files_unread: files_unread,
  };
}

function repoFirstCommitIso() {
  const git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  try {
    if (isShallow()) return null;
    const dates = git(
      "rev-list",
      "--max-parents=0",
      "--format=%cI",
      "--no-commit-header",
      "HEAD",
    )
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    return dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  } catch {
    return null;
  }
}

export function assertDetectorOrder(detectors) {
  const provided = new Set();
  for (const detector of detectors) {
    for (const need of detector.needs) {
      const ok = [...provided].some(
        (key) => key === need || need.startsWith(`${key}.`),
      );
      if (!ok)
        throw new Error(
          `detector ${detector.id} needs ${need} before any detector provides it`,
        );
    }
    for (const key of detector.provides) provided.add(key);
  }
}

export const DETECTORS = [
  {
    id: "ignore-config",
    provides: [],
    needs: [],
    run(input) {
      ignoreTrackedPaths([CONFIG_FILE, input.config.path]);
    },
  },
  {
    id: "instruction-files",
    provides: ["agents_md", "claude_md"],
    needs: [],
    run(_input, box) {
      box.agents = checkAgentsMd();
      box.claude = checkClaudeMd(box.agents.actual_name);
    },
  },
  {
    id: "inventory",
    provides: ["inventory"],
    needs: [],
    run(_input, box) {
      box.inventory = buildInventory();
    },
  },
  {
    id: "briefing",
    provides: ["briefing"],
    needs: ["agents_md", "claude_md", "inventory"],
    run(input, box) {
      const suggested = box.inventory.harness_files?.suggested_harnesses ?? [];
      const [harnesses, harnessSource] = input.answers.harnesses
        ? [input.answers.harnesses, "answers"]
        : suggested.length
          ? [suggested, "repo config"]
          : [["claude-code"], "default"];
      box.briefing = selectBriefing(
        rootInstructionSetup(box.agents, box.claude),
        harnesses,
        harnessSource,
      );
      box.repoIdentity = getRepoIdentity();
    },
  },
  {
    id: "specs",
    provides: ["specs"],
    needs: [],
    run(input, box) {
      box.specs = detectSpecs(input.config.paths);
    },
  },
  {
    id: "skills",
    provides: ["skill_packages", "skills_directory"],
    needs: [],
    run(input, box) {
      box.skillPackages = enrichSkillsWithVcs(
        detectSkillPackages({ skills: input.config.paths.skills }),
      );
      box.skillsDir = checkSkillsDir({ skills: input.config.paths.skills });
    },
  },
  {
    id: "documentation",
    provides: ["documentation_set", "doc_classification"],
    needs: ["briefing", "specs", "skill_packages"],
    run(input, box) {
      box.docSet = buildDocumentationSet(
        box.briefing.file,
        box.specs,
        box.skillPackages ?? [],
        input.config.paths,
      );
    },
  },
  {
    id: "remote-workflows",
    provides: ["guardrails.ci_workflows.remote_workflows"],
    needs: [],
    run(input, box) {
      const remoteDir = input.remoteDir;
      const repoIdentity = box.repoIdentity;
      configureRemoteWorkflows(
        remoteWorkflowReader({
          dir: remoteDir ? resolve(input.startDir, remoteDir) : null,
          online: input.online,
          host:
            repoIdentity?.host && isGitHubHost(repoIdentity.host)
              ? repoIdentity.host
              : "github.com",
        }),
      );
    },
  },
  {
    id: "guardrails",
    provides: ["guardrails"],
    needs: ["briefing"],
    run(input, box) {
      box.guardrails = buildGuardrails(box.briefing.file, {
        paths: input.config.paths,
      });
    },
  },
  {
    id: "lint-suppressions",
    provides: ["guardrails.lint_suppressions"],
    needs: ["guardrails"],
    run(_input, box) {
      box.guardrails.lint_suppressions = lintSuppressions();
    },
  },
  {
    id: "mcp",
    provides: ["mcp"],
    needs: ["briefing"],
    run(input, box) {
      box.mcp = detectMcp(box.briefing.file, input.config.paths);
    },
  },
  {
    id: "shared-gates",
    provides: ["security_gates", "ci_access", "code_review", "online"],
    needs: ["guardrails"],
    run(input, box) {
      const guardrails = box.guardrails;
      const brief = box.briefing.file;
      box.securityGates = buildSecurityGates(
        guardrails.pre_commit,
        guardrails.ci_workflows,
        { paths: input.config.paths },
      );
      box.ciAccess = buildCiAccess(
        brief,
        guardrails.ci_workflows,
        box.mcp ?? null,
        input.config.paths,
      );
      box.codeReview = detectCodeReview(guardrails.ci_workflows, brief, {
        codeowners: input.config.paths.codeowners,
      });
      box.onlineFacts = detectOnline(box.repoIdentity, input.online);
    },
  },
];

function openFacts(input, box) {
  const docSet = box.docSet ?? null;
  const docSetPaths = docSet ? docSet.files.map((f) => f.path) : [];
  const brief = box.briefing.file;
  const agents = box.agents;
  const claude = box.claude;
  const specs = box.specs;
  const out = {
    schema_version: input.schemaVersion,
    // Wall clock. Check skills-versioned measures staleness from this, not from
    // SOURCE_DATE_EPOCH (build shells such as Nix set that to 1980).
    generated_at: new Date().toISOString(),
    repo_root: input.root,
    git_repo: true,
    host_platform: process.platform,
    repo_identity: box.repoIdentity,
    target_commit: getHeadCommit(),
    engine_commit: getEngineCommit(input.scriptPath),
    skill_version: readSkillVersion(
      join(input.scriptPath, "..", "..", "SKILL.md"),
    ),
    repo_first_commit_iso: repoFirstCommitIso(),
    git_history: gitHistory(),
    answers: input.answers,
    answer_sources: input.answerSources,
    config: input.config,
    config_save: input.configSave,
    inventory: box.inventory,
    agents_md: agents,
    claude_md: claude,
    briefing: box.briefing,
    specs: {
      ...specs,
      excluded_files_count: docSet ? docSet.spec_excluded_count : null,
      ...trackedSpecFiles(specs, input.config.paths, trackedFiles()),
      ...planningFacts(box.briefing, specs, [
        ...(agents?.imports ?? []),
        ...(claude?.imports ?? []),
      ]),
    },
    skill_packages: skillPackageFacts(box.skillPackages ?? [], {
      engineDirs: engineCopies(),
      excludedFilesCount: docSet ? docSet.skill_excluded_count : null,
    }),
    skills_directory: box.skillsDir ?? null,
    documentation_set: docSet,
    doc_classification: docSet
      ? classifyDocs(docSet.files, input.config.paths)
      : null,
    agents_md_references: agentsMdReferences(
      brief,
      docSetPaths,
      box.repoIdentity,
      docRefDirs(input.config.paths),
    ),
    agents_md_hygiene: agentsMdHygiene(brief),
    mcp: box.mcp ?? null,
    guardrails: box.guardrails,
    security_gates: box.securityGates ?? null,
    ci_access: box.ciAccess ?? null,
    code_review: box.codeReview ?? null,
    online: box.onlineFacts ?? null,
  };
  return out;
}

const LATE_DETECTORS = [
  {
    id: "signals",
    provides: ["agents_md_signals", "doc_signals", "lint_conventions"],
    needs: ["inventory", "briefing", "documentation_set"],
    run(_input, box) {
      const out = box.out;
      out.agents_md_signals = agentsMdSignals({ ...out, mcp: box.mcp ?? null });
      out.doc_signals = { ...docSignals(out), build_ci: buildVsCi(out) };
      out.lint_conventions = lintConventions();
    },
  },
  {
    id: "tight-loops",
    provides: ["tight-loops", "foundations.start_commands"],
    needs: ["guardrails", "inventory"],
    run(_input, box) {
      box.everyStart = [];
      box.tight = buildTightLoops(box.out, box.everyStart);
    },
  },
  {
    id: "foundations",
    provides: ["foundations"],
    needs: ["tight-loops"],
    run(_input, box) {
      const starts = (box.tight?.apps ?? []).flatMap(
        (a) => a.run.start_commands,
      );
      const library =
        Boolean(box.tight?.apps?.length) &&
        box.tight.apps.every(
          (a) => !a.run.entry_points.length && !a.run.start_commands.length,
        );
      box.out.foundations = {
        ...buildFoundations(box.out, box.everyStart ?? [], library),
        start_commands: starts,
      };
    },
  },
  {
    id: "wayfinding",
    provides: ["wayfinding"],
    needs: ["inventory", "briefing"],
    run(_input, box) {
      box.out.wayfinding = buildWayfinding(box.out);
    },
  },
  {
    id: "tight-loops-assign",
    provides: ["tight-loops"],
    needs: ["tight-loops"],
    run(_input, box) {
      box.out["tight-loops"] = box.tight;
    },
  },
  {
    id: "safe-passage",
    provides: ["safe-passage"],
    needs: ["guardrails", "inventory"],
    run(_input, box) {
      box.out["safe-passage"] = buildSafePassage(box.out);
    },
  },
  {
    id: "handoff",
    provides: ["handoff"],
    needs: ["inventory"],
    run(_input, box) {
      box.out.handoff = buildHandoff(box.out);
    },
  },
  {
    id: "momentum",
    provides: ["momentum"],
    needs: ["guardrails", "tight-loops"],
    run(_input, box) {
      box.out.momentum = buildMomentum(box.out);
    },
  },
  {
    id: "verdicts",
    provides: [
      "arm_map",
      "verdicts",
      "unattended",
      "answer_discrepancies",
      "config_applied",
    ],
    needs: [],
    run(input, box) {
      const out = box.out;
      out.arm_map = Object.fromEntries(CHECKS.map((c) => [c.id, armOf(c.id)]));
      out.verdicts = buildVerdicts(out, input.answers);
      out.unattended = input.unattended
        ? { trigger: input.trigger, ...unattendedAnswers(out) }
        : null;
      out.answer_discrepancies = answerDiscrepancies(out);
      out.config_applied = appliedConfig(out);
    },
  },
];

assertDetectorOrder([...DETECTORS, ...LATE_DETECTORS]);

export function gatherFacts(input) {
  const ctx = createRunContext();
  return runWithContext(ctx, () => {
    const box = {};
    for (const detector of DETECTORS) detector.run(input, box);
    box.out = openFacts(input, box);
    for (const detector of LATE_DETECTORS) detector.run(input, box);
    return box.out;
  });
}

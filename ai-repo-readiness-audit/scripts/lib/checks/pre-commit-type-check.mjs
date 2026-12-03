import { q, list, verdict } from "../verdicts/helpers.mjs";
import {
  TYPECHECKERS,
  ecosystems,
  ecoNames,
  typedEcosystems,
  pushOnly,
} from "./lib/pre-commit.mjs";

export const check = {
  id: "pre-commit-type-check",

  needs: ["guardrails.pre_commit.tools", "inventory.ecosystems"],
  inputs: [
    "guardrails.pre_commit.tools.typecheck",
    "guardrails.pre_commit.compile",
    "guardrails.pre_commit.compile_pre_push",
    "guardrails.pre_commit.pre_push_only",
    "guardrails.ci_workflows.tools.typecheck",
    "inventory.ecosystems.detected[].typecheck",
    "inventory.ecosystems.languages",
  ],
  score: (f) => {
    const pc = f.guardrails.pre_commit;
    const typed = typedEcosystems(f);
    if (typed.length === 0) {
      return verdict(
        "N/A",
        `No detected ecosystem has type checking (ecosystems: ${q(ecoNames(ecosystems(f)))}; node without TypeScript and ruby without Sorbet excluded).`,
      );
    }
    if (pc.tools.typecheck.length && !pushOnly(pc, "typecheck"))
      return verdict(
        "Pass",
        `pre_commit.tools.typecheck: ${list(pc.tools.typecheck)}.`,
      );
    const compiledIn = (key) =>
      typed.filter(
        (e) => e.typecheck === "compiler" && pc[key]?.[e.name]?.length,
      );
    const compiled = compiledIn("compile");
    if (compiled.length) {
      return verdict(
        "Pass",
        `pre_commit.compile: ${list(compiled.map((e) => `${e.name} (${list(pc.compile[e.name], 2)})`))} — compiling type-checks.`,
      );
    }
    const pushed = compiledIn("compile_pre_push");
    if (pc.tools.typecheck.length || pushed.length) {
      const what = pc.tools.typecheck.length
        ? list(pc.tools.typecheck, 2)
        : list(
            pushed.map(
              (e) => `${e.name} (${list(pc.compile_pre_push[e.name], 2)})`,
            ),
            2,
          );
      return verdict(
        "Partial",
        `Type checking runs on pre-push only: ${what}.`,
        "Run the type check (or a fast compile) on pre-commit so every commit is checked.",
      );
    }
    const ciTypecheck = f.guardrails.ci_workflows?.tools?.typecheck ?? [];
    if (ciTypecheck.length) {
      return verdict(
        "Partial",
        `pre_commit.tools.typecheck: []; ci_workflows.tools.typecheck: ${list(ciTypecheck)} — CI only.`,
        "Run the type check in pre-commit too, so type errors surface before CI.",
      );
    }
    const evidence = `pre_commit.tools.typecheck: []; no pre-commit compile step; typed ecosystems: ${list(typed.map((e) => `${e.name} (${e.typecheck})`))}.`;
    return verdict(
      "Fail",
      evidence,
      `Run ${list(
        [
          ...new Set(typed.map((e) => TYPECHECKERS[e.name]).filter(Boolean)),
        ].map((cmd) => `\`${cmd}\``),
        2,
      )} in pre-commit.`,
    );
  },
};

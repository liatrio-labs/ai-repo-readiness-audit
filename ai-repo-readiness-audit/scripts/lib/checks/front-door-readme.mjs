import { final, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "front-door-readme",

  needs: ["foundations.readme"],
  inputs: [
    "foundations.readme.path",
    "foundations.readme.non_blank_lines",
    "foundations.readme.headings",
    "foundations.readme.signals",
  ],
  score: ({ foundations: { readme: r } }) => {
    const fix =
      "Add a root README stating what the project is, how to install and run it, and where to go next (docs or contributing).";
    if (!r.path)
      return final(
        verdict(
          "Fail",
          "foundations.readme.path: null — no README at the repo root.",
          fix,
        ),
      );
    if (!r.non_blank_lines)
      return final(verdict("Fail", `${r.path} is empty.`, fix));
    const s = r.signals ?? {};
    const points = [
      ["what it is", s.what],
      ["install and run", s.how],
      ["where next", s.next],
    ];
    const seen = points.filter(([, l]) => l).map(([k, l]) => `${k} :${l}`);
    const missing = points.filter(([, l]) => !l).map(([k]) => k);
    return verdict(
      missing.length ? "Partial" : "Pass",
      `${r.path}: ${seen.length ? `found ${seen.join(", ")}` : "none of the three found"}${missing.length ? `; not found: ${missing.join(", ")}` : ""}. Confirm it says what the project is, how to install and run it, and where to go next.`,
      `Make sure ${r.path} says what the project is, how to install and run it, and where to go next (docs or contributing).`,
    );
  },
};

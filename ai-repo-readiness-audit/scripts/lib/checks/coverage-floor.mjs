import { perApp, coverageScore } from "./lib/per-app.mjs";

export const check = {
  id: "coverage-floor",

  needs: ["tight-loops.apps"],
  inputs: ["tight-loops.apps[].coverage"],
  score: perApp(coverageScore),
};

import { perApp, e2eScore } from "./lib/per-app.mjs";

export const check = {
  id: "end-to-end-confidence",

  needs: ["tight-loops.apps"],
  inputs: ["tight-loops.apps[].e2e.suites"],
  score: perApp(e2eScore),
};

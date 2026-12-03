import { perApp, runScore } from "./lib/per-app.mjs";

export const check = {
  id: "hands-on-run-path",

  needs: ["tight-loops.apps"],
  inputs: ["tight-loops.apps[].run"],
  score: perApp(runScore),
};

import { perApp, testScore } from "./lib/per-app.mjs";

export const check = {
  id: "one-command-tests",

  needs: ["tight-loops.apps"],
  inputs: ["tight-loops.apps[].tests"],
  score: perApp(testScore),
};

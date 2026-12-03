import { perApp, headlessScore } from "./lib/per-app.mjs";

export const check = {
  id: "headless-dev-loop",

  needs: ["tight-loops.apps"],
  inputs: [
    "tight-loops.apps[].tests.test_files",
    "tight-loops.apps[].headless",
  ],
  score: perApp(headlessScore),
};

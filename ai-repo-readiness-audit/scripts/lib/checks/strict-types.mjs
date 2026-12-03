import { perApp, typeScore } from "./lib/per-app.mjs";

export const check = {
  id: "strict-types",

  needs: ["tight-loops.apps"],
  inputs: ["tight-loops.apps[].ecosystems", "tight-loops.apps[].types"],
  score: perApp(typeScore),
};

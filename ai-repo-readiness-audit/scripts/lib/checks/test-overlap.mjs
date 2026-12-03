import { overlapScore } from "./lib/code-health.mjs";

export const check = {
  id: "test-overlap",

  needs: ["momentum.test_overlap"],
  inputs: ["momentum.test_overlap"],
  score: ({ momentum: { test_overlap: o }, inventory }) =>
    overlapScore(
      o,
      (inventory?.ecosystems?.detected ?? []).map((e) => e.name),
    ),
};

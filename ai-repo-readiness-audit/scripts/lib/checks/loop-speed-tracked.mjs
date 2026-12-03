import { list, uniq, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "loop-speed-tracked",

  needs: ["momentum.loop_speed"],
  inputs: [
    "momentum.loop_speed.caching",
    "momentum.loop_speed.timing",
    "momentum.loop_speed.flaky",
  ],
  score: ({ momentum: { loop_speed: l } }) => {
    const part = (k, label) =>
      l[k].length
        ? `${label}: ${list(uniq(l[k].map((h) => h.signal)), 2)} (${l[k][0].path})`
        : `${label}: none`;
    const evidence = `${part("caching", "caching")}; ${part("timing", "timing")}; ${part("flaky", "flaky handling")}.`;
    if (l.caching.length && (l.timing.length || l.flaky.length))
      return verdict("Pass", evidence);
    if (l.caching.length) {
      return verdict(
        "Partial",
        evidence,
        "Publish test timing (e.g. dorny/test-reporter on JUnit XML) or add retries/quarantine for flaky tests.",
      );
    }
    if (l.timing.length || l.flaky.length) {
      return verdict(
        "Partial",
        evidence,
        "Cache dependencies and build outputs in CI (actions/cache or the setup-* `cache:` input) so loops stay fast.",
      );
    }
    return verdict(
      "Fail",
      evidence,
      "Cache dependencies in CI and publish test timing reports so slowdowns and flaky tests are visible.",
    );
  },
};

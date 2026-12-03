import { test } from "node:test";
import assert from "node:assert/strict";
import { lib } from "./helpers.mjs";

const { assertDetectorOrder, DETECTORS } = await lib("harness");

test("the harness detector lists are in needs order", () => {
  assert.doesNotThrow(() => assertDetectorOrder(DETECTORS));
});

test("a detector that needs a fact before anything provides it fails", () => {
  assert.throws(
    () =>
      assertDetectorOrder([
        {
          id: "foundations",
          needs: ["tight-loops"],
          provides: ["foundations"],
        },
        { id: "tight-loops", needs: [], provides: ["tight-loops"] },
      ]),
    /detector foundations needs tight-loops before any detector provides it/,
  );
});

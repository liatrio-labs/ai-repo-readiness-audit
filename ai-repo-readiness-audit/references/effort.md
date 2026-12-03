# Effort sizing rubric

Load this only for Step 5b. It sizes each actionable finding by how much work the fix is **in the audited repo**, not in general. There is no per-check size catalog: the same check ("add pre-commit") is small in a single Node app and large in a multi-language monorepo with org policy constraints.

Size after the verdicts are written. Do not re-score.

## Which checks to size

Size a check only when all of these hold:

- `status` is `Fail` or `Partial`
- `remediation` is a non-empty string
- the check has no `skip` object

Pass, N/A and skipped checks get no `effort`. A check you size that is not gated is ignored with a warning.

## Inputs

For each gated check, use its `id`, title, status, evidence, remediation, and the facts keys its verdict already cites. Look at the repo itself (counts, paths, harnesses, apps, CI provider) when the evidence is thin; do not guess from the check's title alone.

## Scope

How much has to change.

| Level | Meaning |
| --- | --- |
| `low` | One file, one config, or copying an existing pattern |
| `medium` | A few files, or one package end to end |
| `high` | Many packages, a new workflow, or content the agent cannot invent alone |

## Friction

How hard this repo makes the change.

| Level | Meaning |
| --- | --- |
| `low` | Tooling and ownership are already in place |
| `medium` | Needs new tooling or a cross-team convention |
| `high` | Org policy, secrets, monorepo fan-out, or missing domain answers |

## Matrix: scope and friction to band and size

The script derives `band` and `size` from this table; you only choose scope and friction.

| scope \ friction | `low` | `medium` | `high` |
| --- | --- | --- | --- |
| `low` | `<1h` → S | `half-day` → M | `1-2d` → L |
| `medium` | `half-day` → M | `1-2d` → L | `multi-day` → XL |
| `high` | `1-2d` → L | `multi-day` → XL | `multi-day` → XL |

Accepted values: scope and friction are `low`, `medium` or `high`; band is `<1h`, `half-day`, `1-2d` or `multi-day`; size is `S`, `M`, `L` or `XL`.

## The `why`

One or two sentences that cite concrete facts from this audit: counts, paths, harnesses, apps, the CI provider. "Needs CI changes" is not a `why`; "9 workflows under `.github/workflows/` and no shared lint job" is.

## Override rule

Omit `band` and `size`. Supply them only when the matrix understates this repo, and then start `why` with `Override: <reason>` (the same marker verdict overrides use). With an override, `size` must still match `band` (`<1h` → S, `half-day` → M, `1-2d` → L, `multi-day` → XL). Without the marker, a `band` or `size` that disagrees with the matrix is rejected.

## Changes file

Write it next to the facts file (`.ai-readiness/effort.json`), keyed by check `id`, never number:

```json
{
  "effort": {
    "architecture-doc": {
      "scope": "low",
      "friction": "low",
      "why": "Only `docs/ARCHITECTURE.md` is missing; the repo already has a docs/ layout to copy."
    },
    "agent-sandbox": {
      "scope": "medium",
      "friction": "medium",
      "band": "multi-day",
      "size": "XL",
      "why": "Override: sandbox settings differ per harness and the repo targets four of them."
    }
  }
}
```

Run `node <skill-dir>/scripts/apply-effort.mjs docs/ai-native-audit.json <effort-path>`. It writes `effort` as `{ scope, friction, band, size, why }` on each sized check and leaves `schema_version` as written. `effort` is optional: it is absent on unsized audits, older audits, and on Pass, N/A and skipped checks.

| Exit | Meaning |
| --- | --- |
| `0` | Written. Stderr may carry warnings (a gated check with no effort, or effort for a check that is not gated) |
| `1` | Bad arguments or a missing file |
| `2` | Invalid JSON or invalid entries (stderr lists each check ID); nothing was written |

Re-running the sizing pass overwrites `effort` without a re-audit. A full re-audit replaces the checks, so size again afterward.

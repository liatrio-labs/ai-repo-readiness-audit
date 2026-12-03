export const SCOPES = ["low", "medium", "high"];
export const FRICTIONS = ["low", "medium", "high"];
export const BANDS = ["<1h", "half-day", "1-2d", "multi-day"];
export const SIZES = ["S", "M", "L", "XL"];

const MATRIX = {
  low: { low: "<1h", medium: "half-day", high: "1-2d" },
  medium: { low: "half-day", medium: "1-2d", high: "multi-day" },
  high: { low: "1-2d", medium: "multi-day", high: "multi-day" },
};
const BAND_TO_SIZE = {
  "<1h": "S",
  "half-day": "M",
  "1-2d": "L",
  "multi-day": "XL",
};

export const bandFrom = (scope, friction) => MATRIX[scope]?.[friction];
export const sizeFromBand = (band) => BAND_TO_SIZE[band];
export const sizeRank = (size) => {
  const i = SIZES.indexOf(size);
  return i < 0 ? -1 : i;
};
export const bandRank = (band) => {
  const i = BANDS.indexOf(band);
  return i < 0 ? 99 : i;
};

export function isEffortGated(c) {
  if (c?.skip != null && typeof c.skip === "object") return false;
  if (c?.status !== "Fail" && c?.status !== "Partial") return false;
  return typeof c.remediation === "string" && c.remediation.trim().length > 0;
}

export function deriveEffort({ scope, friction, why, band, size }) {
  if (!SCOPES.includes(scope)) throw new Error(`invalid scope: ${scope}`);
  if (!FRICTIONS.includes(friction))
    throw new Error(`invalid friction: ${friction}`);
  if (typeof why !== "string" || !why.trim()) throw new Error("why is empty");
  const expectedBand = bandFrom(scope, friction);
  const expectedSize = sizeFromBand(expectedBand);
  const override = why.trimStart().startsWith("Override:");
  const outBand = band ?? expectedBand;
  const outSize = size ?? sizeFromBand(outBand);
  if (!BANDS.includes(outBand)) throw new Error(`invalid band: ${outBand}`);
  if (!SIZES.includes(outSize)) throw new Error(`invalid size: ${outSize}`);
  if (!override && (outBand !== expectedBand || outSize !== expectedSize)) {
    throw new Error(
      `band/size disagree with matrix; start why with Override: or omit band/size`,
    );
  }
  if (override && sizeFromBand(outBand) !== outSize) {
    throw new Error(
      `size must match band (${outBand} → ${sizeFromBand(outBand)})`,
    );
  }
  return { scope, friction, band: outBand, size: outSize, why: why.trim() };
}

export function applyEffortToChecks(checks, effortById) {
  const warnings = [];
  const byId = new Map(Object.entries(effortById ?? {}));
  const out = checks.map((c) => {
    const id = c.id;
    if (!isEffortGated(c)) {
      if (byId.has(id)) warnings.push(`check ${id}: not gated; effort ignored`);
      const { effort: _drop, ...rest } = c;
      return rest;
    }
    const raw = byId.get(id);
    if (!raw) {
      if (!c.effort) warnings.push(`check ${id}: gated but missing effort`);
      return { ...c };
    }
    return { ...c, effort: deriveEffort(raw) };
  });
  return { checks: out, warnings };
}

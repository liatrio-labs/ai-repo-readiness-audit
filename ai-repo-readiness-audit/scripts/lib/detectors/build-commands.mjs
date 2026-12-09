import { requiredTargets } from "./docs.mjs";

export const BUILD_TARGET_RE =
  /^(build|compile|package|dist|bundle)([:_-]\w+)?$/i;
const BUILD_TOOL_RE =
  /^(cargo build|go build|zig build|swift build|dotnet (build|publish|pack)|(mvn|gradle)\b.*\b(package|install|verify|compile|build|assemble)\b|tsc\b|docker build|bazel build|cmake --build|mix compile|hatch build|poetry build|uv build|python -m build)/;
const WRAPPERS = {
  "./mvnw": "mvn",
  "./gradlew": "gradle",
  mvnw: "mvn",
  gradlew: "gradle",
  python3: "python",
};
const SUBCOMMAND_TOOLS = new Set([
  "cargo",
  "go",
  "zig",
  "swift",
  "dotnet",
  "mvn",
  "gradle",
  "docker",
  "bazel",
  "cmake",
  "mix",
  "hatch",
  "poetry",
  "uv",
  "python",
  "deno",
]);

const normalize = (cmd) =>
  cmd
    .trim()
    .split(/\s+/)
    .map((w, i) => (i === 0 ? (WRAPPERS[w] ?? w) : w))
    .join(" ");

export function signature(cmd) {
  const norm = normalize(cmd);
  const targets = requiredTargets(norm);
  if (targets.length)
    return targets.map(([r, n]) => `${r}:${n ?? ""}`).join(",");
  const [tool, ...rest] = norm.split(" ");
  const sub = SUBCOMMAND_TOOLS.has(tool)
    ? rest.find((w) => !w.startsWith("-") && !w.includes("="))
    : null;
  return sub ? `${tool} ${sub}` : tool;
}

export function isBuild(cmd) {
  const norm = normalize(cmd);
  const targets = requiredTargets(norm);
  return targets.length
    ? targets.some(([, n]) => n && BUILD_TARGET_RE.test(n))
    : BUILD_TOOL_RE.test(norm);
}

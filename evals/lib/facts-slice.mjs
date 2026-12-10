const BACKTICKED = /`([a-z_][\w-]*(?:\.[\w-]+|\[\])*)`/g;

function pathOf(token) {
  return token.replace(/\[\]/g, "").split(".");
}

export function rubricFactPaths(rubricText, facts, checkInputs = []) {
  const paths = [];
  const tokens = [
    ...[...rubricText.matchAll(BACKTICKED)].map(([, token]) => token),
    ...checkInputs,
  ];
  for (const token of tokens) {
    const path = pathOf(token);
    const [top] = path;
    if (top === "verdicts" || typeof facts[top] !== "object") continue;
    if (!paths.some((p) => p.join(".") === path.join("."))) paths.push(path);
  }
  return paths.filter(
    (path) =>
      !paths.some(
        (other) =>
          other.length < path.length &&
          other.every((part, i) => part === path[i]),
      ),
  );
}

function valueAt(facts, path) {
  return path.reduce((node, part) => node?.[part], facts);
}

export function sliceFacts(facts, paths) {
  const slice = {};
  for (const path of paths) {
    const value = valueAt(facts, path);
    if (value === undefined) continue;
    let node = slice;
    for (const part of path.slice(0, -1)) node = node[part] ??= {};
    node[path.at(-1)] = value;
  }
  return slice;
}

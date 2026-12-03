import { base } from "./paths.mjs";

const NODE_TEST_DIR = /(^|\/)tests?\//;
const NODE_TEST_HELPER =
  /(^|\/)(fixtures?|helpers?|support|mocks?|__mocks__|__fixtures__)\/|(^|\/)(setup|global-setup|teardown)\.\w+$/;
const isNodeTestDirFile = (p) =>
  NODE_TEST_DIR.test(p) && !NODE_TEST_HELPER.test(p);

function matchGo(name) {
  return name.endsWith("_test.go") ? "go" : null;
}

function matchPython(name) {
  return name.startsWith("test_") || name.endsWith("_test.py")
    ? "python"
    : null;
}

function matchNode(name, p) {
  return /\.(test|spec)\.\w+$/.test(name) ||
    p.includes("__tests__/") ||
    isNodeTestDirFile(p)
    ? "node"
    : null;
}

function matchJvm(name, p) {
  return /(Tests?|IT|Spec)\.\w+$/.test(name) ||
    /(^|\/)src\/(test|androidTest|integrationTest)\//.test(p)
    ? "jvm"
    : null;
}

function matchDotnet(name, p) {
  return /Tests?\.\w+$/.test(name) ||
    /\.(Unit|Integration|Functional)?Tests?\//.test(p)
    ? "dotnet"
    : null;
}

function matchRuby(name) {
  return /_(spec|test)\.rb$/.test(name) || name.startsWith("test_")
    ? "ruby"
    : null;
}

function matchRust(_name, p) {
  return /(^|\/)tests\/[^/]+$/.test(p) ? "rust" : null;
}

function matchPhp(name) {
  return name.endsWith("Test.php") ? "php" : null;
}

function matchElixir(name) {
  return name.endsWith("_test.exs") ? "elixir" : null;
}

function matchSwift(name, p) {
  return /Tests?\.swift$/.test(name) || /(^|\/)Tests\//.test(p)
    ? "swift"
    : null;
}

function matchCpp(name, p) {
  return /_(unit)?test\.\w+$/.test(name) || /(^|\/)tests?\/[^/]+$/.test(p)
    ? "cpp"
    : null;
}

function matchShell() {
  return "shell";
}

function matchTerraform(name) {
  return name.endsWith(".tftest.hcl") ? "terraform" : null;
}

const BY_EXT = Object.assign(Object.create(null), {
  go: matchGo,
  py: matchPython,
  js: matchNode,
  jsx: matchNode,
  mjs: matchNode,
  cjs: matchNode,
  ts: matchNode,
  tsx: matchNode,
  mts: matchNode,
  cts: matchNode,
  java: matchJvm,
  kt: matchJvm,
  scala: matchJvm,
  groovy: matchJvm,
  cs: matchDotnet,
  fs: matchDotnet,
  vb: matchDotnet,
  rb: matchRuby,
  rs: matchRust,
  php: matchPhp,
  exs: matchElixir,
  swift: matchSwift,
  c: matchCpp,
  cc: matchCpp,
  cpp: matchCpp,
  cxx: matchCpp,
  bats: matchShell,
  hcl: matchTerraform,
});

export function testFileEcosystem(p) {
  const name = base(p);
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const match = BY_EXT[name.slice(dot + 1)];
  return match ? match(name, p) : null;
}

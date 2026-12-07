import { ciText, expandTaskRefs, readSafe } from "./utils.mjs";
import { isEngineCopy } from "./not-source.mjs";
import { detectCiWorkflows } from "./guardrails.mjs";

const LIMITS = { files: 2000, bytes: 300_000, sample: 10 };

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const SKIP_RE =
  /(^|\/)(node_modules|vendor|third_party|bower_components|dist|build|testdata|fixtures?|__fixtures__|__mocks__|examples?|tests?|__tests__|specs?|e2e|[\w-]*-tests)\//;

const CONFIG_RE =
  /^(\.npmrc|\.yarnrc|\.yarnrc\.ya?ml|\.bowerrc|pip\.conf|pip\.ini|uv\.toml|\.condarc|\.curlrc|\.wgetrc|\.gitconfig|\.lfsconfig|\.gemrc|gradle\.properties|Pipfile|pyproject\.toml|setup\.cfg|setup\.py|(requirements|constraints)[\w.-]*\.(txt|in)|\.env(\.[\w.-]+)?|devcontainer\.json|\.devcontainer\.json|(docker-)?compose(\.[\w-]+)?\.ya?ml|(Dockerfile|Containerfile)(\.[\w.-]+)?|[\w.-]+\.(Dockerfile|Containerfile))$/;
const CONFIG_PATH_RE =
  /(^|\/)\.bundle\/config$|(^|\/)\.mvn\/(maven|jvm)\.config$/;
const SCRIPT_RE =
  /\.(sh|bash|zsh|ps1|psm1|cmd|bat|mk)$|^(Makefile|makefile|GNUmakefile|[Jj]ustfile|\.justfile|Taskfile\.ya?ml|Earthfile|package\.json)$/;
const SCRIPT_DIR_RE =
  /(^|\/)(bin|script|scripts|tools|hack|ci|\.githooks|\.husky)\/[^/.]+$/;
const PY_SCRIPT_RE =
  /(^|\/)(bin|script|scripts|tools|hack|ci)\/[^/]+\.py$|^(setup|noxfile|tasks|fabfile|dodo)\.py$/;
const HISTORY_FILES = [
  [
    /^\.releaserc(\.\w+)?$|^release\.config\.(js|cjs|mjs|ts)$/,
    "semantic-release",
    "release",
  ],
  [/^\.versionrc(\.\w+)?$/, "standard-version", "release"],
  [/^\.release-it\.(json|js|cjs|ya?ml|toml)$/, "release-it", "release"],
  [/^\.goreleaser\.ya?ml$/, "goreleaser", "release"],
  [/^cliff\.toml$/, "git-cliff", "release"],
  [/^\.?cz\.(toml|json|ya?ml)$/, "commitizen", "release"],
  [/^GitVersion\.ya?ml$/, "GitVersion", "build"],
];
const BUILD_FILE_RE =
  /\.(csproj|fsproj|vbproj|props|targets)$|^(build|settings)\.gradle(\.kts)?$|^pom\.xml$|(^|\/)\.mvn\/extensions\.xml$|^version\.json$/;

function kindOf(p) {
  if (SKIP_RE.test(p) || isEngineCopy(p)) return null;
  const b = base(p);
  if (CONFIG_RE.test(b) || CONFIG_PATH_RE.test(p)) return "config";
  if (PY_SCRIPT_RE.test(p)) return "python";
  if (SCRIPT_RE.test(b) || SCRIPT_DIR_RE.test(p)) return "script";
  if (
    BUILD_FILE_RE.test(b) ||
    BUILD_FILE_RE.test(p) ||
    HISTORY_FILES.some(([re]) => re.test(b))
  )
    return "build";
  return null;
}

const COMMENT_RE = /^\s*(#|;|\/\/|<!--|rem\s|::)/i;

const show = (l) =>
  l
    .trim()
    .replace(/(\/\/)[^/@\s"']+@/g, "$1***@")
    .slice(0, 80);

const STEP_PREFIX_RE =
  /^\s*(?:(?:(?:run|script|command|cmd|bash|sh|pwsh|powershell|inlineScript)\s*:|RUN\b(?!\s*:)|-)\s*|["'])*/i;
function curlInsecure(line) {
  return line
    .split(/&&|\|\||;|\|/)
    .some(
      (seg) =>
        /^\s*(?:sudo\s+)?(?:\S*\/)?curl\b/.test(
          seg.replace(STEP_PREFIX_RE, ""),
        ) && /\s(?:--insecure\b|-[a-zA-Z]*k[a-zA-Z]*(?=\s|$|["']))/.test(seg),
    );
}

const isPython = (p, k) => k === "python" || /\.py$/.test(p);

const BYPASS = [
  [
    "strict-ssl=false",
    (l) => /\bstrict-ssl\b["']?\s*[=:\s]\s*["']?false\b/i.test(l),
  ],
  [
    "enableStrictSsl: false",
    (l) => /\benableStrictSsl\s*:\s*["']?false\b/.test(l),
  ],
  [
    "NODE_TLS_REJECT_UNAUTHORIZED=0",
    (l) => /\bNODE_TLS_REJECT_UNAUTHORIZED["']?\s*[=:]\s*["']?0\b/.test(l),
  ],
  [
    "PYTHONHTTPSVERIFY=0",
    (l) => /\bPYTHONHTTPSVERIFY["']?\s*[=:]\s*["']?0\b/.test(l),
  ],
  [
    "GIT_SSL_NO_VERIFY",
    (l) => /\bGIT_SSL_NO_VERIFY["']?\s*[=:]\s*["']?(1|true|yes)\b/i.test(l),
  ],
  [
    "git http.sslVerify=false",
    (l) => /\bsslVerify\b["']?\s*[=:\s]\s*["']?(false|no|0)\b/i.test(l),
  ],
  [
    "pip --trusted-host",
    (l) =>
      /--trusted-host\b|^\s*trusted-host\s*=|\bPIP_TRUSTED_HOST["']?\s*[=:]|\bglobal\.trusted-host\b/.test(
        l,
      ),
  ],
  [
    "uv --allow-insecure-host",
    (l) =>
      /--allow-insecure-host\b|^\s*allow-insecure-host\s*=|\bUV_INSECURE_HOST["']?\s*[=:]/.test(
        l,
      ),
  ],
  ["verify_ssl = false", (l) => /\bverify_ssl\s*=\s*false\b/i.test(l)],
  [
    "verify=False",
    (l, p, k) =>
      isPython(p, k) &&
      /\bverify\s*=\s*False\b/.test(l) &&
      !/^\s*(async\s+)?def\s/.test(l),
  ],
  [
    "unverified SSL context",
    (l, p, k) =>
      isPython(p, k) &&
      /\bssl\._create_unverified_context\b|\bssl\.CERT_NONE\b/.test(l),
  ],
  ["curl -k", (l) => curlInsecure(l)],
  [
    "curl insecure (.curlrc)",
    (l, p) =>
      base(p) === ".curlrc" && /^\s*(-k|--insecure|insecure)\s*$/.test(l),
  ],
  [
    "wget --no-check-certificate",
    (l) =>
      /--no-check-certificate\b|^\s*check_certificate\s*=\s*off\b/i.test(l),
  ],
  [
    "conda ssl_verify: false",
    (l) => /\bssl_verify\s*:\s*(false|no)\b/i.test(l),
  ],
  [
    "Bundler ssl_verify_mode 0",
    (l) =>
      /\b(BUNDLE_SSL_VERIFY_MODE|ssl_verify_mode)\b["']?\s*[=:]\s*["']?0\b/i.test(
        l,
      ),
  ],
  [
    "Maven insecure SSL",
    (l) =>
      /\bmaven\.wagon\.http\.ssl\.(insecure|allowall)\s*=\s*true\b/.test(l),
  ],
  [
    "GOINSECURE",
    (l) =>
      /\bGOINSECURE["']?\s*[=:]\s*["']?[\w*]|\bGOFLAGS["']?\s*[=:].*\s?-insecure\b|\bgo\s+get\b.*\s-insecure\b/.test(
        l,
      ),
  ],
  ["apt Verify-Peer false", (l) => /Verify-Peer\s+"?false/i.test(l)],
];

const LOCAL_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i;
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};
function privateHost(h) {
  if (!h || LOCAL_HOST_RE.test(h)) return false;
  return (
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) ||
    /\.(local|internal|lan|corp|intranet|home\.arpa)$/i.test(h) ||
    !h.includes(".")
  );
}
const PROXY_RE =
  /\b(?:https?[-_]?proxy|all[-_]proxy|proxy)\b["']?\s*[=:\s]\s*["']?((?:https?|socks5h?):\/\/[^\s"',]+)/i;
const JVM_PROXY_RE =
  /\b(?:systemProp\.)?https?\.proxyHost\s*=\s*([A-Za-z0-9][\w.-]*)/;
const REGISTRY_RE =
  /(?:^|[\s"'])(?:@[\w.-]+:)?(?:registry|npmRegistryServer|index-url|extra-index-url|index_url|GOPROXY|PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|UV_INDEX_URL|UV_DEFAULT_INDEX)["']?\s*[=:\s]\s*["']?(https?:\/\/[^\s"',]+)|^\s*(?:-i|--index-url|--extra-index-url)\s+(https?:\/\/\S+)/i;

function proxyHit(line, path) {
  // package.json "proxy" is a dev-server proxy (Create React App), not a network one.
  if (base(path) === "package.json" && /^\s*"proxy"\s*:/.test(line))
    return null;
  const m = line.match(PROXY_RE);
  if (m && !LOCAL_HOST_RE.test(hostOf(m[1]) ?? "")) return "hard-coded proxy";
  const j = line.match(JVM_PROXY_RE);
  if (j && !LOCAL_HOST_RE.test(j[1])) return "hard-coded proxy";
  const r = line.match(REGISTRY_RE);
  if (r && privateHost(hostOf(r[1] ?? r[2]))) return "private-network registry";
  return null;
}

const HISTORY_CONFIG = [
  ["setuptools_scm", "build", /\bsetuptools[-_]scm\b|\[tool\.setuptools_scm\]/],
  ["hatch-vcs", "build", /\bhatch[-_]vcs\b/],
  ["versioneer", "build", /\bversioneer\b/i],
  ["poetry-dynamic-versioning", "build", /\bpoetry[-_]dynamic[-_]versioning\b/],
  ["uv-dynamic-versioning", "build", /\buv[-_]dynamic[-_]versioning\b/],
  ["versioningit", "build", /\bversioningit\b/],
  ["setuptools-git-versioning", "build", /\bsetuptools[-_]git[-_]versioning\b/],
  ["dunamai", "build", /\bdunamai\b/],
  ["pbr", "build", /\bpbr\s*=\s*True\b|["']pbr["'>=<]/],
  [
    "python-semantic-release",
    "release",
    /\[tool\.semantic_release\]|\bpython-semantic-release\b/,
  ],
  ["commitizen", "release", /\[tool\.commitizen\]/],
  ["MinVer", "build", /Include\s*=\s*"MinVer"/],
  [
    "Nerdbank.GitVersioning",
    "build",
    /\bNerdbank\.GitVersioning\b|nerdbank-gitversioning/i,
  ],
  ["GitVersion", "build", /Include\s*=\s*"GitVersion\.MsBuild"/],
  [
    "git-version Gradle plugin",
    "build",
    /\bcom\.palantir\.git-version\b|\baxion-release\b|\bme\.qoomon\.git-versioning\b|\borg\.ajoberstar\.reckon\b|\bnebula\.release\b/,
  ],
  ["jgitver", "build", /\bjgitver\b/],
];
const NPM_RELEASE_DEP_RE =
  /^(semantic-release|@semantic-release\/.+|standard-version|commit-and-tag-version|conventional-changelog(-cli)?|release-it|git-cliff)$/;
const npmTool = (dep) =>
  dep.startsWith("@semantic-release/")
    ? "semantic-release"
    : dep === "conventional-changelog-cli"
      ? "conventional-changelog"
      : dep;
const HISTORY_COMMANDS = [
  ["git describe", "build", /\bgit\s+(?:-C\s+\S+\s+)?describe\b/],
  ["git rev-list --count", "build", /\bgit\s+rev-list\b.*--count\b/],
  [
    "semantic-release",
    "release",
    /\bsemantic-release\b(?!-action)|cycjimmy\/semantic-release-action|python-semantic-release\/python-semantic-release/,
  ],
  ["goreleaser", "release", /\bgoreleaser\b/],
  ["git-cliff", "release", /\bgit-cliff\b/],
  [
    "commitizen",
    "release",
    /\bcz\s+bump\b|commitizen-tools\/commitizen-action/,
  ],
  ["standard-version", "release", /\bstandard-version\b/],
  ["commit-and-tag-version", "release", /\bcommit-and-tag-version\b/],
  ["conventional-changelog", "release", /\bconventional-changelog\b/],
  ["release-it", "release", /\brelease-it\b/],
  [
    "GitVersion",
    "build",
    /gittools\/actions\/gitversion|\bdotnet-gitversion\b/i,
  ],
];
const DEEPEN_RE =
  /\bgit\s+fetch\b.*--(?:unshallow|deepen|depth|shallow-since|shallow-exclude)\b|\bgit\s+pull\b.*--unshallow\b|\bgit\s+rev-parse\b.*--is-shallow-repository\b/;
const CI_FULL_RE =
  /\bfetch-depth\s*:\s*["']?0\b|\bfetchDepth\s*:\s*["']?0\b|\bGIT_DEPTH\s*:\s*["']?0\b|\bdepth\s*:\s*full\b/;
// Jenkins and CircleCI check out the whole history unless told otherwise.
const FULL_BY_DEFAULT = new Set(["jenkins", "circleci"]);
const FALLBACK_RE = /\bfallback[_-]version\b|\b\w*PRETEND_VERSION\w*\b/;
const DOC_NOTE_RE =
  /\bshallow\b|\bunshallow\b|\bfetch-depth\b|--depth\b|--deepen\b|\b(?:full|whole|complete) (?:git |commit )?history\b|\bPRETEND_VERSION\b/i;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function namesTool(text, tool) {
  const own = [...HISTORY_CONFIG, ...HISTORY_COMMANDS]
    .filter(([t]) => t === tool)
    .map(([, , re]) => re);
  const name = new RegExp(
    `(?<![\\w-])${esc(tool).replace(/[-_ ]/g, "[-_\\s]")}(?![\\w-])`,
    "i",
  );
  return [name, ...own].some((re) => re.test(text));
}
const BUILDS = [
  [
    /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg)$/,
    /\b(?:pip3?|uv|poetry|pdm|hatch|pipx|tox|nox)\b|\bpython3?\s+(?:-m\s+(?:build|pip)|setup\.py)\b/,
  ],
  [
    /\.(csproj|fsproj|vbproj|props|targets)$|(^|\/)(version\.json|GitVersion\.ya?ml)$/,
    /\b(?:dotnet|msbuild)\b/,
  ],
  [/(^|\/)(build|settings)\.gradle(\.kts)?$/, /\bgradlew?\b/],
  [/(^|\/)(pom\.xml|\.mvn\/extensions\.xml)$/, /\bmvnw?\b/],
];
const RUNNERS = [
  [/(^|\/)(GNUmakefile|[Mm]akefile)$/, /(?<![\w./-])g?make\b/],
  [/(^|\/)(\.?[Jj]ustfile)$/, /(?<![\w./-])just\b/],
  [/(^|\/)Taskfile\.ya?ml$/, /(?<![\w./-])(?:go-)?task\b/],
];
function runsTool(text, h) {
  const cmd = HISTORY_COMMANDS.find(([t]) => t === h.tool);
  if (cmd && cmd[2].test(text)) return true;
  if (new RegExp(`(?<![\\w/.-])(?:\\./)?${esc(h.file)}(?![\\w/.-])`).test(text))
    return true;
  if (RUNNERS.some(([file, run]) => file.test(h.file) && run.test(text)))
    return true;
  return (
    h.kind === "build" &&
    BUILDS.some(([file, run]) => file.test(h.file) && run.test(text))
  );
}

const OUTSIDE_RE =
  /^(?:\/|~|\$\{?HOME\}?(?:\/|$)|%(?:USERPROFILE|APPDATA|ProgramData)%|[A-Za-z]:[\\/])/i;
const valueOf = (s) =>
  (s ?? "")
    .trim()
    .replace(/^["']/, "")
    .match(/^[^\s"',;}\]]+/)?.[0] ?? "";
const CA_ENV_RE =
  /\b(REQUESTS_CA_BUNDLE|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|CURL_CA_BUNDLE|GIT_SSL_CAINFO|PIP_CERT|NPM_CONFIG_CAFILE|YARN_CA_FILE_PATH|BUNDLE_SSL_CA_CERT|CARGO_HTTP_CAINFO|AWS_CA_BUNDLE)["']?\s*[=:]\s*(.+)/i;
const CA_SETTINGS = [
  ["npm cafile", /^\.npmrc$/, /^\s*(?:\/\/\S*?:)?cafile\s*=\s*(.+)/i],
  [
    "npm cafile",
    null,
    /\bnpm\s+config\s+set\s+cafile[\s=]+(\S+)|\s--cafile[\s=]+(\S+)/,
  ],
  ["yarn caFilePath", /^\.yarnrc\.ya?ml$/, /^\s*caFilePath\s*:\s*(.+)/],
  ["yarn cafile", /^\.yarnrc$/, /^\s*cafile\s+(.+)/],
  ["pip cert", /^pip\.(conf|ini)$/, /^\s*cert\s*=\s*(.+)/],
  ["pip cert", null, /\bpip3?\s+config\s+set\s+global\.cert\s+(\S+)/],
  [
    "git http.sslCAInfo",
    /^\.(gitconfig|lfsconfig)$/,
    /^\s*ssl(?:CAInfo|CAPath)\s*=\s*(.+)/i,
  ],
  [
    "git http.sslCAInfo",
    null,
    /\bhttp\.(?:\S+\.)?ssl(?:CAInfo|CAPath)[\s=]+(\S+)/i,
  ],
  ["conda ssl_verify path", /^\.condarc$/, /^\s*ssl_verify\s*:\s*(.+)/],
  ["curl cacert", /^\.curlrc$/, /^\s*-{0,2}(?:cacert|capath)\s*[=\s]\s*(.+)/],
  [
    "wget ca_certificate",
    /^\.wgetrc$/,
    /^\s*ca_(?:certificate|directory)\s*=\s*(.+)/,
  ],
  ["gem ssl_ca_cert", /^\.gemrc$/, /^\s*:?ssl_ca_cert\s*:\s*(.+)/],
  ["Java trustStore", null, /\bjavax\.net\.ssl\.trustStore\s*=\s*(\S+)/],
];
const CONTAINER_RE =
  /Dockerfile|Containerfile|^(docker-)?compose(\.[\w-]+)?\.ya?ml$|devcontainer\.json$/;

function caOverride(line, path) {
  const name = base(path);
  for (const [label, file, re] of CA_SETTINGS) {
    if (file && !file.test(name)) continue;
    const m = line.match(re);
    const v = m && valueOf(m.slice(1).find((g) => g != null));
    if (v && OUTSIDE_RE.test(v)) return { kind: label, path: v };
  }
  const e = line.match(CA_ENV_RE);
  const v = e && valueOf(e[2]);
  if (v && OUTSIDE_RE.test(v)) return { kind: e[1].toUpperCase(), path: v };
  return null;
}

// Node's built-in fetch, http and https ignore HTTPS_PROXY unless the process
// sets NODE_USE_ENV_PROXY (or --use-env-proxy) or the code routes requests
// through a proxy agent.
const NODE_EXT_RE = /\.(?:c|m)?[jt]s$/;
const NODE_DIR_RE =
  /(^|\/)(bin|script|scripts)\/[^/]+$|^(setup|bootstrap)\.(?:c|m)?[jt]s$/;
const NOT_SCRIPT_RE = /\.d\.[cm]?ts$|[.-](test|spec)\.[cm]?[jt]s$|\.min\.js$/;
const LIFECYCLE_RE =
  /^(?:pre|post)?install$|^prepare$|^(?:(?:dev|local)[:_-])?(?:setup|bootstrap)(?:[:_-][\w:.-]+)?$/;
const PROXY_AWARE_RE =
  /https?-proxy-agent|(?<![\w-])proxy-agent|global-agent|ProxyAgent\b|\bsetGlobalDispatcher\b|\bNODE_USE_ENV_PROXY\b|--use-env-proxy\b/;
const ENV_PROXY_ON_RE =
  /\bNODE_USE_ENV_PROXY["']?\s*[=:]\s*["']?(?:1|true)\b|--use-env-proxy\b|global-agent\/bootstrap/i;
const FETCH_CALL_RE = /(?:^|[^\w$.])(?:globalThis\.)?fetch\s*\(/;
const OWN_FETCH_RE =
  /\bimport\s+(?:\{[^}]*\bfetch\b[^}]*\}|fetch\b)[^;]*\bfrom\b|\b(?:const|let|var)\s+(?:\{[^}]*\bfetch\b[^}]*\}|fetch)\s*=|\bfunction\s+fetch\b|^\s*(?:async\s+)?fetch\s*\([^)]*\)\s*\{/m;
const HTTP_MOD = `["'](?:node:)?https?["']`;
const LOOPBACK_RE = /\blocalhost\b|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/;
const JS_COMMENT_RE = /^\s*(\/\/|\/?\*)/;

function httpCalls(src) {
  const ns = [
    ...src.matchAll(
      new RegExp(
        `\\bimport\\s+(?:\\*\\s+as\\s+)?([A-Za-z_$][\\w$]*)\\s+from\\s*${HTTP_MOD}|\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*require\\(\\s*${HTTP_MOD}\\s*\\)`,
        "g",
      ),
    ),
  ].map((m) => m[1] ?? m[2]);
  const named = [
    ...src.matchAll(
      new RegExp(
        `\\bimport\\s*\\{([^}]*)\\}\\s*from\\s*${HTTP_MOD}|\\b(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*require\\(\\s*${HTTP_MOD}\\s*\\)`,
        "g",
      ),
    ),
  ]
    .flatMap((m) => (m[1] ?? m[2]).split(","))
    .map((s) =>
      s.trim().match(/^(get|request)(?:\s+as\s+([\w$]+)|\s*:\s*([\w$]+))?$/),
    )
    .filter(Boolean)
    .map((m) => m[2] ?? m[3] ?? m[1]);
  const out = [];
  if (ns.length)
    out.push(
      new RegExp(
        `(?<![\\w$.])(?:${ns.map(esc).join("|")})\\.(?:get|request)\\s*\\(`,
      ),
    );
  if (named.length)
    out.push(new RegExp(`(?<![\\w$.])(?:${named.map(esc).join("|")})\\s*\\(`));
  return out;
}

function firstCall(src) {
  const ownFetch = OWN_FETCH_RE.test(src);
  const http = httpCalls(src);
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (JS_COMMENT_RE.test(l) || LOOPBACK_RE.test(l)) continue;
    if (!ownFetch && FETCH_CALL_RE.test(l))
      return { line: i + 1, text: show(l), kind: "fetch" };
    const h = http.find((re) => re.test(l));
    if (h) return { line: i + 1, text: show(l), kind: "http(s) request" };
  }
  return null;
}

function localImports(file, src, tracked) {
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const out = [];
  for (const m of src.matchAll(
    /(?:\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g,
  )) {
    const parts = [];
    for (const seg of `${dir}/${m[1]}`.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    const p = parts.join("/");
    const hit = [
      p,
      ...[".js", ".mjs", ".cjs", ".ts", "/index.js"].map((x) => p + x),
    ].find((c) => tracked.has(c));
    if (hit) out.push(hit);
  }
  return out;
}

function keepScriptPath(p) {
  return !SKIP_RE.test(p) && !isEngineCopy(p) && !NOT_SCRIPT_RE.test(p);
}

function pkgScripts(pkg) {
  try {
    return JSON.parse(readSafe(pkg) ?? "{}")?.scripts ?? {};
  } catch {
    return {};
  }
}

function lifecycleScriptRunBy(tracked) {
  const runBy = new Map();
  for (const pkg of [...tracked].filter(
    (p) => base(p) === "package.json" && keepScriptPath(p),
  )) {
    const dir = pkg.includes("/") ? pkg.slice(0, pkg.lastIndexOf("/") + 1) : "";
    for (const [name, cmd] of Object.entries(pkgScripts(pkg))) {
      if (!LIFECYCLE_RE.test(name) || typeof cmd !== "string") continue;
      for (const m of cmd.matchAll(
        /(?:^|[\s"'=])(?:\.\/)?([\w./-]+\.(?:c|m)?[jt]s)\b/g,
      )) {
        const p = dir + m[1];
        if (tracked.has(p) && !runBy.has(p)) runBy.set(p, `${pkg} ${name}`);
      }
    }
  }
  return runBy;
}

function hasNodeShebang(p) {
  return (
    !base(p).includes(".") &&
    /^#!.*\b(node|tsx|ts-node)\b/.test((readSafe(p) ?? "").split("\n", 1)[0])
  );
}

function isNodeDirScript(p) {
  return NODE_DIR_RE.test(p) && (NODE_EXT_RE.test(p) || hasNodeShebang(p));
}

function proxyUnawareCandidates(tracked, runBy) {
  return [...tracked].filter(
    (p) => keepScriptPath(p) && (runBy.has(p) || isNodeDirScript(p)),
  );
}

function isProxyAware(file, src, tracked) {
  return [
    src,
    ...localImports(file, src, tracked).map((p) => readSafe(p) ?? ""),
  ].some((t) => PROXY_AWARE_RE.test(t));
}

function proxyUnaware(tracked, envProxyOn) {
  if (envProxyOn) return [];
  const runBy = lifecycleScriptRunBy(tracked);
  const out = [];
  for (const file of proxyUnawareCandidates(tracked, runBy)) {
    const src = readSafe(file);
    if (src == null || src.length > LIMITS.bytes) continue;
    const call = firstCall(src);
    if (!call) continue;
    if (isProxyAware(file, src, tracked)) continue;
    out.push({ file, ...call, run_by: runBy.get(file) ?? null });
  }
  return out;
}

const FETCH_CMD_RE =
  /\b(curl|wget)\b|\bgit\s+clone\b|\b(npm|pnpm|yarn|pip3?|uv|poetry|bundle|cargo|go|apt(-get)?|apk|brew)\s+(install|ci|i|add|sync|get|fetch|download)\b/;

function isContainerName(name) {
  return /Dockerfile|Containerfile/.test(name);
}

function gitDescribeFallback(tool, line) {
  return tool === "git describe" && /--always\b|\|\|/.test(line);
}

function pushLocalHistoryHits(line, hit, kind, name, history) {
  if (kind === "config" || kind === "build") {
    const c = HISTORY_CONFIG.find(([, , re]) => re.test(line));
    if (c) history.push({ tool: c[0], kind: c[1], ...hit, where: "local" });
  }
  if (kind === "script" || kind === "python" || isContainerName(name)) {
    const c = HISTORY_COMMANDS.find(([, , re]) => re.test(line));
    if (c)
      history.push({
        tool: c[0],
        kind: c[1],
        ...hit,
        where: "local",
        fallback: gitDescribeFallback(c[0], line),
      });
  }
}

function scanTrackedFileLine(line, i, meta, state) {
  const { path, kind, name } = meta;
  if (!line.trim() || COMMENT_RE.test(line)) return;
  const hit = { file: path, line: i + 1, text: show(line) };
  const b = BYPASS.find(([, test]) => test(line, path, kind));
  if (b) state.bypasses.push({ ...hit, kind: b[0] });
  const p = proxyHit(line, path);
  if (p) state.proxies.push({ ...hit, kind: p });
  if ((kind === "config" && !CONTAINER_RE.test(name)) || kind === "script") {
    const ca = caOverride(line, path);
    if (ca) state.caFiles.push({ ...hit, ...ca });
  }
  if (ENV_PROXY_ON_RE.test(line)) state.envProxyOn = true;
  if (DEEPEN_RE.test(line)) state.deepen.push(hit);
  if (FALLBACK_RE.test(line)) state.fallbacks.push(hit);
  if ((kind !== "config" || isContainerName(name)) && FETCH_CMD_RE.test(line))
    state.fetches.push(hit);
  pushLocalHistoryHits(line, hit, kind, name, state.history);
}

function scanTrackedNetworkFiles(files) {
  const state = {
    bypasses: [],
    proxies: [],
    history: [],
    deepen: [],
    fallbacks: [],
    fetches: [],
    caFiles: [],
    envProxyOn: false,
  };
  for (const path of files) {
    const kind = kindOf(path);
    const raw = readSafe(path);
    if (raw == null || raw.length > LIMITS.bytes) continue;
    const name = base(path);
    const meta = { path, kind, name };
    raw
      .split(/\r?\n/)
      .forEach((line, i) => scanTrackedFileLine(line, i, meta, state));
    const hf = HISTORY_FILES.find(([re]) => re.test(name));
    if (hf)
      state.history.push({
        tool: hf[1],
        kind: hf[2],
        file: path,
        line: 1,
        text: name,
        where: "local",
      });
    if (name === "package.json") {
      let pkg = null;
      try {
        pkg = JSON.parse(raw);
      } catch {
        /* not JSON */
      }
      const deps = [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
      ].flatMap((k) => Object.keys(pkg?.[k] ?? {}));
      const lines = raw.split(/\r?\n/);
      for (const dep of deps.filter((d) => NPM_RELEASE_DEP_RE.test(d))) {
        const at = lines.findIndex((l) => l.includes(`"${dep}"`)) + 1;
        state.history.push({
          tool: npmTool(dep),
          kind: "release",
          file: path,
          line: at || 1,
          text: dep,
          where: "local",
        });
      }
    }
  }
  return state;
}

function pushCiFullHistory(path, provider, own, expanded, ciFull) {
  const fullAt = own.findIndex(
    (l) => !COMMENT_RE.test(l) && (CI_FULL_RE.test(l) || DEEPEN_RE.test(l)),
  );
  if (fullAt !== -1)
    ciFull.push({ file: path, line: fullAt + 1, text: show(own[fullAt]) });
  else if (FULL_BY_DEFAULT.has(provider))
    ciFull.push({
      file: path,
      line: null,
      text: `${provider} checks out full history by default`,
    });
  else if (expanded.some((l) => DEEPEN_RE.test(l)))
    ciFull.push({
      file: path,
      line: null,
      text: "deepens in a called script",
    });
}

export function restrictedNetwork(facts, tracked, docs = [], setup = null) {
  const files = [...tracked].filter(kindOf).slice(0, LIMITS.files);
  const state = scanTrackedNetworkFiles(files);
  const {
    bypasses,
    proxies,
    history,
    deepen,
    fallbacks,
    fetches,
    caFiles,
    envProxyOn,
  } = state;

  const ci =
    facts.guardrails?.ci_workflows ??
    detectCiWorkflows({ ci: facts.config?.paths?.ci });
  const ciFiles = [...(ci.workflows ?? []), ...(ci.other_provider_files ?? [])];
  const ciFull = [];
  const ciRuns = [];
  for (const { path, provider } of ciFiles) {
    const own = (readSafe(path) ?? "").split(/\r?\n/);
    const expanded = ciText(path, provider)
      .split(/\r?\n/)
      .filter((l) => !COMMENT_RE.test(l.replace(/^# expanded [^:]+:\s*/, "")));
    pushCiFullHistory(path, provider, own, expanded, ciFull);
    const tools = new Set(
      HISTORY_COMMANDS.filter(([, , re]) =>
        expanded.some((l) => re.test(l)),
      ).map(([t]) => t),
    );
    ciRuns.push({ file: path, tools });
    own.forEach((line, i) => {
      if (!line.trim() || COMMENT_RE.test(line)) return;
      const hit = { file: path, line: i + 1, text: show(line) };
      const b = BYPASS.find(([, test]) => test(line, path, "ci"));
      if (b) bypasses.push({ ...hit, kind: b[0] });
      const p = proxyHit(line, path);
      if (p) proxies.push({ ...hit, kind: p });
      const c = HISTORY_COMMANDS.find(([, , re]) => re.test(line));
      if (c)
        history.push({
          tool: c[0],
          kind: c[1],
          ...hit,
          where: "ci",
          fallback: gitDescribeFallback(c[0], line),
        });
    });
  }

  const notes = [];
  for (const file of docs) {
    const lines = (readSafe(file) ?? "").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (
        !DOC_NOTE_RE.test(line) ||
        (/\bgit\s+clone\b/.test(line) &&
          !/unshallow|deepen|\bfetch\b/.test(line))
      )
        return;
      let from = i;
      while (from > Math.max(0, i - 2) && !/^#{1,6}\s/.test(lines[from]))
        from--;
      notes.push({
        file,
        line: i + 1,
        text: show(line),
        near: lines.slice(from, i + 1).join("\n"),
      });
    });
  }
  const inSetup = (n) =>
    setup?.path === n.file &&
    (setup.ranges ?? []).some(([a, b]) => n.line >= a && n.line <= b);
  const deepenText = new Map();
  const textOf = (file) => {
    if (!deepenText.has(file))
      deepenText.set(file, expandTaskRefs(readSafe(file) ?? ""));
    return deepenText.get(file);
  };

  const cite = (h) => (h.line ? `${h.file}:${h.line}` : h.file);
  const fullOf = (file) => ciFull.find((c) => c.file === file);
  const handledBy = (h) => {
    if (h.where === "ci") {
      const f = fullOf(h.file);
      if (f) return `full-history checkout ${cite(f)}`;
    }
    if (h.fallback) return `fallback on ${cite(h)}`;
    if (h.where === "local" && h.kind === "release") {
      const run = ciRuns.find((r) => r.tools.has(h.tool) && fullOf(r.file));
      if (run)
        return `run by ${run.file}, full-history checkout ${cite(fullOf(run.file))}`;
    }
    if (h.where === "local" && h.kind === "build" && fallbacks[0])
      return `fallback version ${cite(fallbacks[0])}`;
    const d = deepen.find(
      (x) => x.file === h.file || runsTool(textOf(x.file), h),
    );
    if (d)
      return `${/--is-shallow-repository\b/.test(d.text) ? "shallow check" : "deepens"} ${cite(d)}`;
    const named = notes.find((n) => namesTool(n.near, h.tool));
    if (named) return `docs note ${cite(named)}`;
    const general = notes.find(inSetup);
    if (general) return `setup docs note ${cite(general)}`;
    return null;
  };
  const seen = new Set();
  const tools = history
    .filter((h) => {
      const k = `${h.tool}\0${h.file}`;
      return !seen.has(k) && seen.add(k);
    })
    .map(({ fallback, ...h }) => ({
      ...h,
      fallback: Boolean(fallback),
      handled_by: handledBy({ ...h, fallback }),
    }));
  const noteOnly = (t) => /^(setup )?docs note /.test(t.handled_by ?? "");
  const rank = (t) => (!t.handled_by ? 0 : noteOnly(t) ? 1 : 2);
  tools.sort((a, b) => rank(a) - rank(b));

  const once = (hits) =>
    hits.filter(
      (h, i) =>
        hits.findIndex((o) => o.file === h.file && o.line === h.line) === i,
    );
  const tls = once(bypasses);
  const fixed = once(proxies);
  const ca = once(caFiles);
  const unaware = proxyUnaware(tracked, envProxyOn);
  const ecosystems = (facts.inventory?.ecosystems?.detected ?? []).map(
    (e) => e.name,
  );
  return {
    files_scanned: files.length + ciFiles.length,
    network_use:
      ecosystems.length > 0 || fetches.length > 0 || unaware.length > 0,
    ecosystems,
    fetch_commands: fetches.slice(0, 3),
    tls_bypasses: tls.slice(0, LIMITS.sample),
    tls_bypass_count: tls.length,
    hard_coded: fixed.slice(0, LIMITS.sample),
    hard_coded_count: fixed.length,
    ca_overrides: ca.slice(0, LIMITS.sample),
    ca_override_count: ca.length,
    proxy_unaware: unaware.slice(0, LIMITS.sample),
    proxy_unaware_count: unaware.length,
    history_tools: tools.slice(0, LIMITS.sample),
    history_tool_count: tools.length,
    unhandled_count: tools.filter((t) => !t.handled_by).length,
    doc_note_only_count: tools.filter(noteOnly).length,
    ci_full_history: ciFull.slice(0, 5),
    deepens: deepen.slice(0, 3),
    fallbacks: fallbacks.slice(0, 3),
    doc_notes: notes
      .slice(0, 3)
      .map(({ near: _near, ...n }) => ({ ...n, in_setup: inSetup(n) })),
  };
}

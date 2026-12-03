import { statSync } from "node:fs";
import { isEngineFile } from "./detectors/not-source.mjs";
import {
  isArmOutput,
  isFile,
  isTracked,
  readSafe,
  trackedFiles,
} from "./detectors/utils.mjs";
import { CLAUDE_SETTINGS_PATHS, parseJsonc } from "./detectors/mcp.mjs";
import { detectProjects, tomlEntries } from "./detectors/inventory.mjs";
import { agentDocFiles, scanLines } from "./detectors/ci-access.mjs";
import { extractTriggers } from "./detectors/security.mjs";
import { detectServerFrameworks } from "./handoff.mjs";

const LIMITS = {
  fileBytes: 512 * 1024,
  totalBytes: 64 * 1024 * 1024,
  hits: 20,
  sample: 3,
  docHits: 5,
};

const VENDORED = /(^|\/)(node_modules|vendor|third_party|bower_components)\//;
const TEST_PATH =
  /(^|\/)(tests?|spec|__tests__|testdata|test-?data|fixtures?|__fixtures__|examples?|mocks?)\/|(^|\/)(conftest\.py|test_[^/]+|[^/]+[._-](test|spec)\.\w+)$/i;
const SKIP_READ =
  /\.(png|jpe?g|gif|bmp|ico|webp|avif|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|so|dylib|dll|exe|bin|o|a|wasm|woff2?|ttf|otf|eot|mp[34]|mov|webm|ogg|wav|psd|sqlite|db|parquet|pyc|lockb|min\.js|map)$|(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|Gemfile\.lock|composer\.lock|mix\.lock|packages\.lock\.json)$/i;

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const lineAt = (text, idx) => text.slice(0, idx).split("\n").length;
const round = (n) => Math.round(n * 100) / 100;

const ENV_FILE = /^\.env(\..+)?$|^[\w.-]+\.env$/;
const ENV_TEMPLATE =
  /(^|[.-])(example|sample|template|tmpl|tpl|dist|schema)([.-]|$)/i;
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)$/;
const KEYSTORE = /\.(p12|pfx)$/i;
const PEM = /\.(pem|key)$/i;
const PRIVATE_KEY =
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/;

const TOKEN_PREFILTER =
  /AKIA|ASIA|gh[pousr]_|github_pat_|xox[baprs]-|[sr]k_live_|PRIVATE KEY/;
const TOKEN_PATTERNS = [
  ["aws-access-key-id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{36}\b/g],
  ["github-fine-grained-pat", /\bgithub_pat_[A-Za-z0-9_]{60,}/g],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ["stripe-live-key", /\b[sr]k_live_[A-Za-z0-9]{20,}/g],
  ["private-key", new RegExp(PRIVATE_KEY.source, "g")],
];
const isFakeToken = (s) =>
  /example|test|fake|dummy|sample|placeholder|redacted|xxxx|0000|1234|abcd|(.)\1{5}/i.test(
    s,
  ) ||
  new Set(s.replace(/^(?:[a-z]+_)+|^(?:AKIA|ASIA)|^xox[a-z]-/, "")).size < 8;

const CREDENTIAL_NAME =
  /secret|token|passw|pwd|api_?key|private_?key|access_?key|auth|credential/i;
const PLACEHOLDER =
  /^$|^[$<{]|changeme|change_me|placeholder|your[-_ ]|example|dummy|redacted|replace|todo|^(.)\1*$/i;

function envCredentialKeys(text) {
  const keys = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
    );
    if (!m) continue;
    const value = m[2]
      .replace(/\s+#.*$/, "")
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    const urlPassword = /:\/\/[^:/\s]+:[^@\s]+@/.test(value);
    if ((CREDENTIAL_NAME.test(m[1]) || urlPassword) && !PLACEHOLDER.test(value))
      keys.push(m[1]);
  }
  return keys;
}

const MANAGER_PATTERNS = [
  ["SealedSecret", /^kind:\s*SealedSecret\b/m],
  [
    "ExternalSecret",
    /^kind:\s*(?:ExternalSecret|SecretStore|ClusterSecretStore)\b/m,
  ],
  [
    "Vault",
    /hashicorp\/vault-action|\bvault (?:kv|read) |\bVAULT_ADDR\b|\bhvac\b|node-vault|vault_generic_secret/,
  ],
  [
    "AWS Secrets Manager",
    /aws-secretsmanager|SecretsManagerClient|GetSecretValue|aws_secretsmanager_secret|aws secretsmanager /,
  ],
  [
    "AWS SSM Parameter Store",
    /aws ssm get-parameters?\b|GetParameterCommand|ssm:GetParameter|aws_ssm_parameter/,
  ],
  [
    "GCP Secret Manager",
    /@google-cloud\/secret-manager|google-cloud-secret-manager|secretmanager\.googleapis|google_secret_manager_secret|gcloud secrets /,
  ],
  [
    "Azure Key Vault",
    /@azure\/keyvault-secrets|azure-keyvault-secrets|Azure\.Security\.KeyVault|azurerm_key_vault_secret|az keyvault secret|Azure\/get-keyvault-secrets/,
  ],
  ["Doppler", /\bdoppler (?:run|secrets)\b|dopplerhq\//],
  [
    "1Password",
    /\bop (?:run|inject|read)\b|1password\/load-secrets-action|\bop:\/\/[\w-]+\//,
  ],
  [
    "Infisical",
    /\binfisical (?:run|export|secrets)\b|@infisical\/sdk|Infisical\/secrets-action/,
  ],
  // ${{ secrets.X }}, except the automatic GITHUB_TOKEN.
  ["GitHub Actions secrets", /\$\{\{\s*secrets\.(?!GITHUB_TOKEN\b)\w+/],
];
const GITLAB_SECRET_VAR =
  /\$\{?(?!CI_|GITLAB_)\w*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|CREDENTIALS?)\w*\}?/;

function envIgnored() {
  const text = readSafe(".gitignore");
  if (text == null) return { ignored: false, source: null };
  const glob = (g) =>
    new RegExp(
      `^${g
        .replace(/[.+^${}()|\\]/g, "\\$&")
        .replace(/\*+/g, ".*")
        .replace(/\?/g, ".")}$`,
    );
  let out = { ignored: false, source: null };
  text.split(/\r?\n/).forEach((raw, i) => {
    let l = raw.trim();
    if (!l || l.startsWith("#") || l.endsWith("/")) return;
    const negated = l.startsWith("!");
    l = l
      .replace(/^!/, "")
      .replace(/^\//, "")
      .replace(/^\*\*\//, "");
    if (l.includes("/") || !glob(l).test(".env")) return;
    out = negated
      ? { ignored: false, source: null }
      : { ignored: true, source: `.gitignore:${i + 1}` };
  });
  return out;
}

function secretFileKind(path) {
  const name = base(path);
  if (SSH_KEY.test(name)) return "ssh-key";
  if (KEYSTORE.test(name)) return "keystore";
  if (name === "credentials.json") return "credentials-json";
  if (PEM.test(name)) return "pem";
  if (name === ".npmrc") return "npmrc";
  if (ENV_FILE.test(name))
    return ENV_TEMPLATE.test(name) ? "env-template" : "env";
  return null;
}

const SCHEMA_FILE =
  /\.(prisma|graphql|gql|sql|proto|avsc)$|(^|\/)(models?|entities|entity|schemas?)(\/|\.\w+$)|\.(entity|model|schema)\.[cm]?[jt]s$|(^|\/)db\/(schema\.rb|migrate\/)|(^|\/)migrations?\//i;
const PII_FIELD =
  /\b(e-?mail(?:_?address)?|phone(?:_?number)?|mobile_?number|ssn|social_?security(?:_?number)?|dob|date_?of_?birth|birth_?date|(?:home_|street_|postal_|mailing_|billing_|shipping_)?address|passport(?:_?number)?|tax_?id|national_?id|credit_?card(?:_?number)?|card_?number|password(?:_?hash)?)\b/i;
const REDACTION_PATTERNS = [
  ["pino redact", /\bredact\s*:/, /\bpino\b/],
  ["Rails filter_parameters", /\bfilter_parameters\b/],
  ["Django sensitive_variables", /\bsensitive_(?:variables|post_parameters)\b/],
  [
    "Serilog masking",
    /ByMaskingProperties|Serilog\.Enrichers\.Sensitive|WithSensitiveDataMasking/,
  ],
  [
    "logback masking",
    /MaskingPatternLayout|<maskPattern>|MaskingJsonGeneratorDecorator/,
  ],
  ["slog ReplaceAttr", /\bReplaceAttr\s*:/, /log\/slog/],
  [
    "structlog processor",
    /\bdef \w*(?:redact|mask|scrub|censor|sanitiz)\w*\(/i,
    /\bstructlog\b/,
  ],
];
const MANIFEST =
  /(^|\/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|setup\.py|setup\.cfg|Gemfile|[\w.-]+\.gemspec|[\w.-]+\.[cf]sproj|go\.mod|pom\.xml|build\.gradle(\.kts)?|Cargo\.toml|composer\.json|mix\.exs)$/;
const SYNTHETIC_PATTERNS = [
  ["@faker-js/faker", /@faker-js\/faker/],
  ["faker", /(?<![\w@/.-])faker(?![\w-])/i],
  ["fakerphp", /fakerphp\/faker/],
  ["factory_bot", /factory_bot/],
  ["factory_boy", /factory[-_]boy/i],
  ["Bogus", /Include=["']Bogus["']/],
  ["gofakeit", /gofakeit/],
  ["datafaker", /net\.datafaker|javafaker/],
  ["ex_machina", /:ex_machina\b/],
];
const DATA_RULES =
  /\b(?:PII|GDPR|HIPAA|CCPA|personal(?:ly identifiable)? (?:data|information)|sensitive data|data[- ]handling|data protection)\b/i;
const PROSE = /\.(md|markdown|rst|txt)$/i;
const SKILL_FILE =
  /(^|\/)(\.agents|\.claude|\.github)\/(skills|commands|agents)\/|^skills\//;

function owningApp(path, byDir) {
  let dir = path;
  while (dir.includes("/")) {
    dir = dir.slice(0, dir.lastIndexOf("/"));
    if (byDir.has(dir)) return byDir.get(dir);
  }
  return byDir.get(".") ?? null;
}

function emptySecrets() {
  return {
    committed_files: [],
    tracked_env_files: [],
    env_templates: [],
    token_hits: [],
    token_hit_count: 0,
  };
}

function noteCommitted(secrets, path, kind, in_test_path, extra = null) {
  secrets.committed_files.push(
    extra
      ? { path, kind, ...extra, in_test_path }
      : { path, kind, in_test_path },
  );
}

const NAME_ONLY_SECRET_KINDS = new Set([
  "ssh-key",
  "keystore",
  "credentials-json",
]);

function noteNameOnlySecrets(path, kind, in_test_path, secrets, addManager) {
  if (NAME_ONLY_SECRET_KINDS.has(kind))
    noteCommitted(secrets, path, kind, in_test_path);
  const name = base(path);
  if (name === ".sops.yaml" || name === ".sops.yml")
    addManager("SOPS", path, 1);
}

function openTrackedText(path, bytesUsed) {
  if (SKIP_READ.test(path) || isArmOutput(path)) return { status: "skip" };
  let size;
  try {
    size = statSync(path).size;
  } catch {
    return { status: "skip" };
  }
  if (size > LIMITS.fileBytes) return { status: "skip" };
  if (bytesUsed + size > LIMITS.totalBytes) return { status: "truncate" };
  const text = readSafe(path);
  if (text == null || text.slice(0, 8000).includes("\0"))
    return { status: "skip" };
  return { status: "ok", text, size };
}

function collectKindSecrets(path, text, kind, in_test_path, secrets) {
  if (kind === "pem" && PRIVATE_KEY.test(text))
    noteCommitted(secrets, path, "private-key", in_test_path);
  if (kind === "npmrc") {
    const m = text.match(/^.*_authToken\s*=\s*(?!\$\{)\S+/m);
    if (m)
      noteCommitted(secrets, path, "npmrc-token", in_test_path, {
        line: lineAt(text, m.index),
      });
  }
  if (kind === "env") {
    const keys = envCredentialKeys(text);
    if (keys.length)
      noteCommitted(secrets, path, "env", in_test_path, {
        keys: keys.slice(0, 5),
      });
    else secrets.tracked_env_files.push(path);
  }
  if (kind === "env-template") secrets.env_templates.push(path);
}

const SAMPLE_VALUE_KINDS = new Set(["env-template"]);

function holdsSampleTokenValues(kind) {
  return SAMPLE_VALUE_KINDS.has(kind);
}

function alreadyReportedAsCommittedKey(type, kind) {
  return type === "private-key" && kind === "pem";
}

function collectTokenHits(path, text, kind, in_test_path, secrets) {
  if (holdsSampleTokenValues(kind) || !TOKEN_PREFILTER.test(text)) return;
  for (const [type, re] of TOKEN_PATTERNS) {
    if (alreadyReportedAsCommittedKey(type, kind)) continue;
    for (const m of text.matchAll(re)) {
      if (type !== "private-key" && isFakeToken(m[0])) continue;
      secrets.token_hit_count++;
      if (secrets.token_hits.length < LIMITS.hits)
        secrets.token_hits.push({
          path,
          line: lineAt(text, m.index),
          type,
          in_test_path,
        });
    }
  }
}

function noteGitCrypt(path, text, addManager) {
  if (base(path) === ".gitattributes" && text.includes("filter=git-crypt"))
    addManager(
      "git-crypt",
      path,
      lineAt(text, text.indexOf("filter=git-crypt")),
    );
}

function skipManagerCredit(path, engine, in_test_path, managers, mgr) {
  return engine || managers.has(mgr) || in_test_path || PROSE.test(path);
}

function noteManagerPatterns(path, text, ctx) {
  const { engine, in_test_path, managers, addManager } = ctx;
  for (const [mgr, re] of MANAGER_PATTERNS) {
    if (skipManagerCredit(path, engine, in_test_path, managers, mgr)) continue;
    const m = text.match(re);
    if (m) addManager(mgr, path, lineAt(text, m.index));
  }
}

function noteGitlabCiVars(path, text, managers, addManager) {
  if (
    !/(^|\/)\.gitlab-ci\.ya?ml$/.test(path) ||
    managers.has("GitLab CI variables")
  )
    return;
  const m = text.match(GITLAB_SECRET_VAR);
  if (m) addManager("GitLab CI variables", path, lineAt(text, m.index));
}

function collectManagers(path, text, ctx) {
  noteGitCrypt(path, text, ctx.addManager);
  noteManagerPatterns(path, text, ctx);
  noteGitlabCiVars(path, text, ctx.managers, ctx.addManager);
}

function collectPersonalData(path, text, app) {
  if (!SCHEMA_FILE.test(path) || app.personal_data.length >= LIMITS.sample)
    return;
  const m = text.match(PII_FIELD);
  if (m)
    app.personal_data.push({
      path,
      line: lineAt(text, m.index),
      field: m[1].toLowerCase(),
    });
}

function collectRedaction(path, text, app) {
  if (app.redaction.length >= LIMITS.sample) return;
  const hit = REDACTION_PATTERNS.find(
    ([, re, gate]) => (!gate || gate.test(text)) && re.test(text),
  );
  if (hit)
    app.redaction.push({
      path,
      line: lineAt(text, text.search(hit[1])),
      tool: hit[0],
    });
}

function collectSynthetic(path, text, app) {
  if (!MANIFEST.test(path)) return;
  for (const [tool, re] of SYNTHETIC_PATTERNS) {
    if (app.synthetic_data.length < LIMITS.sample && re.test(text))
      app.synthetic_data.push({ path, tool });
  }
}

function collectAppSignals(path, text, app) {
  collectPersonalData(path, text, app);
  collectRedaction(path, text, app);
  collectSynthetic(path, text, app);
}

function mayCreditAppSignals(path, isEngineCode, app) {
  if (isEngineCode || !app) return false;
  return !(PROSE.test(path) && !MANIFEST.test(path));
}

function scanFileContents(path, text, ctx) {
  const {
    kind,
    in_test_path,
    isEngineCode,
    secrets,
    managers,
    addManager,
    byDir,
  } = ctx;
  collectKindSecrets(path, text, kind, in_test_path, secrets);
  collectTokenHits(path, text, kind, in_test_path, secrets);
  collectManagers(path, text, {
    engine: isEngineCode,
    in_test_path,
    managers,
    addManager,
  });
  const app = owningApp(path, byDir);
  if (!mayCreditAppSignals(path, isEngineCode, app)) return;
  collectAppSignals(path, text, app);
}

function scanTracked(apps) {
  const byDir = new Map(apps.map((a) => [a.dir, a]));
  const secrets = emptySecrets();
  const managers = new Map();
  const addManager = (name, path, line) => {
    if (!managers.has(name)) managers.set(name, { name, path, line });
  };
  let bytes = 0;
  let files = 0;
  let truncated = false;

  for (const path of trackedFiles()) {
    if (VENDORED.test(path)) continue;
    const isEngineCode = isEngineFile(path);
    const kind = secretFileKind(path);
    const in_test_path = TEST_PATH.test(path);
    noteNameOnlySecrets(path, kind, in_test_path, secrets, addManager);
    const opened = openTrackedText(path, bytes);
    if (opened.status === "truncate") {
      truncated = true;
      break;
    }
    if (opened.status === "skip") continue;
    bytes += opened.size;
    files++;
    scanFileContents(path, opened.text, {
      kind,
      in_test_path,
      isEngineCode,
      secrets,
      managers,
      addManager,
      byDir,
    });
  }
  return {
    secrets,
    managers: [...managers.values()],
    files_scanned: files,
    bytes_scanned: bytes,
    truncated,
  };
}

const DEPENDABOT_PATHS = [".github/dependabot.yml", ".github/dependabot.yaml"];
const RENOVATE_PATHS = [
  "renovate.json",
  "renovate.json5",
  ".renovaterc",
  ".renovaterc.json",
  ".renovaterc.json5",
  ".github/renovate.json",
  ".github/renovate.json5",
  ".gitlab/renovate.json",
  ".gitlab/renovate.json5",
];
const DEPENDABOT_ECOSYSTEMS = {
  npm: "node",
  bun: "node",
  pip: "python",
  pipenv: "python",
  poetry: "python",
  uv: "python",
  gomod: "go",
  cargo: "rust",
  maven: "jvm",
  gradle: "jvm",
  nuget: "dotnet",
  "dotnet-sdk": "dotnet",
  bundler: "ruby",
  composer: "php",
  mix: "elixir",
  swift: "swift",
  terraform: "terraform",
};
const RENOVATE_MANAGERS = {
  npm: "node",
  bun: "node",
  pip_requirements: "python",
  "pip-compile": "python",
  pip_setup: "python",
  pipenv: "python",
  poetry: "python",
  pep621: "python",
  pep723: "python",
  "setup-cfg": "python",
  gomod: "go",
  cargo: "rust",
  maven: "jvm",
  gradle: "jvm",
  sbt: "jvm",
  nuget: "dotnet",
  bundler: "ruby",
  composer: "php",
  mix: "elixir",
  swift: "swift",
  cocoapods: "swift",
  terraform: "terraform",
};
const UPDATABLE = new Set(Object.values(DEPENDABOT_ECOSYSTEMS));

const UNIT_DAYS = { m: 1 / 1440, h: 1 / 24, d: 1, w: 7, mo: 30, y: 365 };
const UNITS = [
  [/^(minutes?|mins?|m)$/, "m"],
  [/^(hours?|hrs?|h)$/, "h"],
  [/^(days?|d)$/, "d"],
  [/^(weeks?|w)$/, "w"],
  [/^(months?|mo)$/, "mo"],
  [/^(years?|y)$/, "y"],
];

export function toDays(value, unit = "d") {
  const s = String(value).trim().toLowerCase();
  const iso = s.match(/^p(?:(\d+)w)?(?:(\d+)d)?(?:t(?:(\d+)h)?(?:(\d+)m)?)?$/);
  if (iso && s !== "p")
    return round(
      (+iso[1] || 0) * 7 +
        (+iso[2] || 0) +
        (+iso[3] || 0) / 24 +
        (+iso[4] || 0) / 1440,
    );
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([a-z]*)$/);
  if (!m) return null;
  const u = m[2] ? UNITS.find(([re]) => re.test(m[2]))?.[1] : unit;
  return u ? round(+m[1] * UNIT_DAYS[u]) : null;
}

// Ecosystems whose cooldown takes only `default-days`: the options reference's
// cooldown table marks "SemVer-bump days supported" as not supported for these
// (same source as below), so their semver-*-days keys are ignored.
const NO_SEMVER_COOLDOWN = new Set([
  "bazel",
  "devcontainers",
  "docker",
  "docker-compose",
  "github-actions",
  "gitsubmodule",
  "helm",
  "nix",
  "opentofu",
  "pre-commit",
  "terraform",
  "vcpkg",
]);

// Dependabot `updates:` entries: { ecosystem, line, days, default, groups }.
// `days` is the shortest cooldown any semver level gets. Levels not set fall
// back to `default-days`, and Dependabot waits 3 days by default "even when
// cooldown is not configured" (`default: true` then). Source:
// https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference#cooldown-
export function parseDependabot(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^updates\s*:/.test(l));
  if (start === -1) return [];
  const items = [];
  let itemIndent = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const dash = l.match(/^(\s*)-\s/);
    if (!dash && !/^\s/.test(l)) break;
    if (dash && (itemIndent === null || dash[1].length === itemIndent)) {
      itemIndent = dash[1].length;
      items.push({ line: i + 1, text: "" });
    }
    if (items.length) items[items.length - 1].text += l + "\n";
  }
  return items
    .map(({ line, text: t }) => {
      const eco = t.match(/package-ecosystem\s*:\s*["']?([\w-]+)/);
      const num = (k) => {
        const m = t.match(new RegExp(`${k}\\s*:\\s*(\\d+)`));
        return m ? +m[1] : undefined;
      };
      const def = num("default-days");
      const semver =
        eco && NO_SEMVER_COOLDOWN.has(eco[1])
          ? []
          : ["semver-major-days", "semver-minor-days", "semver-patch-days"];
      const levels = semver.length
        ? semver.map((k) => num(k) ?? def ?? 3)
        : [def ?? 3];
      return {
        ecosystem: eco ? eco[1] : null,
        line,
        days: Math.min(...levels),
        default: !/^\s*cooldown\s*:/m.test(t),
        groups: /^\s*groups\s*:/m.test(t),
      };
    })
    .filter((it) => it.ecosystem);
}

function renovateConfig() {
  const path = RENOVATE_PATHS.find((p) => isFile(p));
  if (path) {
    const text = readSafe(path) ?? "";
    return { path, text, parsed: parseJsonc(text) };
  }
  const pkg = parseJsonc(readSafe("package.json") ?? "");
  if (pkg?.renovate && typeof pkg.renovate === "object") {
    return {
      path: "package.json",
      text: JSON.stringify(pkg.renovate),
      parsed: pkg.renovate,
    };
  }
  return null;
}

function renovateAge(text) {
  const ages = [
    ...[
      ...text.matchAll(/["']?minimumReleaseAge["']?\s*:\s*["']([^"']+)["']/g),
    ].map((m) => [toDays(m[1]), m.index]),
    ...[...text.matchAll(/["']?stabilityDays["']?\s*:\s*(\d+)/g)].map((m) => [
      +m[1],
      m.index,
    ]),
  ]
    .filter(([d]) => d != null)
    .sort((a, b) => a[0] - b[0]);
  if (ages.length) return { days: ages[0][0], line: lineAt(text, ages[0][1]) };
  const preset = text.match(/security:minimumReleaseAgeNpm/);
  return preset
    ? { days: 3, line: lineAt(text, preset.index), node_only: true }
    : null;
}

// Package-manager waiting periods: pnpm and Yarn (node), uv (python). A uv
// timestamp is a fixed cutoff, not a rolling wait: reported with days null.
function managerGates() {
  const out = [];
  const files = trackedFiles()
    .filter(
      (p) =>
        !VENDORED.test(p) &&
        /(^|\/)(pnpm-workspace\.yaml|\.yarnrc\.yml|pyproject\.toml|uv\.toml)$/.test(
          p,
        ),
    )
    .slice(0, 20);
  for (const path of files) {
    const text = readSafe(path) ?? "";
    const name = base(path);
    const gate = (tool, ecosystem, re, unit) => {
      const m = text.match(re);
      const days = m
        ? toDays(m[1].trim().replace(/^["']|["']$/g, ""), unit)
        : null;
      if (days != null)
        out.push({
          tool,
          path,
          line: lineAt(text, m.index),
          days,
          ecosystems: [ecosystem],
        });
    };
    if (name === "pnpm-workspace.yaml")
      gate("pnpm", "node", /^minimumReleaseAge\s*:\s*(.+?)\s*(?:#.*)?$/m, "m");
    if (name === ".yarnrc.yml")
      gate("yarn", "node", /^npmMinimalAgeGate\s*:\s*(.+?)\s*(?:#.*)?$/m, "m");
    if (name === "pyproject.toml" || name === "uv.toml") {
      const key =
        name === "uv.toml" ? "exclude-newer" : "tool.uv.exclude-newer";
      const e = tomlEntries(text).find((x) => x.path.join(".") === key);
      if (!e) continue;
      const raw = e.value.replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
      const fixed = /^\d{4}-\d{2}-\d{2}/.test(raw);
      const days = fixed ? null : toDays(raw);
      const line =
        text
          .split(/\r?\n/)
          .findIndex((l) => /^\s*(?:tool\.uv\.)?exclude-newer\s*=/.test(l)) + 1;
      if (fixed || days != null)
        out.push({
          tool: "uv",
          path,
          line,
          days,
          ecosystems: ["python"],
          ...(fixed ? { fixed_cutoff: raw } : {}),
        });
    }
  }
  return out;
}

function noteBotDays(daysByEcosystemThenTool, eco, tool, days) {
  if (!daysByEcosystemThenTool.has(eco)) daysByEcosystemThenTool.set(eco, {});
  (daysByEcosystemThenTool.get(eco)[tool] ??= []).push(days);
}

function classifyDependabotEcosystem(raw) {
  const mapped = DEPENDABOT_ECOSYSTEMS[raw];
  return mapped ? { eco: mapped, other: false } : { eco: raw, other: true };
}

function collectDependabot(bots, periods, daysByEcosystemThenTool) {
  const dbPath = DEPENDABOT_PATHS.find((p) => isFile(p));
  if (!dbPath) return;
  const items = parseDependabot(readSafe(dbPath) ?? "");
  const ecos = new Set();
  const other = new Set();
  for (const it of items) {
    const { eco, other: isOther } = classifyDependabotEcosystem(it.ecosystem);
    (isOther ? other : ecos).add(eco);
    noteBotDays(daysByEcosystemThenTool, eco, "dependabot", it.days);
    periods.push({
      tool: "dependabot",
      path: dbPath,
      line: it.line,
      days: it.days,
      ...(it.default && { default: true }),
      ecosystems: [eco],
    });
  }
  bots.push({
    tool: "dependabot",
    path: dbPath,
    ecosystems: [...ecos],
    other_ecosystems: [...other],
    grouping: items.some((it) => it.groups),
  });
}

function renovateEcosystems(rc, required) {
  // Renovate runs every manager it finds unless `enabledManagers` narrows it.
  const enabled = Array.isArray(rc.parsed?.enabledManagers)
    ? rc.parsed.enabledManagers.map(String)
    : null;
  if (!enabled) return { ecos: required, other: [], enabled: null };
  return {
    ecos: [
      ...new Set(enabled.map((m) => RENOVATE_MANAGERS[m]).filter(Boolean)),
    ],
    other: enabled.filter((m) => !RENOVATE_MANAGERS[m]),
    enabled,
  };
}

function renovateAgeDays(age, eco) {
  return age && (!age.node_only || eco === "node") ? age.days : null;
}

function renovatePeriodEcosystems(age, enabled, ecos, other) {
  if (age.node_only) return ["node"];
  if (enabled) return [...ecos, ...other];
  return ["all"];
}

function collectRenovate(bots, periods, daysByEcosystemThenTool, required) {
  const rc = renovateConfig();
  if (!rc) return;
  const { ecos, other, enabled } = renovateEcosystems(rc, required);
  const age = renovateAge(rc.text);
  for (const eco of [...ecos, ...other])
    noteBotDays(
      daysByEcosystemThenTool,
      eco,
      "renovate",
      renovateAgeDays(age, eco),
    );
  if (age) {
    periods.push({
      tool: "renovate",
      path: rc.path,
      line: age.line,
      days: age.days,
      ecosystems: renovatePeriodEcosystems(age, enabled, ecos, other),
    });
  }
  bots.push({
    tool: "renovate",
    path: rc.path,
    ecosystems: ecos,
    other_ecosystems: other,
    grouping: /groupName|"group:/.test(rc.text),
  });
}

function shortestBotWaitDays(daysByTool) {
  const perBot = Object.values(daysByTool).map((ds) =>
    ds.some((d) => d != null) ? Math.min(...ds.map((d) => d ?? 0)) : null,
  );
  if (!perBot.length) return null;
  if (perBot.includes(null)) return null;
  return Math.min(...perBot);
}

function gateFloorDays(eco, gates) {
  return gates.filter((g) => g.ecosystems.includes(eco)).map((g) => g.days);
}

function waitingDaysFor(eco, daysByEcosystemThenTool, gates) {
  const bot = shortestBotWaitDays(daysByEcosystemThenTool.get(eco) ?? {});
  const gated = gateFloorDays(eco, gates);
  if (!gated.length) return bot;
  return Math.max(bot ?? 0, ...gated);
}

function ecosystemRows(
  required,
  covered,
  bots,
  daysByEcosystemThenTool,
  gates,
) {
  return [...new Set([...required, ...covered])].map((name) => ({
    name,
    required: required.includes(name),
    bots: bots
      .filter(
        (b) => b.ecosystems.includes(name) || b.other_ecosystems.includes(name),
      )
      .map((b) => b.tool),
    waiting_days: waitingDaysFor(name, daysByEcosystemThenTool, gates),
  }));
}

function buildDependencyUpdates(inventory) {
  const detected = inventory?.ecosystems?.detected ?? [];
  const required = detected
    .filter((e) => e.detected_by === "manifest" && UPDATABLE.has(e.name))
    .map((e) => e.name);
  const bots = [];
  const periods = [];
  const daysByEcosystemThenTool = new Map();
  collectDependabot(bots, periods, daysByEcosystemThenTool);
  collectRenovate(bots, periods, daysByEcosystemThenTool, required);
  const all = managerGates();
  periods.push(...all);
  const gates = all.filter((g) => g.days != null);
  const covered = new Set(
    bots.flatMap((b) => [...b.ecosystems, ...b.other_ecosystems]),
  );
  return {
    bots,
    required_ecosystems: required,
    ecosystems: ecosystemRows(
      required,
      covered,
      bots,
      daysByEcosystemThenTool,
      gates,
    ),
    waiting_periods: periods,
    grouping: bots.some((b) => b.grouping),
  };
}

const FIRST_PARTY = /^(actions|github)\//i;
const SHA = /^[0-9a-f]{40}$/i;
const PR_HEAD_CHECKOUT =
  /^\s*(?:-\s+)?(?:ref|repository)\s*:.*github\.(?:event\.pull_request\.head\.|head_ref\b)|\bgh pr checkout\b|\bgit (?:checkout|fetch)\b.*(?:pull_request\.head\.|github\.head_ref|refs\/pull\/)/;

function emptyWorkflowAudit() {
  return {
    top: null,
    inJobs: false,
    jobIndent: null,
    job: null,
    jobs: [],
    writeAll: [],
    unpinned: [],
    headCheckout: [],
    thirdParty: 0,
  };
}

function permissionsLabel(top, jobs, missing) {
  if (top) return "top-level";
  if (jobs.length && !missing.length) return "all-jobs";
  if (missing.length < jobs.length) return "some-jobs";
  return "none";
}

function noteTopLevelWorkflowLine(l, perm, state) {
  state.inJobs = /^jobs\s*:/.test(l);
  state.job = null;
  if (perm) state.top = perm[1].replace(/^["']|["']$/g, "") || "block";
}

function startWorkflowJob(l, state) {
  const m = l.match(/^\s*["']?([\w-]+)["']?\s*:/);
  state.job = m ? { name: m[1], permissions: false, childIndent: null } : null;
  if (state.job) state.jobs.push(state.job);
}

function markJobPermissions(indent, perm, state) {
  if (!state.job || indent <= state.jobIndent) return;
  state.job.childIndent ??= indent;
  if (perm && indent === state.job.childIndent) state.job.permissions = true;
}

function noteJobLine(l, indent, perm, state) {
  if (!state.inJobs) return;
  state.jobIndent ??= indent;
  if (indent === state.jobIndent) startWorkflowJob(l, state);
  else markJobPermissions(indent, perm, state);
}

function isThirdPartyActionRef(ref) {
  if (ref.startsWith("docker://")) return !ref.includes("@sha256:");
  return !FIRST_PARTY.test(ref);
}

function noteUsesLine(l, lineNo, state) {
  const uses = l.match(/^\s*(?:-\s+)?uses\s*:\s*["']?([^"'\s#]+)/);
  if (!uses || uses[1].startsWith("./") || uses[1].includes("${{")) return;
  const ref = uses[1];
  if (!isThirdPartyActionRef(ref)) return;
  state.thirdParty++;
  const docker = ref.startsWith("docker://");
  const at = ref.lastIndexOf("@");
  if (docker || at === -1 || !SHA.test(ref.slice(at + 1)))
    state.unpinned.push({ line: lineNo, uses: ref });
}

function scanWorkflowLine(l, lineNo, state) {
  if (!l.trim() || /^\s*#/.test(l)) return;
  const indent = l.match(/^\s*/)[0].length;
  const perm = l.match(/^\s*permissions\s*:\s*(.*?)\s*(?:#.*)?$/);
  if (perm && /^["']?write-all["']?$/.test(perm[1]))
    state.writeAll.push(lineNo);
  if (indent === 0) {
    noteTopLevelWorkflowLine(l, perm, state);
    return;
  }
  noteJobLine(l, indent, perm, state);
  noteUsesLine(l, lineNo, state);
  if (PR_HEAD_CHECKOUT.test(l)) state.headCheckout.push(lineNo);
}

export function auditWorkflow(text) {
  const state = emptyWorkflowAudit();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++)
    scanWorkflowLine(lines[i], i + 1, state);
  const prTarget = extractTriggers(text, "github-actions").raw_events.includes(
    "pull_request_target",
  );
  const missing = state.jobs.filter((j) => !j.permissions).map((j) => j.name);
  return {
    permissions: permissionsLabel(state.top, state.jobs, missing),
    jobs_without_permissions: state.top ? [] : missing.slice(0, LIMITS.sample),
    write_all_lines: state.writeAll,
    third_party_actions: state.thirdParty,
    unpinned: state.unpinned.slice(0, LIMITS.sample),
    unpinned_count: state.unpinned.length,
    pull_request_target: prTarget,
    pr_head_checkout_lines: prTarget ? state.headCheckout : [],
  };
}

function buildWorkflows(ci) {
  const files = (ci?.workflows ?? [])
    .filter((w) => w.provider === "github-actions")
    .map((w) => ({ path: w.path, ...auditWorkflow(readSafe(w.path) ?? "") }));
  return { count: files.length, files };
}

const SECRET_PATH =
  /\.env|\.pem|\.key|secret|credential|id_rsa|\.ssh|\.aws|\.npmrc|\.netrc/i;
const SECRET_PATH_RULE = new RegExp(
  `^(?:Read|Edit|Write|MultiEdit)\\(.*(?:${SECRET_PATH.source})`,
  "i",
);
const FIREWALL_TEXT = /\b(?:iptables|ip6tables|ipset|nft|ufw)\b/;
const SANDBOX_DOC_PATTERNS = {
  sandbox:
    /\bsandbox(?:ed|es|ing)?\b|\bdev ?containers?\b|\bisolated (?:workspace|environment|container)/i,
  network:
    /\b(?:egress|firewall|allow-?list(?:ed)?|outbound|network access)\b/i,
  credentials:
    /\b(?:credentials?|secrets?|tokens?)\b.*\b(?:out of (?:the )?(?:agent'?s )?reach|never (?:read|see|access)|not (?:readable|accessible)|deny|denied|blocked)\b/i,
};
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const strs = (v) => (Array.isArray(v) ? v.map(String) : []);

function claudeSandbox() {
  return CLAUDE_SETTINGS_PATHS.filter(isTracked).map((path) => {
    const p = obj(parseJsonc(readSafe(path) ?? ""));
    const sb = obj(p.sandbox);
    const perms = obj(p.permissions);
    return {
      path,
      sandbox_enabled: sb.enabled === true,
      // Without it the sandbox is advisory: commands run unsandboxed when it
      // can't start.
      fail_if_unavailable: sb.failIfUnavailable === true,
      excluded_commands: strs(sb.excludedCommands).slice(0, LIMITS.sample),
      allowed_domains: strs(obj(sb.network).allowedDomains).length,
      webfetch_domain_rules: strs(perms.allow).filter((r) =>
        /^WebFetch\(domain:/.test(r),
      ).length,
      secret_deny_rules: [
        ...strs(perms.deny).filter((r) => SECRET_PATH_RULE.test(r)),
        ...strs(obj(sb.filesystem).denyRead).filter((r) => SECRET_PATH.test(r)),
      ].slice(0, LIMITS.sample),
      default_mode:
        typeof perms.defaultMode === "string" ? perms.defaultMode : null,
    };
  });
}

function codexSandbox() {
  const path = ".codex/config.toml";
  if (!isTracked(path)) return null;
  const entries = tomlEntries(readSafe(path) ?? "");
  const val = (key) =>
    entries
      .find((e) => e.path.join(".") === key)
      ?.value.replace(/\s+#.*$/, "")
      .replace(/^["']|["']$/g, "") ?? null;
  return {
    path,
    sandbox_mode: val("sandbox_mode"),
    network_access: val("sandbox_workspace_write.network_access"),
  };
}

function geminiSandbox() {
  const path = ".gemini/settings.json";
  if (!isTracked(path)) return null;
  const p = obj(parseJsonc(readSafe(path) ?? ""));
  const v = obj(p.tools).sandbox ?? p.sandbox;
  return { path, sandbox: v === false || v == null ? null : String(v) };
}

function devcontainer() {
  const files = trackedFiles().filter(
    (p) => p === ".devcontainer.json" || p.startsWith(".devcontainer/"),
  );
  const configs = files.filter((p) => /devcontainer\.json$/.test(p));
  const firewall = files.filter(
    (p) =>
      /firewall/i.test(base(p)) ||
      (/\.(sh|bash|ps1)$|Dockerfile$/.test(p) &&
        FIREWALL_TEXT.test(readSafe(p) ?? "")),
  );
  const noNetwork = configs.filter((p) =>
    /--network[= ]none/.test(readSafe(p) ?? ""),
  );
  return {
    configs: configs.slice(0, LIMITS.sample),
    firewall: [...firewall, ...noNetwork].slice(0, LIMITS.sample),
  };
}

// Docker the repo's own tooling runs. The Claude sandbox can't run docker, so
// enabling it means an excludedCommands entry.
const DOCKER_FILE =
  /(^|\/)(?:Dockerfile(?:\.[\w-]+)?|[\w.-]+\.Dockerfile|(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml)$/i;
const DOCKER_CMD =
  /\bdocker(?:-compose)?\s+(?:compose|run|build|exec|up|push|pull)\b|\bdocker-compose\b/;

function dockerTooling() {
  const tracked = trackedFiles();
  const scripts = Object.values(
    obj(obj(parseJsonc(readSafe("package.json") ?? "")).scripts),
  ).map(String);
  const made = ["Makefile", "makefile", "justfile", "Taskfile.yml"].filter(
    (p) => isTracked(p) && DOCKER_CMD.test(readSafe(p) ?? ""),
  );
  return [
    ...(scripts.some((c) => DOCKER_CMD.test(c)) && isTracked("package.json")
      ? ["package.json"]
      : []),
    ...made,
    ...tracked.filter(
      (p) => DOCKER_FILE.test(p) && !p.startsWith(".devcontainer/"),
    ),
  ].slice(0, LIMITS.sample);
}

export function buildSafePassage(facts) {
  const dirs = detectProjects().all_dirs;
  const apps = (dirs.length ? dirs : ["."]).map((dir) => ({
    dir,
    personal_data: [],
    redaction: [],
    synthetic_data: [],
  }));
  const scan = scanTracked(apps);
  const specRoot =
    facts.specs?.detected && facts.specs.root
      ? facts.specs.root.replace(/\/$/, "") + "/"
      : null;
  const skillRoots = (facts.config?.paths?.skills?.paths ?? [])
    .filter((r) => r !== ".")
    .map((r) => `${r}/`);
  const docs = agentDocFiles(facts.briefing?.file ?? null, {
    paths: facts.config?.paths,
  }).filter(
    (p) =>
      !SKILL_FILE.test(p) &&
      !skillRoots.some((r) => p.startsWith(r)) &&
      !(specRoot && p.startsWith(specRoot)),
  );
  return {
    secrets: {
      ...scan.secrets,
      env_ignored: envIgnored(),
      managers: scan.managers,
    },
    dependency_updates: buildDependencyUpdates(facts.inventory),
    workflows: buildWorkflows(facts.guardrails?.ci_workflows),
    sandbox: {
      claude: claudeSandbox(),
      codex: codexSandbox(),
      gemini: geminiSandbox(),
      devcontainer: devcontainer(),
      docker: dockerTooling(),
      docs: scanLines(docs, SANDBOX_DOC_PATTERNS, LIMITS.sample),
    },
    sensitive_data: {
      app_count: apps.length,
      apps: apps.filter(
        (a) =>
          a.personal_data.length ||
          a.redaction.length ||
          a.synthetic_data.length,
      ),
      written_rules: scanLines(docs, { rules: DATA_RULES }, LIMITS.docHits)
        .rules,
    },
    scan: {
      files_scanned: scan.files_scanned,
      bytes_scanned: scan.bytes_scanned,
      truncated: scan.truncated,
    },
    dast_targets: dastTargets(facts),
  };
}

function dastTargets(facts) {
  const roots = detectServerFrameworks(facts);
  const apps = roots.filter((p) => p.frameworks.length);
  return {
    projects: roots.length,
    app_count: apps.length,
    apps: apps.slice(0, 10).map((a) => ({
      dir: a.dir,
      frameworks: a.frameworks.map((f) => f.name),
    })),
  };
}

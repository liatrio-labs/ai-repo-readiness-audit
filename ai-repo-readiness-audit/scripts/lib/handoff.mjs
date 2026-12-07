import { execFileSync } from "node:child_process";
import { isArmOutput, readSafe, trackedFiles } from "./detectors/utils.mjs";
import { isEngineCopy } from "./detectors/not-source.mjs";
import { labelLines, outsideCodeBlocks } from "./detectors/markdown.mjs";
import { extractTriggers } from "./detectors/security.mjs";

const LIMITS = {
  sample: 5,
  appFiles: 300,
  configFiles: 2000,
  docFiles: 1500,
  bytes: 512 * 1024,
};

const THIRD_PARTY_RE =
  /(^|\/)(node_modules|vendor|third_party|bower_components)\//;
const NOT_DEPLOYED_RE =
  /(^|\/)(\.devcontainer|examples?|samples?|fixtures?|testdata|tests?|__tests__)\//;
const TEST_FILE_RE =
  /(^|\/)(tests?|__tests__|spec|testdata)\/|[._-](test|spec)\.\w+$|_test\.go$/;
const SOURCE_RE =
  /\.(m?[jt]sx?|cjs|py|go|rs|java|kt|scala|cs|fs|rb|php|exs?)$/i;

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const depth = (p) => p.split("/").length;
const readSmall = (p) => {
  const t = readSafe(p);
  return t && t.length <= LIMITS.bytes ? t : null;
};
const lineOf = (text, re) => {
  const i = (text ?? "").split(/\r?\n/).findIndex((l) => re.test(l));
  return i === -1 ? null : i + 1;
};
const ownFiles = () => trackedFiles().filter((p) => !THIRD_PARTY_RE.test(p));

const MANIFEST_RE =
  /^(package\.json|deno\.jsonc?|pyproject\.toml|setup\.py|setup\.cfg|requirements[\w.-]*\.txt|Pipfile|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?|build\.sbt|[\w.-]+\.(cs|fs|vb)proj|Directory\.Packages\.props|Gemfile|[\w.-]+\.gemspec|composer\.json|mix\.exs|rebar\.config|Package\.swift)$/;
const DEV_REQUIREMENTS_RE =
  /^requirements[\w.-]*(dev|test|lint|doc)[\w.-]*\.txt$/i;
const DEV_TABLE_RE =
  /optional-dependencies|dev-dependencies|dependency-groups|build-dependencies|\.group\.|\bextras\b/;

const dep = (src) => new RegExp(`(?<![\\w.@/-])(?:${src})(?![\\w-])`, "i");

function manifestText(path) {
  const text = readSmall(path) ?? "";
  const name = base(path);
  if (name === "package.json" || name === "composer.json") {
    const keys =
      name === "package.json"
        ? ["dependencies", "optionalDependencies"]
        : ["require"];
    try {
      const pkg = JSON.parse(text);
      return keys
        .flatMap((k) => Object.keys(pkg?.[k] ?? {}))
        .map((n) => `"${n}"`)
        .join("\n");
    } catch {
      return "";
    }
  }
  if (name.endsWith(".toml")) {
    let skip = false;
    return text
      .split(/\r?\n/)
      .filter((l) => {
        const h = l.match(/^\s*\[{1,2}([^\]]+)\]{1,2}/);
        if (h) skip = DEV_TABLE_RE.test(h[1]);
        return !skip;
      })
      .join("\n");
  }
  if (/^build\.gradle/.test(name))
    return text
      .split(/\r?\n/)
      .filter(
        (l) =>
          !/^\s*test\w*\(?\s*["'(]/.test(l) &&
          !/^\s*test\w*(Implementation|RuntimeOnly|CompileOnly)\b/.test(l),
      )
      .join("\n");
  return text;
}

function manifestsByDir(files) {
  const out = new Map();
  for (const p of files) {
    const name = base(p);
    if (!MANIFEST_RE.test(name) || DEV_REQUIREMENTS_RE.test(name)) continue;
    const d = dirOf(p);
    if (!out.has(d)) out.set(d, []);
    out.get(d).push({ path: p, text: manifestText(p) });
  }
  return out;
}

function depHits(patterns, manifests) {
  const out = [];
  for (const { name, dep: re, files } of patterns) {
    if (!re || out.some((h) => h.name === name)) continue;
    const m = manifests.find(
      (f) => (!files || files.test(f.path)) && re.test(f.text),
    );
    if (m) out.push({ name, path: m.path });
  }
  return out;
}

// Manifests per ecosystem. Framework names are only matched in their own
// ecosystem's manifests (Python's `bandit` linter is not Elixir's Bandit).
const NODE = /(^|\/)(package\.json|deno\.jsonc?)$/;
const PY =
  /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg|requirements[\w.-]*\.txt|Pipfile)$/;
const GO = /(^|\/)go\.mod$/;
const RUST = /(^|\/)Cargo\.toml$/;
const JVM = /(^|\/)(pom\.xml|build\.gradle(\.kts)?|build\.sbt)$/;
const DOTNET = /\.(cs|fs|vb)proj$|(^|\/)Directory\.Packages\.props$/;
const RUBY = /(^|\/)(Gemfile|[\w.-]+\.gemspec)$/;
const PHP = /(^|\/)composer\.json$/;
const ELIXIR = /(^|\/)(mix\.exs|rebar\.config)$/;

export const SERVER_FRAMEWORKS = [
  { name: "express", dep: dep("express"), files: NODE },
  { name: "fastify", dep: dep("fastify"), files: NODE },
  { name: "koa", dep: dep("koa"), files: NODE },
  { name: "nestjs", dep: dep("@nestjs/core"), files: NODE },
  { name: "next", dep: dep("next"), files: NODE },
  { name: "nuxt", dep: dep("nuxt"), files: NODE },
  { name: "hapi", dep: dep("@hapi/hapi"), files: NODE },
  { name: "hono", dep: dep("hono"), files: NODE },
  { name: "remix", dep: dep("@remix-run/(?:node|serve|express)"), files: NODE },
  { name: "sveltekit", dep: dep("@sveltejs/kit"), files: NODE },
  { name: "adonis", dep: dep("@adonisjs/core"), files: NODE },
  { name: "django", dep: dep("django"), files: PY },
  { name: "flask", dep: dep("flask"), files: PY },
  { name: "fastapi", dep: dep("fastapi"), files: PY },
  { name: "starlette", dep: dep("starlette"), files: PY },
  { name: "aiohttp", dep: dep("aiohttp"), files: PY },
  { name: "tornado", dep: dep("tornado"), files: PY },
  { name: "sanic", dep: dep("sanic"), files: PY },
  { name: "falcon", dep: dep("falcon"), files: PY },
  { name: "pyramid", dep: dep("pyramid"), files: PY },
  { name: "litestar", dep: dep("litestar"), files: PY },
  { name: "quart", dep: dep("quart"), files: PY },
  { name: "gin", dep: dep("github\\.com/gin-gonic/gin"), files: GO },
  { name: "echo", dep: dep("github\\.com/labstack/echo"), files: GO },
  { name: "fiber", dep: dep("github\\.com/gofiber/fiber"), files: GO },
  { name: "chi", dep: dep("github\\.com/go-chi/chi"), files: GO },
  { name: "gorilla/mux", dep: dep("github\\.com/gorilla/mux"), files: GO },
  { name: "grpc", dep: dep("google\\.golang\\.org/grpc"), files: GO },
  { name: "grpc", dep: dep("grpcio"), files: PY },
  { name: "grpc", dep: dep("@grpc/grpc-js"), files: NODE },
  { name: "grpc", dep: dep("tonic"), files: RUST },
  { name: "grpc", dep: dep("grpc-netty[\\w-]*"), files: JVM },
  { name: "grpc", dep: dep("Grpc\\.AspNetCore"), files: DOTNET },
  { name: "actix-web", dep: dep("actix-web"), files: RUST },
  { name: "axum", dep: dep("axum"), files: RUST },
  { name: "rocket", dep: dep("rocket"), files: RUST },
  { name: "warp", dep: dep("warp"), files: RUST },
  { name: "poem", dep: dep("poem"), files: RUST },
  {
    name: "spring-boot",
    dep: dep("spring-boot-starter-(?:web|webmvc|webflux|jersey)"),
    files: JVM,
  },
  { name: "micronaut", dep: dep("micronaut-http-server[\\w-]*"), files: JVM },
  {
    name: "quarkus",
    dep: dep("quarkus-(?:resteasy|rest|vertx-http)[\\w-]*"),
    files: JVM,
  },
  { name: "ktor", dep: dep("ktor-server-[\\w-]+"), files: JVM },
  { name: "dropwizard", dep: dep("dropwizard-core"), files: JVM },
  { name: "javalin", dep: dep("javalin"), files: JVM },
  { name: "vertx-web", dep: dep("vertx-web"), files: JVM },
  {
    name: "aspnetcore",
    dep: /Sdk="Microsoft\.NET\.Sdk\.Web"|Include="Microsoft\.AspNetCore\./,
    files: DOTNET,
  },
  { name: "rails", dep: dep("rails|railties"), files: RUBY },
  { name: "sinatra", dep: dep("sinatra"), files: RUBY },
  { name: "hanami", dep: dep("hanami"), files: RUBY },
  { name: "roda", dep: dep("roda"), files: RUBY },
  { name: "grape", dep: dep("grape"), files: RUBY },
  { name: "laravel", dep: dep("laravel/framework"), files: PHP },
  { name: "symfony", dep: dep("symfony/framework-bundle"), files: PHP },
  { name: "slim", dep: dep("slim/slim"), files: PHP },
  { name: "phoenix", dep: dep("phoenix"), files: ELIXIR },
  { name: "plug_cowboy", dep: dep("plug_cowboy|bandit"), files: ELIXIR },
];
// A Go server on the standard library leaves nothing in go.mod.
const GO_SERVER_RE =
  /\bhttp\.ListenAndServe(?:TLS)?\(|&http\.Server\{|\bgrpc\.NewServer\(/;

function sourcesByProject(dirs, files) {
  const roots = new Set(dirs);
  const out = new Map(dirs.map((d) => [d, []]));
  for (const p of files) {
    if (!SOURCE_RE.test(p) || TEST_FILE_RE.test(p) || NOT_DEPLOYED_RE.test(p))
      continue;
    let d = dirOf(p);
    while (!roots.has(d) && d !== ".") d = dirOf(d);
    if (roots.has(d)) out.get(d).push(p);
  }
  return out;
}

function appCandidates(facts, files) {
  const projects = (facts.inventory?.projects?.list ?? []).filter(
    (p) => !NOT_DEPLOYED_RE.test(`${p.dir}/`),
  );
  const known = new Set(projects.map((p) => p.dir));
  const extra = files
    .filter(
      (p) =>
        /^requirements\.txt$/.test(base(p)) &&
        !NOT_DEPLOYED_RE.test(p) &&
        !/(^|\/)docs?\//.test(p),
    )
    .map(dirOf)
    .filter((d) => !known.has(d));
  return [
    ...projects,
    ...[...new Set(extra)].map((dir) => ({ dir, ecosystems: ["python"] })),
  ];
}

export function detectServerFrameworks(facts, ctx = {}) {
  const files = ctx.files ?? ownFiles();
  const projects = appCandidates(facts, files);
  const manifests = ctx.manifests ?? manifestsByDir(files);
  const sources =
    ctx.sources ??
    sourcesByProject(
      projects.map((p) => p.dir),
      files,
    );
  return projects.map((p) => {
    const frameworks = depHits(SERVER_FRAMEWORKS, manifests.get(p.dir) ?? []);
    if (!frameworks.length && p.ecosystems.includes("go")) {
      for (const f of (sources.get(p.dir) ?? [])
        .filter((f) => f.endsWith(".go"))
        .slice(0, LIMITS.appFiles)) {
        const line = lineOf(readSmall(f), GO_SERVER_RE);
        if (line) {
          frameworks.push({ name: "net/http", path: `${f}:${line}` });
          break;
        }
      }
    }
    return { dir: p.dir, ecosystems: p.ecosystems, frameworks };
  });
}

export const STRUCTURED_LOGS = [
  { name: "pino", dep: dep("pino|pino-http|nestjs-pino") },
  { name: "bunyan", dep: dep("bunyan") },
  { name: "winston (JSON)", dep: dep("winston"), src: /\bformat\.json\(/ },
  { name: "structlog", dep: dep("structlog") },
  { name: "python-json-logger", dep: dep("python[-_]json[-_]logger") },
  { name: "zap", dep: dep("go\\.uber\\.org/zap") },
  { name: "zerolog", dep: dep("github\\.com/rs/zerolog") },
  { name: "slog (JSON)", src: /\bslog\.NewJSONHandler\(/ },
  {
    name: "logrus (JSON)",
    dep: dep("github\\.com/sirupsen/logrus"),
    src: /\bJSONFormatter\b/,
  },
  { name: "Serilog", dep: dep("Serilog(?:\\.[\\w.]+)?") },
  { name: "logstash-logback-encoder", dep: dep("logstash-logback-encoder") },
  {
    name: "tracing-subscriber (JSON)",
    dep: /\btracing-subscriber\b[^\n]*"json"/,
  },
  {
    name: "tracing-subscriber (JSON)",
    dep: dep("tracing-subscriber"),
    src: /\.json\(\)/,
  },
  { name: "lograge", dep: dep("lograge") },
];

export const TELEMETRY = [
  {
    name: "opentelemetry",
    dep: dep(
      "@opentelemetry/[\\w-]+|go\\.opentelemetry\\.io/otel|io\\.opentelemetry|opentelemetry(?:[-_.][\\w.-]+)?",
    ),
  },
  {
    name: "prometheus",
    dep: dep(
      "prom-client|prometheus[-_]client(?:[-_]\\w+)?|github\\.com/prometheus/client_golang|prometheus-net[\\w.]*|prometheus_ex|io\\.prometheus|simpleclient[\\w-]*|prometheus",
    ),
  },
  { name: "micrometer", dep: dep("io\\.micrometer|micrometer-[\\w-]+") },
  {
    name: "datadog",
    dep: dep(
      "dd-trace(?:-[\\w-]+)?|ddtrace|datadog(?:[-_][\\w-]+)?|github\\.com/DataDog/dd-trace-go[\\w/.-]*|gopkg\\.in/DataDog/dd-trace-go\\.v1|Datadog\\.Trace[\\w.]*|hot-shots",
    ),
  },
  {
    name: "newrelic",
    dep: dep(
      "newrelic(?:[-_][\\w-]+)?|@newrelic/[\\w-]+|github\\.com/newrelic/go-agent[\\w/.-]*|NewRelic\\.Agent[\\w.]*|newrelic_rpm",
    ),
  },
  {
    name: "sentry",
    dep: dep(
      "@sentry/[\\w-]+|sentry-sdk|sentry[-_][\\w-]+|github\\.com/getsentry/sentry-go|io\\.sentry|Sentry(?:\\.[\\w.]+)?|sentry",
    ),
  },
  { name: "spring-boot-actuator", dep: dep("spring-boot-starter-actuator") },
];

const HEALTH_ROUTE_RE =
  /["'`](?:\/api)?\/(?:health|healthz|livez|readyz)(?:\/[\w-]*)?["'`]|\bMapHealthChecks\(/;
const PROBE_RE = /^\s+(livenessProbe|readinessProbe|startupProbe)\s*:/m;

function observability(facts, frameworks, manifests, sources, configs) {
  const rootManifests = manifests.get(".") ?? [];
  const apps = frameworks
    .filter((p) => p.frameworks.length)
    .map((p) => {
      const mans = [
        ...(manifests.get(p.dir) ?? []),
        ...(p.dir === "." ? [] : rootManifests),
      ];
      const files = (sources.get(p.dir) ?? [])
        .slice(0, LIMITS.appFiles)
        .map((path) => ({ path, text: readSmall(path) ?? "" }));
      const srcHit = (re) => files.find((f) => re.test(f.text));
      const logs = [];
      for (const l of STRUCTURED_LOGS) {
        if (logs.some((h) => h.name === l.name)) continue;
        const m = l.dep ? depHits([l], mans)[0] : { path: null };
        const s = l.src ? srcHit(l.src) : null;
        if (m && (!l.src || s))
          logs.push({
            name: l.name,
            path: s ? `${s.path}:${lineOf(s.text, l.src)}` : m.path,
          });
      }
      return {
        dir: p.dir,
        frameworks: p.frameworks.map((f) => f.name),
        structured_logs: logs,
        telemetry: depHits(TELEMETRY, mans),
        health: files
          .filter((f) => HEALTH_ROUTE_RE.test(f.text))
          .slice(0, 3)
          .map((f) => `${f.path}:${lineOf(f.text, HEALTH_ROUTE_RE)}`),
      };
    });
  const probes = configs
    .filter((c) => !NOT_DEPLOYED_RE.test(c.path) && PROBE_RE.test(c.text))
    .map((c) => `${c.path}:${lineOf(c.text, PROBE_RE)}`);
  return {
    apps,
    non_app_projects: frameworks.length - apps.length,
    repo_health: [
      ...(facts.guardrails?.tests?.smoke_signals?.healthchecks ?? []),
      ...probes,
    ].slice(0, LIMITS.sample),
  };
}

export const DEPLOY_RE = new RegExp(
  [
    "\\bkubectl\\s+(?:apply|rollout|set\\s+image)",
    "\\bhelm(?:file)?\\s+(?:upgrade|install|apply|sync)",
    "\\b(?:terraform|tofu)\\s+apply",
    "\\bpulumi\\s+up",
    "\\b(?:cdk|sam|serverless|sls|kamal|copilot)\\s+deploy",
    "\\bgcloud\\s+(?:run|app|functions)\\s+deploy",
    "\\baz\\s+(?:webapp|functionapp|containerapp)\\s+(?:deploy|up|update)",
    "\\baws\\s+(?:ecs\\s+update-service|lambda\\s+update-function-code|cloudformation\\s+deploy|deploy\\s+create-deployment)",
    "\\bfly(?:ctl)?\\s+deploy",
    "\\bvercel\\b.*--prod",
    "\\bnetlify\\s+deploy",
    "\\bwrangler\\s+(?:deploy|publish)",
    "\\bcf\\s+push",
    "\\bheroku\\s+container:release",
    "\\bargocd\\s+app\\s+sync",
    "\\brailway\\s+up",
    "aws-actions/amazon-ecs-deploy",
    "azure/(?:webapps|functions|k8s)-deploy",
    "google-github-actions/deploy-",
    "superfly/flyctl-actions",
    "cloudflare/wrangler-action",
    "akhileshns/heroku-deploy",
    "^\\s+environment\\s*:\\s*[\"']?(?:prod\\w*|staging|preview|uat)\\b",
  ].join("|"),
  "im",
);

const DOCKERFILE_RE =
  /^(Dockerfile|Containerfile)(\.[\w.-]+)?$|\.(Dockerfile|Containerfile)$/;
const K8S_KIND_RE =
  /^kind:\s*["']?(Deployment|StatefulSet|DaemonSet|Service|Ingress|CronJob|Job|Rollout|Pod|HorizontalPodAutoscaler)\b/m;
const K8S_FILE_RE = /(^|\/)(Chart|kustomization)\.ya?ml$/;
const IAC_FILE_RE =
  /\.(tf|tf\.json|bicep)$|(^|\/)(Pulumi\.ya?ml|cdk\.json|cdktf\.json)$/;
const CFN_RE = /AWSTemplateFormatVersion|["']?Type["']?\s*:\s*["']?AWS::/;
const PLATFORM_FILE_RE =
  /^(fly\.toml|vercel\.json|netlify\.toml|render\.ya?ml|Procfile|serverless\.ya?ml|wrangler\.toml|railway\.(json|toml)|heroku\.yml)$/;

function ciTexts(facts) {
  const ci = facts.guardrails?.ci_workflows;
  return [...(ci?.workflows ?? []), ...(ci?.other_provider_files ?? [])].map(
    (w) => ({
      path: w.path,
      provider: w.provider,
      text: (readSmall(w.path) ?? "")
        .split(/\r?\n/)
        .map((l) => (/^\s*(#|\/\/)/.test(l) ? "" : l))
        .join("\n"),
    }),
  );
}

export function detectDeployable(files, configs, cis, apps) {
  const own = files.filter((p) => !NOT_DEPLOYED_RE.test(p));
  const cfgs = configs.filter(
    (c) => !NOT_DEPLOYED_RE.test(c.path) && !c.path.startsWith(".github/"),
  );
  const signals = {
    deploy_workflows: cis
      .filter((w) => DEPLOY_RE.test(w.text))
      .map((w) => `${w.path}:${lineOf(w.text, DEPLOY_RE)}`),
    containers: own.filter((p) => DOCKERFILE_RE.test(base(p))),
    kubernetes: [
      ...own.filter((p) => K8S_FILE_RE.test(p)),
      ...cfgs
        .filter((c) => /^apiVersion:/m.test(c.text) && K8S_KIND_RE.test(c.text))
        .map((c) => c.path),
    ],
    iac: [
      ...own.filter((p) => IAC_FILE_RE.test(p)),
      ...cfgs
        .filter((c) => /\.(ya?ml|json)$/.test(c.path) && CFN_RE.test(c.text))
        .map((c) => c.path),
    ],
    platform: own.filter((p) => PLATFORM_FILE_RE.test(base(p))),
    server_apps: apps.map((a) => `${a.dir} (${a.frameworks.join(", ")})`),
  };
  for (const k of Object.keys(signals))
    signals[k] = [...new Set(signals[k])].slice(0, LIMITS.sample);
  return { deployable: Object.values(signals).some((s) => s.length), signals };
}

export const FEATURE_FLAGS = [
  {
    name: "launchdarkly",
    dep: dep(
      "launchdarkly[\\w.-]*|@launchdarkly/[\\w-]+|github\\.com/launchdarkly/[\\w/.-]+|ldclient-[\\w-]+",
    ),
  },
  {
    name: "unleash",
    dep: dep(
      "unleash[-_][\\w-]+|@unleash/[\\w-]+|github\\.com/Unleash/[\\w/.-]+|io\\.getunleash[\\w.:-]*|Unleash\\.Client",
    ),
  },
  { name: "flagsmith", dep: dep("flagsmith[\\w.-]*") },
  { name: "growthbook", dep: dep("@growthbook/[\\w-]+|growthbook[\\w.-]*") },
  {
    name: "openfeature",
    dep: dep(
      "@openfeature/[\\w-]+|openfeature[\\w.-]*|github\\.com/open-feature/[\\w/.-]+|dev\\.openfeature[\\w.:-]*",
    ),
  },
  { name: "configcat", dep: dep("configcat[\\w.-]*|@configcat/[\\w-]+") },
  {
    name: "split",
    dep: dep("@splitsoftware/[\\w-]+|splitio[\\w.-]*|io\\.split\\.client"),
  },
  { name: "posthog", dep: dep("posthog[\\w.-]*") },
  // Flipper the gem; the npm `flipper` packages are a React Native debugger.
  {
    name: "flipper",
    dep: dep("flipper(?:-[\\w-]+)?"),
    files: /(^|\/)(Gemfile|[\w.-]+\.gemspec)$/,
  },
  { name: "django-waffle", dep: dep("django-waffle") },
  {
    name: "flipt",
    dep: dep("flipt[\\w.-]*|@flipt-io/[\\w-]+|go\\.flipt\\.io/[\\w/.-]+"),
  },
  {
    name: "aws-appconfig",
    dep: dep("@aws-sdk/client-appconfig(?:data)?|aws-appconfig[\\w-]*"),
  },
];
const FLAG_IAC_RE =
  /\baws_appconfig_\w+|AWS::AppConfig::|\blaunchdarkly_feature_flag\b|\bunleash_feature\b/;

export const STAGED_ROLLOUT = [
  {
    name: "argo-rollouts",
    re: /^kind:\s*["']?Rollout\b/m,
    also: /(?:^|[\s"'=:])argoproj\.io\//m,
  },
  {
    name: "flagger",
    re: /^kind:\s*["']?Canary\b/m,
    also: /(?:^|[\s"'=:])flagger\.app(?:[/:\s"']|$)/m,
  },
  {
    name: "codedeploy",
    re: /\b(?:Canary|Linear)\d+Percent(?:Every)?\d+Minutes?\b|TimeBased(?:Canary|Linear)|CodeDeployDefault\.\w*(?:Canary|Linear)|\btraffic_routing_config\b/,
  },
  {
    name: "cloud-run-traffic",
    re: /\bgcloud\s+run\b.*(?:update-traffic|--to-revisions|--no-traffic)/,
  },
  {
    name: "cloud-run-traffic",
    re: /^\s*traffic\s*\{/m,
    also: /google_cloud_run[\s\S]*\bpercent\s*=/,
  },
  {
    name: "knative-traffic",
    re: /^\s*traffic\s*:\s*$/m,
    also: /serving\.knative\.dev[\s\S]*\bpercent\s*:/,
  },
];
const SPINNAKER_RE = /(^|\/)(dinghyfile|\.?spinnaker\/[^/]+\.(json|ya?ml))$/i;

const ROLLBACK_RE =
  /\broll(?:ing|ed)?[- ]?backs?\b|\brevert(?:ing)?\s+(?:a|the)\s+(?:release|deploy(?:ment)?)\b/i;

const TF_ALERT_RE =
  /\bresource\s+"(datadog_monitor|pagerduty_\w+|opsgenie_\w+|aws_cloudwatch_(?:metric|composite)_alarm|google_monitoring_alert_policy|azurerm_monitor_\w*alert\w*|grafana_rule_group|grafana_contact_point|newrelic_alert_\w+|newrelic_nrql_alert_condition|sentry_(?:issue|metric)_alert)"/;
export const ALERTS = [
  {
    name: "prometheus-rules",
    re: /^\s*-\s*alert\s*:/m,
    also: /^\s*groups\s*:/m,
  },
  { name: "prometheus-rules", re: /^kind:\s*["']?PrometheusRule\b/m },
  { name: "alertmanager", re: /\b(?:pagerduty|opsgenie)_configs\s*:/ },
  {
    name: "grafana-alerting",
    re: /^\s*(?:contactPoints|policies)\s*:/m,
    also: /^apiVersion:\s*1\s*$/m,
  },
  {
    name: "grafana-alerting",
    re: /^\s*-?\s*condition\s*:/m,
    also: /^apiVersion:\s*1\s*$/m,
  },
  { name: "terraform", re: TF_ALERT_RE },
  { name: "cloudformation", re: /AWS::CloudWatch::Alarm/ },
];
const INCIDENT_WORD =
  "runbooks?|playbooks?|incidents?|on-?call|post-?mortems?|escalation";
const INCIDENT_RE = new RegExp(`\\b(${INCIDENT_WORD})\\b`, "i");
const PAGING_URL_RE =
  /https?:\/\/[^\s)>"']*\b(?:pagerduty\.com|opsgenie\.com|incident\.io|firehydrant\.(?:io|com))[^\s)>"']*/i;
const INCIDENT_LINK_RE = new RegExp(
  `\\[[^\\]]*\\b(?:${INCIDENT_WORD})\\b[^\\]]*\\]\\([^)]+\\)`,
  "i",
);

const DOC_RE = /\.(md|mdx|markdown)$/i;
const SKIP_DOC_RE =
  /(^|\/)(CHANGELOG|HISTORY|NEWS|RELEASE[_-]?NOTES)[^/]*$|pull_request_template|merge_request_templates|ISSUE_TEMPLATE|issue_templates/i;

function docSignals(files, facts) {
  const docs = files
    .filter(
      (p) =>
        DOC_RE.test(p) &&
        !SKIP_DOC_RE.test(p) &&
        !isArmOutput(p) &&
        !isEngineCopy(p),
    )
    .sort((a, b) => depth(a) - depth(b))
    .slice(0, LIMITS.docFiles);
  const rollback = [];
  const incident = [];
  for (const path of docs) {
    if (INCIDENT_RE.test(path.replace(/[-_./]/g, " ")))
      incident.push({ path, source: "file" });
    for (const { line, text } of labelLines(readSmall(path) ?? "", {
      bold: false,
    }).filter((l) => l.text.length <= 80)) {
      const hit = { path, line, text: text.slice(0, 80) };
      if (ROLLBACK_RE.test(text)) rollback.push(hit);
      if (INCIDENT_RE.test(text)) incident.push({ ...hit, source: "heading" });
    }
  }
  const entry = [
    files.find((p) => /^readme\.md$/i.test(p)),
    facts.briefing?.file,
  ].filter(Boolean);
  for (const path of new Set(entry)) {
    outsideCodeBlocks(readSmall(path) ?? "").forEach((l, i) => {
      const m = l.match(PAGING_URL_RE) ?? l.match(INCIDENT_LINK_RE);
      if (m)
        incident.push({
          path,
          line: i + 1,
          text: m[0].slice(0, 80),
          source: "link",
        });
    });
  }
  const firstPerFile = (hits) =>
    hits
      .filter((h, i) => hits.findIndex((o) => o.path === h.path) === i)
      .slice(0, LIMITS.sample);
  const rank = { file: 0, link: 1, heading: 2 };
  return {
    rollback: firstPerFile(rollback),
    incident: firstPerFile(
      incident.sort((a, b) => rank[a.source] - rank[b.source]),
    ),
  };
}

const ISSUE_TEMPLATE_RE =
  /^(?:\.github\/ISSUE_TEMPLATE\/[^/]+\.(?:md|ya?ml)|\.github\/ISSUE_TEMPLATE\.md|\.gitlab\/issue_templates\/[^/]+\.md)$/i;
export const CRITERIA_RE =
  /\b(acceptance criteria|definition of done|expected behaviou?r|done when|when (?:it'?s |this is |is it )?done|(?:success|exit|completion) criteria|success metrics)\b/i;
export function templateLabels(path, text) {
  if (!/\.ya?ml$/i.test(path)) return labelLines(text);
  const out = [];
  text.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/^\s*-?\s*label\s*:\s*["']?(.+?)["']?\s*$/);
    if (m) out.push({ line: i + 1, text: m[1] });
  });
  return out;
}

function issueTemplates(files) {
  const templates = files
    .filter((p) => ISSUE_TEMPLATE_RE.test(p) && !/\/config\.ya?ml$/i.test(p))
    .map((path) => {
      const hit = templateLabels(path, readSmall(path) ?? "").find((l) =>
        CRITERIA_RE.test(l.text),
      );
      return {
        path,
        format: /\.ya?ml$/i.test(path) ? "form" : "markdown",
        criteria: hit ? { line: hit.line, text: hit.text.slice(0, 80) } : null,
      };
    });
  return {
    templates,
    with_criteria: templates.filter((t) => t.criteria).length,
  };
}

function defaultBranch() {
  try {
    const ref = execFileSync(
      "git",
      ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return ref.trim().replace(/^origin\//, "") || null;
  } catch {
    return null;
  }
}

function inlineReleaseTriggers(inline) {
  const evs = inline
    .replace(/[[\]"']/g, "")
    .split(",")
    .map((s) => s.trim());
  return [
    evs.includes("release") && "release",
    evs.includes("push") && "push-default",
  ].filter(Boolean);
}

function onEventBlock(lines, start) {
  const block = [];
  for (
    let i = start + 1;
    i < lines.length && (/^\s/.test(lines[i]) || !lines[i].trim());
    i++
  ) {
    if (lines[i].trim() && !lines[i].trim().startsWith("#"))
      block.push(lines[i]);
  }
  return block;
}

function yamlScalarList(value) {
  return value
    .replace(/[[\]"']/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function applyPushKv(push, key, value) {
  if (key === "tags") push.tags = true;
  if (key === "branches") push.branches = yamlScalarList(value);
}

function applyPushDetailLine(push, state, t) {
  const kv = t.match(/^([\w-]+)\s*:\s*(.*)$/);
  if (kv) {
    state.key = kv[1];
    applyPushKv(push, state.key, kv[2]);
    return;
  }
  const item = t.match(/^-\s*["']?([^"'#]+?)["']?\s*(?:#.*)?$/);
  if (item && state.key === "branches") push.branches.push(item[1]);
}

function noteTopLevelEvent(out, push, t) {
  const event = t.match(/^(?:-\s*)?["']?([\w-]+)/)?.[1];
  if (event === "release") out.add("release");
  if (event === "push") push.seen = true;
  return event;
}

function pushGoesToDefault(push, branches) {
  if (!push.branches) return !push.tags;
  return push.branches.some((b) => branches.has(b) || /^\*\*?$/.test(b));
}

function collectBlockReleaseTriggers(block, branches) {
  const indent = Math.min(...block.map((l) => l.match(/^\s*/)[0].length));
  const out = new Set();
  const push = { seen: false, tags: false, branches: null };
  const state = { key: null };
  let event = null;
  for (const l of block) {
    const t = l.trim();
    if (l.match(/^\s*/)[0].length === indent) {
      event = noteTopLevelEvent(out, push, t);
      continue;
    }
    if (event !== "push") continue;
    applyPushDetailLine(push, state, t);
  }
  if (push.tags) out.add("tag");
  if (push.seen && pushGoesToDefault(push, branches)) out.add("push-default");
  return [...out];
}

export function ghReleaseTriggers(content, branches) {
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((l) => /^(?:on|"on"|'on'|true)\s*:/.test(l));
  if (start === -1) return [];
  const inline = lines[start]
    .replace(/^(?:on|"on"|'on'|true)\s*:/, "")
    .split("#")[0]
    .trim();
  if (inline) return inlineReleaseTriggers(inline);
  const block = onEventBlock(lines, start);
  if (!block.length) return [];
  return collectBlockReleaseTriggers(block, branches);
}

const PUBLISH_RE = new RegExp(
  [
    "\\b(?:npm|pnpm|yarn)\\s+(?:npm\\s+)?publish\\b",
    "\\bchangeset\\s+publish\\b",
    "\\bcargo\\s+publish\\b",
    "\\btwine\\s+upload\\b",
    "\\b(?:poetry|uv|flit|hatch)\\s+publish\\b",
    "pypa/gh-action-pypi-publish",
    "\\bgem\\s+push\\b",
    "\\bnuget\\s+push\\b",
    "\\bmvn\\b.*\\bdeploy\\b",
    "\\bgradlew?\\b.*\\bpublish\\w*",
    "\\bdocker\\s+(?:push|buildx\\s+build.*--push)",
    "docker/build-push-action",
    "\\bgh\\s+release\\s+create\\b",
    "softprops/action-gh-release",
    "ncipollo/release-action",
    "semantic-release",
    "release-please",
    "changesets/action",
    "goreleaser",
    "release-plz",
    "jreleaser",
  ].join("|"),
  "i",
);

export const NOTES_CONFIGS = [
  [
    /(^|\/)(\.releaserc(\.(json|ya?ml|[cm]?js))?|release\.config\.[cm]?js)$/,
    "semantic-release",
  ],
  [
    /(^|\/)(release-please-config\.json|\.release-please-manifest\.json)$/,
    "release-please",
  ],
  [/(^|\/)\.changeset\/config\.json$/, "changesets"],
  [/(^|\/)\.?goreleaser\.ya?ml$/, "goreleaser"],
  [/(^|\/)\.?release-plz\.toml$/, "release-plz"],
  [/(^|\/)cliff\.toml$/, "git-cliff"],
  [/(^|\/)towncrier\.toml$/, "towncrier"],
  [/(^|\/)jreleaser\.(ya?ml|toml|json)$/, "jreleaser"],
  [/^\.github\/release\.ya?ml$/, "github-generated-notes"],
];
export const NOTES_CI = [
  [/python-semantic-release/, "python-semantic-release"],
  [/(?<!python-)\bsemantic-release\b/, "semantic-release"],
  [/release-please/, "release-please"],
  [/changesets\/action|\bchangeset\s+version\b/, "changesets"],
  [/goreleaser/, "goreleaser"],
  [/release-plz/, "release-plz"],
  [/git-cliff/, "git-cliff"],
  [/\btowncrier\b/, "towncrier"],
  [/jreleaser/i, "jreleaser"],
  [/\bgh\s+release\s+create\b.*--generate-notes/, "gh-release-generate-notes"],
  [
    /\bgenerate_release_notes\s*:\s*true|\bgenerateReleaseNotes\s*:\s*true/,
    "generated-release-notes",
  ],
];

// Root package.json scripts, so a CI step like `npm run release` can be read
// as what the script runs. Empty when there's no readable package.json.
function npmScripts() {
  try {
    const scripts = JSON.parse(readSmall("package.json") ?? "{}").scripts;
    return scripts && typeof scripts === "object" ? scripts : {};
  } catch {
    return {};
  }
}

// Flags like `--if-present` may sit between `run` and the script name; every
// `npm|pnpm|yarn run` on the line is expanded (e.g. `build && release`).
const NPM_RUN_RE =
  /\b(?:npm|pnpm|yarn)\s+run(?:-script)?\s+(?:--[\w-]+\s+)*([\w:.-]+)/g;

// Append each `npm|pnpm|yarn run <script>` line's script body as a trailing
// comment, so the matchers see the tool it runs and line numbers don't move.
export function inlineNpmScripts(text, scripts) {
  if (!Object.keys(scripts).length) return text;
  return text
    .split("\n")
    .map((l) => {
      const bodies = [...l.matchAll(NPM_RUN_RE)]
        .map((m) => scripts[m[1]])
        .filter((b) => typeof b === "string");
      return bodies.length ? `${l} # ${bodies.join("; ")}` : l;
    })
    .join("\n");
}

function releaseBranchSet(detected) {
  return new Set(["main", "master", "trunk", ...(detected ? [detected] : [])]);
}

function workflowReleaseTriggers(w, branches) {
  if (w.provider === "github-actions")
    return ghReleaseTriggers(w.text, branches);
  const ev = extractTriggers(w.text, w.provider).normalized_events;
  return [
    ev.includes("tag") && "tag",
    ev.includes("push") && "push-default",
  ].filter(Boolean);
}

function collectReleasePipelines(cis, branches) {
  const pipelines = [];
  for (const w of cis) {
    const triggers = workflowReleaseTriggers(w, branches);
    const step = lineOf(w.text, PUBLISH_RE) ?? lineOf(w.text, DEPLOY_RE);
    if (
      triggers.some((t) => t !== "push-default") ||
      (triggers.includes("push-default") && step)
    ) {
      pipelines.push({
        path: w.path,
        triggers,
        step: step ? `${w.path}:${step}` : null,
      });
    }
  }
  return pipelines;
}

function addReleaseNote(notes, tool, path, inCi) {
  if (!notes.some((n) => n.tool === tool && n.path === path))
    notes.push({ tool, path, in_ci: inCi });
}

function collectCiReleaseNotes(cis, notes) {
  for (const w of cis)
    for (const [re, tool] of NOTES_CI)
      if (re.test(w.text)) addReleaseNote(notes, tool, w.path, true);
}

function collectConfigReleaseNotes(files, notes) {
  for (const p of files)
    for (const [re, tool] of NOTES_CONFIGS)
      if (re.test(p)) addReleaseNote(notes, tool, p, false);
}

function collectPyprojectReleaseNotes(files, notes) {
  for (const p of files.filter((f) => base(f) === "pyproject.toml")) {
    const text = readSmall(p) ?? "";
    if (/^\[tool\.towncrier\]/m.test(text))
      addReleaseNote(notes, "towncrier", p, false);
    if (/^\[tool\.semantic_release\]/m.test(text))
      addReleaseNote(notes, "python-semantic-release", p, false);
  }
}

function collectReleaseNotes(files, cis) {
  const notes = [];
  collectCiReleaseNotes(cis, notes);
  collectConfigReleaseNotes(files, notes);
  collectPyprojectReleaseNotes(files, notes);
  return notes;
}

function releases(files, cis) {
  const scripts = npmScripts();
  cis = cis.map((w) => ({ ...w, text: inlineNpmScripts(w.text, scripts) }));
  const detected = defaultBranch();
  const branches = releaseBranchSet(detected);
  return {
    default_branch: detected,
    pipelines: collectReleasePipelines(cis, branches).slice(0, LIMITS.sample),
    notes_tools: collectReleaseNotes(files, cis).slice(0, LIMITS.sample),
  };
}

const CONFIG_RE =
  /\.(ya?ml|tf|tf\.json|bicep|hcl)$|(^|\/)([\w.-]*\.template\.json|[\w.-]*cloudformation[\w.-]*\.json|dinghyfile)$/i;

function textHits(table, texts) {
  const out = [];
  for (const { name, re, also } of table) {
    if (out.some((h) => h.name === name)) continue;
    const f = texts.find(
      (t) => re.test(t.text) && (!also || also.test(t.text)),
    );
    if (f) out.push({ name, path: `${f.path}:${lineOf(f.text, re) ?? 1}` });
  }
  return out;
}

export function buildHandoff(facts) {
  const files = ownFiles();
  const configs = files
    .filter((p) => CONFIG_RE.test(p))
    .sort((a, b) => depth(a) - depth(b))
    .slice(0, LIMITS.configFiles)
    .map((path) => ({ path, text: readSmall(path) ?? "" }));
  const deployed = configs.filter((c) => !NOT_DEPLOYED_RE.test(c.path));
  const cis = ciTexts(facts);
  const projects = appCandidates(facts, files);
  const manifests = manifestsByDir(files);
  const sources = sourcesByProject(
    projects.map((p) => p.dir),
    files,
  );
  const frameworks = detectServerFrameworks(facts, {
    files,
    manifests,
    sources,
  });
  const obs = observability(facts, frameworks, manifests, sources, configs);
  const docs = docSignals(files, facts);
  const iacFlag = deployed.find((c) => FLAG_IAC_RE.test(c.text));
  const spinnaker = files.find((p) => SPINNAKER_RE.test(p));

  return {
    issue_templates: issueTemplates(files),
    observability: obs,
    deployable: detectDeployable(files, configs, cis, obs.apps),
    reversibility: {
      feature_flags: [
        ...depHits(
          FEATURE_FLAGS,
          [...manifests.values()]
            .flat()
            .filter((m) => !NOT_DEPLOYED_RE.test(m.path)),
        ),
        ...(iacFlag
          ? [
              {
                name: "flags-as-code",
                path: `${iacFlag.path}:${lineOf(iacFlag.text, FLAG_IAC_RE)}`,
              },
            ]
          : []),
      ].slice(0, LIMITS.sample),
      staged_rollout: [
        ...textHits(STAGED_ROLLOUT, [...deployed, ...cis]),
        ...(spinnaker ? [{ name: "spinnaker", path: spinnaker }] : []),
      ].slice(0, LIMITS.sample),
      rollback_docs: docs.rollback,
    },
    release: releases(files, cis),
    incident: {
      alerts: textHits(ALERTS, deployed).slice(0, LIMITS.sample),
      procedures: docs.incident,
    },
  };
}

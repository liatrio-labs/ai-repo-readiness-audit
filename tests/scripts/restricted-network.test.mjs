import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRepo, gatherInProcess } from "./helpers.mjs";

const ID = "restricted-network-ready";
function audit(t, files) {
  const repo = makeRepo({ files });
  t.after(repo.cleanup);
  return gatherInProcess(repo.root);
}
const verdictOf = (f) => f.verdicts[ID];
const outcome = (f) => [verdictOf(f).status, verdictOf(f).confidence];

const NODE = {
  "package.json": JSON.stringify({
    name: "app",
    scripts: { test: "node --test" },
  }),
  "package-lock.json": "{}\n",
};
const PY = (extra = "") => ({
  "pyproject.toml": `[build-system]\nrequires = ["setuptools>=64", "setuptools_scm>=8"]\n\n[project]\nname = "app"\ndynamic = ["version"]\n${extra}`,
  "uv.lock": "version = 1\n",
});

test(`${ID}: every outcome is reachable`, (t) => {
  const na = audit(t, { "notes.txt": "hi\n" });
  assert.deepEqual(outcome(na), ["N/A", "final"]);
  assert.match(
    verdictOf(na).evidence,
    /^No package manifests, fetch commands or history-dependent tooling/,
  );

  const pass = audit(t, NODE);
  assert.deepEqual(outcome(pass), ["Pass", "final"]);
  assert.equal(verdictOf(pass).remediation, null);

  const deepened = audit(t, {
    ...PY(),
    "scripts/setup.sh":
      "#!/bin/sh\ngit fetch --unshallow --tags || true\nuv sync\n",
  });
  assert.deepEqual(outcome(deepened), ["Pass", "candidate"]);
  assert.match(
    verdictOf(deepened).evidence,
    /setuptools_scm \(pyproject\.toml:2\): deepens scripts\/setup\.sh:2/,
  );

  const documented = audit(t, {
    ...PY(),
    "README.md":
      "# App\n\nApp does things.\n\n## Develop\n\n```sh\ngit fetch --tags --depth=1000\nuv sync\n```\n",
  });
  assert.deepEqual(outcome(documented), ["Partial", "candidate"]);
  assert.match(
    verdictOf(documented).evidence,
    /history-dependent setuptools_scm \(pyproject\.toml:2\) covered only by a setup docs note README\.md:8, not by its tooling/,
  );
  assert.match(
    verdictOf(documented).remediation,
    /^Deepen shallow clones where setuptools_scm needs history .*is-shallow-repository/,
  );
  assert.equal(documented.foundations.network.doc_note_only_count, 1);
  assert.equal(documented.foundations.network.unhandled_count, 0);

  const bare = audit(t, PY());
  assert.deepEqual(outcome(bare), ["Partial", "candidate"]);
  assert.match(
    verdictOf(bare).evidence,
    /history-dependent setuptools_scm \(pyproject\.toml:2\) with no deepen, fallback or docs note/,
  );
  assert.match(
    verdictOf(bare).remediation,
    /^Deepen shallow clones where setuptools_scm needs history/,
  );

  const proxy = audit(t, {
    ...NODE,
    ".npmrc": "https-proxy=http://proxy.example.com:3128\n",
  });
  assert.deepEqual(outcome(proxy), ["Partial", "final"]);
  assert.match(verdictOf(proxy).evidence, /\.npmrc:1 hard-coded proxy/);
  assert.match(
    verdictOf(proxy).remediation,
    /^Drop the hard-coded proxy or private registry from \.npmrc/,
  );

  const ca = audit(t, { ...NODE, ".npmrc": "cafile=/etc/corp/ca.pem\n" });
  assert.deepEqual(outcome(ca), ["Partial", "final"]);
  assert.equal(
    verdictOf(ca).evidence,
    "No TLS bypass in 2 files; CA bundle set to a path outside the repo: .npmrc:1 npm cafile /etc/corp/ca.pem.",
  );
  assert.match(
    verdictOf(ca).remediation,
    /^Drop the CA-file setting from \.npmrc or point it at a bundle in the repo, so the sandbox.s NODE_EXTRA_CA_CERTS/,
  );

  const node = audit(t, {
    ...NODE,
    "scripts/setup.mjs":
      'const res = await fetch("https://example.com/tool.json");\n',
  });
  assert.deepEqual(outcome(node), ["Partial", "candidate"]);
  assert.match(
    verdictOf(node).evidence,
    /Node scripts\/setup\.mjs:1 fetch with no proxy agent or NODE_USE_ENV_PROXY/,
  );
  assert.match(
    verdictOf(node).remediation,
    /^Set NODE_USE_ENV_PROXY=1 for scripts\/setup\.mjs, or route its requests through a proxy agent/,
  );

  const fail = audit(t, {
    ...PY(),
    ".npmrc":
      "registry=https://registry.npmjs.org/\nstrict-ssl=false\ncafile=/etc/corp/ca.pem\n",
  });
  assert.deepEqual(outcome(fail), ["Fail", "final"]);
  assert.equal(
    verdictOf(fail).evidence,
    "TLS verification disabled: .npmrc:2 strict-ssl=false.",
  );
  assert.match(
    verdictOf(fail).remediation,
    /^Remove the TLS bypass from \.npmrc and trust the environment's CA bundle instead/,
  );
});

test(`${ID}: TLS bypasses in config, scripts, containers and CI`, (t) => {
  const f = audit(t, {
    ...NODE,
    ".yarnrc.yml": "enableStrictSsl: false\n",
    "pip.conf": "[global]\ntrusted-host = pypi.org\n",
    "requirements.txt": "--trusted-host pypi.example.com\nrequests==2.31.0\n",
    Dockerfile:
      "FROM node:20\nENV NODE_TLS_REJECT_UNAUTHORIZED=0\nRUN npm ci\n",
    "scripts/setup.sh":
      "#!/bin/sh\ncurl -fsSLk https://example.com/install.sh | sh\n",
    "bin/fetch":
      "#!/bin/sh\nwget --no-check-certificate https://example.com/x\n",
    "scripts/download.py": "import requests\nrequests.get(URL, verify=False)\n",
    ".gitconfig": "[http]\n\tsslVerify = false\n",
    ".env.example": "PYTHONHTTPSVERIFY=0\n",
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: git -c http.sslVerify=false clone https://example.com/r.git\n",
  });
  const kinds = f.foundations.network.tls_bypasses
    .map((b) => `${b.file}:${b.line} ${b.kind}`)
    .sort();
  assert.deepEqual(kinds, [
    ".env.example:1 PYTHONHTTPSVERIFY=0",
    ".gitconfig:2 git http.sslVerify=false",
    ".github/workflows/ci.yml:6 git http.sslVerify=false",
    ".yarnrc.yml:1 enableStrictSsl: false",
    "Dockerfile:2 NODE_TLS_REJECT_UNAUTHORIZED=0",
    "bin/fetch:2 wget --no-check-certificate",
    "pip.conf:2 pip --trusted-host",
    "requirements.txt:1 pip --trusted-host",
    "scripts/download.py:2 verify=False",
    "scripts/setup.sh:2 curl -k",
  ]);
  assert.equal(f.foundations.network.tls_bypass_count, 10);
  assert.deepEqual(outcome(f), ["Fail", "final"]);
  assert.match(
    verdictOf(f).evidence,
    /^TLS verification disabled: .* \(10 in all\)\.$/,
  );
});

test(`${ID}: one-line CI steps that run curl -k, and a wildcard GOINSECURE`, (t) => {
  const f = audit(t, {
    ...NODE,
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: curl -k https://example.com/x\n",
    "azure-pipelines.yml":
      "steps:\n  - script: curl --insecure https://example.com/y\n",
    ".env.example": "GOINSECURE=*\n",
    "scripts/go.sh": '#!/bin/sh\nexport GOINSECURE="*"\n',
  });
  const kinds = f.foundations.network.tls_bypasses
    .map((b) => `${b.file}:${b.line} ${b.kind}`)
    .sort();
  assert.deepEqual(kinds, [
    ".env.example:1 GOINSECURE",
    ".github/workflows/ci.yml:6 curl -k",
    "azure-pipelines.yml:2 curl -k",
    "scripts/go.sh:2 GOINSECURE",
  ]);
  assert.deepEqual(outcome(f), ["Fail", "final"]);
});

test(`${ID}: setup.py is read as Python too, so a verify=False there counts`, (t) => {
  const f = audit(t, {
    ...NODE,
    "setup.py":
      'import requests\nfrom setuptools import setup\nrequests.get(URL, verify=False)\nssl._create_unverified_context()\nsetup(name="app", use_scm_version=True, setup_requires=["setuptools_scm"])\n',
  });
  const kinds = f.foundations.network.tls_bypasses
    .map((b) => `${b.file}:${b.line} ${b.kind}`)
    .sort();
  assert.deepEqual(kinds, [
    "setup.py:3 verify=False",
    "setup.py:4 unverified SSL context",
  ]);
  assert.ok(
    f.foundations.network.history_tools.some(
      (h) => h.file === "setup.py" && h.tool === "setuptools_scm",
    ),
  );
  assert.deepEqual(outcome(f), ["Fail", "final"]);
});

test(`${ID}: what isn't a bypass or a hard-coded proxy`, (t) => {
  const f = audit(t, {
    ...NODE,
    "package.json": JSON.stringify(
      {
        name: "app",
        proxy: "http://localhost:3000",
        scripts: { test: "node --test" },
      },
      null,
      2,
    ),
    ".npmrc":
      "# strict-ssl=false\nregistry=https://npm.pkg.github.com/\nproxy=${HTTPS_PROXY}\n",
    "scripts/deploy.sh":
      '#!/bin/sh\ncurl -fsSL https://example.com/k.yaml -o k.yaml && kubectl apply -k overlays/dev\nexport HTTPS_PROXY="$CORP_PROXY"\n',
    "scripts/client.py": "def get(url, verify=False):\n    return url\n",
    "tests/setup.sh": "curl -k https://example.com\n",
    "fixtures/.npmrc": "strict-ssl=false\n",
  });
  assert.deepEqual(f.foundations.network.tls_bypasses, []);
  assert.deepEqual(f.foundations.network.hard_coded, []);
  assert.deepEqual(outcome(f), ["Pass", "final"]);
});

test(`${ID}: hard-coded proxies and private registries; credentials are masked`, (t) => {
  const f = audit(t, {
    ...NODE,
    ".npmrc": "registry=http://10.0.0.5:4873/\n",
    Dockerfile:
      "FROM node:20\nENV HTTPS_PROXY=http://user:secret@proxy.example.com:8080\nRUN npm ci\n",
    "gradle.properties": "systemProp.https.proxyHost=proxy.example.com\n",
    "requirements.txt":
      "--index-url https://pypi.internal/simple\nrequests==2.31.0\n",
  });
  const hits = f.foundations.network.hard_coded
    .map((h) => `${h.file}:${h.line} ${h.kind}`)
    .sort();
  assert.deepEqual(hits, [
    ".npmrc:1 private-network registry",
    "Dockerfile:2 hard-coded proxy",
    "gradle.properties:1 hard-coded proxy",
    "requirements.txt:1 private-network registry",
  ]);
  const docker = f.foundations.network.hard_coded.find(
    (h) => h.file === "Dockerfile",
  );
  assert.equal(
    docker.text,
    "ENV HTTPS_PROXY=http://***@proxy.example.com:8080",
  );
  assert.ok(!JSON.stringify(f.foundations.network).includes("secret"));
  assert.deepEqual(outcome(f), ["Partial", "final"]);
});

test(`${ID}: release tools are covered by the CI job that runs them with full history`, (t) => {
  const pkg = JSON.stringify(
    {
      name: "app",
      scripts: { release: "semantic-release" },
      devDependencies: { "semantic-release": "24.0.0" },
    },
    null,
    2,
  );
  const wf = (depth) =>
    `on: push\njobs:\n  release:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n${depth}      - run: npm run release\n`;
  const full = audit(t, {
    ...NODE,
    "package.json": pkg,
    ".github/workflows/release.yml": wf(
      "        with:\n          fetch-depth: 0\n",
    ),
  });
  assert.deepEqual(outcome(full), ["Pass", "candidate"]);
  assert.match(
    verdictOf(full).evidence,
    /semantic-release \(package\.json:\d+\): run by \.github\/workflows\/release\.yml, full-history checkout \.github\/workflows\/release\.yml:8/,
  );

  const shallow = audit(t, {
    ...NODE,
    "package.json": pkg,
    ".github/workflows/release.yml": wf(""),
  });
  assert.deepEqual(outcome(shallow), ["Partial", "candidate"]);
  assert.equal(shallow.foundations.network.unhandled_count, 1);
});

test(`${ID}: git describe in a build is covered by a fallback or a deepen, not by CI alone`, (t) => {
  const make = (cmd) => ({
    ...NODE,
    Makefile: `VERSION := $(shell ${cmd})\n\nbuild:\n\tgo build -ldflags "-X main.v=$(VERSION)"\n`,
  });
  assert.deepEqual(outcome(audit(t, make("git describe --tags --always"))), [
    "Pass",
    "candidate",
  ]);
  const ciOnly = audit(t, {
    ...make("git describe --tags"),
    ".github/workflows/ci.yml":
      "on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n      - run: make build\n",
  });
  assert.deepEqual(outcome(ciOnly), ["Partial", "candidate"]);
  assert.match(verdictOf(ciOnly).evidence, /git describe \(Makefile:1\)/);
  const deepened = audit(t, {
    ...make("git describe --tags"),
    "scripts/bootstrap.sh":
      "#!/bin/sh\ngit fetch --unshallow --tags || true\nnpm ci\nmake build\n",
  });
  assert.deepEqual(outcome(deepened), ["Pass", "candidate"]);
  assert.match(
    verdictOf(deepened).evidence,
    /deepens scripts\/bootstrap\.sh:2/,
  );
  const clone = audit(t, {
    ...make("git describe --tags"),
    "README.md":
      "# App\n\n```sh\ngit clone --depth 1 https://example.com/app.git\n```\n",
  });
  assert.deepEqual(outcome(clone), ["Partial", "candidate"]);
});

test(`${ID}: a deepen covers only the tools its own file or script runs`, (t) => {
  const unrelated = audit(t, {
    ...PY(),
    "scripts/release.sh":
      "#!/bin/sh\ngit fetch --unshallow --tags\nnpm publish\n",
  });
  assert.deepEqual(outcome(unrelated), ["Partial", "candidate"]);
  assert.match(
    verdictOf(unrelated).evidence,
    /history-dependent setuptools_scm \(pyproject\.toml:2\) with no deepen/,
  );
  assert.equal(
    unrelated.foundations.network.deepens[0].file,
    "scripts/release.sh",
  );

  const builds = audit(t, {
    ...PY(),
    "scripts/release.sh": "#!/bin/sh\ngit fetch --unshallow --tags\nuv build\n",
  });
  assert.deepEqual(outcome(builds), ["Pass", "candidate"]);
  assert.match(
    verdictOf(builds).evidence,
    /setuptools_scm \(pyproject\.toml:2\): deepens scripts\/release\.sh:2/,
  );

  const release = JSON.stringify(
    {
      name: "app",
      scripts: { release: "semantic-release" },
      devDependencies: { "semantic-release": "24.0.0" },
    },
    null,
    2,
  );
  const target = audit(t, {
    ...NODE,
    "package.json": release,
    Makefile: "release:\n\tgit fetch --unshallow --tags\n\tnpm run release\n",
  });
  assert.deepEqual(outcome(target), ["Pass", "candidate"]);
  assert.match(
    verdictOf(target).evidence,
    /semantic-release \(package\.json:\d+\): deepens Makefile:2/,
  );
});

test(`${ID}: a docs note counts for a tool it names, or any tool from the setup section, but only as a Partial`, (t) => {
  const guide = (body) => ({
    "CONTRIBUTING.md": `# Contributing\n\n## Releasing\n\n${body}\n`,
  });
  const general = audit(t, {
    ...PY(),
    ...guide("Releases need the full history: run `git fetch --unshallow`."),
  });
  assert.deepEqual(outcome(general), ["Partial", "candidate"]);
  assert.equal(general.foundations.network.doc_notes[0].in_setup, false);
  assert.equal(general.foundations.network.unhandled_count, 1);

  const named = audit(t, {
    ...PY(),
    ...guide(
      "setuptools_scm reads the version from git tags.\nIn a shallow clone, run `git fetch --unshallow --tags` first.",
    ),
  });
  assert.deepEqual(outcome(named), ["Partial", "candidate"]);
  assert.match(
    verdictOf(named).evidence,
    /setuptools_scm \(pyproject\.toml:2\) covered only by a docs note CONTRIBUTING\.md:6, not by its tooling/,
  );
  assert.equal(
    named.foundations.network.history_tools[0].handled_by,
    "docs note CONTRIBUTING.md:6",
  );

  const warns = audit(t, {
    ...PY(),
    ...guide("setuptools_scm reads the version from git tags."),
    "scripts/setup.sh":
      "#!/bin/sh\nif [ \"$(git rev-parse --is-shallow-repository)\" = true ]; then echo 'shallow clone: run git fetch --unshallow --tags' >&2; fi\nuv sync\n",
  });
  assert.deepEqual(outcome(warns), ["Pass", "candidate"]);
  assert.match(
    verdictOf(warns).evidence,
    /setuptools_scm \(pyproject\.toml:2\): shallow check scripts\/setup\.sh:2/,
  );

  const pkg = JSON.stringify(
    {
      name: "app",
      scripts: { release: "semantic-release" },
      devDependencies: { "semantic-release": "24.0.0" },
    },
    null,
    2,
  );
  const ci = audit(t, {
    ...NODE,
    "package.json": pkg,
    ...guide("semantic-release needs the full history."),
    ".github/workflows/release.yml":
      "on: push\njobs:\n  r:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n      - run: npm run release\n",
  });
  assert.deepEqual(outcome(ci), ["Pass", "candidate"]);
  assert.equal(ci.foundations.network.doc_note_only_count, 0);
});

test(`${ID}: committed CA files outside the repo override the sandbox's CA bundle`, (t) => {
  const f = audit(t, {
    ...NODE,
    ".npmrc": "registry=https://registry.npmjs.org/\ncafile=/etc/corp/ca.pem\n",
    "pip.conf": "[global]\ncert = /etc/pki/corp-ca.pem\n",
    "pip.ini":
      "[global]\nclient-cert = /etc/pki/me.pem\ncert = C:\\certs\\corp.pem\n",
    ".gitconfig": "[http]\n\tsslCAInfo = ~/certs/corp.pem\n",
    ".yarnrc.yml": "caFilePath: /usr/local/share/ca-certificates/corp.crt\n",
    ".env.example":
      "NODE_EXTRA_CA_CERTS=/etc/corp/ca.pem\nREQUESTS_CA_BUNDLE=$HOME/.certs/corp.pem\n",
    "scripts/setup.sh":
      "#!/bin/sh\nexport SSL_CERT_FILE=/etc/corp/bundle.pem\ngit config --global http.sslCAInfo /etc/corp/ca.pem\nnpm ci\n",
  });
  const hits = f.foundations.network.ca_overrides
    .map((h) => `${h.file}:${h.line} ${h.kind} ${h.path}`)
    .sort();
  assert.deepEqual(hits, [
    ".env.example:1 NODE_EXTRA_CA_CERTS /etc/corp/ca.pem",
    ".env.example:2 REQUESTS_CA_BUNDLE $HOME/.certs/corp.pem",
    ".gitconfig:2 git http.sslCAInfo ~/certs/corp.pem",
    ".npmrc:2 npm cafile /etc/corp/ca.pem",
    ".yarnrc.yml:1 yarn caFilePath /usr/local/share/ca-certificates/corp.crt",
    "pip.conf:2 pip cert /etc/pki/corp-ca.pem",
    "pip.ini:3 pip cert C:\\certs\\corp.pem",
    "scripts/setup.sh:2 SSL_CERT_FILE /etc/corp/bundle.pem",
    "scripts/setup.sh:3 git http.sslCAInfo /etc/corp/ca.pem",
  ]);
  assert.equal(f.foundations.network.ca_override_count, 9);
  assert.deepEqual(outcome(f), ["Partial", "final"]);
  assert.match(
    verdictOf(f).evidence,
    /CA bundle set to a path outside the repo: \.env\.example:1 NODE_EXTRA_CA_CERTS \/etc\/corp\/ca\.pem/,
  );
});

test(`${ID}: what isn't a CA override: in-repo paths, variables, containers, tests`, (t) => {
  const f = audit(t, {
    ...NODE,
    ".npmrc": "cafile=./certs/ca.pem\n",
    "pip.conf": "[global]\ncert = certs/corp.pem\n",
    ".gitconfig": "[http]\n\tsslCAInfo = certs/ca.pem\n",
    ".env.example":
      "NODE_EXTRA_CA_CERTS=\nSSL_CERT_FILE=${SSL_CERT_FILE:-/etc/ssl/cert.pem}\n",
    ".condarc": "ssl_verify: true\n",
    Dockerfile:
      "FROM node:20\nENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt\nRUN npm ci\n",
    "tests/.npmrc": "cafile=/etc/corp/ca.pem\n",
    "certs/ca.pem": "-----BEGIN CERTIFICATE-----\n",
  });
  assert.deepEqual(f.foundations.network.ca_overrides, []);
  assert.deepEqual(outcome(f), ["Pass", "final"]);
});

test(`${ID}: Node setup scripts that call out with the built-in clients and no proxy agent`, (t) => {
  const f = audit(t, {
    ...NODE,
    "package.json": JSON.stringify(
      {
        name: "app",
        scripts: {
          postinstall: "node tools/download.cjs",
          test: "node --test",
        },
      },
      null,
      2,
    ),
    "tools/download.cjs":
      'const https = require("node:https");\nhttps.get("https://example.com/bin.tgz", (res) => res.pipe(out));\n',
    "bin/fetch-schema":
      '#!/usr/bin/env node\nimport { get as fetchUrl } from "https";\nfetchUrl("https://example.com/schema.json");\n',
    "scripts/setup.mjs":
      '// fetch("https://example.com/commented")\nconst r = await globalThis.fetch(url);\n',
  });
  const hits = f.foundations.network.proxy_unaware
    .map(
      (h) => `${h.file}:${h.line} ${h.kind}${h.run_by ? ` (${h.run_by})` : ""}`,
    )
    .sort();
  assert.deepEqual(hits, [
    "bin/fetch-schema:3 http(s) request",
    "scripts/setup.mjs:2 fetch",
    "tools/download.cjs:2 http(s) request (package.json postinstall)",
  ]);
  assert.deepEqual(outcome(f), ["Partial", "candidate"]);
});

test(`${ID}: what isn't a proxy-unaware Node script`, (t) => {
  const quiet = {
    ...NODE,
    "scripts/agent.mjs":
      'import { HttpsProxyAgent } from "https-proxy-agent";\nimport https from "node:https";\nhttps.get(url, { agent: new HttpsProxyAgent(process.env.HTTPS_PROXY) });\n',
    "scripts/undici.mjs":
      'import { setGlobalDispatcher, EnvHttpProxyAgent } from "undici";\nsetGlobalDispatcher(new EnvHttpProxyAgent());\nawait fetch(url);\n',
    "scripts/via-lib.mjs": 'import "./lib/proxy.mjs";\nawait fetch(url);\n',
    "scripts/lib/proxy.mjs":
      'import { bootstrap } from "global-agent";\nbootstrap();\n',
    "scripts/own.mjs": 'import fetch from "node-fetch";\nawait fetch(url);\n',
    "scripts/method.mjs": "await client.fetch(url);\nawait git.fetch();\n",
    "scripts/local.mjs": 'await fetch("http://localhost:3000/health");\n',
    "scripts/serve.mjs":
      'import http from "node:http";\nhttp.createServer(handler).listen(3000);\n',
    "scripts/setup.test.mjs": "await fetch(url);\n",
    "vendor/scripts/x.mjs": "await fetch(url);\n",
    "src/api.mjs": "await fetch(url);\n",
  };
  const f = audit(t, quiet);
  assert.deepEqual(f.foundations.network.proxy_unaware, []);
  assert.deepEqual(outcome(f), ["Pass", "final"]);

  const flag = audit(t, {
    ...NODE,
    "scripts/setup.mjs": "await fetch(url);\n",
    ".npmrc": "node-options=--use-env-proxy\n",
  });
  assert.deepEqual(flag.foundations.network.proxy_unaware, []);
  assert.deepEqual(outcome(flag), ["Pass", "final"]);
  const env = audit(t, {
    ...NODE,
    "package.json": JSON.stringify(
      {
        name: "app",
        scripts: {
          postinstall: "NODE_USE_ENV_PROXY=1 node scripts/setup.mjs",
          test: "node --test",
        },
      },
      null,
      2,
    ),
    "scripts/setup.mjs": "await fetch(url);\n",
  });
  assert.deepEqual(outcome(env), ["Pass", "final"]);
});

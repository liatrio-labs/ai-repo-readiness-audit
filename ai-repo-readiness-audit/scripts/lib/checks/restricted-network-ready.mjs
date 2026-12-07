import { at, candidate, final, list, verdict } from "../verdicts/helpers.mjs";

function cite(h) {
  return `${at(h.file, h.line)} ${h.kind}`;
}

function files(hits) {
  return list([...new Set(hits.map((h) => h.file))], 2);
}

function tool(t) {
  return `${t.tool} (${at(t.file, t.line)})`;
}

function noteOnly(t) {
  return /^(setup )?docs note /.test(t.handled_by ?? "");
}

function tlsBypassVerdict(n) {
  return final(
    verdict(
      "Fail",
      `TLS verification disabled: ${list(n.tls_bypasses.map(cite), 3)}${n.tls_bypass_count > 3 ? ` (${n.tls_bypass_count} in all)` : ""}.`,
      `Remove the TLS bypass from ${files(n.tls_bypasses)} and trust the environment's CA bundle instead (the system store, or NODE_EXTRA_CA_CERTS and SSL_CERT_FILE set outside the repo).`,
    ),
  );
}

function collectIssueParts(n, caOverrides, unaware, unhandled, noted) {
  const parts = [];
  const fixes = [];
  if (caOverrides.length) {
    parts.push(
      `CA bundle set to a path outside the repo: ${list(
        caOverrides.map((h) => `${cite(h)} ${h.path}`),
        2,
      )}`,
    );
    fixes.push(
      `drop the CA-file setting from ${files(caOverrides)} or point it at a bundle in the repo, so the sandbox's NODE_EXTRA_CA_CERTS or SSL_CERT_FILE applies`,
    );
  }
  if (n.hard_coded_count) {
    parts.push(list(n.hard_coded.map(cite), 2));
    fixes.push(
      `drop the hard-coded proxy or private registry from ${files(n.hard_coded)} and let HTTPS_PROXY and the default registry apply`,
    );
  }
  if (unaware.length) {
    parts.push(
      `Node ${list(unaware.map(cite), 2)} with no proxy agent or NODE_USE_ENV_PROXY, so it ignores HTTPS_PROXY`,
    );
    fixes.push(
      `set NODE_USE_ENV_PROXY=1 for ${files(unaware)}, or route its requests through a proxy agent (undici EnvHttpProxyAgent)`,
    );
  }
  if (n.unhandled_count)
    parts.push(
      `history-dependent ${list(unhandled.map(tool), 2)} with no deepen, fallback or docs note`,
    );
  if (noted.length)
    parts.push(
      `history-dependent ${list(
        noted.map((t) => `${tool(t)} covered only by a ${t.handled_by}`),
        2,
      )}, not by its tooling`,
    );
  if (unhandled.length || noted.length) {
    fixes.push(
      `deepen shallow clones where ${list([...new Set([...unhandled, ...noted].map((t) => t.tool))], 2)} needs history (git fetch --unshallow --tags, fetch-depth: 0), add a fallback version, or warn on git rev-parse --is-shallow-repository`,
    );
  }
  return { parts, fixes };
}

function partialNetworkVerdict(n, parts, fixes, caOverrides) {
  const v = verdict(
    "Partial",
    `No TLS bypass in ${n.files_scanned} files; ${parts.join("; ")}.`,
    `${fixes.join("; ").replace(/^./, (c) => c.toUpperCase())}.`,
  );
  return caOverrides.length || n.hard_coded_count ? final(v) : candidate(v);
}

function handledPassVerdict(n, handled) {
  return candidate(
    verdict(
      "Pass",
      `No TLS bypass or hard-coded proxy in ${n.files_scanned} files; history-dependent ${list(
        handled.map((t) => `${tool(t)}: ${t.handled_by}`),
        2,
      )}.`,
      "Make sure each history-dependent tool gets the history it needs from a shallow clone (deepen, fallback version or a shallow-clone check that warns).",
    ),
  );
}

function cleanNetworkVerdict(n) {
  if (!n.network_use)
    return final(
      verdict(
        "N/A",
        `No package manifests, fetch commands or history-dependent tooling (${n.files_scanned} files scanned).`,
      ),
    );
  return final(
    verdict(
      "Pass",
      `No TLS bypass, CA override, hard-coded proxy, proxy-unaware Node script or history-dependent tooling in ${n.files_scanned} config, script and CI files.`,
    ),
  );
}

export const check = {
  id: "restricted-network-ready",

  needs: ["foundations.network"],
  score: ({ foundations: { network: n } }) => {
    if (n.tls_bypass_count) return tlsBypassVerdict(n);
    const unhandled = n.history_tools.filter((t) => !t.handled_by);
    const noted = n.history_tools.filter(noteOnly);
    const handled = n.history_tools.filter((t) => t.handled_by && !noteOnly(t));
    const caOverrides = n.ca_overrides ?? [];
    const unaware = n.proxy_unaware ?? [];
    const { parts, fixes } = collectIssueParts(
      n,
      caOverrides,
      unaware,
      unhandled,
      noted,
    );
    if (parts.length)
      return partialNetworkVerdict(n, parts, fixes, caOverrides);
    if (handled.length) return handledPassVerdict(n, handled);
    return cleanNetworkVerdict(n);
  },
};

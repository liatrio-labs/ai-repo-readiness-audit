// `aws configure set|get|list` write or read one value and don't prompt, so
// they aren't logins. `op run`, `doppler run`, `infisical run`, `aws-vault
// exec` and `chamber exec` pull secrets from a signed-in vault.
const AWS_VARS = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
];
export const LOGIN_TOOLS = [
  [
    "gh",
    /\bgh\s+auth\s+login\b/,
    ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN"],
    /--with-token\b/,
  ],
  [
    "glab",
    /\bglab\s+auth\s+login\b/,
    ["GITLAB_TOKEN", "GLAB_TOKEN"],
    /--stdin\b/,
  ],
  ["az devops", /\baz\s+devops\s+login\b/, ["AZURE_DEVOPS_EXT_PAT"]],
  [
    "az",
    /\baz\s+login\b/,
    [
      "AZURE_CLIENT_ID",
      "AZURE_CLIENT_SECRET",
      "AZURE_TENANT_ID",
      "AZURE_FEDERATED_TOKEN_FILE",
      "ARM_CLIENT_ID",
      "ARM_CLIENT_SECRET",
    ],
    /--service-principal\b|--identity\b|--federated-token\b/,
  ],
  [
    "gcloud",
    /\bgcloud\s+auth\s+(?:application-default\s+)?login\b/,
    [
      "GOOGLE_APPLICATION_CREDENTIALS",
      "CLOUDSDK_AUTH_ACCESS_TOKEN",
      "CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE",
    ],
    /--cred-file\b/,
  ],
  [
    "aws",
    /\baws\s+(?:configure(?:\s+sso)?|sso\s+login)\b(?!\s+(?:set|get|list|list-profiles|export-credentials|import)\b)/,
    AWS_VARS,
  ],
  ["aws-vault", /\b(?:aws-vault|chamber)\s+exec\b/, AWS_VARS],
  ["saml2aws", /\bsaml2aws\s+login\b/, AWS_VARS],
  [
    "npm",
    /\b(?:npm|pnpm)\s+(?:login|adduser)\b|\byarn\s+(?:npm\s+)?login\b/,
    ["NPM_TOKEN", "NODE_AUTH_TOKEN", "NPM_AUTH_TOKEN"],
  ],
  [
    "docker",
    /\b(?:docker|podman)\s+login\b/,
    [
      "DOCKER_PASSWORD",
      "DOCKER_TOKEN",
      "DOCKER_AUTH_CONFIG",
      "REGISTRY_PASSWORD",
      "REGISTRY_TOKEN",
      "CR_PAT",
    ],
    /--password-stdin\b|(?:^|\s)(?:-p|--password)(?:[=\s]|$)/,
  ],
  ["vercel", /\bvercel\s+(?:login|link)\b/, ["VERCEL_TOKEN"], /--token\b/],
  [
    "netlify",
    /\bnetlify\s+(?:login|link)\b/,
    ["NETLIFY_AUTH_TOKEN"],
    /--auth\b/,
  ],
  ["heroku", /\bheroku\s+login\b/, ["HEROKU_API_KEY"]],
  [
    "firebase",
    /\bfirebase\s+login\b/,
    ["FIREBASE_TOKEN", "GOOGLE_APPLICATION_CREDENTIALS"],
  ],
  [
    "fly",
    /\b(?:fly|flyctl)\s+auth\s+login\b/,
    ["FLY_API_TOKEN", "FLY_ACCESS_TOKEN"],
  ],
  ["wrangler", /\bwrangler\s+login\b/, ["CLOUDFLARE_API_TOKEN"]],
  [
    "huggingface",
    /\b(?:huggingface-cli|hf\s+auth)\s+login\b/,
    ["HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"],
    /--token\b/,
  ],
  ["vault", /\bvault\s+login\b/, ["VAULT_TOKEN"]],
  ["terraform", /\bterraform\s+login\b/, ["TF_TOKEN_*"]],
  ["cargo", /\bcargo\s+login\b/, ["CARGO_REGISTRY_TOKEN"]],
  [
    "doctl",
    /\bdoctl\s+auth\s+init\b/,
    ["DIGITALOCEAN_ACCESS_TOKEN"],
    /(?:^|\s)(?:-t|--access-token)(?:[=\s]|$)/,
  ],
  [
    "supabase",
    /\bsupabase\s+(?:login|link)\b/,
    ["SUPABASE_ACCESS_TOKEN"],
    /--token\b/,
  ],
  [
    "railway",
    /\brailway\s+(?:login|link)\b/,
    ["RAILWAY_TOKEN", "RAILWAY_API_TOKEN"],
  ],
  ["1password", /\bop\s+(?:signin|run)\b/, ["OP_SERVICE_ACCOUNT_TOKEN"]],
  ["doppler", /\bdoppler\s+run\b/, ["DOPPLER_TOKEN"]],
  ["infisical", /\binfisical\s+run\b/, ["INFISICAL_TOKEN"], /--token\b/],
];

export const LOGIN_RE = new RegExp(
  LOGIN_TOOLS.map(([, re]) => re.source).join("|"),
);

export function loginsIn(text) {
  const out = [];
  for (const [tool, re, alternatives, ok] of LOGIN_TOOLS) {
    const m = text.match(re);
    if (m && !ok?.test(text))
      out.push({ tool, command: m[0].replace(/\s+/g, " "), alternatives });
  }
  return out;
}

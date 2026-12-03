# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| Latest release | :white_check_mark: |
| Older releases | :x: |

Every merge to `main` publishes a new release, so security fixes ship as the next release. Update to the newest release (or `main`) before reporting.

## Reporting a vulnerability

Please report vulnerabilities **privately**. Do not open a public issue, pull request or discussion.

Use GitHub's [private vulnerability reporting](https://github.com/liatrio-labs/ai-repo-readiness-audit/security/advisories/new): open the repository's **Security** tab and choose **Report a vulnerability**. The report stays confidential between you and the maintainers until a fix is out.

### What to include

- what the issue is and where it is (file, script or skill step)
- how to reproduce it, ideally with a minimal repo layout
- what an attacker could do with it
- a suggested fix or mitigation, if you have one

### Response timeline

- **Acknowledgement:** within 48 hours
- **Status update:** within 7 days
- **Fix:** depends on severity and complexity

### Disclosure policy

We follow coordinated disclosure:

1. We acknowledge your report within 48 hours.
2. We investigate and keep you updated.
3. We work with you to understand and fix the issue.
4. We credit you in the advisory, unless you'd rather stay anonymous.
5. We publish a security advisory once the fix is released.

## Scope

The skills run inside a coding agent and read repositories that may not be trustworthy. Reports we especially want to hear about:

- a way for an audited repo's contents to run commands, write files outside `docs/` and `.ai-readiness.jsonc`, or make network calls without `--online`
- content in an audited repo that steers the agent into acting against the user (prompt injection through files the audit reads)
- script output, such as the HTML report, that renders an audited repo's data unsafely

Findings about a repo you audited with this tool belong to that repo's maintainers, not here.

## Using the skills safely

- Install from a release you trust, and update when a new one is out.
- Run the audit on repositories you'd let your coding agent read anyway. It reads every file the checks need, and your agent sees what it reads.
- Keep `--online` off unless you want the audit to call your Git host's CLI. With it on, the audit makes read-only calls to the host's API.

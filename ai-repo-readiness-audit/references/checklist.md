# AI Native Repo Checklist

A checklist, organized as the ARM journey from Foundations to Momentum, for making repositories both agent-ready (optimized for AI coding agents to work in) and AI-native (building AI-powered software). Principles over products. Start internal, build to share.

## 1. Foundations

From the ARM Foundations phase: it builds and runs for anyone. An agent can't ask a teammate how to get started, so a fresh clone has to build and run from what is written down.

### Checklist

- [ ] A root README states what the project is, who it serves, and how to install, run, and test it
- [ ] Dependency versions are locked: lockfiles (or build-tool wrappers) are committed for every package manager, with no floating versions such as `latest` or `-SNAPSHOT`
- [ ] One command or a short written sequence (five steps or fewer) takes a fresh clone to a running target, using scripts and targets that exist
- [ ] Smoke tests verify the application actually runs (not just that tests pass)
- [ ] Every environment variable the code reads is declared in a sample env file (`.env.example`) or a variables table in the docs
- [ ] Secrets and auth come only from documented environment variables: every login step in the docs, setup scripts and CI has an env-var alternative (`GH_TOKEN` beside `gh auth login`), and tooling warns instead of crashing when an API is unreachable, so the repo runs in a cloud agent sandbox
- [ ] Ignore rules cover env files (but not the sample), dependency folders, build output, and editor and OS files
- [ ] A reproducible workspace exists: a devcontainer, a Dockerfile or compose file the team can develop and test in, Nix or devbox environment, cloud-agent setup file, or a setup script that installs the toolchain
- [ ] A tracked setup script (or `setup` target) installs the toolchain with no prompts (interactive logins included), and the docs or a cloud-agent config (a Claude Code `SessionStart` hook, `.cursor/environment.json`, `copilot-setup-steps.yml`) call it, so a cloud sandbox with no terminal or Docker can run it
- [ ] Services the app needs (databases, caches, queues) have local stand-ins, such as a compose file or testcontainers, and the docs say how to start them
- [ ] `docs/DEVELOPMENT.md` with instructions for development flows in the repo, including exact build, test, and lint commands/workflows are documented (agents are to use these verbatim)
- [ ] The documented build command is the one CI runs
- [ ] Tooling works in a cloud sandbox's restricted network: no committed TLS bypass (it trusts the proxy's CA bundle instead of turning verification off), no committed CA-file setting pointing outside the repo, no hard-coded proxy or private-network registry, Node setup scripts honor `HTTPS_PROXY` (a proxy agent or `NODE_USE_ENV_PROXY`), and tooling that needs git history deepens a shallow clone or warns about one where it runs (a docs note alone isn't enough)

### Key Details

**Static evidence first:** the audit checks these from the files alone. Running the documented path or building the container in a sandbox is a later, opt-in step.

> **Anti-pattern:** A setup that lives in someone's head. Steps done from memory or a teammate's notes are invisible to an agent, which will guess, invent config values, or stop.

## 2. Wayfinding

From the ARM field guide: can an agent find its way around the repo?

### Checklist

- [ ] `AGENTS.md` exists at the repo root as the canonical instruction file
  - [ ] `AGENTS.md` is the only instruction file: no `CLAUDE.md` beside it (Claude Code v2.1.277+ reads `AGENTS.md` directly)
  - [ ] File is under 100 lines counting the files it `@`-imports, and never over 200 (research shows LLMs reliably follow ~150-200 instructions; your agent tool's system prompt already uses ~50)
  - [ ] Contains only what agents cannot discover from the codebase itself
  - [ ] Recommended: a domain glossary (maps business terms to code concepts so agents navigate the codebase correctly)
  - [ ] References to relevant files in `docs/` for situational context (i.e. `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT.md`)
  - [ ] Commit message and branch naming conventions are specified
  - [ ] Guidance exists for keeping docs current (e.g., agents update `docs/ARCHITECTURE.md` as part of pre-PR workflow, periodic sync reviews)
  - [ ] Guardrails to aid in preventing destructive actions (non-deterministic, but helps reduce occurrences and lower blast radius)
  - [ ] Give directions to use specific skills/tools that would be used commonly in the repo's workflows (i.e. playwright MCP for screenshots)
  - [ ] Decision tables resolve cases where 2-3 valid patterns coexist in the codebase (which to use when)
  - [ ] Every "don't" is paired with a "do" (forbidden pattern → required alternative)
- [ ] No long code blocks or full scripts, but small 3-10 line exemplar snippets are encouraged for conventions (Claude really likes to copy/paste entire scripts into code blocks in md files)
- [ ] No `coming soon` or `to-do` notes (slippery slope, AI will get lazy)
- [ ] Context overhead from MCP servers is understood and monitored (each server can add tool definitions to every prompt)
- [ ] `docs/` directory has longer files for more specific documentation on different areas
  - [ ] `docs/ARCHITECTURE.md` exists documenting high-level structure, patterns, and key decisions
- [ ] The repo structure is documented: the docs name and explain at least some of the main folders, or module-boundary rules encode it
  - [ ] Other files can vary based on project requirements
  - [ ] Referenced in `AGENTS.md` by plain path with "read when needed" guidance; reserve Claude's `@<filepath>` auto-import for small, always-relevant files
  - [ ] Aim for <500 lines (More detailed than `AGENTS.md`, but not enough to overload context)
- [ ] General coding standards and practices (TDD, important styling preferences (that don't come up in linters), review checklist for finished work)
- [ ] Naming and import conventions are enforced by linter rules where the linter supports them
- [ ] API and data contracts live in the repo (OpenAPI, GraphQL or proto specs for each API; a schema, ORM models or migrations for each database)
- [ ] The paths and file links in the key docs point at files that exist
- [ ] The key docs still match the code: no command, path or behaviour they describe is contradicted by it
- [ ] Organizational best practices are packaged as installable skills (not inlined in `AGENTS.md`)
- [ ] Framework-specific guidance (e.g., React patterns, FastAPI conventions) exists as skills
- [ ] Discipline expertise (testing strategies, security review patterns, accessibility) is captured in skills
- [ ] Skills are installed to the repo early in project setup, not bolted on later
- [ ] Skills live in `.agents/skills/` and plugins ship an Agent Plugins `plugin.json`, the spots most harnesses read, with a `.claude/skills` link when Claude Code is used
- [ ] For monorepos: file-path-scoped rules specify which skills apply in which directories
- [ ] Each skill has a brief description visible at all times; full content loads only when relevant (progressive disclosure)
- [ ] Skills are version-controlled and updated as practices evolve
- [ ] `AGENTS.md` or skills document when and how to use configured MCP servers
- [ ] `AGENTS.md` states the no-go zones: generated code, vendored folders, migrations and paths that need a specific reviewer
- [ ] Files stay under 1,000 lines (at most 2% of each app's files over)

### Key Details

**AGENTS.md as the only instruction file:** `AGENTS.md` is the open standard and almost every harness reads it, so a team can switch models without rewriting its instructions, and one file can't drift. Claude Code reads it directly from v2.1.277, but only when there's no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the working directory or above it ([memory docs](https://code.claude.com/docs/en/memory)); a `CLAUDE.md` takes precedence. So keep the instructions in `AGENTS.md` and have no `CLAUDE.md`: a symlink or an `@AGENTS.md` import is no longer needed, and a `CLAUDE.md` with lines of its own, or a separate one, means harnesses see different instructions. Note that markdown file links (`[description](file path)`) are not auto-expanded by agent harnesses. Agents know where to look but will only follow markdown links if specifically prompted or if their reasoning explores out of curiosity. In Claude Code, the native file handler (`@file-path`) will auto-expand referenced files. If working in Claude, leverage `@` references intentionally for progressive disclosure to additional docs, but be aware of the context impact each expanded file adds.

**Referencing large docs:** `@` imports expand at every session start, so a 500-line `ARCHITECTURE.md` loads whether relevant or not. Reference larger docs by plain path with "read this when..." guidance.

**For monorepos:** Place additional `AGENTS.md` files in subdirectories. Agents read the nearest file in the directory tree, so the closest one takes precedence and each package can ship tailored instructions. Claude Code v2.1.277+ reads a subdirectory's `AGENTS.md` only when neither that directory nor any above it has a `CLAUDE.md`, so a root `CLAUDE.md` hides every package's `AGENTS.md`. Keep `AGENTS.md` files only, at the root and in each package.

**Context overhead:** Every MCP server connection can inject its tool definitions into the agent's context window. Claude Code, Codex, Cursor and Copilot defer them, loading a definition only on use; elsewhere, five servers with 10 tools each means 50 tool definitions competing for attention in every interaction.

**Contracts:** Schemas tell an agent what a correct change looks like at the boundaries. Code-first schemas (FastAPI, pydantic, zod) count; an agent can read them.

**Docs that keep pace:** Out-of-date docs are worse than none, because an agent will trust them. What counts is whether the docs still match the code, not how recently they changed.

**Skills and MCP servers:** either can carry knowledge or actions. A skill can bundle scripts that act, and an MCP server can serve reference docs. Choose by how the agent should load it: skills load on demand from files in the repo, MCP servers connect to a running service.

**Monorepo pattern:** Rules files with glob patterns or directory paths can specify which skills to load for which parts of the codebase. A frontend skill shouldn't load when the agent is working in a backend service directory.

**No-go zones:** Agents need explicit boundaries. A "Boundaries" or "Do not edit" section in `AGENTS.md` should name each path and say what to do instead (regenerate, ask the owner, leave it alone).

> **Anti-pattern:** Do not ship an uncurated LLM-generated `AGENTS.md`. Research from ETH Zurich found that raw generated context files reduced task success by ~3% and raised inference costs by 20%+, while curated files improved success by ~4%. A generated draft (e.g. `/init`) is a fine start if the team prunes it to verified truth before merge.

> **Anti-pattern:** Do not dump project directory structure into instruction files. Studies show architectural overviews increased inference cost and encouraged broader file traversal without improving task success. Document patterns and conventions, not file trees.

> **Anti-pattern:** Do not include code style rules that a linter or formatter can enforce. Never send an LLM to do a linter's job. LLMs are slow and expensive compared to deterministic tools. Use deterministic guardrails (Tight Loops) for style enforcement.

> **Anti-pattern:** Cramming everything into `AGENTS.md`. Every line in your instruction file competes for attention with the actual work. Keep `AGENTS.md`, with everything it `@`-imports, under 100 lines; if that exceeds 200 lines, you need skills. Point to long docs by path rather than `@`-importing them, so they load only when needed. Break domain knowledge, workflow instructions, and framework guidance into separate skill files that load on demand.

> **Anti-pattern:** God files. A 3,000-line module forces an agent to load all of it to change one function. Split large files and enforce module boundaries with a tool (dependency-cruiser, import-linter, ArchUnit, Nx) so the structure stays navigable.

## 3. Tight Loops

An agent is only as fast as its feedback. Give it strict types, one command for the tests, end-to-end suites, a coverage floor and a way to run the app.

### Checklist

- [ ] Linting runs in pre-commit (catches style and syntax issues before code leaves the developer's or agent's machine)
- [ ] All pre-commit checks are also enforced in CI (defense in depth, not either/or)
- [ ] Type checking runs in pre-commit where applicable
- [ ] Type checking uses strict settings and runs in CI; escape hatches (`@ts-ignore`, `as any`, `# type: ignore`) are rare
- [ ] Formatting runs in pre-commit (deterministic, not LLM-driven)
- [ ] Pre-commit framework is installed and configured
- [ ] Agent tool hooks are configured to trigger guardrails automatically (e.g., format-on-save after agent file edits, lint before commit)
- [ ] Unit tests run in pre-commit (shortest possible feedback loop for the agent)
- [ ] Human-readable test cases exist that agents can use for self-verification after making changes
- [ ] One documented command runs the unit tests, and the same command can run a single test file
- [ ] That command, and the documented build command, run headless, as in a cloud agent's sandbox: no Docker daemon, running service, signed-in CLI or linked account needed (keep the suites and image builds that need them behind their own target)
- [ ] Integration or end-to-end suites exist and run in CI
- [ ] A coverage threshold of 75% or more is enforced in CI
- [ ] CI runs are tied to the git lifecycle (every PR and merge; running on every push is optional)
- [ ] Agents can read CI status and logs (via MCP, API, or CLI tooling)
- [ ] Agents can trigger CI runs when needed
- [ ] CI feedback is fast (target under 10 minutes for the full suite)
- [ ] Written steps let an agent install dependencies, start the app, log in (if it has auth) and try one real interaction

### Key Details

**Why pre-commit first:** CI catches problems after the code is pushed. Pre-commit catches problems before the code leaves the machine. For agents running in tight loops (edit, test, edit, test), pre-commit is the shortest feedback cycle. The agent gets immediate signal on whether its changes are valid.

**Hooks as glue:** Agent tool hooks (pre/post file edit, pre-commit) bridge agent actions and deterministic enforcement. Auto-format after every file edit. Lint before every commit. The agent doesn't have to remember to do these things if hooks handle it.

**Agent-accessible CI:** It is not enough to have CI running. The agent needs to read CI status, see logs, and understand what failed. If your agent can't check CI results or read test output, the feedback loop is broken. Ensure agents have access via GitHub Checks API, MCP integrations, or CLI tools.

**Per app:** In a repo with several apps, each needs its own loop. One well-tested service doesn't cover the others.

**Suppressions count:** A linter routinely silenced with `eslint-disable` or `# noqa` is not a gate. Keep suppressions under 1 per 1,000 lines (Check `pre-commit-lint`).

> **Anti-pattern:** Relying only on CI without pre-commit. By the time CI fails, the agent has already moved on, the context has shifted, and fixing the issue costs more tokens and time. Fail fast, fail local.

> **Anti-pattern:** CI that agents cannot read. A green/red badge is not enough. Agents need parseable output: which test failed, which line, what the error was. Structured CI output enables agents to self-correct.

> **Anti-pattern:** A test command that runs lint and a build before it reaches the runner. The agent can't run the one file it changed, so every iteration costs minutes instead of seconds.

## 4. Safe Passage

Agents act fast and at scale, so mistakes must stay small. Secrets, dependencies, automation tokens, agent environments and personal data each need a guardrail that doesn't rely on someone remembering it.

### Checklist

- [ ] All CI checks are required to pass before merge (no override culture)
- [ ] Secrets scanning is active and blocks commits containing credentials or API keys
- [ ] Secrets never live in code: none are committed, `.env` files are ignored, and secrets come from a manager, encrypted store or CI secrets
- [ ] Every piece of code in the repo has a clear human owner who can explain, modify, and fix it
- [ ] Software Composition Analysis (SCA) scans dependencies for known vulnerabilities
- [ ] A dependency update bot covers every ecosystem and waits a few days (at least 3) before proposing a fresh release
- [ ] Static Application Security Testing (SAST) runs in CI and blocks merges on critical findings
- [ ] Dynamic Application Security Testing (DAST) scans the running app or API in CI and blocks merges on high-risk findings (N/A for libraries and CLIs)
- [ ] Dependency audit checks run automatically (AI-generated code frequently introduces unfamiliar or fabricated dependencies)
- [ ] CI workflows run with least-privilege tokens and pin third-party actions to a commit SHA
- [ ] MCP servers are scoped per-agent or per-use-case, not globally loaded across all sessions
- [ ] Few MCP servers load their tools into every prompt
- [ ] Agent-isolated MCP servers are used for specific workflows (e.g., browser dev tools for a manual-testing agent, GitHub MCP for a PR agent)
- [ ] Auth and access patterns for MCP servers are documented
- [ ] Vet tools added by MCP servers to a project- drop unnecessary ones to keep tool count low (for example, you can use the Atlassian MCP and only use the Confluence tools. You can drop the Jira tools if you don’t need them).
- [ ] Agents run in a sandbox with limited network egress and no reach to production credentials
- [ ] Apps that handle personal or regulated data redact it from logs, use synthetic test data, and write down the rules agents must follow

### Key Details

**Security is not optional:** AI models are trained on public code, including insecure patterns. SQL injection, hardcoded secrets, vulnerable dependencies - agents will generate these. Static and dynamic analysis, SCA, and secrets scanning are your automated safety net. Treat critical findings as merge blockers, not warnings.

**Waiting periods:** Most compromised package releases are caught and pulled within days. A cooldown of at least 7 days before adopting a new version (Dependabot `cooldown`, Renovate `minimumReleaseAge`) keeps an agent or bot from installing one in the meantime. A wait under 3 days, or none, leaves too little time for a bad release to be caught. Dependabot's own default is 3 days, so set it explicitly.

**Workflow tokens:** An agent running in CI can do whatever the workflow token allows. Default to `contents: read`, grant more per job, and pin third-party actions so a moved tag can't change what runs.

**Favor isolation:** Instead of loading all MCP servers globally, scope them to the agent or workflow that needs them. A code review agent doesn't need the browser automation MCP. A testing agent doesn't need the deployment MCP.

**Sandbox boundaries:** Decide where agents run, what network they can reach and which credentials they can read, then enforce it with sandbox settings, a devcontainer firewall or deny rules, not only instructions.

> **Anti-pattern:** Loading every available MCP server globally. This causes "context poisoning" where tool definitions crowd out the actual task context. Be deliberate about which agents get which tools.

> **Anti-pattern:** `pull_request_target` workflows that check out the PR's code. They run untrusted changes with the base repo's secrets and a write token, which is exactly the blast radius Safe Passage is meant to shrink.

## 5. Handoff

Work moves cleanly between people, agents and production: well-shaped tickets, change descriptions that explain themselves, observable behavior, and releases that can be traced, limited and undone.

### Checklist

- [ ] The team writes specs that clearly document what it wants built, and says where they live (an issue tracker such as GitHub issues or Jira, not committed spec files)
- [ ] Spec files stay out of source control: keep them local or gitignored while you build, not committed
- [ ] Issue templates ask for acceptance criteria (under any common name, such as a definition of done, expected behavior or "When done") so an agent knows when a ticket is finished
- [ ] PR templates ask what changed, how it was tested, and what the risk is
- [ ] PR templates prompt authors to describe intent, not just changes
- [ ] Automated AI code review is configured on PRs
- [ ] Review model differs from development model (e.g., develop with Claude, review with Codex or vice versa)
- [ ] Using your agent that you used to develop the code is not going to give you critical/accurate feedback.  When seeking feedback from a model, always use a fresh context to prevent the dev agent's reasoning from biasing the review.
- [ ] Reviews cover multiple dimensions: security, architecture, testability (not just "does it look right")
- [ ] Human reviewers are still in the loop for architectural decisions, business logic, and intent verification
- [ ] Deployed apps emit structured logs plus traces or metrics, so an agent and the team can verify what a change did
- [ ] Releases are reversible: feature flags, staged rollout, and a written rollback procedure
- [ ] Releases happen by pipeline, with generated release notes
- [ ] Alerts page someone, and written incident procedures tell people and agents what to do next

### Key Details

**Why handoff matters more with agents:** Agents raise the volume of change. Each change needs a clear definition going in, a description and evidence coming out, and a cheap way back if it misbehaves in production.

**Why plans matter:** Work goes from an outline of the scope, to a plan, to implementing and testing. Without a written plan, an agent's output is only as good as the prompt. With one, the agent has something to build against, and both the human and the agent can check whether it was met. The spec can live anywhere the team already works (GitHub issues, Jira, Linear); what matters is that an agent can find out where. Spec files help while building but shouldn't be merged: once the work ships they go stale and mislead the next agent.

> Writing a spec first is one way to do this. It suits a well-defined, medium-sized unit of work. Smaller tasks fit a single plan-mode prompt, and larger ones should be split first.

**Multi-model review:** Using a different model for review than for development reduces blind spots. Each model has different training biases, strengths, and failure modes. Cross-model review catches issues that same-model review misses.

**Review angles matter:** A single "review this PR" prompt is insufficient. Configure separate review passes or prompts focused on security concerns, architectural alignment, test coverage and testability, and consistency with documented conventions.

**Observability:** Health endpoints are useful but not enough; structured logs and traces are what let an agent confirm a change did what it claimed. Libraries and CLIs are exempt.

> **Anti-pattern:** Prompt-and-pray. Giving an agent a vague instruction and hoping the output is correct. Without a plan, there is no way to check the result beyond "it compiles and tests pass."

> **Anti-pattern:** Treating AI code review as a replacement for human review. AI review catches patterns. Humans catch intent mismatches, business logic errors, and whether the code actually solves the right problem. Both are needed.

> **Anti-pattern:** Hand-run releases with hand-written notes. Agent contributions become untraceable, and nobody can tell which change to roll back.

## 6. Momentum

The ARM Momentum phase: agents are actually working the repo, and the repo keeps improving.

### Checklist

- [ ] Agents contribute through normal pull requests and gates, and their commits are marked (e.g. `Co-Authored-By` trailers)
- [ ] Automation verifies the agent briefing still matches reality (its links and commands are checked in CI or a hook)
- [ ] Build and test loop speed is tracked: builds are cached, test timing is reported and flaky tests are retried or quarantined
- [ ] Code health (complexity, duplication, unused code, unused dependencies) is measured on every pull request
- [ ] A runnable command (a task-runner target, package script or CI step) finds tests that exercise the same code, with per-test coverage or mutation testing, and the docs name it
- [ ] Production errors turn into tickets automatically
- [ ] Readiness is re-measured on a cadence, with results stored so they can be compared over time
- [ ] Delivery is measured: deploy cadence, lead time and change failure rate

### Key Details

**Why it matters:** Readiness drifts. A repo that was agent-ready last quarter goes stale as the briefing ages, builds slow down and code health slips under high change volume. Momentum checks look for the feedback that catches that drift.

**Agent contributions:** Agent commits marked by author or trailer are the clearest evidence a repo is being worked by agents, not just ready for them. Measure over a recent window, and exclude dependency bots.

**Test bloat:** Agents add tests readily and rarely remove them, so as change volume rises suites grow tests that cover the same behavior and add run time without adding confidence. A coverage total can't show that; per-test coverage contexts (which test hit each line) or a mutation report (which tests kill each mutant) can. The check only asks that the repo gives people and agents a command for it, not that the team runs it on every change.

> **Anti-pattern:** Audit once and forget. A readiness score from a single run says nothing about direction. Run it on a schedule and keep the results.

## Agentic Workflows (Optional)

For teams ready to go further: multi-agent patterns and persona-based task decomposition.

### Checklist

- [ ] (Optional) Persona agents are defined for distinct roles (e.g., planner, coder, tester, reviewer)
- [ ] (Optional) Sub-agents are used for parallel work on independent tasks
- [ ] (Optional) Agent definitions are stored in the repo (e.g., `.claude/agents/`, `.agents/agents/` or equivalent) so the team shares consistent agent configurations
- [ ] (Optional) Task decomposition patterns are documented so agents break large features into reviewable increments

### Key Details

This section is optional and evolving. The core idea is that complex work benefits from task decomposition: a planner agent breaks the work down, a coder implements each piece, a tester verifies, and a reviewer checks. Each agent operates in a focused context rather than trying to hold the entire problem in one session.
Store persona definitions in the repo so the whole team works with the same agent configurations. This is still an emerging pattern; start simple and add complexity only when the simpler approach hits limits.

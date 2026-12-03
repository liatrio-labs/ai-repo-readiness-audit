# Supported stack

What the audit recognises: the languages, tools, CI systems, Git hosts and agent harnesses its checks look for. A repo outside this list still gets audited; a check that finds nothing it knows reports what it saw, and the agent's judgment fills the gaps.

This page is generated from the detectors' own tables by `node .github/scripts/supported-stack.mjs`, and the tests fail if it falls behind the code. Edit the tables, not this page.

## Languages and ecosystems

An ecosystem is detected from its manifest files, or from its source files where the table says so. The tools listed are the ones the lint, format, type-check and dependency-audit checks credit and suggest for it.

| Ecosystem | Detected from | Linters | Formatter | Type check | Dependency audit |
| --- | --- | --- | --- | --- | --- |
| JavaScript, TypeScript | `package.json`, `deno.json`, `deno.jsonc` | `eslint`, `biome lint`, `biome check`, `oxlint`, `stylelint` | `prettier` | `tsc --noEmit` | `npm audit`, `yarn audit`, `pnpm audit`, `osv-scanner` |
| Python | `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt`, `Pipfile` | `ruff`, `ruff check`, `flake8`, `pylint` | `ruff format` | `mypy` or `pyright` | `pip-audit`, `safety`, `osv-scanner` |
| Go | `go.mod` | `golangci-lint`, `revive`, `go vet`, `staticcheck` | `gofmt` | `go vet` | `govulncheck`, `osv-scanner` |
| Rust | `Cargo.toml` | `clippy` | `rustfmt` | `cargo check` | `cargo audit`, `cargo deny`, `osv-scanner` |
| Java, Kotlin, Scala, Groovy | `pom.xml`, `build.gradle`, `build.gradle.kts`, `build.sbt` | `checkstyle`, `ktlint`, `detekt`, `pmd` | `spotless` | the Maven/Gradle compile | `dependency-check`, `osv-scanner` |
| C#, F#, Visual Basic | `*.csproj`, `*.fsproj`, `*.vbproj` | `dotnet format analyzers` | `dotnet format` | `dotnet build` | `dotnet list package --vulnerable` |
| Ruby | `Gemfile`, `*.gemspec` | `rubocop` | `rubocop` | `sorbet` | `bundler-audit`, `bundle audit` |
| PHP | `composer.json` | `phpcs` | `php-cs-fixer` | `phpstan` | `composer audit` |
| Elixir, Erlang | `mix.exs`, `rebar.config` | `credo` | `mix format` | `dialyzer` | `mix hex.audit`, `mix deps.audit` |
| Swift, Objective-C | `Package.swift`, `Podfile` | `swiftlint` | `swift-format` | `swift build` | none |
| C, C++ | `CMakeLists.txt`, `meson.build`, `conanfile.txt`, `conanfile.py`, `vcpkg.json`, source files | `clang-tidy`, `cppcheck` | `clang-format` | the build | none |
| Zig | `build.zig`, `build.zig.zon` | none | `zig fmt` | `zig build` | none |
| Terraform | source files | `tflint` | `terraform fmt` | none | none |
| Shell | source files | `shellcheck` | `shfmt` | none | none |

## Lint, format, type-check and test commands

The feedback-loop checks look for these commands in pre-commit hooks, package scripts, task runners and CI.

- **Linters:** `eslint`, `ruff check`, `ruff`, `flake8`, `pylint`, `golangci-lint`, `revive`, `rubocop`, `clippy`, `stylelint`, `biome lint`, `biome check`, `oxlint`, `swiftlint`, `checkstyle`, `ktlint`, `detekt`, `shellcheck`, `hadolint`, `markdownlint`, `yamllint`, `pmd`, `go vet`, `staticcheck`, `tflint`, `credo`, `clang-tidy`, `cppcheck`, `actionlint`
- **Formatters:** `prettier`, `biome format`, `biome check`, `black`, `ruff format`, `ruff-format`, `gofmt`, `goimports`, `rustfmt`, `cargo fmt`, `dotnet format`, `dotnet-format`, `swift-format`, `ktfmt`, `shfmt`, `dprint`, `autopep8`, `isort`, `buildifier`, `oxfmt`, `clang-format`, `terraform fmt`, `zig fmt`, `mix format`, `csharpier`, `ng-dev format`, `terraform_fmt`, `terragrunt_fmt`
- **Type checkers:** `mypy`, `pyright`, `pyre`, `pyrefly`, `tsc`, `typecheck`, `typechecking`, `type-check`, `type check`, `type checking`, `pytype`, `sorbet`, `flow check`, `tsgo`, `svelte-check`, `phpstan`, `psalm`
- **Test runners:** `pytest`, `jest`, `vitest`, `mocha`, `jasmine`, `ava`, `npx tap`, `node --test`, `go test`, `cargo test`, `dotnet test`, `mix test`, `rspec`, `gradle test`, `gradlew test`, `mvn test`, `mvnw test`, `mvn verify`, `mvnw verify`, `npm test`, `yarn test`, `pnpm test`, `bun test`, `phpunit`, `rake test`, `lein test`, `ctest`, `swift test`, `rye test`, `nox`, `tox`

## CI systems

- **GitHub Actions:** `.github/workflows/*.yml` (triggers parsed)
- **GitLab CI:** `.gitlab-ci.yml` (triggers parsed)
- **CircleCI:** `.circleci/config.yml`, `.circleci/config.yaml` (triggers parsed)
- **Azure Pipelines:** `azure-pipelines.yml`, `azure-pipelines.yaml`, files matching `^azure[-_]?pipelines?.*\.ya?ml$` (triggers parsed)
- **Jenkins:** `Jenkinsfile`, files matching `^Jenkinsfile($|[._-])` (found, triggers not parsed)
- **Bitbucket Pipelines:** `bitbucket-pipelines.yml` (triggers parsed)
- **Drone:** `.drone.yml` (found, triggers not parsed)
- **Woodpecker:** `.woodpecker.yml`, `.woodpecker.yaml` (found, triggers not parsed)

YAML files under `ci`, `pipelines`, `build/pipelines`, `eng/pipelines`, `eng/common/pipelines`, `.azure-pipelines`, `.azuredevops`, `tekton`, `.tekton`, `.buildkite`, `.woodpecker` are also read, and recognised by their content as GitHub Actions, Azure Pipelines, Tekton or Argo Workflows.

## Security scanners

The security checks look for these names in CI configuration, pre-commit hooks and package scripts.

- **Static analysis (SAST):** `codeql`, `github/codeql-action`, `CodeQL3000Init`, `CodeQL3000Finalize`, `semgrep`, `snyk code`, `snyk-code`, `sonar-scanner`, `sonarqube`, `sonarcloud`, `sonarsource/sonarcloud-github-action`, `sonarsource/sonarqube-scan-action`, `bandit`, `brakeman`, `gosec`, `checkov`, `tfsec`, `kics`, `horusec`, `njsscan`, `spotbugs`, `find-sec-bugs`, `securego`, `snyk/actions/iac`, `trivy config`, `SAST.gitlab-ci.yml`, `SAST-IaC.gitlab-ci.yml`
- **Dependency and image scanning (SCA):** `snyk test`, `snyk monitor`, `snyk/actions/node`, `snyk/actions/python`, `snyk/actions/golang`, `snyk/actions/maven`, `trivy fs`, `trivy image`, `aquasecurity/trivy-action`, `grype`, `anchore/scan-action`, `dependency-check`, `owasp/dependency-check`, `dependency-review-action`, `mend.io`, `mend-scan`, `mend sca`, `mend dep`, `whitesource`, `blackduck`, `osv-scanner`, `google/osv-scanner`
- **Secret scanning:** `gitleaks`, `trufflehog`, `trufflesecurity/trufflehog`, `detect-secrets`, `ggshield`, `gitguardian`, `secretlint`, `noseyparker`, `ripsecrets`, `zricethezav/gitleaks-action`
- **Dependency audit:** `npm audit`, `yarn audit`, `pnpm audit`, `bun audit`, `pip-audit`, `safety check`, `safety scan`, `cargo audit`, `cargo-audit`, `rustsec`, `bundler-audit`, `bundle audit`, `bundle-audit`, `govulncheck`, `nancy sleuth`, `nancy-github-action`, `mix deps.audit`, `mix hex.audit`, `composer audit`, `dotnet list package --vulnerable`
- **Dynamic scanning (DAST):** `zaproxy/action-baseline`, `zaproxy/action-full-scan`, `zaproxy/action-api-scan`, `zap-baseline.py`, `zap-full-scan.py`, `zap-api-scan.py`, `ghcr.io/zaproxy/zaproxy`, `owasp/zap2docker-stable`, `owasp/zap2docker-weekly`, `softwaresecurityproject/zap-stable`, `projectdiscovery/nuclei-action`, `nuclei -u`, `nuclei -target`, `nuclei -list`, `stackhawk/hawkscan-action`, `hawk scan`, `DAST.gitlab-ci.yml`, `DAST-API.gitlab-ci.yml`, `NeuraLegion/run-scan`, `brightsec/cli`, `rapid7/insightappsec-scan-github-actions`, `burp-suite-enterprise`, `invicti`, `netsparker`

## Git hosts for `--online`

With `--online`, the audit reads branch protection, CI runs and check results from the host through its CLI, signed in as you. Other hosts, such as Bitbucket, are audited from the local clone only.

- **GitHub:** github.com, GitHub Enterprise Cloud (`*.ghe.com`) and GitHub Enterprise Server (any host with `github` in its name), read with `gh`
- **GitLab:** gitlab.com and self-managed GitLab (any host with `gitlab` in its name), read with `glab`
- **Azure DevOps:** dev.azure.com and `*.visualstudio.com`, read with `az`

On GitHub it also recognises these apps' check runs:

- SonarQube/SonarCloud (code health)
- Codacy (code health)
- Code Climate (code health)
- DeepSource (code health)
- Qlty (code health)
- CodeRabbit (AI review)
- Cursor Bugbot (AI review)
- Greptile (AI review)
- Snyk (security)
- GitGuardian (security)

## Agent harnesses

The skills checks know where each harness reads project skills:

- `claude-code`: `.claude/skills`
- `codex`: `.agents/skills`
- `gemini`: `.gemini/skills`, `.agents/skills`
- `cursor`: `.agents/skills`, `.cursor/skills`, `.claude/skills`, `.codex/skills`
- `copilot`: `.github/skills`, `.claude/skills`, `.agents/skills`
- `windsurf`: `.devin/skills`, `.agents/skills`, `.windsurf/skills`
- `opencode`: `.opencode/skills`, `.claude/skills`, `.agents/skills`
- `amp`: `.agents/skills`, `.claude/skills`
- `goose`: `.agents/skills`, `.goose/skills`, `.claude/skills`
- `roo`: `.roo/skills`, `.agents/skills`
- `factory`: `.factory/skills`, `.agents/skills`, `.agent/skills`
- `junie`: `.junie/skills`, `.agents/skills`
- `zed`: `.agents/skills`
- `cline`: `.cline/skills`, `.clinerules/skills`, `.claude/skills`
- `augment`: `.augment/skills`, `.claude/skills`, `.agents/skills`
- `warp`: `.agents/skills`, `.warp/skills`, `.claude/skills`, `.codex/skills`, `.cursor/skills`, `.gemini/skills`, `.copilot/skills`, `.factory/skills`, `.github/skills`, `.opencode/skills`
- `qwen`: `.qwen/skills`, `.agents/skills`
- `kiro`: `.kiro/skills`
- any other harness: `.agents/skills`

The MCP checks read these project config files:

- `.mcp.json` (claude-code)
- `.cursor/mcp.json` (cursor)
- `.vscode/mcp.json` (vscode)
- `.gemini/settings.json` (gemini-cli)
- `.codex/config.toml` (codex)
- `.github/mcp.json` (copilot)
- `.devin/mcp_config.json` (windsurf)
- `mcp.json` (project)

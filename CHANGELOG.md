# Changelog

Release notes for every version are on the [GitHub releases page](https://github.com/liatrio-labs/ai-repo-readiness-audit/releases).

Every merge to `main` publishes a release. The release workflow picks the version bump from the merged pull request's [conventional commit](./CONTRIBUTING.md#conventional-commits) title and generates the notes from the pull requests that went into it. See [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md#releases) for how it works.

The skill's version is `metadata.version` in `ai-repo-readiness-audit/SKILL.md`, and every audit report records the version that produced it.

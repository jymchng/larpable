# Changelog

All notable changes to `{{project_name}}` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Why this file is part of the build

`pyproject.toml` carries a static `version`, and the release workflow refuses to publish
unless the tag being released equals that string. This file is where the *reason* for the
version lives: what changed, whether it breaks an API, and what a user must do about it. A
release with no entry here is a release nobody can evaluate.

Three rules:

- **`## [Unreleased]` is always present.** Changes land there as they are made, so cutting a
  release is a rename plus a version bump, not an archaeology exercise.
- **A breaking change says what breaks.** "Removed `X.y()`" is useless without "use
  `X.z()`"; a reader upgrading needs the migration, not the diff.
- **Entries name the user-visible behaviour**, not the internal commit. `tests: cover the
  retry path` is not a changelog line; `fix: retries no longer multiply the timeout` is.

## [Unreleased]

### Added

- Initial scaffold: typed package under `src/{{package_name}}/`, unit and integration tests,
  and the session-based toolchain described in `CONTRIBUTING.md`.

[Unreleased]: https://github.com/OWNER/{{project_name}}/compare/v0.1.0...HEAD

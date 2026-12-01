/**
 * Conventional Commits are enforced locally by the commit-msg hook and again in
 * CI, so the changelog can be generated from history without cleanup passes.
 */
import config from "@commitlint/config-conventional";
import type { UserConfig } from "@commitlint/types";

const userConfig: UserConfig = {
  ...config,
  rules: {
    ...config.rules,
    "type-enum": [
      2,
      "always",
      [
        "feat",
        "fix",
        "docs",
        "style",
        "refactor",
        "perf",
        "test",
        "build",
        "ci",
        "chore",
        "revert",
      ],
    ],
    "subject-case": [2, "never", ["sentence-case", "start-case", "pascal-case", "upper-case"]],
    "body-max-line-length": [2, "always", 100],
    "header-max-length": [2, "always", 100],
  },
};

export default userConfig;

# `skills/` — the contract

This directory holds the skills that belong to a project rather than to a person. A skill
is not documentation and it is not a prompt snippet: it is a directory with a `SKILL.md`
whose YAML frontmatter names a capability and says when to use it, plus whatever files that
capability needs. Every agent that reads the repo can find them here, and every agent that
is asked to change one knows where it lives.

This skill (`python-project`) is its own example: it is a directory whose `SKILL.md` sits at
the root, next to the material it references.

## Layout

```
skills/
├── README.md                  this contract
└── <skill-name>/
    ├── SKILL.md               required: frontmatter + the workflow
    ├── references/            optional: depth loaded only when a stage needs it
    ├── scripts/               optional: deterministic helpers, each with --help
    └── tests/                 optional: tests for the helpers
```

One directory per capability. A second `SKILL.md` inside one directory means the capability
should have been split.

## The rules

1. **The directory name and the frontmatter `name` are the same string**, lowercase and
   hyphen-separated (`[a-z0-9]+(-[a-z0-9]+)*`). A mismatch means the skill cannot be
   invoked by the name it advertises.
2. **`description` is the discovery surface and is bounded at 1024 characters.** It must
   start with what the skill does and then say *when* to use it — "Use when asked to …" —
   because that sentence is the only thing an agent sees before deciding to load the skill.
   A description with no trigger phrase is a skill nobody invokes.
3. **`SKILL.md` is the manual, not the library.** It is read in full on activation, so it
   holds the workflow, the invariants and the decision table. Anything long, conditional or
   rarely needed belongs in `references/`, loaded when the stage that needs it arrives.
4. **Deterministic work goes in `scripts/`.** A step that must produce the same answer
   twice is a script with a `--help`, not prose the agent re-improvises per run — and the
   script gets tests, because a check nobody tested is a claim.
5. **Nothing project-specific travels in a shared skill.** Names, hosts, paths and
   credentials stay in the project; the skill carries the method.
6. **Frontmatter fields:** `name` and `description` are required; `license` and
   `compatibility` are recommended; everything else is ignored by most readers, so do not
   put a rule there that only one tool reads.

## Keeping them honest

A project that ships skills should check them the way it checks code: frontmatter parses,
`name` matches the directory, `description` is non-empty and under the limit, and every
path the skill mentions exists. In a project scaffolded by this skill that check is part of
the `[discovery]` group in `scripts/validate_template.py`, so a renamed directory or a
truncated description fails the same way a broken test does.

When a skill's rules change, the project's `llms-full.txt` and `AGENTS.md` change with it.
Three files describing one contract that disagree are worse than one file describing it
badly.

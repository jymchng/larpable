# `skills/` — project skills

This directory is where `{{project_name}}` keeps the skill that describes *this project* to
an agent: the domain rules a general Python guide cannot know, the commands that matter
here, and the invariants that must not be broken. It is a skill, not a wiki page — a
directory with a `SKILL.md` whose frontmatter names it and says when to load it.

## Layout

```
skills/
├── README.md            this contract
└── {{project_name}}/
    └── SKILL.md         the project's own skill
```

Add a second directory only when the project grows a second capability: a skill per
capability, not per file.

## The rules

1. **Directory name equals frontmatter `name`**, lowercase and hyphen-separated. A mismatch
   means the skill cannot be invoked by the name it advertises.
2. **`description` is the discovery surface, capped at 1024 characters.** It states what the
   skill does and then *when* to use it — "Use when asked to …". An agent reads that sentence
   and nothing else before deciding to load the file.
3. **`SKILL.md` is the manual.** It is read in full on activation, so it carries the workflow
   and the invariants; long or conditional material belongs in `references/`, loaded by the
   stage that needs it.
4. **Anything that must produce the same answer twice is a script** under `scripts/`, with a
   `--help` and a test, not a paragraph the agent re-improvises each run.
5. **No secrets, hosts or absolute paths.** A skill is committed and shared.

## Why keep it in the repository

An agent that opens this project has `README.md` for humans and `AGENTS.md` for the rules of
changing code. Neither can hold the domain knowledge — what the invariants of this system
are, which corners are load-bearing, what "correct" looks like for its data. That is what
the skill is for, and it is why it lives next to the code it describes rather than in a
per-user directory.

## Keeping it honest

Update the skill in the same commit as the behaviour it describes. A skill that promises a
command the project no longer has is worse than no skill: it sends a reader confidently in
the wrong direction.

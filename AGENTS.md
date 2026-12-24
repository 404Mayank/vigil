# vigil

A Claude Code mod, made for one laptop (niri + swayidle), that blocks idle sleep while any Claude Code session is working.

**Design, decisions, testing and gotchas:** [docs/design.md](docs/design.md). Read it before changing anything.
**The machine it runs on:** `~/.config/system/docs/desktop-session.md` § Idle, lock, sleep.

- Keep it minimal and event-driven: many sessions run at once, so no polling and no per-tool-call hooks.
- Built for the owner's own setup, not as a general product. The README says it is unmaintained.

Keep docs current in the same change as the code, when something they say changes or is worth keeping. Load the `project-docs` skill before editing docs. If you don't have it, read `SKILL.md` in [404Mayank/project-docs](https://github.com/404Mayank/project-docs).

# Design

> Source of truth for what vigil is for, how it works, why, and how to test it.

## Intent

- The user kept forgetting to turn on the bar's caffeine button before long Claude turns: "keeps the computer from sleeping whenever Claude is running a turn, or like any agent session inside of Claude" (2026-12-22).
- After the turn, the normal sleep timeout starts over: "we reset it rather than just sleeping immediately".
- "as minimal as possible because I have multiple Claude Code sessions running at the same time and very performant".
- A switch that "toggles it for every session out there, not just mine", with a line of feedback in the chat, and a doctor.

## How it works

1. `hooks/register.ts` hears `session.state`, which fires only on a change. `busy` covers the main turn and background agents.
2. On `busy` it starts `scripts/vigil hold`, which becomes `build/vigil-hold`. Idle sessions have no helper process.
3. `src/vigil-hold.c` calls `org.freedesktop.ScreenSaver.Inhibit` on niri and blocks until its stdin closes. Each session has its own inhibitor; niri stays inhibited while any is left.
4. When the inhibitor goes, niri restarts every idle timer from zero, so swayidle counts its full timeouts again.

**Background commands:** `session.state` is `idle` while only a command runs. The `Stop` event lists what is still running as a turn ends, and Claude is woken when it finishes, so the hold stays until the next turn ends with nothing left. `hooks/endless.ts` recognises commands that never finish; `COMMAND_LIMIT_MS` caps the rest.

If Claude dies, the helper's stdin closes and it exits. If the helper dies, niri drops its inhibitor.

**Switch:** the file `off` in `${XDG_STATE_HOME:-~/.local/state}/vigil/`, owned by `scripts/vigil`. Running helpers watch the folder with inotify and let go or hold again at once. It survives reboots.

## Decisions

| Decision | Who, why |
|:---|:---|
| The whole idle state is blocked, so the screen also stays lit and unlocked | User agreed 2026-12-22. Same effect as the caffeine button; blocking sleep alone would need swayidle changes too |
| Waiting on the user (a permission prompt, a question) doesn't hold, unless an agent is still running | User agreed 2026-12-22. A forgotten prompt would keep the laptop awake indefinitely |
| niri's D-Bus interface, NOT `wlinhibit` | niri counts a Wayland inhibitor only while its surface is on screen (`refresh_idle_inhibit` in niri's source, read at v26.04); `wlinhibit` never shows one |
| NOT `systemd-inhibit --what=idle` | swayidle logs `Failed to parse get BlockInhibited property` and did not react to the lock (tested 2026-12-22, swayidle 1.9.1) |
| vigil does NOT show in the bar's caffeine button | User decided 2026-12-22: "Let it be in its own thing", when asking how turning the button off should interact with a running hold |
| A command left running after the turn holds, but a dev server "or something unimportant" doesn't | User asked for this 2026-12-22: "sometimes Claude does like tests using commands and then waits for them to finish" |
| Endless commands are recognised by name, NOT by an open port | A test may open a port and a watcher may not. A name that is missed costs at most the time limit, while a wrong match would let the laptop sleep mid-test, so the patterns stay narrow |
| One helper per working session, NOT a shared daemon | niri already counts inhibitors, so nothing has to be coordinated |

## Logo

- The user asked for a logo, "minimal", then on seeing a candle: "get more creative with the logo" (2026-12-22).
- The user picked an eye with a flame for its pupil, over an awake moon and a matchstick propping an eye open: "i like the first one flame eye" (2026-12-22). `assets/logo.svg` is the source; render it to `.claude-plugin/icon.png` at 1024×1024, where the plugin validator looks.
- The user asked for the README to open with "a cool font name of vigil". `assets/banner-dark.svg` and `banner-light.svg` (named for the GitHub theme) are the logo and the name in Noto Serif Display Italic, drawn as paths because GitHub loads no fonts for an SVG. Both are transparent, as the user asked on seeing the dark box; the plugin icon keeps its background.

## Releasing

Every push to `main` is a release (user's choice, 2026-12-22). `.github/workflows/release.yml` builds, validates and tests, then moves the `release` branch to the pushed commit and creates a GitHub release. Installed copies follow `release`, so a push that fails never reaches them.

`plugin.json` has no `version` on purpose: Claude Code then uses the commit as the version, so every release counts as an update. A fixed version would stop updates until someone changed it.

An installed copy has no `build/`; `scripts/vigil` compiles the helper on first use after each update.

## Developing

Load this folder in one session with `claude --plugin-dir ~/Desktop/Projects/vigil`. After editing `src/`, run `make`.

## Testing

From the repo root:

| Check | Command |
|:---|:---|
| Mod logic | `claude plugin test .` |
| Manifest and module | `claude plugin validate .` |
| Helper against the running niri | `make live`, from a plain terminal with the caffeine button off, every Claude session idle, and no input for ~30 s |

`make live` can't pass inside a Claude turn, because that session's own vigil blocks idle. To run it from one, start a separate niri: `xvfb-run -a dbus-run-session` around `niri -c <config>`, with `debug { dbus-interfaces-in-non-session-instances; }` in the config, `LIBGL_ALWAYS_SOFTWARE=1`, a fresh `XDG_RUNTIME_DIR` and `WAYLAND_DISPLAY` unset; then run `tests/live.sh` with `WAYLAND_DISPLAY` set to the new socket.

## Gotchas

- An endless command joined to one that finishes (`npm run dev & npm test`) counts as endless, so it doesn't hold.
- A background command stopped by hand while Claude is idle may not wake Claude, so the hold can last until the next turn or the time limit.
- Open sessions pick up code changes after `/reload-plugins`.
- An agent that is itself stuck on a permission prompt may still be listed as running, which would keep the hold (not tested).
- The bar's caffeine icon shows only its own state, never vigil's.

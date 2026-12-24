# Design

> Source of truth for what vigil is for, how it works, why, and how to test it.

## Intent

- The user kept forgetting to turn on the bar's caffeine button before long Claude turns: "keeps the computer from sleeping whenever Claude is running a turn, or like any agent session inside of Claude" (2026-12-22).
- After the turn, the normal sleep timeout starts over: "we reset it rather than just sleeping immediately".
- "as minimal as possible because I have multiple Claude Code sessions running at the same time and very performant".
- A switch that "toggles it for every session out there, not just mine", with a line of feedback in the chat, and a doctor.
- Claude keeps the laptop awake past its own turn when a job needs it (2026-12-24, from a plan the user and Claude worked out, "Vigil: letting Claude keep the laptop awake"). The user asked to "think through it once more, get a review pass from Opus and then implement it".

## How it works

1. `hooks/register.ts` hears `session.state`, which fires only on a change. `busy` covers the main turn and background agents.
2. On `busy` it starts `scripts/vigil hold`, which becomes `build/vigil-hold`. Idle sessions have no helper process.
3. `src/vigil-hold.c` calls `org.freedesktop.ScreenSaver.Inhibit` on niri and blocks until its stdin closes. Each session has its own inhibitor; niri stays inhibited while any is left.
4. When the inhibitor goes, niri restarts every idle timer from zero, so swayidle counts its full timeouts again.

**Background commands:** `session.state` is `idle` while only a command runs. The `Stop` event lists what is still running as a turn ends, and Claude is woken when it finishes, so the hold stays until the next turn ends with nothing left. `hooks/endless.ts` recognises commands that never finish; `COMMAND_LIMIT_MS` caps the rest.

If Claude dies, the helper's stdin closes and it exits. If the helper dies, niri drops its inhibitor.

**Claude's tools** (`hooks/hold.ts`, `hooks/tools.ts`, `hooks/render.tsx`): `keep_awake` and `awake_state`, registered with `$.tool.register` at `session.start`, deferred behind ToolSearch with a `whenToUse` line, and answered in a `tool.call` hook (so no permission prompt). A Claude hold, the user's `/vigil hold` and a notice still owed are three more reasons `core.ts` holds. They live in `rt.kept`, also written to Vigil's own `$.state` so a hot reload picks them up (and re-arms the timer).

When Claude's hold runs out it becomes a notice owed, still held, and `deliver()` runs at the end and on every `session.state` change while it is owed:

| Session | What happens |
|:---|:---|
| busy | `$.prompt.submit({ wait: false })`: into the running turn |
| waiting on a prompt | Nothing queued. Held until the question's auto-continue (`CLAUDE_AFK_TIMEOUT_MS` / `askUserQuestionTimeout`, only for `input needed`, timed from when it opened), else while the cache stays warm, read again as it would lapse. Then let go |
| idle, cache warm (60 s or more left) or protection off | `$.prompt.submit`: a turn of its own |
| idle, cache cold, protection on | `$.ui.ask` "Tell Claude" / "Don't". "Tell Claude" submits with `consent`. Unanswered after 5 minutes, vigil lets go and the line waits for the next message. It can't close its own question: Claude Code doesn't run a plugin's hooks on the `AskUserQuestion` it raises itself (re-entry, seen on the laptop 2026-12-24), so the question stays on screen, and a "Tell Claude" given later still sends the line unless a newer hold or a release dropped it |
| another conversation (`/clear`) | Wakes no one |

**The user's own hold:** `/vigil hold` and `/vigil release` tell Claude what they did, since a command answered `isTextDisplayOnly` reaches the model with nothing. The note is kept in `rt.kept.userNote`, the latest replacing an earlier one not yet read. While a model turn of the main conversation runs (`turn.start` to `turn.complete`, not `session.state`, which also reads busy while an idle `/vigil` command runs) on a warm cache, it goes into that turn with `$.prompt.submit({ wait: false })`, sent from a timer just after the command answers: Claude Code refuses a submit from a `command.run` hook ("it would wait on the turn this hook is holding", laptop test 2026-12-24); otherwise it is added as `context` to the user's next typed message, never a turn of its own, because a plugin's prompt passes cachebeat's cold guard unasked (it asks only for `composer` and `bridge`). A release that ends Claude's keep_awake hold, or drops its owed notice, says so in the note. The command's own `context` answer was not used: what it does on an idle session and mid-turn isn't documented closely enough to rule out a turn of its own or a second copy.

A notice not sent is logged as a dim row and added as `context` to the user's next typed message. A new `keep_awake` or `off` clears an owed notice and closes its question, so no stale notice arrives.

**The prompt cache:** Claude Code's `promptCache` doesn't see cachebeat's beats (they are forks), so `warmthLeft()` takes the later of its `expiresAt` and cachebeat's own last read, read from cachebeat's session state `{ plugin: 'cachebeat', key: 'saved' }` ("Any plugin reads any value; its owner alone writes it"). Conservative: an unknown lifetime is 5 minutes, and after `/model` cachebeat's warmth on the old model doesn't count.

**Timers** wait in steps of at most ten minutes and check the wall clock (`atTime` in `core.ts`), so one that slept through a suspend fires on waking. The 2-hour command limit uses it too.

**Switch:** the file `off` in `${XDG_STATE_HOME:-~/.local/state}/vigil/`, owned by `scripts/vigil`. Running helpers watch the folder with inotify and let go or hold again at once. It survives reboots. Cache protection is the file `no-cache-protection` beside it (`scripts/vigil protect`).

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
| `/vigil hold` and `/vigil release` tell Claude: into its turn while it works, else with the user's next message, never a turn of its own | User asked 2026-12-24: "When I do vigil, hold and release, I think we should also notify Claude" |
| Claude's tools are a mod tool inside vigil, NOT an MCP server, a skill or Bash | User agreed 2026-12-24: two deferred tools, `keep_awake` and `awake_state`, each a one-line dim row like cachebeat's |
| Every Claude hold has a timer in minutes; open-ended holds are the user's (`/vigil hold`) | User decided 2026-12-24 |
| When a hold runs out, vigil keeps the laptop up until the notice reaches Claude | User decided 2026-12-24 |
| An idle Claude is woken only on a warm cache, with no idle-time rule | User decided 2026-12-24 |
| Behind an open prompt, held until that question's own auto-continue, otherwise while the cache stays warm | User decided 2026-12-24 |
| Cache protection is a toggle that works like cachebeat's cold guard | User decided 2026-12-24 |
| How long cachebeat keeps a session warm is the user's cachebeat setting; vigil holds no number of its own for it | User decided 2026-12-24 |
| One hold is 5 minutes to 4 hours; Claude extends from the notice | The plan's suggestion (an open question there), 2026-12-24 |
| No Claude hold can run past 12 hours after the user's last message, so extensions in a row stop there; subagents can't hold | Added in review 2026-12-24, so a file or page telling Claude to keep extending can't hold the laptop up indefinitely. Not asked for by the user: change `CHAIN_LIMIT_MS` if it gets in the way |
| Low battery is reported, not refused | The plan left it open (refuse below 20 % or warn); warning is the smaller change |
| `/vigil off` turns Claude's holds off too, but their timer and notice go on | Off already makes every helper let go |
| NOT `untilPid`, a sleep-only (`screen: locked`) mode, or per-session hold records | Cut in review 2026-12-24: background commands already release on their own; sleep-only is untested here; `pgrep` counts other sessions |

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
| Mod logic | `claude plugin test .` (tests/vigil.test.ts, tests/hold.test.tsx) |
| Manifest and module | `claude plugin validate .` |
| Helper against the running niri | `make live`, from a plain terminal with the caffeine button off, every Claude session idle, and no input for ~30 s |

`make live` can't pass inside a Claude turn, because that session's own vigil blocks idle. To run it from one, start a separate niri: `xvfb-run -a dbus-run-session` around `niri -c <config>`, with `debug { dbus-interfaces-in-non-session-instances; }` in the config, `LIBGL_ALWAYS_SOFTWARE=1`, a fresh `XDG_RUNTIME_DIR` and `WAYLAND_DISPLAY` unset; then run `tests/live.sh` with `WAYLAND_DISPLAY` set to the new socket.

## Gotchas

- An endless command joined to one that finishes (`npm run dev & npm test`) counts as endless, so it doesn't hold.
- A background command stopped by hand while Claude is idle may not wake Claude, so the hold can last until the next turn or the time limit.
- Open sessions pick up code changes after `/reload-plugins`.
- An agent that is itself stuck on a permission prompt may still be listed as running, which would keep the hold (not tested).
- The bar's caffeine icon shows only its own state, never vigil's.
- A note sent into a running turn just as that turn ends may start a turn of its own (`wait: false` "may wait to start the next turn"); the cache is warm then.
- An unanswered cold-cache question stays on screen after vigil has let go.
- A notice sent into a running turn (`wait: false`) counts as delivered once it is queued, as `$.prompt.submit` resolves then; what Claude Code does with a queued plugin prompt when that turn is cancelled isn't documented.
- Reading cachebeat's `saved` state ties vigil to cachebeat's internals: if cachebeat renames it, vigil quietly falls back to Claude Code's own figure, which misses beats.
- The helper ending while still wanted (it can't take the inhibitor back after `/vigil on`, or niri restarted) isn't noticed until the next state change (not handled).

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
| One helper per working session, NOT a shared daemon | niri already counts inhibitors, so nothing has to be coordinated |

## Testing

From the repo root:

| Check | Command |
|:---|:---|
| Mod logic | `claude plugin test .` |
| Manifest and module | `claude plugin validate .` |
| Helper against the running niri | `make live`, from a plain terminal with the caffeine button off, every Claude session idle, and no input for ~30 s |

`make live` can't pass inside a Claude turn, because that session's own vigil blocks idle. To run it from one, start a separate niri: `xvfb-run -a dbus-run-session` around `niri -c <config>`, with `debug { dbus-interfaces-in-non-session-instances; }` in the config, `LIBGL_ALWAYS_SOFTWARE=1`, a fresh `XDG_RUNTIME_DIR` and `WAYLAND_DISPLAY` unset; then run `tests/live.sh` with `WAYLAND_DISPLAY` set to the new socket.

## Gotchas

- The plugin runs from this folder. After moving it, add the marketplace again. `build/` isn't in Git, so run `make` after a fresh clone.
- Open sessions pick up code changes after `/reload-plugins`.
- An agent that is itself stuck on a permission prompt may still be listed as running, which would keep the hold (not tested).
- The bar's caffeine icon shows only its own state, never vigil's.

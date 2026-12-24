<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
    <img src="assets/banner-light.svg" alt="vigil" width="480">
  </picture>
</h1>

A Claude Code mod that keeps my laptop awake while Claude is working. While any session, background agent or background command is running, or a hold you or Claude asked for lasts, the idle timers are paused. When the last one finishes they restart from zero, so the laptop sleeps after its normal timeout, not immediately.

I built this for my own setup and am sharing it in good faith in case it's useful to someone. **I don't maintain it, and I won't be looking at issues or pull requests.** Feel free to fork it and adapt it to your own setup.

## What it expects

- Linux with [niri](https://github.com/niri-wm/niri) (tested on 26.04). vigil uses the `org.freedesktop.ScreenSaver` D-Bus interface, so other desktops that provide it may work, but I haven't tried any.
- An idle daemon that follows the compositor's idle state, such as swayidle.
- systemd (`libsystemd`, `busctl`), `make` and a C compiler.
- Claude Code with mod support (tested on 2.1.355; Claude's own tools were written against 2.1.358).

## Install

```sh
claude plugin marketplace add 404Mayank/vigil@release
claude plugin install vigil@vigil
```

In sessions that are already open, run `/reload-plugins`. The small C helper is compiled the first time it's needed.

Claude Code doesn't update plugins like this one by itself. To turn that on, run `/plugin`, open **Marketplaces**, choose `vigil` and enable auto-update.

## Use

It works on its own. To control it:

| Command | Does |
|:---|:---|
| `/vigil off` | Turns it off in every session, right away, until you turn it back on |
| `/vigil on` | Turns it back on in every session |
| `/vigil hold [reason]` | Keeps the laptop awake in this session until `/vigil release` or the session ends, and tells Claude |
| `/vigil release` | Lets go of your hold and of Claude's, in this session, and tells Claude what ended |
| `/vigil status` | Says whether this session holds the laptop and why, Claude's hold, other sessions and the battery |
| `/vigil protect on\|off` | Whether vigil asks you before an end-of-hold notice wakes Claude on a cold prompt cache (on by default) |
| `/vigil doctor` | Checks the setup and shows how many sessions are working |

In a clone of this repo, `scripts/vigil on`, `off`, `protect` and `doctor` do the same from a terminal.

### Claude's own tools

Claude can keep the laptop awake past its turn itself, with two tools it loads when it needs them:

- `keep_awake` holds for 5 minutes to 4 hours, always with a timer (Claude can't hold open-ended; that's `/vigil hold`), or lets go early. No hold of Claude's can run past 12 hours after your last message, so it can't keep extending on its own; subagents can't hold.
- `awake_state` says whether the laptop is held and why, the battery and charger, and what the idle daemon does next.

Each shows as one dim line in the transcript, such as `vigil · awake for 2h · training run`. When a hold runs out, vigil keeps the laptop up until Claude has been told: straight away while the prompt cache is warm; on a cold cache it asks you first (unless `/vigil protect off`), and if you haven't answered within 5 minutes it lets the laptop sleep (the question can stay on screen, and answering "Tell Claude" later still tells Claude); behind an open question or permission prompt it waits for the question's auto-continue, or while the cache stays warm. A notice that can't be sent goes with your next message instead.

When you run `/vigil hold` or `/vigil release`, Claude is told too. While Claude is working (on a warm cache) the note goes into that turn; otherwise it goes with your next message, so it never starts a turn by itself (and with cachebeat, the cold guard asks about that message as usual). If you hold and release before your next message, Claude hears only where things ended up.

## Good to know

- The screen stays on and unlocked while vigil holds the laptop, because dimming and locking use the same idle timers.
- A command Claude leaves running after its turn keeps the laptop awake until it finishes, for up to two hours. Commands that never finish, such as dev servers, watchers and `tail -f`, don't count.
- If Claude is waiting on you, no agent is running and nothing is held on purpose, the laptop can sleep.
- `/vigil off` also stops your hold and Claude's from keeping the laptop awake; Claude's timer runs on, and its end notice still comes.
- Closing the lid still suspends, and my laptop still hibernates at 5 % battery, whatever is held.
- With cachebeat installed, vigil counts its beats when it judges whether the prompt cache is warm.

## License

[MIT](LICENSE)

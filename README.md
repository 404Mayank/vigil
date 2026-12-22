<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
    <img src="assets/banner-light.svg" alt="vigil" width="480">
  </picture>
</h1>

A Claude Code mod that keeps my laptop awake while Claude is working. While any session, background agent or background command is running, the idle timers are paused. When the last one finishes they restart from zero, so the laptop sleeps after its normal timeout, not immediately.

I built this for my own setup and am sharing it in good faith in case it's useful to someone. **I don't maintain it, and I won't be looking at issues or pull requests.** Feel free to fork it and adapt it to your own setup.

## What it expects

- Linux with [niri](https://github.com/niri-wm/niri) (tested on 26.04). vigil uses the `org.freedesktop.ScreenSaver` D-Bus interface, so other desktops that provide it may work, but I haven't tried any.
- An idle daemon that follows the compositor's idle state, such as swayidle.
- systemd (`libsystemd`, `busctl`), `make` and a C compiler.
- Claude Code with mod support (tested on 2.1.355).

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
| `/vigil doctor` | Checks the setup and shows how many sessions are working |

In a clone of this repo, `scripts/vigil on`, `off` and `doctor` do the same from a terminal.

## Good to know

- The screen stays on and unlocked while Claude works, because dimming and locking use the same idle timers.
- A command Claude leaves running after its turn keeps the laptop awake until it finishes, for up to two hours. Commands that never finish, such as dev servers, watchers and `tail -f`, don't count.
- If Claude is waiting on you and no agent is running, the laptop can sleep.
- Closing the lid still suspends.

## License

[MIT](LICENSE)

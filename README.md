# vigil

A Claude Code mod that keeps my laptop awake while Claude is working. While any session or background agent is running, the idle timers are paused. When the last one finishes they restart from zero, so the laptop sleeps after its normal timeout, not immediately.

I built this for my own setup and am sharing it in good faith in case it's useful to someone. **I don't maintain it, and I won't be looking at issues or pull requests.** Feel free to fork it and adapt it to your own setup.

## What it expects

- Linux with [niri](https://github.com/niri-wm/niri) (tested on 26.04). vigil uses the `org.freedesktop.ScreenSaver` D-Bus interface, so other desktops that provide it may work, but I haven't tried any.
- An idle daemon that follows the compositor's idle state, such as swayidle.
- systemd (`libsystemd`, `busctl`), `make` and a C compiler.
- Claude Code with mod support (tested on 2.1.355).

## Install

```sh
git clone https://github.com/404Mayank/vigil && cd vigil
make
claude plugin marketplace add "$PWD"
claude plugin install vigil@vigil
```

Keep the folder: Claude Code runs the mod from it. In sessions that are already open, run `/reload-plugins`.

## Use

It works on its own. To control it:

| Command | Does |
|:---|:---|
| `/vigil off` | Turns it off in every session, right away, until you turn it back on |
| `/vigil on` | Turns it back on in every session |
| `/vigil doctor` | Checks the setup and shows how many sessions are working |

`scripts/vigil on`, `off` and `doctor` do the same from a terminal.

## Good to know

- The screen stays on and unlocked while Claude works, because dimming and locking use the same idle timers.
- If Claude is waiting on you and no agent is running, the laptop can sleep.
- Closing the lid still suspends.

## License

[MIT](LICENSE)

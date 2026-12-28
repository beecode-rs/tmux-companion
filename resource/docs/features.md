# Features

The detail behind the README's feature list — how sessions are named and numbered, what cloning does, and what each part of the app does.

## Instances and sessions

<img src="../screenshots/tmux-session-menu.png" height="480" alt="Session context menu with rename, clone, and kill" />

<img src="../screenshots/instance-menu.png" height="480" alt="Instance context menu with connect, new session, refresh, edit, and remove" />

<img src="../screenshots/add-new-ssh-instance.png" height="480" alt="New remote instance dialog with label, host, user, port, and identity file" />

- An **instance** is one connection to one machine: the built-in **Local** instance for the machine the app runs on (it cannot be removed, and its label cannot be changed), plus one SSH instance per remote machine.
- Adding an SSH instance takes a label, host, user, port, and an optional identity file. Aliases and keys from your `~/.ssh/config` work as-is.
- Each instance lists every tmux session on that machine — including sessions created by other tools, such as [Relay](https://github.com/beecode-rs/relay). Nothing is filtered, renamed, copied, or hidden.
- From the sidebar you can create, clone, rename, kill, and switch sessions. The instance menu also connects, refreshes the session list, edits, and removes instances.
- A new session starts in that machine's login-user home directory — the same place an SSH login shell opens in. tmux would otherwise use its server's working directory, which for a server started by the GUI app is `/`; if the home directory cannot be resolved (for example an unreachable SSH instance), that tmux default is used. A clone keeps the source session's working directory.

## Session naming and numbering

- New sessions are auto-numbered with the next free plain `s-NN` name: `s-01`, `s-02`, … (one above the highest existing plain number, zero-padded to two digits).
- Only plain `s-NN` names count when numbering. Any other name (a manual name, or an older default such as `s01` or `s01-a3f9c2`) never matches the plain pattern, so a new session never takes the name of a session that is already running.
- [Relay](https://github.com/beecode-rs/relay) numbers its sessions and names its clones by the same rules, so a session created from the phone gets the name it would get here.
- Relay-created sessions are listed like any other and are never renumbered or renamed by Tmux Companion.
- Manual session names are 1–40 characters of letters, numbers, `_`, and `-` (no `.` or `:`).
- Sessions created here are ordinary tmux sessions on that machine — no special format, no lock-in — so they are waiting for you whichever device you connect from.

## Cloning

- Cloning duplicates a session into a fresh one that starts in the same working directory as the source session.
- The clone's default name derives from the source name: the source name without its trailing `-NN`, then `-` and the first free number from the source's number + 1, zero-padded to the source number's width (`work` → `work-01`, `work-01` → `work-02`, `s-01` → `s-02`). A number counts only behind its hyphen, so `work01` clones to `work01-01`.

## Embedded terminal

<img src="../screenshots/terminal-view.png" height="480" alt="Embedded terminal running a tmux session, with instances and sessions in the sidebar" />

- An xterm.js terminal in the renderer backed by node-pty in the main process: your real shell inside your real tmux.
- `~/.tmux.conf` and shell rc files are never read or modified.
- Ptys keep running while you switch views — nothing is killed on navigation.

## Ghostty theme import

- Optional (off by default): imports your Ghostty theme so the embedded terminal matches your standalone terminal.

## External terminal launches

<img src="../screenshots/open-in-external-terminal.png" height="480" alt="The same tmux session opened in an external terminal next to the app" />

- Any session can be opened in a full OS terminal. Detected terminals:
  - macOS: Terminal, Ghostty, iTerm2, kitty, Alacritty, WezTerm, Warp
  - Linux: Ghostty, GNOME Terminal, Ptyxis, kitty, Alacritty, WezTerm, Konsole, Tilix, xterm
- Launch commands are user-editable templates with a `{cmd}` placeholder for the command to run.

## Deep-link focus

- Other tools can raise a specific session in this app. [usage-pulse](https://github.com/beecode-rs/usage-pulse) uses it for its focus button: local sessions whose agent runs inside tmux (where no terminal window owns the process) and remote SSH sessions both land here as the focus target of last resort.
- While the app is running, the focus request goes straight to the local API: `POST /api/focus` on `127.0.0.1` with the session name and, for a remote machine, the ssh host/user/port. The port and bearer token are published in `~/.tmux-companion/api.json` (user-only permissions, rewritten each launch, removed on quit). Unpackaged runs (`pnpm dev`, `pnpm start`) publish `~/.tmux-companion/api-dev.json` instead, so they never overwrite the release build's file. They also keep their own settings and single-instance lock, so both can run at the same time.
- When the app is not running, the `tmux-companion://` URL scheme takes over: `tmux-companion://focus?session=s-01` for the Local instance, or `tmux-companion://focus?session=s-02&host=remote.example&port=2222&user=deploy` for the SSH instance matching that target. The scheme is registered by packaged builds only; a dev instance cannot be launched through it (macOS would start a raw Electron binary), which is why the running-app path exists.
- Handling a request selects the instance, switches its embedded terminal to the session (same as the tray menu), and focuses the app window. If no instance matches, the window is focused without switching.

## Settings

- **Confirm before kill** — ask before killing a session (off by default).
- **Ghostty theme import** — off by default.
- **Global hotkey** — show/hide the app window from anywhere (on by default, `Ctrl/Cmd+Alt+T`), alongside the tray icon.
- **External terminal** — the default terminal to launch into, and the per-terminal launch templates.
- Settings and instances are stored in `tmux-companion-settings.json` inside the app's own data folder. The window remembers its size and position and the selected instance.

For how SSH connections and the app's internal channel are locked down, see [security.md](security.md).

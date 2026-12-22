# Tmux Companion: battery, CPU and memory analysis

Scope: the Electron app in this repo (main process in `src/main`, renderer in `src/renderer`). This document is read-only analysis; no source code was changed. Every finding cites the file and line it is based on. Estimates are marked as estimates.

## 1. Summary

The app has no smooth CSS or canvas animation and no animated tray icon. The "pulse" is already a discrete JS blink (600 ms class toggle on a shared timer), which is the cheap option. The real energy cost is **process spawning from polling**: with one local instance, the window open and a tmux terminal attached, the app spawns roughly 1.5 short-lived processes per second (`tmux`, `ps`), and for SSH instances each of those is an `ssh` client process plus a remote command. Polling never adapts to window visibility, battery, sleep, or whether anything changed, and there is no `powerMonitor` handling at all.

Top items:

| # | Finding | Impact | Effort |
|---|---|---|---|
| P1 | Renderer polls sessions for every instance every 2 s, even when the window is hidden or the instance is collapsed | High | S |
| P2 | Active terminal polls tmux scroll state every 1.5 s forever (200 ms in copy mode) | High | S |
| P3 | Tray polls every 5 s and rebuilds the native menu even if nothing changed, also when the window is closed | Medium | S |
| P4 | No in-flight guard or exec timeout: unreachable SSH hosts (typical after wake) can pile up `ssh` processes | Medium (High after wake) | S |
| P5 | No `powerMonitor` suspend/resume/lock/battery handling | Medium | M |
| P6 | Blink keeps running for up to 60 s per session, also when the window is hidden | Low | S |
| P7 | Cached xterm instances (5000 lines scrollback each) and their WebSockets stay alive for every visited instance | Low/Medium (memory) | M |

## 2. Animations

### 2.1 What exists

- **Session status dot blink.** `useBlinkPhase` (`src/renderer/src/business/service/blink-store.ts:85-89`) subscribes a dot to a single shared `BlinkStore`. The store starts one `setInterval` of `BLINK_INTERVAL_MS = 600` (`blink-store.ts:3`, `blink-store.ts:45-50`) when the first blinking dot subscribes and clears it when the last one unsubscribes (`blink-store.ts:23-37`, `blink-store.ts:52-60`). Each tick flips a boolean and notifies listeners; only the subscribed `SessionStatusDot` components re-render (`src/renderer/src/ui-component/app-shell/session-status-dot.tsx:16-25`).
- A dot blinks when `session.isWorking || session.isBellActive`, and never when the OS prefers reduced motion (`session-status-dot.tsx:7`, `session-status-dot.tsx:17`). The reduced-motion check is evaluated once at module load (`session-status-dot.tsx:7`), so changing the OS setting while the app runs has no effect until reload.
- The toggled class `is-blink-on` changes `background-color` on the `::after` pseudo element for "working" (`src/renderer/src/ui-component/app-shell/app-shell.css:296-298`) and, for bell, adds a `box-shadow` glow plus a `::after` colour change (`app-shell.css:316-322`). The ring is drawn by a `::before` with a `radial-gradient` mask (`app-shell.css:273`) or a `conic-gradient` (`app-shell.css:309`).
- How long a dot blinks: "working" lasts `sessionWorkingMs` (default 60 s) after the last observed output change, bell lasts `sessionBellPulseMs` (default 15 s) (`src/main/business/repo/settings-repo.ts:20-22`, `src/main/business/service/session-status-service.ts:114`, `session-status-service.ts:91-97`). Output change is derived from tmux `window_activity` (`src/main/business/service/tmux-service.ts:22`), so a pane that prints continuously (a log tail, a clock, a long build) keeps the dot blinking indefinitely.
- **Only other transition:** the terminal scrollbar fades with `transition: opacity 150ms ease` (`src/renderer/src/ui-component/terminal-view/terminal-view.css:45`). It is finite and only runs on show/hide.
- **Tray icon:** static. The image is built once on start and again only on `nativeTheme` `updated` (`src/main/business/service/tray-service.ts:98`, `tray-service.ts:104-112`, `tray-service.ts:400-406`). There is no frame cycling and no per-frame `nativeImage` generation. The pixel recolouring in `_toColoredImage` (`tray-service.ts:369-390`) runs only in dev mode or dark theme, once per theme change.
- No `@keyframes`, no `requestAnimationFrame` loop, no canvas animation was found. The single `requestAnimationFrame` is a one-shot terminal fit (`src/renderer/src/ui-component/terminal-view/terminal-view.tsx:489-495`).

### 2.2 Cost estimate

- Per tick (every 600 ms, about 1.7 per second) while at least one dot blinks: one JS timer wakeup, one React render per blinking dot, a style recalculation and a repaint of a 16 px area per dot. `background-color` and `box-shadow` are not compositor-only properties, so each toggle repaints on the CPU, but only twice per blink cycle, not every frame. Between toggles Chromium produces no frames, unlike an infinite CSS animation that would request frames continuously.
- Estimate: negligible compared with the process spawning in section 3 (a handful of milliseconds of main-thread work per second at most), but it is a recurring wakeup that can keep running for minutes or forever (see the `window_activity` note above).
- When the window is hidden or minimized, Chromium stops producing frames, but the interval and React work continue (subject only to Chromium's default background timer throttling, since `backgroundThrottling` is not configured in `src/main/index.ts:176-189` and therefore defaults to enabled).

### 2.3 Smooth pulse vs discrete blink

The app already does what the brief suggests as the better option: a JS class toggle on one shared timer instead of a continuous animation. Notes for completeness:

- Switching to a CSS `animation` with `steps()` would not be cheaper: an infinite CSS animation keeps the compositor and animation timeline ticking every frame even when the visible output only changes twice per cycle.
- A finite animation (`animation-iteration-count` set to a small number) would stop by itself but loses the "still working" signal.
- The remaining savings are in **stopping the timer when nobody can see it** and **bounding how long it runs** (proposal P6).

## 3. Other CPU and memory hot spots

### 3.1 Process spawn budget (steady state)

All tmux and ps calls go through `execFile` (`src/main/util/exec-file-util.ts:10-20`). For local instances the binary is `tmux` (`src/main/exec/local-executor.ts:11-13`); for SSH instances it is `ssh` with ControlMaster multiplexing (`src/main/exec/ssh-executor.ts:20-31`, `ssh-executor.ts:54-63`), so every call is still a new local `ssh` process plus a remote `env ... tmux` process.

| Source | Interval | Commands per tick | File |
|---|---|---|---|
| Renderer sessions poll | 2 s, every instance | 1 tmux snapshot (`list-sessions ; list-panes -a ; list-clients`), plus `ps -A -o ppid=` at most every 10 s, plus `list-clients` while the client tty is unresolved | `instances-store.ts:13`, `instances-store.ts:289-301`, `instances-store.ts:354-356`, `server.ts:316-326`, `tmux-service.ts:287-306`, `session-status-service.ts:9`, `session-status-service.ts:178-190`, `process-service.ts:6-15`, `pty-service.ts:207-215`, `pty-service.ts:282-293` |
| Renderer instances poll | 2 s | HTTP only, no spawn (settings from electron-store) | `instances-store.ts:11`, `instances-store.ts:350-352`, `server.ts:312-314` |
| Terminal scroll-state poll (active tmux terminal) | 1.5 s idle, 200 ms in copy mode | 1 `tmux display-message` | `terminal-view.tsx:50-52`, `terminal-view.tsx:264-269`, `terminal-view.tsx:368-387`, `terminal-view.tsx:479-487`, `pty-service.ts:217-236`, `tmux-service.ts:152-164` |
| Tray poll | 5 s, every instance, also with the window closed | 1 tmux snapshot per instance plus a full `Menu.buildFromTemplate` + `setContextMenu` | `tray-service.ts:23`, `tray-service.ts:120-122`, `tray-service.ts:224-250` |
| Control mode | event driven (one long-lived `tmux -C` per instance) | refresh on `%sessions-changed` / `%session-renamed` only | `control-mode-service.ts:159-172`, `tmux-parse-util.ts:271-278` |

Estimate for 1 local instance, window open, tmux terminal attached and idle: 0.5 (sessions) + 0.1 (ps) + 0.67 (scroll state) + 0.2 (tray) = about **1.5 process spawns per second, about 90 per minute**, each one also waking the tmux server. Sessions and tray cost scale linearly with the number of instances. In copy mode the scroll-state part rises to 5 per second.

Observations:

- `_rebuildPolledInstanceIds` puts **every** instance in the poll set (`instances-store.ts:304-310`). `setExpandedInstanceIds` stores which instances are expanded (`instances-store.ts:215-238`) but the poll set ignores it, so collapsed instances are polled at the same 2 s rate.
- Control mode already pushes `sessions-changed` events into the renderer through IPC (`src/main/index.ts:343-349`, `instances-store.ts:342-344`, `instances-store.ts:273-279`). The 2 s poll is still needed for activity, bell and working state (tmux control mode is only parsed for session list changes), but it is redundant for session list changes.
- The tray rebuilds and re-sets its native menu every 5 s even when the session list is identical (`tray-service.ts:244`); there is no equality check like the renderer has (`instances-store.ts:315-317`).
- The renderer `_isDeepEqual` uses `JSON.stringify` on both sides (`instances-store.ts:281-283`), every 2 s per instance. Cheap for small lists, noted only because `ISessionStatus` includes changing activity timestamps, so busy sessions re-render the sidebar on most polls.
- Possible jitter: `refresh` stamps the time at the start of the request (`instances-store.ts:100`) and `_pollSessions` requires at least 2000 ms since then (`instances-store.ts:294`) while the interval is also 2000 ms, so a tick can be skipped and the effective rate may be 2 to 4 s. Not harmful, but makes the rate hard to reason about.

### 3.2 Terminal emulation

- xterm.js with the default DOM renderer: only `WebLinksAddon` and `FitAddon` are loaded (`terminal-view.tsx:739-755`, `terminal-view.tsx:788-789`); there is no WebGL or canvas addon. DOM rendering is CPU heavier per frame for fast output, but avoids a GPU context per terminal. No change proposed without measuring.
- `scrollback: 5000` per terminal (`terminal-view.tsx:40`, `terminal-view.tsx:754`). tmux keeps its own history and the app scrolls tmux via copy mode, so xterm scrollback is mostly used in machine mode and in the tmux alternate-screen-off case.
- Terminal sessions are cached per `instanceId:mode` in `sessionsRef` (`terminal-view.tsx:857`, `terminal-view.tsx:983-997`). Switching instances detaches the old element with `replaceChildren` (`terminal-view.tsx:997`) but keeps the xterm instance and its WebSocket open. The backend keeps streaming PTY output to it (`src/main/server/pty-ws.ts:202-210`) and xterm keeps parsing it into its buffer. Sessions are disposed only on unmount, "dispose" request, or reload (`terminal-view.tsx:938-948`, `terminal-view.tsx:950-974`).
- The scroll-state poll stops for detached terminals because `pollScrollState` checks `element.isConnected` and the loop only re-arms when a scroll-state frame arrives (`terminal-view.tsx:368-378`, `terminal-view.tsx:264-269`). Good. It does **not** check window visibility.
- PTY data is forwarded per `onData` chunk without coalescing (`pty-ws.ts:202-210`, `pty-service.ts:742-744`, `pty-service.ts:482-490`). node-pty already batches reads, so this is low priority.

### 3.3 Listeners, timers, leaks

Checked and found correct cleanup:

- Blink interval cleared when listeners drop to zero (`blink-store.ts:30-36`).
- Instances store clears both intervals and both IPC subscriptions (`instances-store.ts:359-379`).
- Tray clears interval, debounce timer, control mode and theme subscriptions (`tray-service.ts:127-158`).
- Control mode clears reconnect and refresh timers and kills the process on stop (`control-mode-service.ts:91-108`).
- PTY listener sets and entries are deleted on exit (`pty-service.ts:459-470`); WebSocket handlers unsubscribe on close (`pty-ws.ts:220-223`).
- Terminal view removes window mouse listeners on cleanup (`terminal-view.tsx:1103-1105`).
- Update download status polling (500 ms) only runs during a download (`update-store.ts:13`, `update-store.ts:108`, `update-store.ts:182-200`).

No unbounded arrays or logs were found in the paths reviewed. `ControlModeService._outputBuffers` keeps only the incomplete last line (`control-mode-service.ts:159-167`).

### 3.4 Windows and lifecycle

- One `BrowserWindow`, created with `show: false` and shown on `ready-to-show` (`src/main/index.ts:174-193`). There is no close-to-hide override, so on macOS closing the window destroys the renderer (and all renderer polling) while the app keeps running for the tray (`index.ts:416-420`). With the window closed, the remaining background load is the tray poll (5 s per instance) and one `tmux -C` process per instance (`index.ts:351-356`).
- When the window is open but minimized, hidden behind other windows, or on another Space, all renderer polling continues unchanged.
- `LoginPathUtil.resolve()` runs an interactive login shell (`$SHELL -ilc 'echo $PATH'`) and caches only on success (`src/main/util/login-path-util.ts:8-26`, `login-path-util.ts:38-47`). `ControlModeService` owns its own `LoginPathUtil` instance (`control-mode-service.ts:40`) and calls `resolve()` on every connect attempt (`control-mode-service.ts:135`), so one extra login shell is spawned the first time, and on every reconnect if the shell ever fails.

## 4. Sleep, resume and power source

- No `powerMonitor` usage, no `visibilitychange` / `document.hidden` handling, and no on-battery logic exist anywhere in `src` (searched for `powerMonitor`, `visibilitychange`, `document.hidden`, `onBattery`, `suspend`, `resume`).
- **On sleep:** `setInterval` timers simply do not fire while the machine sleeps; on wake each interval fires once (Node and Chromium do not replay missed ticks), so there is no large timer burst. Expect one simultaneous round of: sessions poll per instance, instances poll, tray poll per instance, scroll-state poll.
- **SSH after wake:**
  - `ssh` options include `ControlMaster=auto`, `ControlPersist=10m` and `ConnectTimeout=10`, but no `ServerAliveInterval` / `ServerAliveCountMax` (`ssh-executor.ts:20-31`). After sleep or a network change, the persisted master's TCP connection can be dead without the client knowing. Multiplexed commands routed through it may then stall until TCP gives up. This is a known OpenSSH behaviour, not something observed in this repo, so treat it as a risk to verify.
  - `execFile` is called without a `timeout` (`exec-file-util.ts:12`), so a stalled `ssh` stays alive as long as ssh itself waits.
  - The renderer `refresh` has no in-flight guard: the timestamp is set at the start (`instances-store.ts:100`) and the next 2 s tick fires a new request even if the previous one is still pending (`instances-store.ts:289-301`). With an unreachable host and `ConnectTimeout=10`, up to about 5 concurrent `ssh` processes per SSH instance can exist from this poll alone. The tray poll does guard with `_isRefreshing` (`tray-service.ts:279-285`) and the debounce (`tray-service.ts:252-261`).
  - Connection test and env detection race against a 20 s timer but do not kill the losing process (`ssh-connection-service.ts:36-45`, `ssh-connection-service.ts:67-76`).
- **Control mode after wake:** if the `tmux -C` (or ssh-wrapped) process exits, it reconnects with exponential backoff from 1 s to a 30 s cap, resetting to 1 s if it lived at least 10 s (`control-mode-service.ts:11-15`, `control-mode-service.ts:174-211`). Each attempt first runs `listSessions` (`control-mode-service.ts:291-300`). If the instance has no sessions, or the host is unreachable, it retries every 30 s forever. If an ssh-wrapped control process hangs instead of exiting, nothing detects it (`isHealthy` only checks `exitCode`, `control-mode-service.ts:53-61`).
- **Interactive terminal after wake:** a dropped PTY closes the WebSocket with code 4000 (`pty-ws.ts:212-218`); the renderer marks the session disconnected and, for tmux mode, re-queries sessions (`terminal-view.tsx:226-237`). Reconnect only happens when the user re-selects the instance (`terminal-view.tsx:338-344`, `terminal-view.tsx:1084`). That is safe from a power point of view (no automatic retry loop).
- **Stale state:** session "working/finished/bell" state is time based (`session-status-service.ts:105-125`). After a long sleep the first poll sees large time deltas, which ends working state and bell pulses correctly. A cached `ps` sample can be up to 10 s old (`session-status-service.ts:181-183`), which is harmless.
- **Battery vs AC:** the app does not adapt; all intervals are constants.

## 5. Proposals

Each proposal keeps existing behaviour unless a trade-off is stated.

### P1 (High impact, effort S): make the sessions poll visibility and relevance aware

- **Current:** every instance polled every 2 s via HTTP plus a tmux/ssh spawn, regardless of window visibility or expansion (`instances-store.ts:13`, `instances-store.ts:289-310`, `instances-store.ts:354-356`).
- **Change:**
  1. Pause both intervals on `document.visibilitychange` when `document.hidden` is true, and on show, do one immediate `refreshInstances()` + `_pollSessions()` then resume. Control mode IPC (`instances-store.ts:342-344`) stays subscribed so session list changes still arrive.
  2. Restrict `_polledInstanceIds` to expanded instances plus the selected one (the expanded list already exists in `_expandedInstanceIds`, `instances-store.ts:215-238`). Collapsed instances can be polled at a slower rate (for example 15 s) if the collapsed row shows status.
  3. Add an in-flight guard per instance so a slow refresh is not stacked (also covered by P4).
  4. Optionally replace the 2 s instances poll (`instances-store.ts:350-352`) with an IPC push from main when settings change; it is pure HTTP and cheap, so this is lowest priority within P1.
- **Savings (estimate):** with the window hidden, sessions-related spawns drop from 0.6 per second per instance to 0. With several collapsed instances, proportional reduction while visible.
- **Functionality:** preserved while visible. Trade-off: if visibility is not reported for a window that is visible but in the background, nothing changes; if the window is minimized, the sidebar may show state up to one poll old for a moment after restore (mitigated by the immediate refresh on show). Need to confirm the collapsed sidebar rows do or do not display per-session dots before slowing them.

### P2 (High impact, effort S): stop the idle scroll-state poll loop

- **Current:** after every scroll-state frame the next poll is scheduled at 1.5 s (200 ms in copy mode), so an idle attached tmux terminal spawns `tmux display-message` about 0.67 times per second forever (`terminal-view.tsx:50-52`, `terminal-view.tsx:264-269`, `terminal-view.tsx:479-487`). Polls are already triggered right after user input (`terminal-view.tsx:389-408`).
- **Change:**
  1. Skip `pollScrollState` when `document.hidden` (`terminal-view.tsx:368-378`) and kick one poll on visibility return.
  2. When not in copy mode, stop the periodic slow poll entirely or back it off (for example 1.5 s, 3 s, 6 s up to 30 s) while the returned frame is unchanged, resetting on input, wheel, resize or incoming PTY data.
  3. Keep the 200 ms poll only while in copy mode (it is needed for the scrollbar thumb).
- **Savings (estimate):** about 40 spawns per minute for an idle visible terminal; all of them while hidden.
- **Functionality:** preserved; the scrollbar is driven by input-triggered polls. Trade-off: if a program inside tmux enters copy mode without any user input in the app (rare, for example a tmux binding triggered from another client), the scrollbar appears after the backoff delay instead of within 1.5 s.

### P3 (Medium impact, effort S): tray poll only when it matters

- **Current:** 5 s poll per instance with a full native menu rebuild every time (`tray-service.ts:23`, `tray-service.ts:120-122`, `tray-service.ts:224-250`), while control mode already triggers refreshes on session list changes (`tray-service.ts:114-118`).
- **Change:**
  1. Skip `setContextMenu` when the computed list of instance labels and session names equals the previous one (the menu shows only names, `tray-service.ts:320-337`).
  2. Rely on the control mode refresh for changes, and lower the safety poll to 30 to 60 s only for instances where `controlModeService.isHealthy` is false (`control-mode-service.ts:53-61`). Alternatively refresh lazily on menu open: Electron's `Tray` has no reliable "will-open" hook for `setContextMenu` menus on macOS, so this requires switching to `tray.on('click')` plus `popUpContextMenu`; treat it as optional.
- **Savings (estimate):** from 12 spawns per minute per instance to roughly 1 to 2, plus no native menu churn. Applies even when the window is closed, which is the main idle state of a tray app.
- **Functionality:** preserved for session add/remove/rename (control mode events). Trade-off: sessions created on a host whose control mode is down appear after the slower safety poll.

### P4 (Medium impact, High after wake, effort S): bound SSH and exec work

- **Current:** no `execFile` timeout (`exec-file-util.ts:12`), no renderer in-flight guard (`instances-store.ts:99-115`), no `ServerAliveInterval` (`ssh-executor.ts:20-31`), racing timers that leave the slow process running (`ssh-connection-service.ts:36-45`, `ssh-connection-service.ts:67-76`).
- **Change:**
  1. Add an optional `timeout` (and `killSignal`) to `ExecFileUtil.toResult`; use about 15 s for background SSH calls and a few seconds for local tmux.
  2. Track in-flight refresh promises per instance in `InstancesStore` and skip a tick while one is pending.
  3. Add `-o ServerAliveInterval=15 -o ServerAliveCountMax=2` to `SHARED_CONNECTION_OPTIONS`, so dead masters and control-mode connections are detected within about 30 s.
  4. Optionally add a per-instance failure backoff in the renderer (after N consecutive failures poll at 10 s, then 30 s) mirroring control mode's backoff.
- **Savings:** prevents process pile-ups and long-hanging `ssh` processes when offline or after wake.
- **Functionality:** preserved. Trade-off: a legitimately slow remote command longer than the timeout would fail; 15 s is above the existing `ConnectTimeout=10`.

### P5 (Medium impact, effort M): handle power events

- **Current:** none (section 4).
- **Change (main process, `src/main/index.ts` bootstrap around `index.ts:343-397`):**
  1. `powerMonitor.on('suspend')` and `'lock-screen'`: stop the tray poll (`trayService.stop()` is too heavy since it destroys the tray; add a pause method that clears only `_pollIntervalId`) and notify the renderer over IPC to pause polling.
  2. `powerMonitor.on('resume')` and `'unlock-screen'`: wait a short grace period (for example 2 to 5 s for Wi-Fi to come back), restart control mode for instances that are not healthy (resetting backoff to the initial 1 s), then resume polls with one staggered refresh per instance instead of all at once.
  3. `powerMonitor.on('on-battery')` / `'on-ac'` (and `powerMonitor.isOnBatteryPower()` at start): multiply poll intervals by a factor (for example 2x on battery). Expose it as a setting if desired.
  4. Optionally listen to `thermal-state-change` / `speed-limit-change` on macOS and apply the battery factor under thermal pressure.
- **Savings:** no work while locked; a clean, bounded reconnect after wake; lower steady-state cost on battery.
- **Functionality:** preserved. Trade-off on battery: status dots update every 4 s instead of 2 s if the 2x factor is used.

### P6 (Low impact, effort S): bound and pause the blink

- **Current:** 600 ms interval runs while any dot is working or has a bell, including when the window is hidden, and "working" can last indefinitely for continuously printing panes (`blink-store.ts:45-50`, `session-status-dot.tsx:16-18`, `settings-repo.ts:22`).
- **Change:**
  1. In `BlinkStore._start`, skip ticks (or clear the interval) while `document.hidden`, restart on `visibilitychange`.
  2. Read `prefers-reduced-motion` via a `matchMedia` change listener instead of once at load (`session-status-dot.tsx:7`).
  3. Optional: stop blinking a working dot after a cap (for example 2 minutes of continuous working) and show it steady light blue (the existing `is-fill-working` colour, `app-shell.css:292-294`), resuming blink on the next "finished then working" transition.
  4. Optional: drop the `box-shadow` on bell blink (`app-shell.css:316-318`) in favour of the colour change only, to shrink the repainted area.
- **Savings:** removes about 100 timer wakeups and React renders per minute while hidden; small.
- **Functionality:** preserved by steps 1 and 2. Step 3 is a deliberate UX trade-off and should be a product decision.

### P7 (Low/Medium impact on memory, effort M): limit cached terminals

- **Current:** every visited `instance:mode` keeps an xterm instance with 5000 lines scrollback and an open WebSocket that receives and parses output while hidden (`terminal-view.tsx:40`, `terminal-view.tsx:857`, `terminal-view.tsx:983-997`, `pty-ws.ts:202-210`).
- **Change:** keep the cache (it makes switching instant) but cap it (for example the last 2 or 3 sessions, LRU) and dispose older ones with the existing dispose path (`terminal-view.tsx:963-966`). Optionally lower scrollback for tmux mode where tmux owns history (for example 1000) and keep 5000 for machine mode.
- **Savings:** memory scales with the cap instead of the number of instances visited; less parsing for hidden terminals with busy output.
- **Functionality:** trade-off: switching back to an evicted session re-attaches and tmux redraws the screen (xterm-local scrollback for that session is lost, tmux history is not).

### P8 (Low impact, effort S): small cleanups

- Share one `LoginPathUtil` (or reuse the PATH already applied to `process.env` at boot, `index.ts:240`) in `ControlModeService` instead of a private instance (`control-mode-service.ts:40`, `control-mode-service.ts:135`), so a reconnect storm never spawns login shells.
- Kill the losing process in `SshConnectionService` races (`ssh-connection-service.ts:36-45`, `ssh-connection-service.ts:67-76`), or use the `timeout` from P4.
- Make `_pollSessions` use a small tolerance (for example `>= SESSIONS_POLL_INTERVAL_MS - 100`) so ticks are not skipped by timer jitter (`instances-store.ts:294`), giving a predictable rate.

## 6. Phased plan

1. **Phase 1 (quick wins, about 1 day):** P2, P3 step 1, P4 steps 1 to 3, P6 steps 1 and 2. Low risk, mostly local changes in `terminal-view.tsx`, `tray-service.ts`, `exec-file-util.ts`, `ssh-executor.ts`, `instances-store.ts`, `blink-store.ts`.
2. **Phase 2 (visibility and power, 1 to 2 days):** P1, P5, P3 step 2. Introduces a shared "activity level" signal (visible, hidden, locked, on battery) in main, pushed to the renderer over IPC, that every poller reads.
3. **Phase 3 (memory and polish):** P7, P8, P6 steps 3 and 4 after a product decision.

## 7. How to measure

Measure each scenario for 5 minutes, before and after: (a) window visible, idle tmux terminal, (b) window minimized, (c) window closed (tray only), (d) one SSH instance with network off, (e) sleep 5 minutes then wake.

- **Process spawn rate (most direct metric here):**
  - `sudo dtrace -n 'proc:::exec-success { @[execname] = count(); }'` while the app runs, or `sudo eslogger exec` (macOS 13 and later) filtered on parent pid; count `tmux`, `ssh`, `ps`, `zsh` per minute.
  - Simpler: `while true; do pgrep -f 'tmux (list-sessions|display-message)' ; sleep 0.2; done | wc -l` as a rough counter.
- **Energy:** Activity Monitor, Energy tab, "Energy Impact" and "Avg Energy Impact" for the app (and note that child `tmux`/`ssh` processes are attributed separately). `sudo powermetrics --samplers tasks --show-process-energy -i 5000` for per-process wakeups and CPU ms per second; compare "Interrupt wakeups" and "Idle wakeups" of the Electron main and renderer processes.
- **Electron metrics:** log `app.getAppMetrics()` every 30 s during the test (CPU `percentCPUUsage`, `idleWakeupsPerSecond`, memory `workingSetSize` per process type).
- **Renderer:** DevTools Performance panel, record 30 s idle; check timer firings (blink, polls), style recalculation and paint counts. DevTools Memory panel heap snapshots before and after switching across several instances to see the xterm cache growth (P7).
- **Sleep/resume:** `pmset -g log | grep -E 'Sleep|Wake'` to timestamp events, and the spawn counter above to see the post-wake burst and any lingering `ssh` processes (`pgrep -lf ssh` a minute after wake).

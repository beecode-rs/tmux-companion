# Plan: Clean TUI Clipboard Copy (Option 2 + Option 3)

## Goal

Stop `tmux-companion` from overwriting clean copies made by full-screen TUI apps (such as OpenCode) with space-padded xterm cell-grid replays, and support clean TUI copies over SSH via OSC 52.

Out of scope: manual whitespace trimming of terminal-grid selections (Option 1 was explicitly skipped).

## Root cause recap

1. On mouse release after a drag inside a mouse-reporting TUI, `src/renderer/src/ui-component/terminal-view/terminal-view.tsx` replays a synthetic `Option+drag` on xterm.js and sends `{ type: 'copy-selection', text: replayedSelection }` to the main process.
2. In `src/main/business/service/pty-service.ts`, `copySelection()` polls `tmux list-buffers` for ~300ms. Because the TUI swallowed the drag, no tmux buffer exists, so `copySelection()` writes `replayedSelection` (which includes TUI background/margin space cells) to the system clipboard, clobbering the clean text OpenCode already copied locally.
3. `tmux-companion` has no xterm OSC 52 handler, so remote (SSH) OpenCode copies and modal/command copy actions (`/copy`, `<leader>y`, Message Actions Copy) never reach the local Mac clipboard through xterm.js.

## Architecture overview

Two complementary mechanisms work together:

- **Option 3 (OSC 52 listener, primary path for local + SSH):** xterm.js intercepts OSC 52 sequences emitted by apps inside the terminal, decodes the UTF-8 payload, sends `{ type: 'write-clipboard', text }` over the PTY WebSocket, writes to Electron `clipboard`, mirrors to the accessibility `<textarea>`, and records a monotonic `osc52Seq` on the PTY entry.
- **Option 2 (clipboard change guard, zero-config local safety net):** on `mousedown`, the renderer sends `{ type: 'selection-start' }` over the PTY WebSocket. Main process snapshots `{ clipboardText: clipboard.readText(), osc52Seq }` before the drag finishes. When `copySelection()` finds no recent tmux buffer, it checks:
  1. Did an OSC 52 write arrive since `selection-start`? Keep that OSC 52 text (do not overwrite clipboard; return it to update the a11y mirror).
  2. Otherwise, did `clipboard.readText()` change to a non-empty string since `selection-start`? Keep the system clipboard text (do not overwrite clipboard; return it to update the a11y mirror).
  3. Otherwise, fall back to the existing replayed xterm selection.

Using the existing PTY WebSocket guarantees message ordering (`selection-start` arrives before `copy-selection`).

## Step-by-step implementation

Follow the `writing-clean-ts` and `contract-testing-ts` skills when implementing.

### Step 1: Extend shared PTY selection frame models

File: `src/shared/terminal-selection-model.ts`

Add two client-to-server control frame interfaces alongside `ICopySelectionFrame` and `ISelectionTextFrame`:

- `ISelectionStartFrame`: `{ type: 'selection-start' }`
- `IWriteClipboardFrame`: `{ text: string; type: 'write-clipboard' }`

### Step 2: Add pure OSC 52 parser utility + contract tests

Files:
- `src/renderer/src/ui-component/terminal-view/terminal-osc52-util.ts`
- `src/renderer/src/ui-component/terminal-view/terminal-osc52-util.contract.yaml`

Implement `terminalOsc52Util.toClipboardText(params: { data: string }): string | null`:

1. Split on the first `;` (`target`, `payload`). If `;` is missing, return `null`.
2. Target check: allow empty target (`''`) or any target string containing `'c'` (system clipboard). Reject primary-only targets like `'p'`.
3. Security check: reject read queries (`payload.trim() === '?'`) by returning `null`.
4. Reject empty payload (`payload.trim() === ''`) by returning `null`.
5. Strip ASCII whitespace from `payload` (`payload.replace(/\s+/g, '')`), enforce a max base64 length matching 1 MiB decoded (`MAX_OSC52_BASE64_LENGTH = 1_400_000`) to guard against runaway sequences.
6. Decode base64 bytes cleanly into UTF-8 (`Uint8Array` + `new TextDecoder('utf-8').decode(bytes)`), catching invalid base64 and returning `null`.

Contract tests (`terminal-osc52-util.contract.yaml`):
- Standard `c;<base64>` ASCII payload decodes cleanly.
- Empty target `;<base64>` defaults to clipboard and decodes cleanly.
- Combined target `cp;<base64>` decodes cleanly.
- Multi-byte UTF-8 (emoji, accented Latin/Cyrillic characters) decodes accurately without mojibake.
- Base64 payload containing line breaks/spaces decodes cleanly.
- Primary-only target `p;<base64>` returns `null`.
- Clipboard query `c;?` returns `null`.
- Empty payload `c;` returns `null`.
- Missing semicolon returns `null`.
- Invalid base64 returns `null`.
- Oversized payload returns `null`.

### Step 3: Add pure fallback-resolution helper + contract tests

Files:
- `src/main/business/service/terminal-selection-util.ts`
- `src/main/business/service/terminal-selection-util.contract.yaml`

Add `ITerminalSwallowedDragResolution`:
```ts
export interface ITerminalSwallowedDragResolution {
  shouldWriteClipboard: boolean
  text: string | null
}
```

Add `terminalSelectionUtil.resolveSwallowedDragSelection(params: { clipboardAfter: string; clipboardBefore: string | null; osc52Changed: boolean; osc52Text: string | null; replayedText?: string }): ITerminalSwallowedDragResolution`:

1. If `params.osc52Changed && params.osc52Text !== null && params.osc52Text !== ''`:
   return `{ shouldWriteClipboard: false, text: params.osc52Text }`.
2. If `params.clipboardBefore !== null && params.clipboardAfter !== params.clipboardBefore && params.clipboardAfter !== ''`:
   return `{ shouldWriteClipboard: false, text: params.clipboardAfter }`.
3. If `params.replayedText !== undefined && params.replayedText !== ''`:
   return `{ shouldWriteClipboard: true, text: terminalSelectionUtil.toClipboardText({ raw: params.replayedText }) }`.
4. Otherwise return `{ shouldWriteClipboard: false, text: null }`.

Contract tests (`terminal-selection-util.contract.yaml`):
- OSC 52 arrival wins over both `clipboardAfter` and `replayedText`, with `shouldWriteClipboard: false`.
- Local clipboard change (without OSC 52) wins over `replayedText`, with `shouldWriteClipboard: false`.
- Unchanged clipboard and no OSC 52 falls back to `replayedText` (with trailing newline stripped via `toClipboardText`), with `shouldWriteClipboard: true`.
- Missing baseline (`clipboardBefore: null`) skips the clipboard-diff heuristic, still honors `osc52Changed`, and otherwise falls back to `replayedText`.
- Empty `clipboardAfter` does not suppress fallback.
- Empty/undefined `replayedText` with no OSC 52 and no clipboard change returns `{ shouldWriteClipboard: false, text: null }`.

### Step 4: Wire clipboard baseline and OSC 52 writes in `PtyService`

File: `src/main/business/service/pty-service.ts`

1. Track selection/OSC 52 state per PTY key (`${instanceId}:${mode}`) on `IPtyEntry`:
   - `lastOsc52Text: string | null` (init `null`)
   - `osc52Seq: number` (init `0`)
   - `selectionBaseline: { clipboardText: string; osc52Seq: number } | null` (init `null`)
2. Add `beginSelection(params: { instanceId: string; mode: TerminalMode }): void`:
   - Look up `entry` by `this._toKey(params)`. Ignore if missing or exited.
   - Set `entry.selectionBaseline = { clipboardText: clipboard.readText(), osc52Seq: entry.osc52Seq }`.
3. Add `writeClipboard(params: { instanceId: string; mode: TerminalMode; text: string }): string | null`:
   - Look up `entry` by `this._toKey(params)`. Ignore if missing or exited, or if `params.text === ''`.
   - Write `clipboard.writeText(params.text)`.
   - Set `entry.lastOsc52Text = params.text` and increment `entry.osc52Seq += 1`.
   - Return `params.text`.
   - Works in both `tmux` and `machine` modes.
4. Update `copySelection(params: { instanceId: string; mode: TerminalMode; text?: string }): Promise<string | null>`:
   - Snapshot and clear `const baseline = entry.selectionBaseline; entry.selectionBaseline = null`.
   - Keep `const osc52SeqBefore = baseline?.osc52Seq ?? entry.osc52Seq`.
   - Early short-circuit: if `entry.osc52Seq > osc52SeqBefore && entry.lastOsc52Text !== null`, return `entry.lastOsc52Text` immediately (skips the 300ms tmux buffer poll when OSC 52 already arrived).
   - Otherwise run the existing tmux copy + buffer poll.
   - If `rawBufferText !== null`: keep existing behavior (write tmux buffer to clipboard and return it).
   - If `rawBufferText === null`: call `terminalSelectionUtil.resolveSwallowedDragSelection(...)` using:
     - `clipboardAfter: clipboard.readText()`
     - `clipboardBefore: baseline?.clipboardText ?? null`
     - `osc52Changed: entry.osc52Seq > osc52SeqBefore`
     - `osc52Text: entry.lastOsc52Text`
     - `replayedText: params.text`
     If `resolution.shouldWriteClipboard && resolution.text !== null`, call `clipboard.writeText(resolution.text)`. Return `resolution.text`.

### Step 5: Handle new control frames in `PtyWsServer`

File: `src/main/server/pty-ws.ts`

1. Update `PTY_WS_CONTROL_FRAME_TYPES` to include `'selection-start'` and `'write-clipboard'` (keep sorted alphabetically).
2. Add strict parsers:
   - `_toSelectionStartFrame(params: { text: string }): ISelectionStartFrame | null` (exact 1 key: `type === 'selection-start'`).
   - `_toWriteClipboardFrame(params: { text: string }): IWriteClipboardFrame | null` (exact 2 keys: `text` string, `type === 'write-clipboard'`).
3. In `_handleClientFrame`:
   - On `selection-start`: call `this._ptyService.beginSelection({ instanceId: params.instanceId, mode: params.mode })`.
   - On `write-clipboard`: call `const copied = this._ptyService.writeClipboard({ instanceId: params.instanceId, mode: params.mode, text: writeClipboardFrame.text })`; if `copied !== null`, call `this._sendSelectionText({ text: copied, ws: params.ws })`.

### Step 6: Wire OSC 52 handler and `selection-start` in `TerminalView`

File: `src/renderer/src/ui-component/terminal-view/terminal-view.tsx`

1. Add `registerOsc52Handler({ session })` called from `toTerminalSession`:
   - `session.terminal.parser.registerOscHandler(52, (data: string) => { ... return true })`.
   - Decode with `terminalOsc52Util.toClipboardText({ data })`.
   - If decoded text is non-null:
     - Clear any active xterm selection first (`if (session.terminal.hasSelection()) { session.terminal.clearSelection() }`) so xterm's synchronous `onSelectionChange` runs before we mirror.
     - Mirror decoded text into the a11y `<textarea>` (`applyA11ySelectionMirror({ session, text })`).
     - Send `{ text, type: 'write-clipboard' }` over `session.webSocket` (in both `tmux` and `machine` modes).
2. Add `sendSelectionStartFrame({ session })`:
   - Sends `{ type: 'selection-start' }` when `session.mode === 'tmux'`, `session.scrollState.isMouseReportingActive`, and WebSocket is `OPEN`.
   - Call it inside `handleSelectionPressStart` (line 953) on left mouse button press (`event.button === 0`).
3. Update `webSocket.onmessage` when handling `selection-text` frame (lines 251-255):
   - If `params.session.terminal.hasSelection()`, call `params.session.terminal.clearSelection()` BEFORE `applyA11ySelectionMirror({ session: params.session, text: selectionTextFrame.text })`. This prevents a stale replayed xterm highlight from lingering after OpenCode's clean text replaces the a11y mirror.

### Step 7: Add unit tests for `PtyService` async races

File: `src/main/business/service/pty-service.test.ts`

Cover the main-process coordination with mocked `electron` (`clipboard.readText` / `clipboard.writeText`), stubbed `TmuxService`, and stubbed `node-pty`:

1. Local drag where OpenCode writes clean text to system clipboard before tmux poll ends: `clipboard.writeText` is NOT called with replayed text; `copySelection()` returns the clean clipboard text.
2. OSC 52 arrives before `copySelection()`: `copySelection()` returns OSC 52 text without polling tmux or calling `clipboard.writeText` with replayed text.
3. OSC 52 arrives during the tmux poll: `copySelection()` returns OSC 52 text without overwriting clipboard.
4. Selecting identical text twice with OSC 52: `osc52Seq` increments, so OSC 52 still wins over replayed text.
5. No tmux buffer, no OSC 52, and unchanged clipboard: falls back to writing `replayedText` to clipboard.
6. Normal tmux copy-mode selection (`rawBufferText !== null`): writes tmux buffer to clipboard as before.
7. `writeClipboard` works in both `tmux` and `machine` modes and ignores empty strings.

## User environment note (for OSC 52 through tmux)

For Option 3 to pass through tmux (locally and on SSH hosts), `~/.tmux.conf` on the machine running OpenCode needs:

```tmux
set -g allow-passthrough on
set -s set-clipboard on
```

`tmux-companion` must not modify `~/.tmux.conf` automatically (per `resource/docs/features.md`).

## Verification

Run all repo gates from `/Users/milos/code/tmux-companion`:

1. `pnpm lint-fix && pnpm lint`
2. `pnpm typecheck`
3. `pnpm test:contract`
4. `pnpm build`

Manual smoke test (`pnpm dev`):

1. **Local tmux + OpenCode:** drag-select text in OpenCode, paste into an editor -> verify exact text with no surrounding TUI spaces.
2. **Local tmux + OpenCode (duplicate select):** with `allow-passthrough on`, select the same word twice -> verify no TUI spaces on the second select.
3. **Remote SSH tmux + OpenCode (with `allow-passthrough on`):** drag-select text and use `/copy` / modal Copy -> verify clean text reaches Mac clipboard.
4. **Plain shell pane in tmux:** drag-select in bash/zsh -> verify normal tmux copy-mode still copies cleanly.
5. **Forced selection (`Option+drag`):** verify xterm forced selection still works unchanged.

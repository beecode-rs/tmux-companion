import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react'

import { activityStore } from '#src/renderer/src/business/service/activity-store'
import { ApiClient } from '#src/renderer/src/business/service/api-client'
import { type InstanceTerminalRequest, useInstances } from '#src/renderer/src/business/service/instances-store'
import { terminalA11ySelectionUtil } from '#src/renderer/src/ui-component/terminal-view/terminal-a11y-selection-util'
import { terminalCacheUtil } from '#src/renderer/src/ui-component/terminal-view/terminal-cache-util'
import { terminalGlyphUtil } from '#src/renderer/src/ui-component/terminal-view/terminal-glyph-util'
import { terminalOsc52Util } from '#src/renderer/src/ui-component/terminal-view/terminal-osc52-util'
import { terminalPollUtil } from '#src/renderer/src/ui-component/terminal-view/terminal-poll-util'
import { TerminalScrollbar } from '#src/renderer/src/ui-component/terminal-view/terminal-scrollbar'
import {
  type ISelectionReplayPoint,
  terminalSelectionReplayUtil,
} from '#src/renderer/src/ui-component/terminal-view/terminal-selection-replay-util'
import { terminalUnicodeProvider } from '#src/renderer/src/ui-component/terminal-view/terminal-unicode-provider'
import { type IGetThemeResponse } from '#src/shared/api-model'
import { ptyCloseCodeConstant } from '#src/shared/pty-close-code-constant'
import { type TerminalMode } from '#src/shared/terminal-mode-model'
import {
  type IScrollStateFrame,
  type TerminalCursorKeys,
  type TerminalScrollDirection,
} from '#src/shared/terminal-scroll-model'

import '#src/renderer/src/ui-component/terminal-view/terminal-view.css'

const DEFAULT_TERMINAL_FONT_FAMILY = 'courier-new, courier, monospace'

const DEFAULT_TERMINAL_FONT_SIZE = 15

const PTY_EXIT_CLOSE_CODE = 4000

const PTY_UNKNOWN_INSTANCE_CLOSE_CODE = 4001

const TERMINAL_BACKGROUND = '#111111'

const TERMINAL_CACHE_LIMIT = 3

const TERMINAL_MOUSE_REPORTING_MODES = [1000, 1002, 1003]

const TERMINAL_REDRAW_RESTORE_DELAY_MS = 100

const TERMINAL_SCROLLBACK_BY_MODE: Record<TerminalMode, number> = { machine: 5000, tmux: 1000 }

const TERMINAL_SCROLL_FLUSH_MS = 30

const TERMINAL_SCROLL_MAX_LINES = 100

const TERMINAL_SCROLL_STATE_INPUT_FOLLOWUP_MS = 150

const TERMINAL_SCROLL_STATE_INPUT_MIN_INTERVAL_MS = 400

const TERMINAL_SCROLL_STATE_REQUEST_EXPIRY_MS = 20_000

const TERMINAL_SCROLL_STATE_INTERVALS = {
  backoffBaseMs: 1500,
  backoffMaxMs: 30_000,
  batteryFactor: 2,
  copyModeMs: 200,
}

const TERMINAL_SELECTION_DRAG_THRESHOLD_PX = 3

interface ITerminalConnectionSnapshot {
  isConnected: boolean
  message: string | null
}

interface ITerminalExitReason {
  exitCode: number
  signal?: number
}

interface ITerminalScrollState {
  applicationCursorKeys: boolean
  flushTimeoutId: ReturnType<typeof setTimeout> | null
  historySize: number
  isMouseReportingActive: boolean
  isInCopyMode: boolean
  lastInputPollAt: number
  pendingDirection: TerminalScrollDirection
  pendingLines: number
  pollDueAt: number
  pollStep: number
  pollTimeoutId: ReturnType<typeof setTimeout> | null
  requestSentAt: number | undefined
  scrollPosition: number
}

interface ITerminalSession {
  element: HTMLDivElement
  fitAddon: FitAddon
  instanceId: string
  isConnected: boolean
  isOpened: boolean
  isRedrawPending: boolean
  lastError: string | null
  mode: TerminalMode
  scrollState: ITerminalScrollState
  terminal: Terminal
  webSocket: WebSocket | null
}

interface ITerminalScrollbarSnapshot {
  historySize: number
  isInCopyMode: boolean
  rows: number
  scrollPosition: number
}

type ITerminalScrollStateChangeHandler = (params: { session: ITerminalSession }) => void

const applyDecPrivateModes = (params: {
  csiParams: (number | number[])[]
  isEnabled: boolean
  session: ITerminalSession
}): void => {
  if (params.csiParams.includes(1)) {
    params.session.scrollState.applicationCursorKeys = params.isEnabled
  }

  if (
    params.csiParams.some((csiParam) => {
      return typeof csiParam === 'number' && TERMINAL_MOUSE_REPORTING_MODES.includes(csiParam)
    })
  ) {
    params.session.scrollState.isMouseReportingActive = params.isEnabled
  }
}

const applyTerminalSize = (params: { session: ITerminalSession }): void => {
  const dimensions = params.session.fitAddon.proposeDimensions()

  if (dimensions === undefined) {
    return
  }

  if (dimensions.cols < 1 || dimensions.rows < 1) {
    return
  }

  sendResizeFrame({ cols: dimensions.cols, rows: dimensions.rows, session: params.session })
  params.session.fitAddon.fit()
  forcePendingRedraw({ cols: dimensions.cols, rows: dimensions.rows, session: params.session })
}

const forcePendingRedraw = (params: { cols: number; rows: number; session: ITerminalSession }): void => {
  const { cols, rows, session } = params

  if (!session.isRedrawPending || rows < 2 || session.webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  session.isRedrawPending = false
  sendResizeFrame({ cols, rows: rows - 1, session })
  setTimeout(() => {
    sendResizeFrame({ cols: session.terminal.cols, rows: session.terminal.rows, session })
  }, TERMINAL_REDRAW_RESTORE_DELAY_MS)
}

const applySessionTheme = (params: { session: ITerminalSession; theme: IGetThemeResponse | null }): void => {
  params.session.terminal.options.fontFamily = params.theme?.fontFamily ?? DEFAULT_TERMINAL_FONT_FAMILY
  params.session.terminal.options.fontSize = params.theme?.fontSize ?? DEFAULT_TERMINAL_FONT_SIZE
  params.session.terminal.options.theme = {
    background: params.theme?.theme?.background ?? TERMINAL_BACKGROUND,
    cursor: params.theme?.theme?.cursor,
    foreground: params.theme?.theme?.foreground,
    selectionBackground: params.theme?.theme?.selectionBackground,
    selectionForeground: params.theme?.theme?.selectionForeground,
  }
  applyTerminalSize({ session: params.session })
  scheduleTerminalFit({ session: params.session })
}

const applyA11ySelectionMirror = (params: { session: ITerminalSession; text: string }): void => {
  const textarea = params.session.terminal.textarea

  if (textarea === undefined) {
    return
  }

  terminalA11ySelectionUtil.applySelectionMirror({ text: params.text, textarea })
}

const clearA11ySelectionMirror = (params: { session: ITerminalSession }): void => {
  const textarea = params.session.terminal.textarea

  if (textarea === undefined) {
    return
  }

  terminalA11ySelectionUtil.clearSelectionMirror({ textarea })
}

const replayPaneSwallowedSelection = (params: {
  from: ISelectionReplayPoint
  session: ITerminalSession
  to: ISelectionReplayPoint
}): string | undefined => {
  // Panes that enable mouse reporting (opencode, fullscreen claude code)
  // consume drags themselves: neither xterm nor tmux ends up with a
  // selection, so the a11y mirror stays empty and assistive tech reads
  // whatever else the app exposes (the sidebar). Re-running the drag as
  // xterm's modifier-forced gesture creates a real selection after the
  // fact; onSelectionChange mirrors it again on the next frame.
  terminalSelectionReplayUtil.replayForcedSelection({
    from: params.from,
    terminal: params.session.terminal,
    to: params.to,
  })

  const selection = params.session.terminal.getSelection()

  if (selection === '') {
    return undefined
  }

  applyA11ySelectionMirror({ session: params.session, text: selection })

  return selection
}

const applyScrollStateFrame = (params: {
  data: ArrayBuffer
  onScrollStateChange: ITerminalScrollStateChangeHandler
  session: ITerminalSession
}): void => {
  const scrollStateFrame = toParsedScrollStateFrame({ data: params.data })

  if (scrollStateFrame === null) {
    return
  }

  const pollPlan = terminalPollUtil.toPollPlan({
    intervals: TERMINAL_SCROLL_STATE_INTERVALS,
    isOnBattery: activityStore.getState().isOnBattery,
    next: scrollStateFrame,
    previous: params.session.scrollState,
    step: params.session.scrollState.pollStep,
  })

  clearScrollStateRequest({ session: params.session })
  params.session.scrollState.pollStep = pollPlan.step
  params.session.scrollState.historySize = scrollStateFrame.historySize
  params.session.scrollState.isInCopyMode = scrollStateFrame.isInCopyMode
  params.session.scrollState.scrollPosition = scrollStateFrame.scrollPosition
  params.onScrollStateChange({ session: params.session })
  scheduleScrollStatePoll({ delayMs: pollPlan.delayMs, session: params.session })
}

const canPollScrollState = (params: { session: ITerminalSession }): boolean => {
  const { session } = params

  return session.mode === 'tmux' && session.element.isConnected && activityStore.getState().isActive
}

const clearScrollStateRequest = (params: { session: ITerminalSession }): void => {
  const { session } = params
  const { pollDueAt, requestSentAt } = session.scrollState

  if (requestSentAt !== undefined && pollDueAt >= requestSentAt + TERMINAL_SCROLL_STATE_REQUEST_EXPIRY_MS) {
    stopScrollStatePoll({ session })
  }

  session.scrollState.requestSentAt = undefined
}

const connectTerminalSession = (params: {
  onConnectedChange: (params: { instanceId: string; isConnected: boolean }) => void
  onScrollStateChange: ITerminalScrollStateChangeHandler
  onStateChange: () => void
  onTmuxExit: (params: { instanceId: string }) => Promise<void>
  session: ITerminalSession
}): void => {
  disconnectTerminalSession({ onScrollStateChange: params.onScrollStateChange, session: params.session })

  const webSocket = new WebSocket(toWebSocketUrl({ instanceId: params.session.instanceId, mode: params.session.mode }))

  webSocket.binaryType = 'arraybuffer'

  webSocket.onclose = (event: CloseEvent) => {
    params.session.isConnected = false
    params.session.lastError = toCloseMessage({ code: event.code, reason: event.reason })
    params.onConnectedChange({ instanceId: params.session.instanceId, isConnected: false })
    params.onStateChange()
    resetTerminalScrollState({ onScrollStateChange: params.onScrollStateChange, session: params.session })
    clearA11ySelectionMirror({ session: params.session })

    if (event.code === PTY_EXIT_CLOSE_CODE && params.session.mode === 'tmux') {
      void params.onTmuxExit({ instanceId: params.session.instanceId })
    }
  }

  webSocket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
    if (typeof event.data === 'string') {
      // Lone regional indicator letters get a narrow ASCII substitute (see
      // terminal-glyph-util); everything else passes through untouched.
      params.session.terminal.write(terminalGlyphUtil.toRenderableText(event.data))
      resetScrollStateBackoff({ session: params.session })

      return
    }

    const selectionTextFrame = terminalA11ySelectionUtil.toParsedSelectionTextFrame({
      text: new TextDecoder().decode(event.data),
    })

    if (selectionTextFrame !== null) {
      // A stale replayed xterm highlight would linger over the clean text the
      // server just copied; clear it before mirroring.
      if (params.session.terminal.hasSelection()) {
        params.session.terminal.clearSelection()
      }

      applyA11ySelectionMirror({ session: params.session, text: selectionTextFrame.text })

      return
    }

    applyScrollStateFrame({
      data: event.data,
      onScrollStateChange: params.onScrollStateChange,
      session: params.session,
    })
  }

  webSocket.onopen = () => {
    params.session.isConnected = true
    params.session.lastError = null
    params.onConnectedChange({ instanceId: params.session.instanceId, isConnected: true })
    applyTerminalSize({ session: params.session })
    params.onStateChange()
  }

  params.session.webSocket = webSocket
}

const disconnectTerminalSession = (params: {
  closeCode?: number
  onScrollStateChange: ITerminalScrollStateChangeHandler
  session: ITerminalSession
}): void => {
  const webSocket = params.session.webSocket

  if (webSocket === null) {
    return
  }

  params.session.webSocket = null
  webSocket.onclose = null
  webSocket.onmessage = null
  webSocket.onopen = null
  webSocket.close(params.closeCode)
  resetTerminalScrollState({ onScrollStateChange: params.onScrollStateChange, session: params.session })
  clearA11ySelectionMirror({ session: params.session })
}

const disposeTerminalSession = (params: {
  closeCode?: number
  onScrollStateChange: ITerminalScrollStateChangeHandler
  session: ITerminalSession
}): void => {
  const { closeCode, onScrollStateChange, session } = params

  stopScrollStatePoll({ session })
  disconnectTerminalSession({ closeCode, onScrollStateChange, session })
  session.terminal.dispose()
}

const flushTerminalScroll = (params: { session: ITerminalSession }): void => {
  if (params.session.scrollState.flushTimeoutId !== null) {
    clearTimeout(params.session.scrollState.flushTimeoutId)
    params.session.scrollState.flushTimeoutId = null
  }

  const lines = params.session.scrollState.pendingLines

  params.session.scrollState.pendingLines = 0

  if (lines === 0) {
    return
  }

  sendScrollFrame({
    cursorKeys: toCursorKeys({ applicationCursorKeys: params.session.scrollState.applicationCursorKeys }),
    direction: params.session.scrollState.pendingDirection,
    lines,
    session: params.session,
  })

  queueScrollStateFollowUp({ delayMs: TERMINAL_SCROLL_STATE_INTERVALS.copyModeMs, session: params.session })
}

const focusTerminalSession = (params: { session: ITerminalSession }): void => {
  const isActiveElementInput = document.activeElement instanceof HTMLInputElement

  if (isActiveElementInput) {
    return
  }

  params.session.terminal.focus()
}

const isSessionReconnectable = (params: { session: ITerminalSession }): boolean => {
  if (params.session.webSocket === null) {
    return true
  }

  return params.session.webSocket.readyState === WebSocket.CLOSED
}

const isSessionEvictable = (params: { session: ITerminalSession }): boolean => {
  const { session } = params

  return session.mode !== 'machine' || session.terminal.buffer.active.type !== 'alternate'
}

const isWheelLeftToTerminal = (params: { event: WheelEvent; session: ITerminalSession }): boolean => {
  if (params.event.deltaY === 0) {
    return true
  }

  if (params.session.scrollState.isMouseReportingActive) {
    queueScrollStatePollAfterInput({ session: params.session })

    return true
  }

  if (params.session.terminal.buffer.active.type === 'normal') {
    queueScrollStatePollAfterInput({ session: params.session })

    return true
  }

  queueTerminalScroll({ event: params.event, session: params.session })

  return false
}

const pollScrollState = (params: { session: ITerminalSession }): void => {
  if (!canPollScrollState({ session: params.session })) {
    return
  }

  if (params.session.webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  const waitMs = terminalPollUtil.toRequestWaitMs({
    expiryMs: TERMINAL_SCROLL_STATE_REQUEST_EXPIRY_MS,
    nowMs: Date.now(),
    sentAt: params.session.scrollState.requestSentAt,
  })

  if (waitMs > 0) {
    queueScrollStatePoll({ delayMs: waitMs, session: params.session })

    return
  }

  params.session.scrollState.requestSentAt = Date.now()
  sendGetScrollStateFrame({ session: params.session })
  queueScrollStatePoll({ delayMs: TERMINAL_SCROLL_STATE_REQUEST_EXPIRY_MS, session: params.session })
}

const queueScrollStatePoll = (params: { delayMs: number; session: ITerminalSession }): void => {
  const { delayMs, session } = params

  stopScrollStatePoll({ session })

  if (!canPollScrollState({ session })) {
    return
  }

  session.scrollState.pollDueAt = Date.now() + delayMs
  session.scrollState.pollTimeoutId = setTimeout(() => {
    session.scrollState.pollTimeoutId = null
    pollScrollState({ session })
  }, delayMs)
}

const queueScrollStateFollowUp = (params: { delayMs: number; session: ITerminalSession }): void => {
  const { delayMs, session } = params

  session.scrollState.pollStep = 0
  queueScrollStatePoll({ delayMs, session })
}

const queueScrollStatePollAfterInput = (params: { session: ITerminalSession }): void => {
  if (params.session.mode !== 'tmux') {
    return
  }

  const scrollState = params.session.scrollState

  if (scrollState.isInCopyMode) {
    queueScrollStateFollowUp({ delayMs: TERMINAL_SCROLL_STATE_INPUT_FOLLOWUP_MS, session: params.session })

    return
  }

  if (Date.now() - scrollState.lastInputPollAt < TERMINAL_SCROLL_STATE_INPUT_MIN_INTERVAL_MS) {
    resetScrollStateBackoff({ session: params.session })

    return
  }

  scrollState.lastInputPollAt = Date.now()
  queueScrollStateFollowUp({ delayMs: TERMINAL_SCROLL_STATE_INPUT_FOLLOWUP_MS, session: params.session })
}

const queueTerminalScroll = (params: { event: WheelEvent; session: ITerminalSession }): void => {
  const scrollState = params.session.scrollState
  const direction = toScrollDirection({ deltaY: params.event.deltaY })

  if (scrollState.pendingDirection !== direction) {
    scrollState.pendingLines = 0
  }

  scrollState.pendingDirection = direction
  scrollState.pendingLines = Math.min(
    scrollState.pendingLines + toWheelLines({ event: params.event, session: params.session }),
    TERMINAL_SCROLL_MAX_LINES,
  )

  scrollState.flushTimeoutId ??= setTimeout(() => {
    flushTerminalScroll({ session: params.session })
  }, TERMINAL_SCROLL_FLUSH_MS)
}

const registerDecPrivateModeTracking = (params: { session: ITerminalSession }): void => {
  params.session.terminal.parser.registerCsiHandler({ final: 'h', prefix: '?' }, (csiParams) => {
    applyDecPrivateModes({ csiParams, isEnabled: true, session: params.session })

    return false
  })

  params.session.terminal.parser.registerCsiHandler({ final: 'l', prefix: '?' }, (csiParams) => {
    applyDecPrivateModes({ csiParams, isEnabled: false, session: params.session })

    return false
  })
}

const registerOsc52Handler = (params: { session: ITerminalSession }): void => {
  // OSC 52 is how full-screen TUI apps (opencode, including over SSH) push a
  // clean selection to the clipboard: decode it here and let the main process
  // own the clipboard write.
  params.session.terminal.parser.registerOscHandler(52, (data: string) => {
    const text = terminalOsc52Util.toClipboardText({ data })

    if (text === null) {
      return true
    }

    // Clearing a stale replayed highlight first lets xterm's synchronous
    // onSelectionChange settle before the clean text lands in the mirror.
    if (params.session.terminal.hasSelection()) {
      params.session.terminal.clearSelection()
    }

    applyA11ySelectionMirror({ session: params.session, text })
    sendWriteClipboardFrame({ session: params.session, text })

    return true
  })
}

const resetTerminalScrollState = (params: {
  onScrollStateChange: ITerminalScrollStateChangeHandler
  session: ITerminalSession
}): void => {
  stopScrollStatePoll({ session: params.session })

  params.session.scrollState.historySize = 0
  params.session.scrollState.isInCopyMode = false
  params.session.scrollState.requestSentAt = undefined
  params.session.scrollState.scrollPosition = 0
  params.onScrollStateChange({ session: params.session })
}

const resetScrollStateBackoff = (params: { session: ITerminalSession }): void => {
  const { session } = params
  const delayMs = terminalPollUtil.toBackoffDelayMs({
    intervals: TERMINAL_SCROLL_STATE_INTERVALS,
    isOnBattery: activityStore.getState().isOnBattery,
    step: 0,
  })

  session.scrollState.pollStep = 1
  scheduleScrollStatePoll({ delayMs, session })
}

const resumeScrollStatePoll = (params: { session: ITerminalSession }): void => {
  const { session } = params

  stopScrollStatePoll({ session })
  session.scrollState.pollStep = 0
  pollScrollState({ session })
}

const scheduleScrollStatePoll = (params: { delayMs: number; session: ITerminalSession }): void => {
  const { delayMs, session } = params

  if (session.scrollState.pollTimeoutId !== null && session.scrollState.pollDueAt <= Date.now() + delayMs) {
    return
  }

  queueScrollStatePoll({ delayMs, session })
}

const scheduleTerminalFit = (params: { session: ITerminalSession }): void => {
  void document.fonts.ready.then(() => {
    requestAnimationFrame(() => {
      applyTerminalSize(params)
    })
  })
}

const sendCopySelectionFrame = (params: { session: ITerminalSession; text?: string }): void => {
  if (params.session.mode !== 'tmux') {
    return
  }

  if (!params.session.scrollState.isMouseReportingActive) {
    return
  }

  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(JSON.stringify({ text: params.text, type: 'copy-selection' }))
}

const sendGetScrollStateFrame = (params: { session: ITerminalSession }): void => {
  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(JSON.stringify({ type: 'get-scroll-state' }))
}

const sendReadAppCopyFrame = (params: { session: ITerminalSession }): void => {
  const { session } = params

  if (session.mode !== 'tmux' || !session.scrollState.isMouseReportingActive) {
    return
  }

  if (session.webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  session.webSocket.send(JSON.stringify({ type: 'read-app-copy' }))
}

const sendResizeFrame = (params: { cols: number; rows: number; session: ITerminalSession }): void => {
  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(JSON.stringify({ cols: params.cols, rows: params.rows, type: 'resize' }))
}

const sendScrollFrame = (params: {
  cursorKeys: TerminalCursorKeys
  direction: TerminalScrollDirection
  lines: number
  session: ITerminalSession
}): void => {
  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(
    JSON.stringify({ cursorKeys: params.cursorKeys, direction: params.direction, lines: params.lines, type: 'scroll' }),
  )
}

const sendSelectionStartFrame = (params: { session: ITerminalSession }): void => {
  if (params.session.mode !== 'tmux' || !params.session.scrollState.isMouseReportingActive) {
    return
  }

  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(JSON.stringify({ type: 'selection-start' }))
}

const sendTextInput = (params: { data: string; session: ITerminalSession }): void => {
  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(params.data)
  queueScrollStatePollAfterInput({ session: params.session })
}

const sendWriteClipboardFrame = (params: { session: ITerminalSession; text: string }): void => {
  const webSocket = params.session.webSocket

  if (webSocket?.readyState !== WebSocket.OPEN) {
    return
  }

  webSocket.send(JSON.stringify({ text: params.text, type: 'write-clipboard' }))
}

const stopScrollStatePoll = (params: { session: ITerminalSession }): void => {
  const pollTimeoutId = params.session.scrollState.pollTimeoutId

  if (pollTimeoutId !== null) {
    clearTimeout(pollTimeoutId)
    params.session.scrollState.pollTimeoutId = null
  }
}

const toCloseMessage = (params: { code: number; reason: string }): string => {
  if (params.code === PTY_EXIT_CLOSE_CODE) {
    return toExitMessage({ reason: params.reason })
  }

  if (params.code === PTY_UNKNOWN_INSTANCE_CLOSE_CODE) {
    return params.reason
  }

  if (params.reason !== '') {
    return params.reason
  }

  return 'Connection closed'
}

const toConnectionSnapshot = (params: { session: ITerminalSession }): ITerminalConnectionSnapshot => {
  return { isConnected: params.session.isConnected, message: params.session.lastError }
}

const toCursorKeys = (params: { applicationCursorKeys: boolean }): TerminalCursorKeys => {
  if (params.applicationCursorKeys) {
    return 'application'
  }

  return 'normal'
}

const toEvictionCloseCode = (params: { mode: TerminalMode }): number | undefined => {
  const { mode } = params

  if (mode === 'tmux') {
    return ptyCloseCodeConstant.eviction
  }

  return undefined
}

const toExitMessage = (params: { reason: string }): string => {
  const exitReason = toParsedExitReason({ reason: params.reason })

  if (exitReason === null) {
    return 'Process exited'
  }

  if (exitReason.signal !== undefined && exitReason.signal > 0) {
    return `Process exited (signal ${String(exitReason.signal)})`
  }

  return `Process exited (code ${String(exitReason.exitCode)})`
}

const toParsedExitReason = (params: { reason: string }): ITerminalExitReason | null => {
  try {
    const parsed = JSON.parse(params.reason) as { exitCode?: unknown; signal?: unknown }

    if (typeof parsed.exitCode !== 'number') {
      return null
    }

    if (parsed.signal === undefined) {
      return { exitCode: parsed.exitCode }
    }

    if (typeof parsed.signal !== 'number') {
      return null
    }

    return { exitCode: parsed.exitCode, signal: parsed.signal }
  } catch {
    return null
  }
}

const toParsedScrollStateFrame = (params: { data: ArrayBuffer }): IScrollStateFrame | null => {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(params.data)) as unknown

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }

    const record = parsed as Record<string, unknown>

    if (
      typeof record['historySize'] !== 'number' ||
      typeof record['isInCopyMode'] !== 'boolean' ||
      typeof record['scrollPosition'] !== 'number'
    ) {
      return null
    }

    return {
      historySize: record['historySize'],
      isInCopyMode: record['isInCopyMode'],
      scrollPosition: record['scrollPosition'],
    }
  } catch {
    return null
  }
}

const toScrollDirection = (params: { deltaY: number }): TerminalScrollDirection => {
  if (params.deltaY < 0) {
    return 'up'
  }

  return 'down'
}

const toSessionClassName = (params: { mode: TerminalMode }): string => {
  if (params.mode === 'tmux') {
    return 'terminal-view-session is-tmux'
  }

  return 'terminal-view-session'
}

const isScrollbarSnapshotEqual = (params: {
  next: ITerminalScrollbarSnapshot
  previous: ITerminalScrollbarSnapshot
}): boolean => {
  return (
    params.next.historySize === params.previous.historySize &&
    params.next.isInCopyMode === params.previous.isInCopyMode &&
    params.next.rows === params.previous.rows &&
    params.next.scrollPosition === params.previous.scrollPosition
  )
}

const toSessionKey = (params: { instanceId: string; mode: TerminalMode }): string => {
  return `${params.instanceId}:${params.mode}`
}

const toScrollbarSnapshot = (params: { session: ITerminalSession }): ITerminalScrollbarSnapshot => {
  return {
    historySize: params.session.scrollState.historySize,
    isInCopyMode: params.session.scrollState.isInCopyMode,
    rows: params.session.terminal.rows,
    scrollPosition: params.session.scrollState.scrollPosition,
  }
}

const toTerminalSession = (params: {
  instanceId: string
  isRedrawNeeded: boolean
  mode: TerminalMode
  onConnectedChange: (params: { instanceId: string; isConnected: boolean }) => void
  onScrollStateChange: ITerminalScrollStateChangeHandler
  onStateChange: () => void
  onTmuxExit: (params: { instanceId: string }) => Promise<void>
}): ITerminalSession => {
  const element = document.createElement('div')
  const fitAddon = new FitAddon()
  const terminal = new Terminal({
    // terminal.unicode (the custom Unicode provider registration below) is
    // proposed API and throws on access without this flag.
    allowProposedApi: true,
    // Option+click would otherwise move the cursor (a stray sequence into the
    // pane) whenever a forced-selection gesture covers a single cell;
    // selection is the only Option behavior we want.
    altClickMovesCursor: false,
    // tmux always enables mouse reporting on its clients, so xterm disables its
    // selection service and forwards every drag into tmux. Panes that grab the
    // mouse themselves (opencode, claude code) swallow those drags, leaving no
    // selection anywhere for assistive tech to read. Option-drag (Shift-drag
    // off-mac) forces xterm's own selection even in mouse mode, which feeds
    // the a11y selection mirror.
    macOptionClickForcesSelection: true,
    scrollback: TERMINAL_SCROLLBACK_BY_MODE[params.mode],
    theme: { background: TERMINAL_BACKGROUND },
  })
  // xterm.js measures cells with its built-in Unicode 6 widths, but tmux lays
  // out its grid with modern Unicode (utf8proc): emoji get two columns there
  // and one here, so the DOM renderer squeezed them into a single cell and
  // the next cell painted over their right half.
  terminal.unicode.register(terminalUnicodeProvider)
  terminal.unicode.activeVersion = terminalUnicodeProvider.version
  const session: ITerminalSession = {
    element,
    fitAddon,
    instanceId: params.instanceId,
    isConnected: false,
    isOpened: false,
    isRedrawPending: params.isRedrawNeeded,
    lastError: null,
    mode: params.mode,
    scrollState: {
      applicationCursorKeys: false,
      flushTimeoutId: null,
      historySize: 0,
      isInCopyMode: false,
      isMouseReportingActive: false,
      lastInputPollAt: 0,
      pendingDirection: 'up',
      pendingLines: 0,
      pollDueAt: 0,
      pollStep: 0,
      pollTimeoutId: null,
      requestSentAt: undefined,
      scrollPosition: 0,
    },
    terminal,
    webSocket: null,
  }

  element.className = toSessionClassName({ mode: params.mode })
  terminal.loadAddon(new WebLinksAddon())
  terminal.loadAddon(fitAddon)
  registerDecPrivateModeTracking({ session })
  registerOsc52Handler({ session })
  terminal.attachCustomWheelEventHandler((event: WheelEvent) => {
    return isWheelLeftToTerminal({ event, session })
  })
  terminal.onResize(() => {
    resetScrollStateBackoff({ session })
  })
  terminal.onData((data: string) => {
    sendTextInput({ data, session })
  })
  terminal.onSelectionChange(() => {
    if (terminal.hasSelection()) {
      applyA11ySelectionMirror({ session, text: terminal.getSelection() })

      return
    }

    clearA11ySelectionMirror({ session })
  })

  connectTerminalSession({
    onConnectedChange: params.onConnectedChange,
    onScrollStateChange: params.onScrollStateChange,
    onStateChange: params.onStateChange,
    onTmuxExit: params.onTmuxExit,
    session,
  })

  return session
}

const toWebSocketUrl = (params: { instanceId: string; mode: TerminalMode }): string => {
  const encodedInstanceId = encodeURIComponent(params.instanceId)
  const encodedMode = encodeURIComponent(params.mode)
  const encodedToken = encodeURIComponent(window.tmuxCompanion.serverToken)

  return `ws://127.0.0.1:${String(window.tmuxCompanion.serverPort)}/pty/${encodedInstanceId}?mode=${encodedMode}&token=${encodedToken}`
}

const toWheelLines = (params: { event: WheelEvent; session: ITerminalSession }): number => {
  const rowHeight = params.session.element.clientHeight / params.session.terminal.rows

  if (rowHeight <= 0) {
    return 1
  }

  return Math.max(1, Math.round(Math.abs(params.event.deltaY) / rowHeight))
}

export const TerminalView = (props: {
  attachEpoch: number
  instanceId: string | null
  mode: TerminalMode
}): ReactElement => {
  const { attachEpoch, instanceId, mode } = props
  const { handleTmuxExit, registerTerminalController, setInstanceConnected, settings } = useInstances()
  const isGhosttyThemeImportEnabled = settings?.ghosttyThemeImport ?? false
  const [snapshot, setSnapshot] = useState<ITerminalConnectionSnapshot>({ isConnected: false, message: null })
  const [scrollbarSnapshot, setScrollbarSnapshot] = useState<ITerminalScrollbarSnapshot>({
    historySize: 0,
    isInCopyMode: false,
    rows: 0,
    scrollPosition: 0,
  })
  const [theme, setTheme] = useState<IGetThemeResponse | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const evictedSessionKeysRef = useRef<Set<string>>(new Set())
  const isLastActiveRef = useRef(true)
  const machineExitWatchersRef = useRef<Map<string, { instanceId: string; webSocket: WebSocket }>>(new Map())
  const isSelectionDragActiveRef = useRef(false)
  const selectionPressPointRef = useRef<{ x: number; y: number } | null>(null)
  const sessionKeyRef = useRef<string | null>(null)
  const sessionsRef = useRef<Map<string, ITerminalSession>>(new Map())
  const themeRef = useRef<IGetThemeResponse | null>(null)

  useEffect(() => {
    if (instanceId === null) {
      sessionKeyRef.current = null

      return
    }

    sessionKeyRef.current = toSessionKey({ instanceId, mode })
  }, [instanceId, mode])

  useEffect(() => {
    themeRef.current = theme
  }, [theme])

  useEffect(() => {
    void new ApiClient()
      .getTheme()
      .then((fetchedTheme: IGetThemeResponse) => {
        setTheme(fetchedTheme)
      })
      .catch(() => {
        setTheme(null)
      })
  }, [isGhosttyThemeImportEnabled])

  useEffect(() => {
    sessionsRef.current.forEach((session) => {
      applySessionTheme({ session, theme })
    })
  }, [theme])

  const handleStateChange = useCallback((): void => {
    const currentSessionKey = sessionKeyRef.current

    if (currentSessionKey === null) {
      return
    }

    const session = sessionsRef.current.get(currentSessionKey)

    if (session === undefined) {
      return
    }

    setSnapshot(toConnectionSnapshot({ session }))
  }, [])

  const handleScrollStateChange = useCallback((params: { session: ITerminalSession }): void => {
    const currentSessionKey = sessionKeyRef.current

    if (currentSessionKey === null) {
      return
    }

    const sessionKey = toSessionKey({ instanceId: params.session.instanceId, mode: params.session.mode })

    if (sessionKey !== currentSessionKey) {
      return
    }

    const snapshot = toScrollbarSnapshot({ session: params.session })

    setScrollbarSnapshot((previous) => {
      if (isScrollbarSnapshotEqual({ next: snapshot, previous })) {
        return previous
      }

      return snapshot
    })
  }, [])

  const handleConnectedChange = useCallback(
    (params: { instanceId: string; isConnected: boolean }): void => {
      setInstanceConnected(params)
    },
    [setInstanceConnected],
  )

  const closeMachineExitWatcher = useCallback((params: { sessionKey: string }): void => {
    const { sessionKey } = params
    const watcher = machineExitWatchersRef.current.get(sessionKey)

    if (watcher === undefined) {
      return
    }

    machineExitWatchersRef.current.delete(sessionKey)
    watcher.webSocket.onclose = null
    watcher.webSocket.close()
  }, [])

  const reportDisconnectedIfUnused = useCallback(
    (params: { instanceId: string }): void => {
      const { instanceId } = params
      const isStillConnected = [...sessionsRef.current.values()].some((session) => {
        return session.instanceId === instanceId && session.isConnected
      })
      const hasWatchedShell = [...machineExitWatchersRef.current.values()].some((watcher) => {
        return watcher.instanceId === instanceId
      })

      if (!isStillConnected && !hasWatchedShell) {
        handleConnectedChange({ instanceId, isConnected: false })
      }
    },
    [handleConnectedChange],
  )

  const watchMachineShellExit = useCallback(
    (params: { session: ITerminalSession; sessionKey: string }): void => {
      const { session, sessionKey } = params
      const { instanceId, mode, webSocket } = session

      if (mode !== 'machine' || webSocket?.readyState !== WebSocket.OPEN) {
        return
      }

      session.webSocket = null
      webSocket.onmessage = null
      webSocket.onopen = null
      webSocket.onclose = () => {
        machineExitWatchersRef.current.delete(sessionKey)
        reportDisconnectedIfUnused({ instanceId })
      }
      machineExitWatchersRef.current.set(sessionKey, { instanceId, webSocket })
    },
    [reportDisconnectedIfUnused],
  )

  useEffect(() => {
    return () => {
      machineExitWatchersRef.current.forEach((_watcher, sessionKey) => {
        closeMachineExitWatcher({ sessionKey })
      })
      sessionsRef.current.forEach((session) => {
        disposeTerminalSession({ onScrollStateChange: handleScrollStateChange, session })
      })

      sessionsRef.current.clear()
    }
  }, [closeMachineExitWatcher, handleScrollStateChange])

  useEffect(() => {
    const unregisterTerminalController = registerTerminalController(
      (params: { instanceId: string; request: InstanceTerminalRequest }) => {
        machineExitWatchersRef.current.forEach((watcher, sessionKey) => {
          if (watcher.instanceId === params.instanceId) {
            closeMachineExitWatcher({ sessionKey })
          }
        })
        sessionsRef.current.forEach((session, sessionKey) => {
          if (session.instanceId !== params.instanceId) {
            return
          }

          session.isConnected = false
          session.lastError = 'Disconnected'

          if (params.request === 'dispose') {
            sessionsRef.current.delete(sessionKey)
            disposeTerminalSession({ onScrollStateChange: handleScrollStateChange, session })

            return
          }

          stopScrollStatePoll({ session })
          disconnectTerminalSession({ onScrollStateChange: handleScrollStateChange, session })
        })

        handleStateChange()
      },
    )

    return unregisterTerminalController
  }, [closeMachineExitWatcher, handleScrollStateChange, handleStateChange, registerTerminalController])

  const evictSession = useCallback(
    (params: { sessionKey: string }): void => {
      const { sessionKey } = params
      const session = sessionsRef.current.get(sessionKey)

      if (session === undefined) {
        return
      }

      sessionsRef.current.delete(sessionKey)
      evictedSessionKeysRef.current.add(sessionKey)
      watchMachineShellExit({ session, sessionKey })
      disposeTerminalSession({
        closeCode: toEvictionCloseCode({ mode: session.mode }),
        onScrollStateChange: handleScrollStateChange,
        session,
      })

      reportDisconnectedIfUnused({ instanceId: session.instanceId })
    },
    [handleScrollStateChange, reportDisconnectedIfUnused, watchMachineShellExit],
  )

  useEffect(() => {
    isLastActiveRef.current = activityStore.getState().isActive

    return activityStore.subscribe(() => {
      const { isActive } = activityStore.getState()

      if (isActive === isLastActiveRef.current) {
        return
      }

      isLastActiveRef.current = isActive

      if (!isActive) {
        sessionsRef.current.forEach((session) => {
          stopScrollStatePoll({ session })
        })

        return
      }

      const session = sessionsRef.current.get(sessionKeyRef.current ?? '')

      if (session !== undefined) {
        resumeScrollStatePoll({ session })
      }
    })
  }, [])

  useEffect(() => {
    const container = containerRef.current

    if (container === null || instanceId === null) {
      return
    }

    const sessionKey = toSessionKey({ instanceId, mode })
    const knownSession = sessionsRef.current.get(sessionKey)

    closeMachineExitWatcher({ sessionKey })

    const session =
      knownSession ??
      toTerminalSession({
        instanceId,
        isRedrawNeeded: evictedSessionKeysRef.current.delete(sessionKey) && mode === 'machine',
        mode,
        onConnectedChange: handleConnectedChange,
        onScrollStateChange: handleScrollStateChange,
        onStateChange: handleStateChange,
        onTmuxExit: handleTmuxExit,
      })

    sessionsRef.current.delete(sessionKey)
    sessionsRef.current.set(sessionKey, session)
    container.replaceChildren(session.element)

    if (!session.isOpened) {
      session.isOpened = true
      session.terminal.open(session.element)
      terminalA11ySelectionUtil.registerSelectionMirrorClearing({ container: session.element })
    }

    applyTerminalSize({ session })
    scheduleTerminalFit({ session })
    focusTerminalSession({ session })
    terminalCacheUtil
      .toEvictionKeys({
        displayedKey: sessionKey,
        entries: [...sessionsRef.current].map(([key, cachedSession]) => {
          return { isEvictable: isSessionEvictable({ session: cachedSession }), key }
        }),
        limit: TERMINAL_CACHE_LIMIT,
      })
      .forEach((evictionKey) => {
        evictSession({ sessionKey: evictionKey })
      })

    // The replayed drag dispatches synthetic mouse events that bubble back into
    // these listeners. Only real (trusted) input may drive them: a synthetic
    // press would take a new clipboard baseline after the app already copied.
    const handleSelectionPressStart = (event: MouseEvent): void => {
      if (!event.isTrusted || event.button !== 0) {
        return
      }

      // Snapshot the clipboard before the drag so copySelection can tell an
      // app-made clean copy from the replayed cell grid. The follow-up presses
      // of a multi-click keep the snapshot of the first one.
      if (event.detail <= 1) {
        sendSelectionStartFrame({ session })
      }

      clearA11ySelectionMirror({ session })

      // Plain presses bypass the (mouse-mode-disabled) selection service, so
      // a replayed selection would linger until the next drag.
      if (session.terminal.hasSelection()) {
        session.terminal.clearSelection()
      }

      selectionPressPointRef.current = { x: event.clientX, y: event.clientY }
    }

    const handleSelectionDragMove = (event: MouseEvent): void => {
      const pressPoint = selectionPressPointRef.current

      if (!event.isTrusted || pressPoint === null || isSelectionDragActiveRef.current) {
        return
      }

      const deltaX = Math.abs(event.clientX - pressPoint.x)
      const deltaY = Math.abs(event.clientY - pressPoint.y)

      if (deltaX > TERMINAL_SELECTION_DRAG_THRESHOLD_PX || deltaY > TERMINAL_SELECTION_DRAG_THRESHOLD_PX) {
        isSelectionDragActiveRef.current = true
      }
    }

    const handleSelectionRelease = (event: MouseEvent): void => {
      if (!event.isTrusted) {
        return
      }

      const hasSelectionDragEnded = isSelectionDragActiveRef.current
      const pressPoint = selectionPressPointRef.current

      selectionPressPointRef.current = null
      isSelectionDragActiveRef.current = false

      if (event.button !== 0) {
        return
      }

      if (!hasSelectionDragEnded) {
        if (pressPoint !== null && event.detail > 1) {
          sendReadAppCopyFrame({ session })
        }

        return
      }

      // A modifier-forced drag (Option/Shift) produced an xterm selection that
      // onSelectionChange already mirrored; asking tmux to copy could only
      // echo a stale buffer back over the mirror.
      if (session.terminal.hasSelection()) {
        return
      }

      if (pressPoint === null) {
        sendCopySelectionFrame({ session })

        return
      }

      const replayedSelection = replayPaneSwallowedSelection({
        from: pressPoint,
        session,
        to: { x: event.clientX, y: event.clientY },
      })

      sendCopySelectionFrame({ session, text: replayedSelection })
    }

    session.element.addEventListener('mousedown', handleSelectionPressStart)
    window.addEventListener('mousemove', handleSelectionDragMove)
    window.addEventListener('mouseup', handleSelectionRelease)

    if (knownSession === undefined) {
      applySessionTheme({ session, theme: themeRef.current })
    }

    if (knownSession !== undefined && isSessionReconnectable({ session: knownSession })) {
      connectTerminalSession({
        onConnectedChange: handleConnectedChange,
        onScrollStateChange: handleScrollStateChange,
        onStateChange: handleStateChange,
        onTmuxExit: handleTmuxExit,
        session: knownSession,
      })
    }

    setSnapshot(toConnectionSnapshot({ session }))
    setScrollbarSnapshot(toScrollbarSnapshot({ session }))

    resetScrollStateBackoff({ session })

    return () => {
      stopScrollStatePoll({ session })
      session.element.removeEventListener('mousedown', handleSelectionPressStart)
      window.removeEventListener('mousemove', handleSelectionDragMove)
      window.removeEventListener('mouseup', handleSelectionRelease)
      selectionPressPointRef.current = null
      isSelectionDragActiveRef.current = false
      session.element.remove()
    }
  }, [
    attachEpoch,
    closeMachineExitWatcher,
    evictSession,
    handleConnectedChange,
    handleScrollStateChange,
    handleStateChange,
    handleTmuxExit,
    instanceId,
    mode,
  ])

  useEffect(() => {
    const container = containerRef.current

    if (container === null || instanceId === null) {
      return
    }

    const sessionKey = toSessionKey({ instanceId, mode })
    const resizeObserver = new ResizeObserver(() => {
      const session = sessionsRef.current.get(sessionKey)

      if (session === undefined) {
        return
      }

      applyTerminalSize({ session })
    })

    resizeObserver.observe(container)

    return () => {
      resizeObserver.disconnect()
    }
  }, [instanceId, mode])

  const handleReconnect = (): void => {
    if (instanceId === null) {
      return
    }

    const session = sessionsRef.current.get(toSessionKey({ instanceId, mode }))

    if (session === undefined) {
      return
    }

    connectTerminalSession({
      onConnectedChange: handleConnectedChange,
      onScrollStateChange: handleScrollStateChange,
      onStateChange: handleStateChange,
      onTmuxExit: handleTmuxExit,
      session,
    })
  }

  const handleScrollbarScrollTo = (params: { direction: TerminalScrollDirection; lines: number }): void => {
    const currentSessionKey = sessionKeyRef.current

    if (currentSessionKey === null) {
      return
    }

    const session = sessionsRef.current.get(currentSessionKey)

    if (session === undefined) {
      return
    }

    sendScrollFrame({
      cursorKeys: toCursorKeys({ applicationCursorKeys: session.scrollState.applicationCursorKeys }),
      direction: params.direction,
      lines: params.lines,
      session,
    })
  }

  const handleScrollbarDragEnd = (): void => {
    const currentSessionKey = sessionKeyRef.current

    if (currentSessionKey === null) {
      return
    }

    const session = sessionsRef.current.get(currentSessionKey)

    if (session === undefined) {
      return
    }

    queueScrollStateFollowUp({ delayMs: TERMINAL_SCROLL_STATE_INTERVALS.copyModeMs, session })
  }

  const resolveOverlayMessage = (): string => {
    if (instanceId === null) {
      return 'No instance selected'
    }

    return snapshot.message ?? 'Connecting...'
  }

  const renderReconnectButton = (): ReactElement | null => {
    if (instanceId === null) {
      return null
    }

    return (
      <button className="terminal-view-reconnect" onClick={handleReconnect} type="button">
        Reconnect
      </button>
    )
  }

  const renderOverlay = (): ReactElement | null => {
    if (snapshot.isConnected) {
      return null
    }

    return (
      <div className="terminal-view-overlay">
        <div className="terminal-view-overlay-message">{resolveOverlayMessage()}</div>
        {renderReconnectButton()}
      </div>
    )
  }

  const renderScrollbar = (): ReactElement | null => {
    if (mode !== 'tmux' || !snapshot.isConnected) {
      return null
    }

    return (
      <TerminalScrollbar
        historySize={scrollbarSnapshot.historySize}
        isInCopyMode={scrollbarSnapshot.isInCopyMode}
        onDragEnd={handleScrollbarDragEnd}
        onScrollTo={handleScrollbarScrollTo}
        position={scrollbarSnapshot.scrollPosition}
        rows={scrollbarSnapshot.rows}
      />
    )
  }

  return (
    <div className="terminal-view">
      <div className="terminal-view-terminal" ref={containerRef} />
      {renderScrollbar()}
      {renderOverlay()}
    </div>
  )
}

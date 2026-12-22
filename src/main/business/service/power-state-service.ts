import { type PowerMonitor } from 'electron'

import { type IPowerState } from '#src/shared/power-state-model'

// The network usually needs a moment to come back after a wake.
const RESUME_GRACE_MS = 3000

export type IPowerStateChangeCallback = (powerState: IPowerState) => void

export class PowerStateService {
  protected _isAsleep = false

  protected _isLocked = false

  protected readonly _listeners = new Set<IPowerStateChangeCallback>()

  protected readonly _powerMonitor: PowerMonitor

  protected _powerState: IPowerState = { isOnBattery: false, isPaused: false }

  protected _resumeTimeoutId: ReturnType<typeof setTimeout> | null = null

  constructor(params: { powerMonitor: PowerMonitor }) {
    this._powerMonitor = params.powerMonitor
  }

  getState(): IPowerState {
    return this._powerState
  }

  onChange(params: { callback: IPowerStateChangeCallback }): () => void {
    this._listeners.add(params.callback)

    return () => {
      this._listeners.delete(params.callback)
    }
  }

  start(): void {
    this._setState({ isOnBattery: this._powerMonitor.isOnBatteryPower() })
    this._powerMonitor.on('lock-screen', this._handleLock)
    this._powerMonitor.on('on-ac', this._handleAc)
    this._powerMonitor.on('on-battery', this._handleBattery)
    this._powerMonitor.on('resume', this._handleResume)
    this._powerMonitor.on('suspend', this._handleSuspend)
    this._powerMonitor.on('unlock-screen', this._handleUnlock)
  }

  stop(): void {
    this._clearResumeTimer()
    this._powerMonitor.off('lock-screen', this._handleLock)
    this._powerMonitor.off('on-ac', this._handleAc)
    this._powerMonitor.off('on-battery', this._handleBattery)
    this._powerMonitor.off('resume', this._handleResume)
    this._powerMonitor.off('suspend', this._handleSuspend)
    this._powerMonitor.off('unlock-screen', this._handleUnlock)
  }

  protected readonly _handleAc = (): void => {
    this._setState({ isOnBattery: false })
  }

  protected readonly _handleBattery = (): void => {
    this._setState({ isOnBattery: true })
  }

  protected readonly _handleLock = (): void => {
    this._isLocked = true
    this._pause()
  }

  protected readonly _handleResume = (): void => {
    this._isAsleep = false
    this._scheduleResume()
  }

  protected readonly _handleSuspend = (): void => {
    this._isAsleep = true
    this._pause()
  }

  protected readonly _handleUnlock = (): void => {
    this._isLocked = false
    this._scheduleResume()
  }

  protected _clearResumeTimer(): void {
    if (this._resumeTimeoutId === null) {
      return
    }

    clearTimeout(this._resumeTimeoutId)
    this._resumeTimeoutId = null
  }

  protected _pause(): void {
    this._clearResumeTimer()
    this._setState({ isPaused: true })
  }

  protected _scheduleResume(): void {
    this._clearResumeTimer()

    if (this._isAsleep || this._isLocked) {
      return
    }

    this._resumeTimeoutId = setTimeout(() => {
      this._resumeTimeoutId = null
      this._setState({ isPaused: false })
    }, RESUME_GRACE_MS)
  }

  protected _setState(update: Partial<IPowerState>): void {
    const next: IPowerState = { ...this._powerState, ...update }

    if (next.isOnBattery === this._powerState.isOnBattery && next.isPaused === this._powerState.isPaused) {
      return
    }

    this._powerState = next
    this._listeners.forEach((callback) => {
      callback(next)
    })
  }
}

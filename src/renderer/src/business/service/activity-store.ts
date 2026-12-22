import { type IPowerState } from '#src/shared/power-state-model'

export interface IActivityState {
  // False while nobody can see the window: hidden, asleep or locked.
  isActive: boolean
  isOnBattery: boolean
}

type IActivityListener = () => void

export class ActivityStore {
  protected _activityState: IActivityState = { isActive: true, isOnBattery: false }

  protected readonly _listeners = new Set<IActivityListener>()

  protected _powerState: IPowerState = { isOnBattery: false, isPaused: false }

  protected _unsubscribePowerState: (() => void) | null = null

  readonly getState = (): IActivityState => {
    if (this._listeners.size === 0) {
      this._powerState = window.tmuxCompanion.getPowerState()
      this._activityState = this._toActivityState()
    }

    return this._activityState
  }

  readonly subscribe = (listener: IActivityListener): (() => void) => {
    if (this._listeners.size === 0) {
      this._start()
    }

    this._listeners.add(listener)

    return () => {
      const isRemoved = this._listeners.delete(listener)

      if (isRemoved && this._listeners.size === 0) {
        this._stop()
      }
    }
  }

  protected readonly _handleChange = (): void => {
    const next = this._toActivityState()

    if (next.isActive === this._activityState.isActive && next.isOnBattery === this._activityState.isOnBattery) {
      return
    }

    this._activityState = next
    this._listeners.forEach((listener) => {
      listener()
    })
  }

  protected _start(): void {
    this._powerState = window.tmuxCompanion.getPowerState()
    this._activityState = this._toActivityState()
    document.addEventListener('visibilitychange', this._handleChange)
    this._unsubscribePowerState = window.tmuxCompanion.onPowerStateChanged((powerState) => {
      this._powerState = powerState
      this._handleChange()
    })
  }

  protected _stop(): void {
    document.removeEventListener('visibilitychange', this._handleChange)
    this._unsubscribePowerState?.()
    this._unsubscribePowerState = null
  }

  protected _toActivityState(): IActivityState {
    return {
      isActive: !document.hidden && !this._powerState.isPaused,
      isOnBattery: this._powerState.isOnBattery,
    }
  }
}

export const activityStore = new ActivityStore()

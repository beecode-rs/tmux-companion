import { useSyncExternalStore } from 'react'

import { type ActivityStore, activityStore } from '#src/renderer/src/business/service/activity-store'

const BLINK_INTERVAL_MS = 600

type IBlinkListener = () => void

type IActivitySource = Pick<ActivityStore, 'getState' | 'subscribe'>

interface IBlinkSource {
  getSnapshot: () => boolean
  subscribe: (listener: IBlinkListener) => () => void
}

export class BlinkStore {
  protected readonly _activitySource: IActivitySource

  protected _intervalId: ReturnType<typeof setInterval> | null = null

  protected _isOn = false

  protected readonly _listeners = new Set<IBlinkListener>()

  protected _unsubscribeActivity: (() => void) | undefined

  constructor(params: { activitySource: IActivitySource } = { activitySource: activityStore }) {
    const { activitySource } = params

    this._activitySource = activitySource
  }

  readonly getIsOn = (): boolean => {
    return this._isOn
  }

  readonly subscribe = (listener: IBlinkListener): (() => void) => {
    this._listeners.add(listener)

    if (this._listeners.size === 1) {
      this._start()
    }

    return () => {
      this._listeners.delete(listener)

      if (this._listeners.size === 0) {
        this._stop()
      }
    }
  }

  protected _emit(): void {
    this._listeners.forEach((listener) => {
      listener()
    })
  }

  protected readonly _handleActivityChange = (): void => {
    if (this._activitySource.getState().isActive) {
      this._startClock()

      return
    }

    this._pauseClock()
  }

  protected _start(): void {
    this._unsubscribeActivity = this._activitySource.subscribe(this._handleActivityChange)
    this._handleActivityChange()
  }

  protected _stop(): void {
    this._unsubscribeActivity?.()
    this._unsubscribeActivity = undefined
    this._clearClock()
  }

  protected _startClock(): void {
    if (this._intervalId !== null) {
      return
    }

    this._intervalId = setInterval(() => {
      this._isOn = !this._isOn
      this._emit()
    }, BLINK_INTERVAL_MS)
  }

  protected _pauseClock(): void {
    const isPreviouslyOn = this._isOn

    this._clearClock()

    if (isPreviouslyOn) {
      this._emit()
    }
  }

  protected _clearClock(): void {
    if (this._intervalId !== null) {
      clearInterval(this._intervalId)
      this._intervalId = null
    }

    this._isOn = false
  }
}

const blinkStore = new BlinkStore()

const NOTHING_SOURCE: IBlinkSource = {
  getSnapshot: () => false,
  subscribe: (_listener: IBlinkListener) => {
    return () => undefined
  },
}

const BLINK_SOURCE: IBlinkSource = {
  getSnapshot: blinkStore.getIsOn,
  subscribe: blinkStore.subscribe,
}

const toBlinkSource = (params: { isBlinking: boolean }): IBlinkSource => {
  if (params.isBlinking) {
    return BLINK_SOURCE
  }

  return NOTHING_SOURCE
}

export const useBlinkPhase = (params: { isBlinking: boolean }): boolean => {
  const { getSnapshot, subscribe } = toBlinkSource(params)

  return useSyncExternalStore(subscribe, getSnapshot)
}

import { useSyncExternalStore } from 'react'

const BLINK_INTERVAL_MS = 600

type IBlinkListener = () => void

interface IBlinkSource {
  getSnapshot: () => boolean
  subscribe: (listener: IBlinkListener) => () => void
}

export class BlinkStore {
  protected _intervalId: ReturnType<typeof setInterval> | null = null

  protected _isOn = false

  protected readonly _listeners = new Set<IBlinkListener>()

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

  protected _start(): void {
    this._intervalId = setInterval(() => {
      this._isOn = !this._isOn
      this._emit()
    }, BLINK_INTERVAL_MS)
  }

  protected _stop(): void {
    if (this._intervalId === null) {
      return
    }

    clearInterval(this._intervalId)
    this._intervalId = null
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

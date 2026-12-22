import { type IActivityState } from '#src/renderer/src/business/service/activity-store'

export class FakeActivitySource {
  protected _activityState: IActivityState = { isActive: true, isOnBattery: false }

  protected readonly _listeners = new Set<() => void>()

  get listenerCount(): number {
    return this._listeners.size
  }

  readonly getState = (): IActivityState => {
    return this._activityState
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this._listeners.add(listener)

    return () => {
      this._listeners.delete(listener)
    }
  }

  change(update: Partial<IActivityState>): void {
    this._activityState = { ...this._activityState, ...update }
    this._listeners.forEach((listener) => {
      listener()
    })
  }
}

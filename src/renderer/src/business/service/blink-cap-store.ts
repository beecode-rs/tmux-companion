import { useSyncExternalStore } from 'react'

import { type ISessionStatus } from '#src/shared/session-model'

const BLINK_CAP_MS = 120_000

type IBlinkCapListener = () => void

interface IBlinkCapRecord {
  isCapped: boolean
  timeoutId: ReturnType<typeof setTimeout> | undefined
}

export class BlinkCapStore {
  protected readonly _listeners = new Set<IBlinkCapListener>()

  protected readonly _recordsByInstanceId = new Map<string, Map<string, IBlinkCapRecord>>()

  protected readonly _recordsBySession = new WeakMap<ISessionStatus, IBlinkCapRecord>()

  readonly getIsCapped = (params: { session: ISessionStatus }): boolean => {
    const { session } = params

    return this._recordsBySession.get(session)?.isCapped ?? false
  }

  readonly subscribe = (listener: IBlinkCapListener): (() => void) => {
    this._listeners.add(listener)

    return () => {
      this._listeners.delete(listener)
    }
  }

  readonly observe = (params: { instanceId: string; sessions: ISessionStatus[] }): void => {
    const { instanceId, sessions } = params
    const previousRecords = this._recordsByInstanceId.get(instanceId) ?? new Map<string, IBlinkCapRecord>()
    const nextRecords = new Map<string, IBlinkCapRecord>()

    sessions
      .filter((session) => {
        return session.isWorking
      })
      .forEach((session) => {
        const record = previousRecords.get(session.name) ?? this._createRecord()

        nextRecords.set(session.name, record)
        this._recordsBySession.set(session, record)
      })

    this._clearTimeouts({ keptRecords: nextRecords, records: previousRecords })

    if (nextRecords.size === 0) {
      this._recordsByInstanceId.delete(instanceId)

      return
    }

    this._recordsByInstanceId.set(instanceId, nextRecords)
  }

  readonly forget = (params: { instanceId: string }): void => {
    const { instanceId } = params

    this.observe({ instanceId, sessions: [] })
  }

  protected _clearTimeouts(params: {
    keptRecords: Map<string, IBlinkCapRecord>
    records: Map<string, IBlinkCapRecord>
  }): void {
    const { keptRecords, records } = params

    records.forEach((record, sessionName) => {
      if (keptRecords.get(sessionName) === record) {
        return
      }

      clearTimeout(record.timeoutId)
    })
  }

  protected _createRecord(): IBlinkCapRecord {
    const record: IBlinkCapRecord = { isCapped: false, timeoutId: undefined }

    record.timeoutId = setTimeout(() => {
      record.isCapped = true
      this._listeners.forEach((listener) => {
        listener()
      })
    }, BLINK_CAP_MS)

    return record
  }
}

export const blinkCapStore = new BlinkCapStore()

export const useIsBlinkCapped = (params: { session: ISessionStatus }): boolean => {
  const { session } = params

  return useSyncExternalStore(blinkCapStore.subscribe, () => {
    return blinkCapStore.getIsCapped({ session })
  })
}

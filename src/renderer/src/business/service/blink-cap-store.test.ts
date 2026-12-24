// Supplements: the blink cap of the session dots, which needs the timers faked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { BlinkCapStore } from '#src/renderer/src/business/service/blink-cap-store'
import { type ISessionStatus } from '#src/shared/session-model'

const BLINK_CAP_MS = 120_000

const toSession = (params: { isWorking: boolean; name?: string }): ISessionStatus => {
  const { isWorking, name = 'build' } = params

  return {
    active: false,
    hasBell: false,
    hasForegroundCommand: false,
    isAttachedByApp: false,
    isAttachedElsewhere: false,
    isBellActive: false,
    isFinished: !isWorking,
    isIdle: false,
    isRunning: isWorking,
    isWorking,
    lastOutputAtMs: 0,
    name,
    panePids: [],
    windows: 1,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('a session is capped two minutes after it is first seen working', () => {
  const store = new BlinkCapStore()
  const listener = vi.fn()
  store.subscribe(listener)
  store.observe({ instanceId: 'local', sessions: [toSession({ isWorking: true })] })
  vi.advanceTimersByTime(BLINK_CAP_MS / 2)
  const session = toSession({ isWorking: true })
  store.observe({ instanceId: 'local', sessions: [session] })
  vi.advanceTimersByTime(BLINK_CAP_MS / 2 - 1)

  expect(store.getIsCapped({ session })).toBe(false)

  vi.advanceTimersByTime(1)

  expect(store.getIsCapped({ session })).toBe(true)
  expect(listener).toHaveBeenCalledTimes(1)

  const laterSession = toSession({ isWorking: true })
  store.observe({ instanceId: 'local', sessions: [laterSession] })

  expect(store.getIsCapped({ session: laterSession })).toBe(true)
})

test('finishing resets the cap, so the next working period blinks again', () => {
  const store = new BlinkCapStore()
  store.observe({ instanceId: 'local', sessions: [toSession({ isWorking: true })] })
  vi.advanceTimersByTime(BLINK_CAP_MS)
  store.observe({ instanceId: 'local', sessions: [toSession({ isWorking: false })] })
  const session = toSession({ isWorking: true })
  store.observe({ instanceId: 'local', sessions: [session] })

  expect(store.getIsCapped({ session })).toBe(false)
  expect(vi.getTimerCount()).toBe(1)
})

test('the same session name on two instances is capped on its own', () => {
  const store = new BlinkCapStore()
  store.observe({ instanceId: 'local', sessions: [toSession({ isWorking: true })] })
  vi.advanceTimersByTime(BLINK_CAP_MS)
  const session = toSession({ isWorking: true })
  store.observe({ instanceId: 'remote', sessions: [session] })

  expect(store.getIsCapped({ session })).toBe(false)
})

test('a session that disappears or an instance that is forgotten leaves no timer', () => {
  const store = new BlinkCapStore()
  store.observe({
    instanceId: 'local',
    sessions: [toSession({ isWorking: true }), toSession({ isWorking: true, name: 'logs' })],
  })
  store.observe({ instanceId: 'local', sessions: [toSession({ isWorking: true })] })

  expect(vi.getTimerCount()).toBe(1)

  store.forget({ instanceId: 'local' })

  expect(vi.getTimerCount()).toBe(0)
})

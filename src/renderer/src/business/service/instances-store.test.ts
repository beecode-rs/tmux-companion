// Supplements: the polling of the instances store, which needs faked timers, a
// faked window and responses resolved out of order.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { FakeActivitySource } from '#src/renderer/src/business/service/__tests__/fake-activity-source'
import { ApiClient } from '#src/renderer/src/business/service/api-client'
import { BlinkCapStore } from '#src/renderer/src/business/service/blink-cap-store'
import { InstancesStore } from '#src/renderer/src/business/service/instances-store'
import { type IListSessionsResponse } from '#src/shared/api-model'
import { type IInstance } from '#src/shared/instance-model'

const INSTANCES: IInstance[] = [
  { id: 'a', label: 'a', type: 'local' },
  { id: 'b', label: 'b', type: 'local' },
]

const RESPONSE: IListSessionsResponse = { events: 'poll', sessions: [] }

const sessionsChangedCallbacks: ((instanceId: string) => void)[] = []

const listInstances = vi.fn()

const listSessions = vi.fn()

const toCallCount = (instanceId: string): number => {
  return listSessions.mock.calls.filter(([params]) => {
    return (params as { instanceId: string }).instanceId === instanceId
  }).length
}

const startStore = async (params: { blinkCap?: BlinkCapStore; isActive?: boolean } = {}) => {
  const { blinkCap = new BlinkCapStore(), isActive = true } = params
  const activitySource = new FakeActivitySource()
  activitySource.change({ isActive })
  const store = new InstancesStore({ activitySource, blinkCap })
  const unsubscribe = store.subscribe(() => undefined)
  await vi.advanceTimersByTimeAsync(0)

  return { activitySource, store, unsubscribe }
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionsChangedCallbacks.length = 0
  vi.stubGlobal('window', {
    tmuxCompanion: {
      onSelectionChanged: () => {
        return () => undefined
      },
      onSessionsChanged: (callback: (instanceId: string) => void) => {
        sessionsChangedCallbacks.push(callback)

        return () => undefined
      },
      selectedInstanceId: 'a',
      setSelectedInstance: () => undefined,
    },
  })
  listInstances.mockResolvedValue({ instances: INSTANCES })
  listSessions.mockResolvedValue(RESPONSE)
  vi.spyOn(ApiClient.prototype, 'listInstances').mockImplementation(listInstances)
  vi.spyOn(ApiClient.prototype, 'listSessions').mockImplementation(listSessions)
  vi.spyOn(ApiClient.prototype, 'getSettings').mockRejectedValue(new Error('unused'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('polling stops while not active and catches up once when active again', async () => {
  const { activitySource, unsubscribe } = await startStore()
  activitySource.change({ isActive: false })

  expect(vi.getTimerCount()).toBe(0)

  listInstances.mockClear()
  listSessions.mockClear()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(listSessions).not.toHaveBeenCalled()

  sessionsChangedCallbacks[0]?.('b')

  expect(toCallCount('b')).toBe(1)

  listSessions.mockClear()
  activitySource.change({ isActive: true })
  await vi.advanceTimersByTimeAsync(0)

  expect(listInstances).toHaveBeenCalledTimes(1)
  expect(toCallCount('a')).toBe(1)
  expect(toCallCount('b')).toBe(1)
  expect(vi.getTimerCount()).toBe(2)

  unsubscribe()

  expect(vi.getTimerCount()).toBe(0)
})

test('a store that starts while not active loads once and starts no intervals', async () => {
  await startStore({ isActive: false })

  expect(listInstances).toHaveBeenCalledTimes(1)
  expect(listSessions).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

test('collapsed instances poll every 15 s, the selected and expanded ones every 2 s', async () => {
  const { store } = await startStore()
  store.setExpandedInstanceIds([])
  listSessions.mockClear()
  await vi.advanceTimersByTimeAsync(30_000)

  expect(toCallCount('a')).toBe(15)
  expect(toCallCount('b')).toBe(2)
})

test('battery doubles both the sessions and the instances intervals', async () => {
  const { activitySource, store } = await startStore()
  store.setExpandedInstanceIds([])
  activitySource.change({ isOnBattery: true })
  listInstances.mockClear()
  listSessions.mockClear()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(listInstances).toHaveBeenCalledTimes(15)
  expect(toCallCount('a')).toBe(15)
  expect(toCallCount('b')).toBe(2)
})

test('a tick skips a pending instance but an explicit refresh still runs', async () => {
  const { store } = await startStore()
  listSessions.mockClear()
  listSessions.mockReturnValue(new Promise(() => undefined))
  await vi.advanceTimersByTimeAsync(10_000)

  expect(toCallCount('a')).toBe(1)

  void store.refresh({ instanceId: 'a' })

  expect(toCallCount('a')).toBe(2)
})

test('an older response does not overwrite a newer snapshot', async () => {
  const { store } = await startStore()
  const resolvers: ((response: IListSessionsResponse) => void)[] = []
  listSessions.mockImplementation(() => {
    return new Promise<IListSessionsResponse>((resolve) => {
      resolvers.push(resolve)
    })
  })
  const older = store.refresh({ instanceId: 'a' })
  const newer = store.refresh({ instanceId: 'a' })
  resolvers[1]?.({ events: 'control', sessions: [] })
  await newer
  resolvers[0]?.({ events: 'poll', sessions: [] })

  expect(await older).toEqual({ events: 'control', sessions: [] })
  expect(store.getSnapshot().snapshotsByInstanceId['a']?.events).toBe('control')
})

test('failures back off to 10 s then 30 s, and one success or a resume resets', async () => {
  const { activitySource, store } = await startStore()
  listSessions.mockRejectedValue(new Error('unreachable'))
  listSessions.mockClear()
  await vi.advanceTimersByTimeAsync(6000)

  expect(toCallCount('a')).toBe(3)

  await vi.advanceTimersByTimeAsync(30_000)

  expect(toCallCount('a')).toBe(6)

  await vi.advanceTimersByTimeAsync(30_000)

  expect(toCallCount('a')).toBe(7)

  await store.refresh({ instanceId: 'a' })

  expect(toCallCount('a')).toBe(8)

  activitySource.change({ isActive: false })
  activitySource.change({ isActive: true })
  await vi.advanceTimersByTimeAsync(0)
  listSessions.mockClear()
  await vi.advanceTimersByTimeAsync(2000)

  expect(toCallCount('a')).toBe(1)

  listSessions.mockResolvedValue(RESPONSE)
  await store.refresh({ instanceId: 'a' })
  listSessions.mockClear()
  await vi.advanceTimersByTimeAsync(4000)

  expect(toCallCount('a')).toBe(2)
})

test('a removed instance is polled no more and its late response is dropped', async () => {
  const { store } = await startStore()
  const resolvers: ((response: IListSessionsResponse) => void)[] = []
  listSessions.mockImplementation(() => {
    return new Promise<IListSessionsResponse>((resolve) => {
      resolvers.push(resolve)
    })
  })
  const pending = store.refresh({ instanceId: 'b' })
  listInstances.mockResolvedValue({ instances: INSTANCES.slice(0, 1) })
  await store.refreshInstances()
  resolvers[0]?.(RESPONSE)

  expect(await pending).toBeNull()
  expect(store.getSnapshot().snapshotsByInstanceId['b']).toBeUndefined()
})

test('the blink cap store is fed with each new snapshot and cleaned up for a removed instance', async () => {
  const blinkCap = new BlinkCapStore()
  const observe = vi.spyOn(blinkCap, 'observe')
  const forget = vi.spyOn(blinkCap, 'forget')
  const { store } = await startStore({ blinkCap })

  expect(observe).toHaveBeenCalledWith({ instanceId: 'a', sessions: [] })
  expect(observe).toHaveBeenCalledWith({ instanceId: 'b', sessions: [] })
  expect(forget).not.toHaveBeenCalled()

  listInstances.mockResolvedValue({ instances: INSTANCES.slice(0, 1) })
  await store.refreshInstances()

  expect(forget).toHaveBeenCalledTimes(1)
  expect(forget).toHaveBeenCalledWith({ instanceId: 'b' })
})

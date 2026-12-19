// Supplements: the shared blink clock of the session dots, which needs the
// timers faked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { BlinkStore } from '#src/renderer/src/business/service/blink-store'

const BLINK_INTERVAL_MS = 600

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('the phase flips twice a second while a listener is subscribed', () => {
  const store = new BlinkStore()
  const unsubscribe = store.subscribe(() => undefined)

  expect(store.getIsOn()).toBe(false)

  vi.advanceTimersByTime(BLINK_INTERVAL_MS)

  expect(store.getIsOn()).toBe(true)

  vi.advanceTimersByTime(BLINK_INTERVAL_MS)

  expect(store.getIsOn()).toBe(false)

  vi.advanceTimersByTime(BLINK_INTERVAL_MS)

  expect(store.getIsOn()).toBe(true)

  unsubscribe()
})

test('the clock only runs while a listener is subscribed', () => {
  const store = new BlinkStore()

  expect(vi.getTimerCount()).toBe(0)

  const unsubscribe = store.subscribe(() => undefined)

  expect(vi.getTimerCount()).toBe(1)

  unsubscribe()

  expect(vi.getTimerCount()).toBe(0)
})

test('the clock stops when the last listener leaves and restarts from the off phase', () => {
  const store = new BlinkStore()
  const firstListener = vi.fn()
  const secondListener = vi.fn()
  const unsubscribeFirst = store.subscribe(firstListener)
  const unsubscribeSecond = store.subscribe(secondListener)

  vi.advanceTimersByTime(BLINK_INTERVAL_MS)

  expect(store.getIsOn()).toBe(true)

  unsubscribeFirst()

  vi.advanceTimersByTime(BLINK_INTERVAL_MS)

  expect(firstListener).toHaveBeenCalledTimes(1)
  expect(secondListener).toHaveBeenCalledTimes(2)

  unsubscribeSecond()
  vi.advanceTimersByTime(10 * BLINK_INTERVAL_MS)

  expect(store.getIsOn()).toBe(false)
  expect(secondListener).toHaveBeenCalledTimes(2)

  store.subscribe(firstListener)

  expect(store.getIsOn()).toBe(false)

  vi.advanceTimersByTime(BLINK_INTERVAL_MS)

  expect(store.getIsOn()).toBe(true)
})

test('every listener is told about each flip', () => {
  const store = new BlinkStore()
  const firstListener = vi.fn()
  const secondListener = vi.fn()
  store.subscribe(firstListener)
  store.subscribe(secondListener)

  vi.advanceTimersByTime(3 * BLINK_INTERVAL_MS)

  expect(firstListener).toHaveBeenCalledTimes(3)
  expect(secondListener).toHaveBeenCalledTimes(3)
})

// Covers: PowerStateService event handling; contract.yaml cannot express timers or emitted events.
import { type PowerMonitor } from 'electron'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { PowerStateService } from '#src/main/business/service/power-state-service'
import { type IPowerState } from '#src/shared/power-state-model'

const toService = (params: { isOnBattery: boolean } = { isOnBattery: false }) => {
  const powerMonitor = Object.assign(new EventEmitter(), {
    isOnBatteryPower: (): boolean => {
      return params.isOnBattery
    },
  })
  const service = new PowerStateService({ powerMonitor: powerMonitor as unknown as PowerMonitor })
  const changes: IPowerState[] = []

  service.onChange({
    callback: (powerState) => {
      changes.push(powerState)
    },
  })
  service.start()

  return { changes, powerMonitor, service }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('unlock while asleep stays paused', () => {
  const { powerMonitor, service } = toService()

  powerMonitor.emit('lock-screen')
  powerMonitor.emit('suspend')
  powerMonitor.emit('unlock-screen')
  vi.advanceTimersByTime(10000)

  expect(service.getState().isPaused).toBe(true)
})

test('resume while locked stays paused', () => {
  const { powerMonitor, service } = toService()

  powerMonitor.emit('lock-screen')
  powerMonitor.emit('suspend')
  powerMonitor.emit('resume')
  vi.advanceTimersByTime(10000)

  expect(service.getState().isPaused).toBe(true)
})

test('pause ends 3 s after wake, not earlier', () => {
  const { powerMonitor, service } = toService()

  powerMonitor.emit('suspend')
  powerMonitor.emit('resume')
  vi.advanceTimersByTime(2999)

  expect(service.getState().isPaused).toBe(true)

  vi.advanceTimersByTime(1)

  expect(service.getState().isPaused).toBe(false)
})

test('a suspend during the grace period cancels the pending resume', () => {
  const { changes, powerMonitor } = toService()

  powerMonitor.emit('suspend')
  powerMonitor.emit('resume')
  vi.advanceTimersByTime(1000)
  powerMonitor.emit('suspend')
  vi.advanceTimersByTime(10000)

  expect(changes).toEqual([{ isOnBattery: false, isPaused: true }])
})

test('battery events update the state', () => {
  const { changes, powerMonitor } = toService()

  powerMonitor.emit('on-battery')
  powerMonitor.emit('on-ac')

  expect(changes).toEqual([
    { isOnBattery: true, isPaused: false },
    { isOnBattery: false, isPaused: false },
  ])
})

test('no callback when nothing changed', () => {
  const { changes, powerMonitor } = toService()

  powerMonitor.emit('on-ac')
  powerMonitor.emit('unlock-screen')
  vi.advanceTimersByTime(3000)

  expect(changes).toEqual([])
})

test('unlock ends the pause after the grace period', () => {
  const { powerMonitor, service } = toService()

  powerMonitor.emit('lock-screen')
  powerMonitor.emit('unlock-screen')
  vi.advanceTimersByTime(3000)

  expect(service.getState().isPaused).toBe(false)
})

test.each([
  ['resume', 'unlock-screen'],
  ['unlock-screen', 'resume'],
])('lock and suspend end unpaused after %s then %s', (first, second) => {
  const { powerMonitor, service } = toService()

  powerMonitor.emit('lock-screen')
  powerMonitor.emit('suspend')
  powerMonitor.emit(first)
  powerMonitor.emit(second)
  vi.advanceTimersByTime(3000)

  expect(service.getState().isPaused).toBe(false)
})

// Supplements: the activity state of the window, which needs a faked document
// and preload bridge.
import { beforeEach, expect, test, vi } from 'vitest'

import { ActivityStore } from '#src/renderer/src/business/service/activity-store'
import { type IPowerState } from '#src/shared/power-state-model'

const visibilityListeners = new Set<() => void>()

const powerListeners = new Set<(powerState: IPowerState) => void>()

const fakeDocument = {
  addEventListener: (_type: string, listener: () => void) => {
    visibilityListeners.add(listener)
  },
  hidden: false,
  removeEventListener: (_type: string, listener: () => void) => {
    visibilityListeners.delete(listener)
  },
}

const powerStates: IPowerState[] = []

const changeHidden = (hidden: boolean): void => {
  fakeDocument.hidden = hidden
  visibilityListeners.forEach((listener) => {
    listener()
  })
}

const changePowerState = (update: Partial<IPowerState>): void => {
  const powerState = { isOnBattery: false, isPaused: false, ...powerStates.at(-1), ...update }

  powerStates.push(powerState)
  powerListeners.forEach((listener) => {
    listener(powerState)
  })
}

beforeEach(() => {
  visibilityListeners.clear()
  powerListeners.clear()
  powerStates.length = 0
  fakeDocument.hidden = false
  vi.stubGlobal('document', fakeDocument)
  vi.stubGlobal('window', {
    tmuxCompanion: {
      getPowerState: () => {
        return powerStates.at(-1) ?? { isOnBattery: false, isPaused: false }
      },
      onPowerStateChanged: (listener: (powerState: IPowerState) => void) => {
        powerListeners.add(listener)

        return () => {
          powerListeners.delete(listener)
        }
      },
    },
  })
})

test('a hidden window is not active until it shows again', () => {
  const store = new ActivityStore()
  const listener = vi.fn()
  store.subscribe(listener)

  changeHidden(true)

  expect(store.getState().isActive).toBe(false)

  changeHidden(false)

  expect(store.getState().isActive).toBe(true)
  expect(listener).toHaveBeenCalledTimes(2)
})

test('a paused machine is not active until it resumes', () => {
  const store = new ActivityStore()
  const listener = vi.fn()
  store.subscribe(listener)

  changePowerState({ isPaused: true })

  expect(store.getState().isActive).toBe(false)

  changePowerState({ isPaused: false })

  expect(store.getState().isActive).toBe(true)
  expect(listener).toHaveBeenCalledTimes(2)
})

test('hidden and paused stays inactive until the window shows after the resume', () => {
  const store = new ActivityStore()
  const listener = vi.fn()
  store.subscribe(listener)
  changeHidden(true)
  changePowerState({ isPaused: true })

  changePowerState({ isPaused: false })

  expect(store.getState().isActive).toBe(false)

  changeHidden(false)

  expect(store.getState().isActive).toBe(true)
  expect(listener).toHaveBeenCalledTimes(2)
})

test('hidden and paused stays inactive until the resume after the window shows', () => {
  const store = new ActivityStore()
  const listener = vi.fn()
  store.subscribe(listener)
  changePowerState({ isPaused: true })
  changeHidden(true)

  changeHidden(false)

  expect(store.getState().isActive).toBe(false)

  changePowerState({ isPaused: false })

  expect(store.getState().isActive).toBe(true)
  expect(listener).toHaveBeenCalledTimes(2)
})

test('a battery change is emitted without touching the activity', () => {
  const store = new ActivityStore()
  const listener = vi.fn()
  store.subscribe(listener)

  changePowerState({ isOnBattery: true })

  expect(store.getState()).toEqual({ isActive: true, isOnBattery: true })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('nothing is emitted when the state stays the same', () => {
  const store = new ActivityStore()
  const listener = vi.fn()
  store.subscribe(listener)
  const state = store.getState()

  changeHidden(false)
  changePowerState({ isOnBattery: false, isPaused: false })

  expect(listener).not.toHaveBeenCalled()
  expect(store.getState()).toBe(state)
})

test('the state is read fresh while nothing is subscribed', () => {
  const store = new ActivityStore()

  expect(store.getState()).toEqual({ isActive: true, isOnBattery: false })

  fakeDocument.hidden = true
  changePowerState({ isOnBattery: true })

  expect(store.getState()).toEqual({ isActive: false, isOnBattery: true })
})

test('subscribing again picks up what changed while nothing was subscribed', () => {
  const store = new ActivityStore()
  const unsubscribe = store.subscribe(() => undefined)
  unsubscribe()

  expect(visibilityListeners.size).toBe(0)
  expect(powerListeners.size).toBe(0)

  fakeDocument.hidden = true
  changePowerState({ isOnBattery: true })
  const listener = vi.fn()
  store.subscribe(listener)

  expect(store.getState()).toEqual({ isActive: false, isOnBattery: true })

  changeHidden(false)

  expect(store.getState()).toEqual({ isActive: true, isOnBattery: true })
  expect(listener).toHaveBeenCalledTimes(1)
})

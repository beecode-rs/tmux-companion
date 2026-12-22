// Covers: TrayService refresh scheduling and menu updates; contract.yaml cannot express timers or call counts.
import { Menu } from 'electron'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { type SettingsRepo } from '#src/main/business/repo/settings-repo'
import { type ControlModeService } from '#src/main/business/service/control-mode-service'
import { type PowerStateService } from '#src/main/business/service/power-state-service'
import { type PtyService } from '#src/main/business/service/pty-service'
import { type TmuxService } from '#src/main/business/service/tmux-service'
import { TrayService } from '#src/main/business/service/tray-service'
import { type IInstance } from '#src/shared/instance-model'
import { type IPowerState } from '#src/shared/power-state-model'

const { setContextMenu } = vi.hoisted(() => {
  return { setContextMenu: vi.fn() }
})

vi.mock('electron', () => {
  return {
    Menu: { buildFromTemplate: vi.fn() },
    Tray: class {
      destroy = vi.fn()

      setContextMenu = setContextMenu

      setImage = vi.fn()

      setToolTip = vi.fn()
    },
    app: { quit: vi.fn() },
    nativeImage: {
      createFromBuffer: () => {
        return { addRepresentation: vi.fn(), setTemplateImage: vi.fn() }
      },
    },
    nativeTheme: { off: vi.fn(), on: vi.fn(), shouldUseDarkColors: false },
  }
})

const toTray = async (params: { healthyIds: string[] } = { healthyIds: ['a', 'b'] }) => {
  const state = {
    healthyIds: new Set(params.healthyIds),
    instances: [
      { id: 'a', label: 'A', type: 'local' },
      { id: 'b', label: 'B', type: 'local' },
    ] as IInstance[],
    powerState: { isOnBattery: false, isPaused: false } as IPowerState,
    sessionName: 'main',
  }
  const listeners = {
    instances: (): void => undefined,
    power: (_powerState: IPowerState): void => undefined,
    refresh: (_instanceId: string): void => undefined,
  }
  const listSessions = vi.fn((listParams: { instance: IInstance }) => {
    return Promise.resolve([{ name: `${listParams.instance.id}-${state.sessionName}` }])
  })
  const unsubscribeInstances = vi.fn()
  const service = new TrayService({
    appTitle: 'test',
    controlModeService: {
      isHealthy: (healthParams: { instanceId: string }) => {
        return state.healthyIds.has(healthParams.instanceId)
      },
      onRefresh: (refreshParams: { callback: (instanceId: string) => void }) => {
        listeners.refresh = refreshParams.callback

        return vi.fn()
      },
    } as unknown as ControlModeService,
    isDev: false,
    onActivateSession: vi.fn(),
    onFocusWindow: vi.fn(),
    onSessionSwitched: vi.fn(),
    powerStateService: {
      getState: () => {
        return state.powerState
      },
      onChange: (changeParams: { callback: (powerState: IPowerState) => void }) => {
        listeners.power = changeParams.callback

        return vi.fn()
      },
    } as unknown as PowerStateService,
    ptyService: {} as unknown as PtyService,
    settingsRepo: {
      getInstances: () => {
        return state.instances
      },
      onInstancesChange: (changeParams: { callback: () => void }) => {
        listeners.instances = changeParams.callback

        return unsubscribeInstances
      },
    } as unknown as SettingsRepo,
    tmuxService: { listSessions } as unknown as TmuxService,
  })
  const toQueriedIds = (): string[] => {
    return listSessions.mock.calls.map(([listParams]) => {
      return listParams.instance.id
    })
  }
  const changePower = (powerState: IPowerState): void => {
    state.powerState = powerState
    listeners.power(powerState)
  }

  service.start()
  await vi.advanceTimersByTimeAsync(0)

  return { changePower, listSessions, listeners, service, state, toQueriedIds, unsubscribeInstances }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('the menu is rebuilt only when its content changes', async () => {
  const { listeners, state } = await toTray()

  expect(Menu.buildFromTemplate).toHaveBeenCalledTimes(2)

  listeners.refresh('a')
  await vi.advanceTimersByTimeAsync(250)

  expect(Menu.buildFromTemplate).toHaveBeenCalledTimes(2)

  state.sessionName = 'other'
  listeners.refresh('a')
  await vi.advanceTimersByTimeAsync(250)

  expect(Menu.buildFromTemplate).toHaveBeenCalledTimes(3)
  expect(setContextMenu).toHaveBeenCalledTimes(3)
})

test('a restart sets the menu again', async () => {
  const { service } = await toTray()

  service.stop()
  service.start()
  await vi.advanceTimersByTimeAsync(0)

  expect(setContextMenu).toHaveBeenCalledTimes(4)
})

test('a safety tick queries only unhealthy instances', async () => {
  const { toQueriedIds } = await toTray({ healthyIds: ['a'] })

  await vi.advanceTimersByTimeAsync(30250)

  expect(toQueriedIds()).toEqual(['a', 'b', 'b'])
})

test('an event queries only the named instance', async () => {
  const { listeners, toQueriedIds } = await toTray({ healthyIds: [] })

  listeners.refresh('a')
  await vi.advanceTimersByTimeAsync(250)

  expect(toQueriedIds()).toEqual(['a', 'b', 'a'])
})

test('requests made during the debounce and during a running refresh are kept', async () => {
  const { listSessions, listeners, toQueriedIds } = await toTray()
  const pending = { resolve: (_sessions: { name: string }[]): void => undefined }

  listSessions.mockImplementationOnce(() => {
    return new Promise((resolve) => {
      pending.resolve = resolve
    })
  })
  listeners.refresh('a')
  await vi.advanceTimersByTimeAsync(250)
  listeners.refresh('b')
  listeners.refresh('a')
  await vi.advanceTimersByTimeAsync(1000)

  expect(toQueriedIds()).toEqual(['a', 'b', 'a'])

  pending.resolve([])
  await vi.advanceTimersByTimeAsync(250)

  expect(toQueriedIds()).toEqual(['a', 'b', 'a', 'a', 'b'])
})

test('pause stops the ticks and resume refreshes all instances once', async () => {
  const { changePower, toQueriedIds } = await toTray()

  changePower({ isOnBattery: false, isPaused: true })
  await vi.advanceTimersByTimeAsync(120000)

  expect(vi.getTimerCount()).toBe(0)

  changePower({ isOnBattery: false, isPaused: false })
  await vi.advanceTimersByTimeAsync(250)

  expect(toQueriedIds()).toEqual(['a', 'b', 'a', 'b'])
  expect(vi.getTimerCount()).toBe(1)
})

test('on battery the safety tick runs every 60 s', async () => {
  const { changePower, toQueriedIds } = await toTray({ healthyIds: [] })

  changePower({ isOnBattery: true, isPaused: false })
  await vi.advanceTimersByTimeAsync(59999)

  expect(toQueriedIds()).toHaveLength(2)

  await vi.advanceTimersByTimeAsync(251)

  expect(toQueriedIds()).toHaveLength(4)
})

test('an instance edit reaches the menu using cached sessions', async () => {
  const { listeners, service, state, toQueriedIds, unsubscribeInstances } = await toTray()

  state.instances = [...state.instances, { id: 'c', label: 'C', type: 'local' }]
  listeners.instances()
  await vi.advanceTimersByTimeAsync(250)

  expect(toQueriedIds()).toEqual(['a', 'b', 'c'])
  expect(setContextMenu).toHaveBeenCalledTimes(3)

  service.stop()

  expect(unsubscribeInstances).toHaveBeenCalledTimes(1)
})

test('a failed query is retried on the next tick, even for a healthy instance', async () => {
  const { listSessions, listeners, toQueriedIds } = await toTray()

  listSessions.mockRejectedValueOnce(new Error('unreachable'))
  listeners.refresh('a')
  await vi.advanceTimersByTimeAsync(250)

  expect(setContextMenu).toHaveBeenCalledTimes(3)

  await vi.advanceTimersByTimeAsync(30250)

  expect(toQueriedIds()).toEqual(['a', 'b', 'a', 'a'])
  expect(setContextMenu).toHaveBeenCalledTimes(4)
})

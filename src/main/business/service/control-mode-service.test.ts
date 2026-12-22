// Covers: ControlModeService.restartUnhealthy and the refresh after a connect or a process end; contract.yaml cannot express timers or child processes.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { type SettingsRepo } from '#src/main/business/repo/settings-repo'
import { ControlModeService } from '#src/main/business/service/control-mode-service'
import { type TmuxService } from '#src/main/business/service/tmux-service'

vi.mock('node:child_process', async (importOriginal) => {
  return { ...(await importOriginal<object>()), spawn: vi.fn() }
})

const toProc = () => {
  return Object.assign(new EventEmitter(), { exitCode: null, kill: vi.fn(), stdout: new EventEmitter() })
}

const toService = () => {
  const listSessions = vi.fn().mockResolvedValue([{ name: 'main' }])
  const settingsRepo = {
    getInstances: () => {
      return [{ id: 'local', label: 'Local', type: 'local' }]
    },
  } as unknown as SettingsRepo
  const service = new ControlModeService({ settingsRepo, tmuxService: { listSessions } as unknown as TmuxService })

  return { listSessions, service }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(spawn).mockImplementation(() => {
    return toProc() as unknown as ReturnType<typeof spawn>
  })
})

afterEach(() => {
  vi.useRealTimers()
})

test('restartUnhealthy connects at once and resets the backoff', async () => {
  const { listSessions, service } = toService()

  listSessions.mockResolvedValue([])
  service.start({ instanceId: 'local' })
  await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000)

  expect(listSessions).toHaveBeenCalledTimes(4)

  service.restartUnhealthy()
  await vi.advanceTimersByTimeAsync(0)

  expect(listSessions).toHaveBeenCalledTimes(5)

  await vi.advanceTimersByTimeAsync(1000)

  expect(listSessions).toHaveBeenCalledTimes(6)
  service.stopAll()
})

test('restartUnhealthy does not start a second connect while one is in progress', async () => {
  const { listSessions, service } = toService()

  listSessions.mockReturnValue(new Promise(() => undefined))
  service.start({ instanceId: 'local' })
  service.restartUnhealthy()
  await vi.advanceTimersByTimeAsync(0)

  expect(listSessions).toHaveBeenCalledTimes(1)
  service.stopAll()
})

test('restartUnhealthy leaves a healthy connection alone', async () => {
  const { service } = toService()

  service.start({ instanceId: 'local' })
  await vi.advanceTimersByTimeAsync(0)
  service.restartUnhealthy()
  await vi.advanceTimersByTimeAsync(0)

  expect(spawn).toHaveBeenCalledTimes(1)
  service.stopAll()
})

test('a reconnect emits one refresh for that instance after the one for the lost process', async () => {
  const { service } = toService()
  const callback = vi.fn()

  service.start({ instanceId: 'local' })
  await vi.advanceTimersByTimeAsync(10000)
  service.onRefresh({ callback })
  vi.mocked(spawn).mock.results[0]?.value.emit('exit')
  await vi.advanceTimersByTimeAsync(500)

  expect(spawn).toHaveBeenCalledTimes(1)
  expect(callback.mock.calls).toEqual([['local']])

  await vi.advanceTimersByTimeAsync(5000)

  expect(spawn).toHaveBeenCalledTimes(2)
  expect(callback.mock.calls).toEqual([['local'], ['local']])
  service.stopAll()
})

test('a child that exits at once emits no refresh', async () => {
  const { service } = toService()
  const callback = vi.fn()

  vi.mocked(spawn).mockImplementation(() => {
    const proc = toProc()

    setTimeout(() => {
      proc.emit('exit')
    }, 10)

    return proc as unknown as ReturnType<typeof spawn>
  })
  service.onRefresh({ callback })
  service.start({ instanceId: 'local' })
  await vi.advanceTimersByTimeAsync(10000)

  expect(vi.mocked(spawn).mock.calls.length).toBeGreaterThan(1)
  expect(callback).not.toHaveBeenCalled()
  service.stopAll()
})

const toConnected = async () => {
  const { listSessions, service } = toService()
  const callback = vi.fn()

  service.start({ instanceId: 'local' })
  await vi.advanceTimersByTimeAsync(250)
  service.onRefresh({ callback })
  const proc = vi.mocked(spawn).mock.results[0]?.value

  return { callback, listSessions, proc, service }
}

test('the end of a long lived child emits one refresh, even when no session is left', async () => {
  const { callback, listSessions, proc, service } = await toConnected()

  listSessions.mockResolvedValue([])
  await vi.advanceTimersByTimeAsync(10000)
  proc.emit('exit')
  await vi.advanceTimersByTimeAsync(60000)

  expect(callback.mock.calls).toEqual([['local']])
  service.stopAll()
})

test('a child that exits right after a tmux notification still emits the refresh', async () => {
  const { callback, listSessions, proc, service } = await toConnected()

  listSessions.mockResolvedValue([])
  proc.stdout.emit('data', Buffer.from('%sessions-changed\n'))
  proc.emit('exit')
  await vi.advanceTimersByTimeAsync(60000)

  expect(callback.mock.calls).toEqual([['local']])
  service.stopAll()
})

test('stop emits nothing, also with a notification pending', async () => {
  const { callback, proc, service } = await toConnected()

  await vi.advanceTimersByTimeAsync(10000)
  proc.stdout.emit('data', Buffer.from('%sessions-changed\n'))
  service.stop({ instanceId: 'local' })
  proc.emit('exit')
  await vi.advanceTimersByTimeAsync(60000)

  expect(callback).not.toHaveBeenCalled()
})

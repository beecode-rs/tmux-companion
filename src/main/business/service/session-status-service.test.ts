// Supplements: the bell, idle, working and finished memory of
// SessionStatusService, which needs the clock and the TmuxService,
// ProcessService and SettingsRepo boundaries faked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { type SettingsRepo } from '#src/main/business/repo/settings-repo'
import { type ProcessService } from '#src/main/business/service/process-service'
import { SessionStatusService } from '#src/main/business/service/session-status-service'
import { type TmuxService } from '#src/main/business/service/tmux-service'
import { type IInstance } from '#src/shared/instance-model'
import { type ISessionInfo, type ISessionStatus } from '#src/shared/session-model'
import { type IAppSettings } from '#src/shared/settings-model'

const INSTANCE: IInstance = { id: 'i1', label: 'Local', type: 'local' }

const OTHER_INSTANCE: IInstance = { id: 'i2', label: 'Remote', type: 'ssh' }

const PANE_PID = 4101

const START_AT_MS = 1_700_000_000_000

const IDLE_MS = 5 * 60 * 1000

const PULSE_MS = 15 * 1000

const POLL_MS = 2000

const PROCESS_TREE_TTL_MS = 10 * 1000

const WORKING_MS = 60 * 1000

const toSessionInfo = (params: Partial<ISessionInfo> = {}): ISessionInfo => {
  return {
    active: false,
    hasBell: false,
    hasForegroundCommand: false,
    isAttachedByApp: false,
    isAttachedElsewhere: false,
    lastOutputAtMs: START_AT_MS,
    name: 's01',
    panePids: [PANE_PID],
    windows: 1,
    ...params,
  }
}

class MemorySettingsRepoStub {
  settings: IAppSettings = {
    confirmBeforeKill: false,
    ghosttyThemeImport: false,
    hotkeyAccelerator: 'CommandOrControl+Alt+T',
    hotkeyEnabled: true,
    launchTemplates: {},
    selectedTerminal: null,
    sessionBellPulseMs: PULSE_MS,
    sessionIdleMs: IDLE_MS,
    sessionWorkingMs: WORKING_MS,
  }

  getSettings(): IAppSettings {
    return { ...this.settings }
  }
}

class FakeProcessService {
  listParentPidsCalls = 0

  error: Error | null = null

  parentPids: number[] = []

  async listParentPids(): Promise<number[]> {
    this.listParentPidsCalls += 1

    if (this.error !== null) {
      throw this.error
    }

    return [...this.parentPids]
  }
}

class FakeTmuxService {
  sessionsByInstanceId: Record<string, ISessionInfo[]> = {}

  async listSessions(params: { instance: IInstance }): Promise<ISessionInfo[]> {
    return [...(this.sessionsByInstanceId[params.instance.id] ?? [])]
  }
}

const toHarness = (): {
  processService: FakeProcessService
  service: SessionStatusService
  settingsRepo: MemorySettingsRepoStub
  tmuxService: FakeTmuxService
} => {
  const tmuxService = new FakeTmuxService()
  const processService = new FakeProcessService()
  const settingsRepo = new MemorySettingsRepoStub()
  const service = new SessionStatusService({
    processService: processService as unknown as ProcessService,
    settingsRepo: settingsRepo as unknown as SettingsRepo,
    tmuxService: tmuxService as unknown as TmuxService,
  })

  return { processService, service, settingsRepo, tmuxService }
}

const listFirst = async (params: {
  instance?: IInstance
  openSessionName?: string
  service: SessionStatusService
}): Promise<ISessionStatus> => {
  const statuses = await params.service.listSessions({
    clientTty: null,
    instance: params.instance ?? INSTANCE,
    openSessionName: params.openSessionName,
  })
  const status = statuses[0]

  if (status === undefined) {
    throw new Error('expected at least one session status')
  }

  return status
}

const setSessions = (params: {
  instance?: IInstance
  sessions: ISessionInfo[]
  tmuxService: FakeTmuxService
}): void => {
  params.tmuxService.sessionsByInstanceId[(params.instance ?? INSTANCE).id] = params.sessions
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START_AT_MS)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('a session becomes idle once the idle timeout passed without new output', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  expect((await listFirst({ service })).isIdle).toBe(false)

  vi.setSystemTime(START_AT_MS + IDLE_MS - 1)

  expect((await listFirst({ service })).isIdle).toBe(false)

  vi.setSystemTime(START_AT_MS + IDLE_MS)

  expect((await listFirst({ service })).isIdle).toBe(true)
})

test('new output wakes an idle session and restarts its idle timeout', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  vi.setSystemTime(START_AT_MS + IDLE_MS)

  expect((await listFirst({ service })).isIdle).toBe(true)

  const outputAtMs = START_AT_MS + IDLE_MS + POLL_MS
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: outputAtMs })], tmuxService })
  vi.setSystemTime(outputAtMs + POLL_MS)

  expect((await listFirst({ service })).isIdle).toBe(false)

  vi.setSystemTime(outputAtMs + POLL_MS + IDLE_MS)

  expect((await listFirst({ service })).isIdle).toBe(true)
})

test('output timestamps of a remote clock that runs ahead never hold off idle', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: START_AT_MS + 10 * 60 * 1000 })], tmuxService })

  expect((await listFirst({ service })).isIdle).toBe(false)

  vi.setSystemTime(START_AT_MS + IDLE_MS)

  expect((await listFirst({ service })).isIdle).toBe(true)
})

test('a session with a process under its shell is running and never goes idle', async () => {
  const { processService, service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  processService.parentPids = [1, 900, PANE_PID]

  const runningStatus = await listFirst({ service })

  expect(runningStatus.isRunning).toBe(true)
  expect(runningStatus.isIdle).toBe(false)

  vi.setSystemTime(START_AT_MS + IDLE_MS + 1)

  const silentStatus = await listFirst({ service })

  expect(silentStatus.isIdle).toBe(false)
  expect(silentStatus.isWorking).toBe(false)
})

test('a session whose shell has no child process is not running', async () => {
  const { processService, service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  processService.parentPids = [1, 900, PANE_PID + 1]

  expect((await listFirst({ service })).isRunning).toBe(false)

  vi.setSystemTime(START_AT_MS + IDLE_MS)

  expect((await listFirst({ service })).isIdle).toBe(true)
})

test('the process tree is sampled at most every ten seconds per instance', async () => {
  const { processService, service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  setSessions({ instance: OTHER_INSTANCE, sessions: [toSessionInfo()], tmuxService })

  await listFirst({ service })
  await listFirst({ service })
  await listFirst({ service })

  expect(processService.listParentPidsCalls).toBe(1)

  await listFirst({ instance: OTHER_INSTANCE, service })

  expect(processService.listParentPidsCalls).toBe(2)

  vi.setSystemTime(START_AT_MS + PROCESS_TREE_TTL_MS)

  await listFirst({ service })

  expect(processService.listParentPidsCalls).toBe(3)
})

test('a failed process lookup counts as nothing running and is retried later', async () => {
  const { processService, service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  processService.error = new Error('ps: command not found')

  expect((await listFirst({ service })).isRunning).toBe(false)

  await listFirst({ service })

  expect(processService.listParentPidsCalls).toBe(1)

  processService.error = null
  processService.parentPids = [PANE_PID]
  vi.setSystemTime(START_AT_MS + PROCESS_TREE_TTL_MS)

  expect((await listFirst({ service })).isRunning).toBe(true)
  expect(processService.listParentPidsCalls).toBe(2)
})

test('a bell pulses from the moment its flag rises and stops after the configured duration', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  expect((await listFirst({ service })).isBellActive).toBe(false)

  const bellSeenAtMs = START_AT_MS + POLL_MS
  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(bellSeenAtMs)

  expect((await listFirst({ service })).isBellActive).toBe(true)

  vi.setSystemTime(bellSeenAtMs + PULSE_MS - 1)

  expect((await listFirst({ service })).isBellActive).toBe(true)

  vi.setSystemTime(bellSeenAtMs + PULSE_MS)

  expect((await listFirst({ service })).isBellActive).toBe(false)

  vi.setSystemTime(bellSeenAtMs + PULSE_MS + 60 * 1000)

  expect((await listFirst({ service })).isBellActive).toBe(false)
})

test('a cleared bell flag arms the next ring', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })

  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(START_AT_MS + POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(true)

  setSessions({ sessions: [toSessionInfo()], tmuxService })
  vi.setSystemTime(START_AT_MS + 2 * POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(false)

  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(START_AT_MS + 3 * POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(true)
})

test('a bell that rang before the first look does not pulse', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })

  expect((await listFirst({ service })).isBellActive).toBe(false)

  vi.setSystemTime(START_AT_MS + POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(false)
})

test('a session that left and came back is looked at afresh', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })

  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(START_AT_MS + POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(true)

  setSessions({ sessions: [], tmuxService })
  await service.listSessions({ clientTty: null, instance: INSTANCE })

  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(START_AT_MS + 2 * POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(false)
})

test('each instance keeps its own memory', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  setSessions({ instance: OTHER_INSTANCE, sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })
  await listFirst({ instance: OTHER_INSTANCE, service })

  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(START_AT_MS + POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(true)
  expect((await listFirst({ instance: OTHER_INSTANCE, service })).isBellActive).toBe(false)
})

test('removeInstance forgets what was seen', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })

  setSessions({ sessions: [toSessionInfo({ hasBell: true })], tmuxService })
  vi.setSystemTime(START_AT_MS + POLL_MS)

  expect((await listFirst({ service })).isBellActive).toBe(true)

  service.removeInstance({ instanceId: INSTANCE.id })

  expect((await listFirst({ service })).isBellActive).toBe(false)
})

test('the idle timeout is read from the settings on every listing', async () => {
  const { service, settingsRepo, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  settingsRepo.settings = { ...settingsRepo.settings, sessionIdleMs: 1000 }

  vi.setSystemTime(START_AT_MS + 999)

  expect((await listFirst({ service })).isIdle).toBe(false)

  vi.setSystemTime(START_AT_MS + 1000)

  expect((await listFirst({ service })).isIdle).toBe(true)
})

test('fresh output pulses a session with a running process, then it goes steady', async () => {
  const { processService, service, tmuxService } = toHarness()
  processService.parentPids = [PANE_PID]
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  expect((await listFirst({ service })).isWorking).toBe(true)

  vi.setSystemTime(START_AT_MS + WORKING_MS - 1)

  expect((await listFirst({ service })).isWorking).toBe(true)

  vi.setSystemTime(START_AT_MS + WORKING_MS)

  const steadyStatus = await listFirst({ service })

  expect(steadyStatus.isWorking).toBe(false)
  expect(steadyStatus.isIdle).toBe(false)

  const outputAtMs = START_AT_MS + WORKING_MS + POLL_MS
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: outputAtMs })], tmuxService })
  vi.setSystemTime(outputAtMs + POLL_MS)

  expect((await listFirst({ service })).isWorking).toBe(true)
})

test('the working window is read from the settings on every listing', async () => {
  const { processService, service, settingsRepo, tmuxService } = toHarness()
  processService.parentPids = [PANE_PID]
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  settingsRepo.settings = { ...settingsRepo.settings, sessionWorkingMs: 1000 }

  vi.setSystemTime(START_AT_MS + 999)

  expect((await listFirst({ service })).isWorking).toBe(true)

  vi.setSystemTime(START_AT_MS + 1000)

  expect((await listFirst({ service })).isWorking).toBe(false)
})

test('a session that worked and then went quiet is marked finished until it is opened', async () => {
  const { processService, service, tmuxService } = toHarness()
  processService.parentPids = [PANE_PID]
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  expect((await listFirst({ service })).isFinished).toBe(false)

  const lastOutputAtMs = START_AT_MS + 5 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs })], tmuxService })
  vi.setSystemTime(lastOutputAtMs + 1000)

  expect((await listFirst({ service })).isFinished).toBe(false)

  vi.setSystemTime(lastOutputAtMs + WORKING_MS)

  const finishedStatus = await listFirst({ service })

  expect(finishedStatus.isFinished).toBe(true)
  expect(finishedStatus.isWorking).toBe(false)

  processService.parentPids = []
  vi.setSystemTime(lastOutputAtMs + WORKING_MS + 60 * 60 * 1000)

  const muchLaterStatus = await listFirst({ service })

  expect(muchLaterStatus.isFinished).toBe(true)
  expect(muchLaterStatus.isIdle).toBe(true)

  expect((await listFirst({ openSessionName: 's01', service })).isFinished).toBe(false)
  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('a short burst of output does not mark a session finished', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })

  vi.setSystemTime(START_AT_MS + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('a session quiet from the first look is never marked finished', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  vi.setSystemTime(START_AT_MS + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)

  vi.setSystemTime(START_AT_MS + WORKING_MS + POLL_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('a session is never marked finished while it is open in the app', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ openSessionName: 's01', service })

  const lastOutputAtMs = START_AT_MS + 5 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs })], tmuxService })
  vi.setSystemTime(lastOutputAtMs + 1000)
  await listFirst({ openSessionName: 's01', service })

  vi.setSystemTime(lastOutputAtMs + WORKING_MS)

  expect((await listFirst({ openSessionName: 's01', service })).isFinished).toBe(false)
  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('new work clears the finished mark and the next quiet period sets it again', async () => {
  const { processService, service, tmuxService } = toHarness()
  processService.parentPids = [PANE_PID]
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })

  const firstOutputAtMs = START_AT_MS + 5 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: firstOutputAtMs })], tmuxService })
  vi.setSystemTime(firstOutputAtMs + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(true)

  const secondOutputAtMs = firstOutputAtMs + WORKING_MS + 2 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: secondOutputAtMs })], tmuxService })
  vi.setSystemTime(secondOutputAtMs + 1000)

  const workingAgainStatus = await listFirst({ service })

  expect(workingAgainStatus.isFinished).toBe(false)
  expect(workingAgainStatus.isWorking).toBe(true)

  const thirdOutputAtMs = secondOutputAtMs + 3 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: thirdOutputAtMs })], tmuxService })
  vi.setSystemTime(thirdOutputAtMs + 1000)
  await listFirst({ service })

  vi.setSystemTime(thirdOutputAtMs + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(true)
})

test('work that started and ended between two samples is marked finished until it is opened', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })
  vi.setSystemTime(START_AT_MS + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)

  const lastOutputAtMs = START_AT_MS + 2 * WORKING_MS
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs })], tmuxService })
  vi.setSystemTime(lastOutputAtMs + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(true)
  expect((await listFirst({ service })).isFinished).toBe(true)
  expect((await listFirst({ openSessionName: 's01', service })).isFinished).toBe(false)
  expect((await listFirst({ service })).isFinished).toBe(false)
  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('output that first shows up at the very first sample is not marked finished', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  vi.setSystemTime(START_AT_MS + 2 * WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('output missed since the session was last seen open does not mark it finished', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  vi.setSystemTime(START_AT_MS + WORKING_MS)
  await listFirst({ openSessionName: 's01', service })

  const lastOutputAtMs = START_AT_MS + WORKING_MS + POLL_MS
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs })], tmuxService })
  vi.setSystemTime(lastOutputAtMs + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)
  expect((await listFirst({ service })).isFinished).toBe(false)
})

test('the status carries every tmux fact of the session', async () => {
  const { service, tmuxService } = toHarness()
  const sessionInfo = toSessionInfo({ isAttachedElsewhere: true, name: 'turnstone' })
  setSessions({ sessions: [sessionInfo], tmuxService })

  expect(await listFirst({ service })).toEqual({
    ...sessionInfo,
    isBellActive: false,
    isFinished: false,
    isIdle: false,
    isRunning: false,
    isWorking: false,
  })
})

test('output of a session with nothing running never makes it working', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })

  expect((await listFirst({ service })).isWorking).toBe(false)

  const redrawnAtMs = START_AT_MS + POLL_MS
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: redrawnAtMs })], tmuxService })
  vi.setSystemTime(redrawnAtMs)

  const redrawnStatus = await listFirst({ service })

  expect(redrawnStatus.isWorking).toBe(false)
  expect(redrawnStatus.isRunning).toBe(false)
  expect(redrawnStatus.isFinished).toBe(false)
})

test('a foreground command counts as running without a child process', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo({ hasForegroundCommand: true })], tmuxService })

  const status = await listFirst({ service })

  expect(status.isRunning).toBe(true)
  expect(status.isWorking).toBe(true)
})

test('a session is marked finished as soon as its process ends, until it is opened', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo({ hasForegroundCommand: true })], tmuxService })
  await listFirst({ service })

  const lastOutputAtMs = START_AT_MS + 5 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs })], tmuxService })
  vi.setSystemTime(lastOutputAtMs)

  const endedStatus = await listFirst({ service })

  expect(endedStatus.isFinished).toBe(true)
  expect(endedStatus.isWorking).toBe(false)

  vi.setSystemTime(lastOutputAtMs + POLL_MS)

  expect((await listFirst({ service })).isFinished).toBe(true)

  vi.setSystemTime(lastOutputAtMs + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(true)
  expect((await listFirst({ openSessionName: 's01', service })).isFinished).toBe(false)
})

test('prompt redraws spread over time never mark a session finished', async () => {
  const { service, tmuxService } = toHarness()
  setSessions({ sessions: [toSessionInfo()], tmuxService })
  await listFirst({ service })

  const redrawnAtMs = START_AT_MS + 5 * 1000
  setSessions({ sessions: [toSessionInfo({ lastOutputAtMs: redrawnAtMs })], tmuxService })
  vi.setSystemTime(redrawnAtMs)
  await listFirst({ service })

  vi.setSystemTime(redrawnAtMs + WORKING_MS)

  expect((await listFirst({ service })).isFinished).toBe(false)
})

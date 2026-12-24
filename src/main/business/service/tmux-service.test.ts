// Supplements: new-session start-path resolution and the one-invocation
// session snapshot, which need the executor boundary faked (real executors
// spawn tmux/ssh subprocesses).
import { beforeEach, expect, test, vi } from 'vitest'

import { TmuxService } from '#src/main/business/service/tmux-service'
import { executorFactory, type IExecutor } from '#src/main/exec/executor'
import { type IExecFileResult } from '#src/main/util/exec-file-util'
import { type IInstance } from '#src/shared/instance-model'

const LOCAL_INSTANCE: IInstance = { id: 'i1', label: 'Local', type: 'local' }

const SNAPSHOT_ARGS = [
  'list-sessions',
  '-F',
  'S\t#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_last_attached}',
  ';',
  'list-panes',
  '-a',
  '-F',
  'P\t#{session_name}\t#{window_activity}\t#{window_bell_flag}\t#{pane_pid}\t#{pane_dead}\t#{pane_current_command}',
  ';',
  'list-clients',
  '-F',
  'C\t#{client_tty}\t#{client_session}\t#{client_activity}',
]

const SNAPSHOT_STDOUT = [
  'S\ts-01\t2\t1\t1700000002',
  'S\ts-02\t1\t0\t1700000000',
  'P\ts-01\t1700000002\t0\t4101\t0\tzsh',
  'P\ts-01\t1700000050\t1\t4102\t1\tzsh',
  'C\t/dev/ttys001\ts-01\t1700000099',
  'C\t/dev/ttys002\ts-02\t1700000050',
].join('\n')

const toFailedResult = (params: { code: number; stderr: string }): IExecFileResult => {
  return { code: params.code, stderr: params.stderr, stdout: '' }
}

const toSuccessResult = (): IExecFileResult => {
  return { code: 0, stderr: '', stdout: '' }
}

class FakeExecutor implements IExecutor {
  readonly runCalls: string[][] = []

  readHomePathCalls = 0

  homePath: string | Error = '/Users/test'

  resultsByCommand: Record<string, IExecFileResult> = {}

  async readHomePath(): Promise<string> {
    this.readHomePathCalls += 1

    if (this.homePath instanceof Error) {
      throw this.homePath
    }

    return this.homePath
  }

  async run(args: string[]): Promise<IExecFileResult> {
    this.runCalls.push(args)

    return this.resultsByCommand[args[0] ?? ''] ?? toSuccessResult()
  }

  async runCommand(args: string[]): Promise<IExecFileResult> {
    this.runCalls.push(args)

    return this.resultsByCommand[args[0] ?? ''] ?? toSuccessResult()
  }
}

const toHarness = (params: { executor: FakeExecutor }): { service: TmuxService } => {
  vi.spyOn(executorFactory, 'create').mockReturnValue(params.executor)

  return { service: new TmuxService() }
}

const toNewSessionArgs = (executor: FakeExecutor): string[] => {
  const args = executor.runCalls[0]

  if (args === undefined) {
    throw new Error('expected the new-session tmux command to run')
  }

  return args
}

const toSnapshotExecutor = (params: { result: IExecFileResult }): FakeExecutor => {
  const executor = new FakeExecutor()
  executor.resultsByCommand['list-sessions'] = params.result

  return executor
}

beforeEach(() => {
  vi.restoreAllMocks()
})

test('listSessions reads sessions, windows and clients in one tmux invocation', async () => {
  const executor = toSnapshotExecutor({ result: { code: 0, stderr: '', stdout: `${SNAPSHOT_STDOUT}\n` } })
  const { service } = toHarness({ executor })

  const sessions = await service.listSessions({ clientTty: '/dev/ttys001', instance: LOCAL_INSTANCE })

  expect(executor.runCalls).toEqual([SNAPSHOT_ARGS])
  expect(sessions).toEqual([
    {
      active: true,
      hasBell: true,
      hasForegroundCommand: false,
      isAttachedByApp: true,
      isAttachedElsewhere: false,
      lastOutputAtMs: 1700000050000,
      name: 's-01',
      panePids: [4101],
      windows: 2,
    },
    {
      active: false,
      hasBell: false,
      hasForegroundCommand: false,
      isAttachedByApp: false,
      isAttachedElsewhere: true,
      lastOutputAtMs: 0,
      name: 's-02',
      panePids: [],
      windows: 1,
    },
  ])
})

test('listClients returns the client rows of the same invocation', async () => {
  const executor = toSnapshotExecutor({ result: { code: 0, stderr: '', stdout: `${SNAPSHOT_STDOUT}\n` } })
  const { service } = toHarness({ executor })

  const clients = await service.listClients({ instance: LOCAL_INSTANCE })

  expect(executor.runCalls).toEqual([SNAPSHOT_ARGS])
  expect(clients).toEqual([
    { activity: 1700000099, session: 's-01', tty: '/dev/ttys001' },
    { activity: 1700000050, session: 's-02', tty: '/dev/ttys002' },
  ])
})

test('listSessions returns no sessions when no tmux server is running', async () => {
  const executor = toSnapshotExecutor({
    result: toFailedResult({ code: 1, stderr: 'no server running on /tmp/tmux-501/default' }),
  })
  const { service } = toHarness({ executor })

  expect(await service.listSessions({ instance: LOCAL_INSTANCE })).toEqual([])
})

test('listSessions returns no sessions on a live server that has none left', async () => {
  const executor = toSnapshotExecutor({ result: toFailedResult({ code: 1, stderr: 'no current target' }) })
  const { service } = toHarness({ executor })

  expect(await service.listSessions({ instance: LOCAL_INSTANCE })).toEqual([])
})

test('listSessions surfaces an ssh failure instead of an empty list', async () => {
  const executor = toSnapshotExecutor({
    result: toFailedResult({ code: 255, stderr: 'ssh: connect to host box.io port 22: Connection refused' }),
  })
  const { service } = toHarness({ executor })

  await expect(service.listSessions({ instance: LOCAL_INSTANCE })).rejects.toThrow(
    'ssh: connect to host box.io port 22: Connection refused',
  )
})

test('createSession picks the next free name from the snapshot session rows', async () => {
  const executor = toSnapshotExecutor({ result: { code: 0, stderr: '', stdout: `${SNAPSHOT_STDOUT}\n` } })
  const { service } = toHarness({ executor })

  const name = await service.createSession({ instance: LOCAL_INSTANCE })

  expect(name).toBe('s-03')
  expect(executor.runCalls).toEqual([SNAPSHOT_ARGS, ['new-session', '-d', '-s', 's-03', '-c', '/Users/test']])
})

test('createSession starts a new session in the login user home directory', async () => {
  const executor = new FakeExecutor()
  const { service } = toHarness({ executor })

  const name = await service.createSession({ instance: LOCAL_INSTANCE, name: 's-02' })

  expect(name).toBe('s-02')
  expect(toNewSessionArgs(executor)).toEqual(['new-session', '-d', '-s', 's-02', '-c', '/Users/test'])
})

test('createSession keeps an explicit start path without a home lookup', async () => {
  const executor = new FakeExecutor()
  const { service } = toHarness({ executor })

  await service.createSession({ instance: LOCAL_INSTANCE, name: 's-02', startPath: '/srv/app' })

  expect(toNewSessionArgs(executor)).toEqual(['new-session', '-d', '-s', 's-02', '-c', '/srv/app'])
  expect(executor.readHomePathCalls).toBe(0)
})

test('createSession trims the resolved home path', async () => {
  const executor = new FakeExecutor()
  executor.homePath = '/home/remote-user\n'
  const { service } = toHarness({ executor })

  await service.createSession({ instance: LOCAL_INSTANCE, name: 's-02' })

  expect(toNewSessionArgs(executor)).toEqual(['new-session', '-d', '-s', 's-02', '-c', '/home/remote-user'])
})

test('createSession falls back to the tmux server directory when the home lookup fails', async () => {
  const executor = new FakeExecutor()
  executor.homePath = new Error('ssh: connect to host box.io port 22: Operation timed out')
  const { service } = toHarness({ executor })

  await service.createSession({ instance: LOCAL_INSTANCE, name: 's-02' })

  expect(toNewSessionArgs(executor)).toEqual(['new-session', '-d', '-s', 's-02'])
})

test('createSession falls back to the tmux server directory when the home path resolves empty', async () => {
  const executor = new FakeExecutor()
  executor.homePath = '\n'
  const { service } = toHarness({ executor })

  await service.createSession({ instance: LOCAL_INSTANCE, name: 's-02' })

  expect(toNewSessionArgs(executor)).toEqual(['new-session', '-d', '-s', 's-02'])
})

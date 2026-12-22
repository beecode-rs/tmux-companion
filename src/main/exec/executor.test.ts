// Vitest fallback: asserts what the executors hand to the process boundary.
import { type MockInstance, beforeEach, expect, test, vi } from 'vitest'

import { LocalExecutor } from '#src/main/exec/local-executor'
import { SshExecutor } from '#src/main/exec/ssh-executor'
import { ExecFileUtil } from '#src/main/util/exec-file-util'

const toResultSpy = (): MockInstance<ExecFileUtil['toResult']> => {
  return vi.spyOn(ExecFileUtil.prototype, 'toResult').mockResolvedValue({ code: 0, stderr: '', stdout: '' })
}

beforeEach(() => {
  vi.restoreAllMocks()
})

test('LocalExecutor bounds run and runCommand to 5 s by default', async () => {
  const spy = toResultSpy()

  await new LocalExecutor().run(['list-sessions'])
  await new LocalExecutor().runCommand(['ps', '-A'])

  expect(spy.mock.calls).toEqual([
    [{ args: ['list-sessions'], file: 'tmux', timeoutMs: 5000 }],
    [{ args: ['-A'], file: 'ps', timeoutMs: 5000 }],
  ])
})

test('LocalExecutor accepts a per call timeout', async () => {
  const spy = toResultSpy()

  await new LocalExecutor().run(['list-sessions'], { timeoutMs: 100 })
  await new LocalExecutor().runCommand(['ps'], { timeoutMs: 200 })

  expect(
    spy.mock.calls.map(([params]) => {
      return params.timeoutMs
    }),
  ).toEqual([100, 200])
})

test('SshExecutor bounds run and runCommand to 15 s by default', async () => {
  const spy = toResultSpy()
  const executor = new SshExecutor({ ssh: { host: 'host.io' } })

  await executor.run(['list-sessions'])
  await executor.runCommand(['ps'])

  expect(
    spy.mock.calls.map(([params]) => {
      return [params.file, params.timeoutMs]
    }),
  ).toEqual([
    ['ssh', 15000],
    ['ssh', 15000],
  ])
})

test('SshExecutor accepts a per call timeout', async () => {
  const spy = toResultSpy()
  const executor = new SshExecutor({ ssh: { host: 'host.io' } })

  await executor.run(['list-sessions'], { timeoutMs: 100 })
  await executor.runCommand(['ps'], { timeoutMs: 200 })

  expect(
    spy.mock.calls.map(([params]) => {
      return params.timeoutMs
    }),
  ).toEqual([100, 200])
})

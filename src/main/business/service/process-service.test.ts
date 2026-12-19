// Supplements: the ps invocation of ProcessService, which needs the executor
// boundary faked (the real executors spawn local or ssh subprocesses).
import { beforeEach, expect, test, vi } from 'vitest'

import { ProcessService } from '#src/main/business/service/process-service'
import { executorFactory, type IExecutor } from '#src/main/exec/executor'
import { type IExecFileResult } from '#src/main/util/exec-file-util'
import { type IInstance } from '#src/shared/instance-model'

const LOCAL_INSTANCE: IInstance = { id: 'i1', label: 'Local', type: 'local' }

class FakeExecutor implements IExecutor {
  readonly runCommandCalls: string[][] = []

  result: IExecFileResult = { code: 0, stderr: '', stdout: '' }

  async readHomePath(): Promise<string> {
    return '/Users/test'
  }

  async run(): Promise<IExecFileResult> {
    return this.result
  }

  async runCommand(args: string[]): Promise<IExecFileResult> {
    this.runCommandCalls.push(args)

    return this.result
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

test('listParentPids runs ps once and parses the parent pids', async () => {
  const executor = new FakeExecutor()
  executor.result = { code: 0, stderr: '', stdout: '    0\n    1\n  776\n' }
  vi.spyOn(executorFactory, 'create').mockReturnValue(executor)

  expect(await new ProcessService().listParentPids({ instance: LOCAL_INSTANCE })).toEqual([1, 776])
  expect(executor.runCommandCalls).toEqual([['ps', '-A', '-o', 'ppid=']])
})

test('listParentPids surfaces a failing ps command', async () => {
  const executor = new FakeExecutor()
  executor.result = { code: 1, stderr: 'ps: unsupported option', stdout: '' }
  vi.spyOn(executorFactory, 'create').mockReturnValue(executor)

  await expect(new ProcessService().listParentPids({ instance: LOCAL_INSTANCE })).rejects.toThrow(
    'ps: unsupported option',
  )
})

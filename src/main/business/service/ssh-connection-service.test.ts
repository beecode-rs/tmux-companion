// Vitest fallback: the process boundary is faked so no ssh subprocess is spawned.
import { type MockInstance, beforeEach, expect, test, vi } from 'vitest'

import { SshConnectionService } from '#src/main/business/service/ssh-connection-service'
import { ExecFileUtil, type IExecFileResult } from '#src/main/util/exec-file-util'

const SSH = { host: 'host.io' }

const TIMED_OUT_RESULT: IExecFileResult = {
  code: 1,
  isTimedOut: true,
  stderr: 'Command timed out after 20 s',
  stdout: '',
}

const toResultSpy = (params: { result: IExecFileResult }): MockInstance<ExecFileUtil['toResult']> => {
  return vi.spyOn(ExecFileUtil.prototype, 'toResult').mockResolvedValue(params.result)
}

beforeEach(() => {
  vi.restoreAllMocks()
})

test('testConnection throws Connection timed out after a 20 s limit', async () => {
  const spy = toResultSpy({ result: TIMED_OUT_RESULT })

  await expect(new SshConnectionService().testConnection({ ssh: SSH })).rejects.toThrow('Connection timed out')
  expect(spy.mock.calls[0]?.[0].timeoutMs).toBe(20000)
})

test('testConnection surfaces the stderr of a failure that is not a timeout', async () => {
  toResultSpy({ result: { code: 255, stderr: 'Permission denied\n', stdout: '' } })

  await expect(new SshConnectionService().testConnection({ ssh: SSH })).rejects.toThrow('Permission denied')
})

test('testConnection reports the remote tmux version', async () => {
  toResultSpy({ result: { code: 0, stderr: '', stdout: 'tmux 3.5a\n' } })

  expect(await new SshConnectionService().testConnection({ ssh: SSH })).toEqual({
    message: 'Connected (tmux 3.5a)',
  })
})

test('detectRemoteEnv returns the unknown env on a timeout after a 20 s limit', async () => {
  const spy = toResultSpy({ result: TIMED_OUT_RESULT })

  expect(await new SshConnectionService().detectRemoteEnv({ ssh: SSH })).toEqual({
    detectedOs: 'unknown',
    detectedShell: 'unknown',
  })
  expect(spy.mock.calls[0]?.[0].timeoutMs).toBe(20000)
})

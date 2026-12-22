// Vitest fallback: the behaviour under test needs real child processes.
import { expect, test } from 'vitest'

import { ExecFileUtil } from '#src/main/util/exec-file-util'

const toShellResult = (params: { script: string; timeoutMs?: number }): ReturnType<ExecFileUtil['toResult']> => {
  return new ExecFileUtil().toResult({ args: ['-c', params.script], file: 'sh', timeoutMs: params.timeoutMs })
}

test('toResult resolves a timed out command with a non-zero code and a timeout message', async () => {
  const result = await new ExecFileUtil().toResult({ args: ['10'], file: 'sleep', timeoutMs: 200 })

  expect(result).toEqual({ code: 1, isTimedOut: true, stderr: 'Command timed out after 0.2 s', stdout: '' })
})

test('toResult keeps the output written before a timeout', async () => {
  const result = await toShellResult({ script: 'printf out; printf oops >&2; exec sleep 10', timeoutMs: 500 })

  expect(result).toEqual({ code: 1, isTimedOut: true, stderr: 'oops', stdout: 'out' })
})

test('toResult resolves a timeout while a grandchild still holds the output pipes', async () => {
  const result = await toShellResult({ script: 'sleep 3; true', timeoutMs: 200 })

  expect(result.isTimedOut).toBe(true)
}, 2000)

test('toResult leaves exit codes and stderr unchanged within the timeout', async () => {
  const result = await toShellResult({ script: 'printf bad >&2; exit 3', timeoutMs: 5000 })

  expect(result).toEqual({ code: 3, stderr: 'bad', stdout: '' })
})

test('toResult succeeds without a timeout', async () => {
  const result = await toShellResult({ script: 'printf ok' })

  expect(result).toEqual({ code: 0, stderr: '', stdout: 'ok' })
})

test('toResult does not report a maxBuffer kill as a timeout', async () => {
  const result = await toShellResult({ script: 'head -c 2000000 /dev/zero', timeoutMs: 5000 })

  expect(result.code).toBe(1)
  expect(result.isTimedOut).toBeUndefined()
  expect(result.stderr).toContain('maxBuffer')
})

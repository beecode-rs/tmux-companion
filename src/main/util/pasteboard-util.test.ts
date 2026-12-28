// Vitest fallback: ExecFileUtil is created inside the method, so the osascript
// boundary is faked through its prototype.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { ExecFileUtil } from '#src/main/util/exec-file-util'
import { PasteboardUtil } from '#src/main/util/pasteboard-util'

beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test.each([
  { code: 0, expected: 1831, stdout: '1831\n' },
  { code: 0, expected: null, stdout: '' },
  { code: 0, expected: null, stdout: 'undefined\n' },
  { code: 1, expected: null, stdout: '1831\n' },
])('getChangeCount maps exit $code with output "$stdout" to $expected', async ({ code, expected, stdout }) => {
  vi.spyOn(ExecFileUtil.prototype, 'toResult').mockResolvedValue({ code, stderr: '', stdout })

  expect(await new PasteboardUtil().getChangeCount()).toBe(expected)
})

test('getChangeCount is unavailable outside macOS', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' })
  const toResult = vi.spyOn(ExecFileUtil.prototype, 'toResult')

  expect(await new PasteboardUtil().getChangeCount()).toBeNull()
  expect(toResult).not.toHaveBeenCalled()
})

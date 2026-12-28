import { ExecFileUtil } from '#src/main/util/exec-file-util'

const CHANGE_COUNT_SCRIPT = 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount'

const CHANGE_COUNT_TIMEOUT_MS = 1000

export class PasteboardUtil {
  /**
   * macOS bumps this counter on every pasteboard write, even when the written
   * text equals the current text. Electron does not expose it.
   */
  async getChangeCount(): Promise<number | null> {
    if (process.platform !== 'darwin') {
      return null
    }

    const { code, stdout } = await new ExecFileUtil().toResult({
      args: ['-l', 'JavaScript', '-e', CHANGE_COUNT_SCRIPT],
      file: '/usr/bin/osascript',
      timeoutMs: CHANGE_COUNT_TIMEOUT_MS,
    })

    if (code !== 0) {
      return null
    }

    return this._toChangeCount({ stdout })
  }

  protected _toChangeCount(params: { stdout: string }): number | null {
    const { stdout } = params
    const text = stdout.trim()

    if (!/^\d+$/.test(text)) {
      return null
    }

    return Number(text)
  }
}

import { type ExecException, type ExecFileOptions, execFile } from 'node:child_process'

export interface IExecFileResult {
  code: number
  isTimedOut?: boolean
  stderr: string
  stdout: string
}

export class ExecFileUtil {
  toResult(params: { args: readonly string[]; file: string; timeoutMs?: number }): Promise<IExecFileResult> {
    const { args, file, timeoutMs } = params

    return new Promise<IExecFileResult>((resolve) => {
      execFile(file, args, this._toExecFileOptions({ timeoutMs }), (error, stdout, stderr) => {
        if (timeoutMs !== undefined && this._isTimedOut({ error })) {
          resolve({
            code: this._toExitCode(error),
            isTimedOut: true,
            stderr: this._toTimeoutStderr({ stderr, timeoutMs }),
            stdout,
          })

          return
        }

        resolve({
          code: this._toExitCode(error),
          stderr: this._toStderr({ error, stderr }),
          stdout,
        })
      })
    })
  }

  protected _isTimedOut(params: { error: ExecException | null }): boolean {
    const { error } = params

    return error?.killed === true
  }

  protected _toExecFileOptions(params: { timeoutMs?: number }): ExecFileOptions & { encoding: 'utf8' } {
    const { timeoutMs } = params

    if (timeoutMs === undefined) {
      return { encoding: 'utf8' }
    }

    return { encoding: 'utf8', killSignal: 'SIGKILL', timeout: timeoutMs }
  }

  protected _toExitCode(error: ExecException | null): number {
    if (error === null) {
      return 0
    }

    if (typeof error.code === 'number') {
      return error.code
    }

    return 1
  }

  protected _toStderr(params: { error: ExecException | null; stderr: string }): string {
    if (params.error === null || params.stderr !== '') {
      return params.stderr
    }

    return params.error.message
  }

  protected _toTimeoutStderr(params: { stderr: string; timeoutMs: number }): string {
    const { stderr, timeoutMs } = params

    if (stderr !== '') {
      return stderr
    }

    return `Command timed out after ${String(timeoutMs / 1000)} s`
  }
}

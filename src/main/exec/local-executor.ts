import { homedir } from 'node:os'

import { type IExecutor } from '#src/main/exec/executor'
import { ExecFileUtil, type IExecFileResult } from '#src/main/util/exec-file-util'

const DEFAULT_TIMEOUT_MS = 5000

export class LocalExecutor implements IExecutor {
  readHomePath(): Promise<string> {
    return Promise.resolve(homedir())
  }

  run(args: string[], params: { timeoutMs: number } = { timeoutMs: DEFAULT_TIMEOUT_MS }): Promise<IExecFileResult> {
    const { timeoutMs } = params

    return new ExecFileUtil().toResult({ args, file: 'tmux', timeoutMs })
  }

  runCommand(
    args: string[],
    params: { timeoutMs: number } = { timeoutMs: DEFAULT_TIMEOUT_MS },
  ): Promise<IExecFileResult> {
    const { timeoutMs } = params

    return new ExecFileUtil().toResult({ args: args.slice(1), file: args[0] ?? '', timeoutMs })
  }
}

import { homedir } from 'node:os'

import { type IExecutor } from '#src/main/exec/executor'
import { ExecFileUtil, type IExecFileResult } from '#src/main/util/exec-file-util'

export class LocalExecutor implements IExecutor {
  readHomePath(): Promise<string> {
    return Promise.resolve(homedir())
  }

  run(args: string[]): Promise<IExecFileResult> {
    return new ExecFileUtil().toResult({ args, file: 'tmux' })
  }

  runCommand(args: string[]): Promise<IExecFileResult> {
    return new ExecFileUtil().toResult({ args: args.slice(1), file: args[0] ?? '' })
  }
}

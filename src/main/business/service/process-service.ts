import { processParseUtil } from '#src/main/business/service/process-parse-util'
import { executorFactory } from '#src/main/exec/executor'
import { type IExecFileResult } from '#src/main/util/exec-file-util'
import { type IInstance } from '#src/shared/instance-model'

const LIST_PARENT_PIDS_ARGS = ['ps', '-A', '-o', 'ppid=']

export class ProcessService {
  async listParentPids(params: { instance: IInstance }): Promise<number[]> {
    const result = await executorFactory.create({ instance: params.instance }).runCommand(LIST_PARENT_PIDS_ARGS)

    this._assertSuccess({ result })

    return processParseUtil.parseParentPids({ stdout: result.stdout })
  }

  protected _assertSuccess(params: { result: IExecFileResult }): void {
    if (params.result.code === 0) {
      return
    }

    const stderrMessage = params.result.stderr.trim()

    if (stderrMessage !== '') {
      throw new Error(stderrMessage)
    }

    throw new Error(`ps command failed with exit code ${String(params.result.code)}`)
  }
}

export const processParseUtil = {
  parseParentPids(params: { stdout: string }): number[] {
    return params.stdout
      .split('\n')
      .map((line) => {
        return Number.parseInt(line.trim(), 10)
      })
      .filter((parentPid) => {
        return Number.isInteger(parentPid) && parentPid > 0
      })
  },
}

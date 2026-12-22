import { type IScrollStateFrame } from '#src/shared/terminal-scroll-model'

export const terminalPollUtil = {
  toBackoffDelayMs(params: {
    intervals: { backoffBaseMs: number; backoffMaxMs: number; batteryFactor: number }
    isOnBattery: boolean
    step: number
  }): number {
    const { intervals, isOnBattery, step } = params
    const delayMs = intervals.backoffBaseMs * 2 ** step

    if (isOnBattery) {
      return Math.min(delayMs * intervals.batteryFactor, intervals.backoffMaxMs)
    }

    return Math.min(delayMs, intervals.backoffMaxMs)
  },

  toPollPlan(params: {
    intervals: { backoffBaseMs: number; backoffMaxMs: number; batteryFactor: number; copyModeMs: number }
    isOnBattery: boolean
    next: IScrollStateFrame
    previous: IScrollStateFrame
    step: number
  }): { delayMs: number; step: number } {
    const { intervals, isOnBattery, next, previous, step } = params

    if (next.isInCopyMode) {
      return { delayMs: intervals.copyModeMs, step: 0 }
    }

    const isUnchanged =
      next.historySize === previous.historySize &&
      next.isInCopyMode === previous.isInCopyMode &&
      next.scrollPosition === previous.scrollPosition

    if (isUnchanged) {
      return { delayMs: terminalPollUtil.toBackoffDelayMs({ intervals, isOnBattery, step }), step: step + 1 }
    }

    return { delayMs: terminalPollUtil.toBackoffDelayMs({ intervals, isOnBattery, step: 0 }), step: 1 }
  },

  toRequestWaitMs(params: { expiryMs: number; nowMs: number; sentAt: number | undefined }): number {
    const { expiryMs, nowMs, sentAt } = params

    if (sentAt === undefined) {
      return 0
    }

    return Math.max(sentAt + expiryMs - nowMs, 0)
  },
}

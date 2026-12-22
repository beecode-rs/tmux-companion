const FAST_POLL_INTERVAL_MS = 2000

const COLLAPSED_POLL_INTERVAL_MS = 15_000

const BACKOFF_POLL_INTERVAL_MS = 10_000

const BACKOFF_FAILURE_COUNT = 3

const LONG_BACKOFF_POLL_INTERVAL_MS = 30_000

const LONG_BACKOFF_FAILURE_COUNT = 6

const BATTERY_FACTOR = 2

export const instancesPollService = {
  resolveBackoffIntervalMs(params: { failureCount: number }): number {
    const { failureCount } = params

    if (failureCount >= LONG_BACKOFF_FAILURE_COUNT) {
      return LONG_BACKOFF_POLL_INTERVAL_MS
    }

    if (failureCount >= BACKOFF_FAILURE_COUNT) {
      return BACKOFF_POLL_INTERVAL_MS
    }

    return 0
  },

  resolveBatteryFactor(params: { isOnBattery: boolean }): number {
    const { isOnBattery } = params

    if (isOnBattery) {
      return BATTERY_FACTOR
    }

    return 1
  },

  resolvePollIntervalMs(params: { failureCount: number; isFast: boolean; isOnBattery: boolean }): number {
    const { failureCount, isFast, isOnBattery } = params
    const intervalMs = Math.max(
      instancesPollService.resolveRateIntervalMs({ isFast }),
      instancesPollService.resolveBackoffIntervalMs({ failureCount }),
    )

    return intervalMs * instancesPollService.resolveBatteryFactor({ isOnBattery })
  },

  resolveRateIntervalMs(params: { isFast: boolean }): number {
    const { isFast } = params

    if (isFast) {
      return FAST_POLL_INTERVAL_MS
    }

    return COLLAPSED_POLL_INTERVAL_MS
  },
}

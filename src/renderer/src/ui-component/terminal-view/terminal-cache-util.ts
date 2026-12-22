export const terminalCacheUtil = {
  toEvictionKeys(params: {
    displayedKey: string
    entries: { isEvictable: boolean; key: string }[]
    limit: number
  }): string[] {
    const { displayedKey, entries, limit } = params
    const excessCount = Math.max(entries.length - limit, 0)

    return entries
      .filter((entry) => {
        return entry.isEvictable && entry.key !== displayedKey
      })
      .slice(0, excessCount)
      .map((entry) => {
        return entry.key
      })
  },
}

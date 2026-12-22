import { type IInstance } from '#src/shared/instance-model'
import { type ISessionInfo } from '#src/shared/session-model'

export const trayRefreshUtil = {
  isSessionQueryNeeded(params: {
    cachedSessions?: ISessionInfo[] | null
    isHealthy: boolean
    isQueryRequested: boolean
    isSafetyRefresh: boolean
  }): boolean {
    const { cachedSessions, isHealthy, isQueryRequested, isSafetyRefresh } = params

    if (isQueryRequested || cachedSessions === undefined) {
      return true
    }

    if (!isSafetyRefresh) {
      return false
    }

    return cachedSessions === null || !isHealthy
  },

  toConnectionKey(params: { instance: IInstance }): string {
    const { instance } = params

    return JSON.stringify([instance.type, instance.ssh])
  },

  toMenuSignature(params: { instanceSessions: { instance: IInstance; sessions: ISessionInfo[] | null }[] }): string {
    const { instanceSessions } = params

    return JSON.stringify(
      instanceSessions.map((entry) => {
        return {
          instance: entry.instance,
          sessionNames: entry.sessions?.map((session) => {
            return session.name
          }),
        }
      }),
    )
  },
}

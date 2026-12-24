import { type ISessionStatus } from '#src/shared/session-model'

type SessionDotState = Pick<
  ISessionStatus,
  'isAttachedByApp' | 'isAttachedElsewhere' | 'isBellActive' | 'isFinished' | 'isIdle' | 'isRunning' | 'isWorking'
>

export const sessionStatusDotUtil = {
  resolveClassName(params: { hasOpenSession: boolean; isBlinkOn: boolean; session: SessionDotState }): string {
    const { hasOpenSession, isBlinkOn, session } = params
    const classNames = [
      'sidebar-session-dot',
      sessionStatusDotUtil.resolveRingClassName({ session }),
      sessionStatusDotUtil.resolveFillClassName({ hasOpenSession, session }),
    ]

    if (session.isBellActive) {
      classNames.push('is-bell-active')
    }

    if (isBlinkOn && (session.isWorking || session.isBellActive)) {
      classNames.push('is-blink-on')
    }

    return classNames
      .filter((className) => {
        return className !== ''
      })
      .join(' ')
  },

  resolveFillClassName(params: { hasOpenSession: boolean; session: SessionDotState }): string {
    const { hasOpenSession, session } = params

    if (session.isBellActive) {
      return ''
    }

    if (session.isWorking) {
      return 'is-fill-working'
    }

    if (session.isFinished && !hasOpenSession) {
      return 'is-fill-finished'
    }

    if (session.isIdle) {
      return ''
    }

    if (hasOpenSession) {
      return 'is-fill-open'
    }

    if (session.isRunning) {
      return 'is-fill-active'
    }

    return ''
  },

  resolveFillTitle(params: { hasOpenSession: boolean; session: SessionDotState }): string {
    const { hasOpenSession, session } = params

    if (session.isWorking) {
      return 'working'
    }

    if (session.isFinished && !hasOpenSession) {
      return 'finished'
    }

    if (session.isIdle) {
      return 'idle'
    }

    if (hasOpenSession) {
      return 'open in this app'
    }

    if (session.isRunning) {
      return 'running'
    }

    return 'idle'
  },

  resolveRingClassName(params: { session: SessionDotState }): string {
    const { isAttachedByApp, isAttachedElsewhere } = params.session

    if (isAttachedByApp && isAttachedElsewhere) {
      return 'is-ring-both'
    }

    if (isAttachedByApp) {
      return 'is-ring-app'
    }

    if (isAttachedElsewhere) {
      return 'is-ring-external'
    }

    return ''
  },

  resolveRingTitle(params: { session: SessionDotState }): string {
    const { isAttachedByApp, isAttachedElsewhere } = params.session

    if (isAttachedByApp && isAttachedElsewhere) {
      return 'attached in this app and elsewhere'
    }

    if (isAttachedByApp) {
      return 'attached in this app'
    }

    if (isAttachedElsewhere) {
      return 'attached elsewhere'
    }

    return ''
  },

  resolveTitle(params: { hasOpenSession: boolean; session: SessionDotState }): string {
    const { hasOpenSession, session } = params
    const parts = [
      sessionStatusDotUtil.resolveRingTitle({ session }),
      sessionStatusDotUtil.resolveFillTitle({ hasOpenSession, session }),
    ]

    if (session.isBellActive) {
      parts.push('bell')
    }

    return parts
      .filter((part) => {
        return part !== ''
      })
      .join(', ')
  },
}

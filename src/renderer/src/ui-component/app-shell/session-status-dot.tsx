import { type ReactElement } from 'react'

import { useBlinkPhase } from '#src/renderer/src/business/service/blink-store'
import { sessionStatusDotUtil } from '#src/renderer/src/ui-component/app-shell/session-status-dot-util'
import { type ISessionStatus } from '#src/shared/session-model'

const IS_REDUCED_MOTION_PREFERRED = window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface ISessionStatusDotProps {
  hasOpenSession: boolean
  session: ISessionStatus
}

export const SessionStatusDot = (props: ISessionStatusDotProps): ReactElement => {
  const { hasOpenSession, session } = props
  const isBlinkOn = useBlinkPhase({
    isBlinking: !IS_REDUCED_MOTION_PREFERRED && (session.isWorking || session.isBellActive),
  })

  return (
    <span
      className={sessionStatusDotUtil.resolveClassName({ hasOpenSession, isBlinkOn, session })}
      title={sessionStatusDotUtil.resolveTitle({ hasOpenSession, session })}
    />
  )
}

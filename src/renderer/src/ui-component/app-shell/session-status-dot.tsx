import { type ReactElement } from 'react'

import { useIsBlinkCapped } from '#src/renderer/src/business/service/blink-cap-store'
import { useBlinkPhase } from '#src/renderer/src/business/service/blink-store'
import { useIsReducedMotionPreferred } from '#src/renderer/src/business/service/reduced-motion-store'
import { sessionStatusDotUtil } from '#src/renderer/src/ui-component/app-shell/session-status-dot-util'
import { type ISessionStatus } from '#src/shared/session-model'

interface ISessionStatusDotProps {
  hasOpenSession: boolean
  session: ISessionStatus
}

export const SessionStatusDot = (props: ISessionStatusDotProps): ReactElement => {
  const { hasOpenSession, session } = props
  const isReducedMotionPreferred = useIsReducedMotionPreferred()
  const isBlinkCapped = useIsBlinkCapped({ session })
  const isWorkingBlinking = session.isWorking && !isBlinkCapped
  const isBlinking = !isReducedMotionPreferred && (isWorkingBlinking || session.isBellActive)
  const isBlinkOn = useBlinkPhase({ isBlinking })

  return (
    <span
      className={sessionStatusDotUtil.resolveClassName({ hasOpenSession, isBlinkOn, session })}
      title={sessionStatusDotUtil.resolveTitle({ hasOpenSession, session })}
    />
  )
}

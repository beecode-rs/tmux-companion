import { type ReactElement, useState } from 'react'

import { useInstances } from '#src/renderer/src/business/service/instances-store'
import {
  type ISessionDotLegendGroup,
  sessionDotLegendUtil,
} from '#src/renderer/src/ui-component/app-shell/session-dot-legend-util'

const resolveChevron = (params: { isExpanded: boolean }): string => {
  if (params.isExpanded) {
    return '▾'
  }

  return '▸'
}

const renderGroup = (group: ISessionDotLegendGroup): ReactElement => {
  return (
    <div className="sidebar-legend-group" key={group.title}>
      <div className="sidebar-legend-title">{group.title}</div>
      {group.items.map((item) => {
        return (
          <div className="sidebar-legend-item" key={item.key}>
            <span className={item.className} />
            <span>{item.label}</span>
          </div>
        )
      })}
    </div>
  )
}

export const SessionDotLegend = (): ReactElement => {
  const { settings } = useInstances()
  const [isExpanded, setIsExpanded] = useState(false)

  return (
    <div className="sidebar-legend">
      {isExpanded && (
        <div className="sidebar-legend-body">
          {sessionDotLegendUtil.toGroups({ settings }).map((group) => {
            return renderGroup(group)
          })}
        </div>
      )}
      <button
        aria-expanded={isExpanded}
        className="sidebar-legend-toggle"
        onClick={() => {
          setIsExpanded((previous) => {
            return !previous
          })
        }}
        type="button"
      >
        <span className="sidebar-legend-chevron">{resolveChevron({ isExpanded })}</span>
        <span>Dot legend</span>
      </button>
    </div>
  )
}

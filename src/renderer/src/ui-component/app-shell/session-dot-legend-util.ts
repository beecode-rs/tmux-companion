import { type IAppSettings } from '#src/shared/settings-model'

export interface ISessionDotLegendGroup {
  items: ISessionDotLegendItem[]
  title: string
}

export interface ISessionDotLegendItem {
  className: string
  key: string
  label: string
}

const MS_PER_SECOND = 1000

const RING_ITEMS: ISessionDotLegendItem[] = [
  { className: 'sidebar-session-dot is-ring-app', key: 'attached-by-app', label: 'Attached in this app' },
  { className: 'sidebar-session-dot is-ring-external', key: 'attached-elsewhere', label: 'Attached elsewhere' },
  { className: 'sidebar-session-dot is-ring-both', key: 'attached-both', label: 'Attached here and elsewhere' },
  { className: 'sidebar-session-dot', key: 'not-attached', label: 'Not attached' },
]

const toBellLabel = (params: { settings: IAppSettings | null }): string => {
  if (params.settings === null) {
    return 'Bell rang'
  }

  const seconds = Math.round(params.settings.sessionBellPulseMs / MS_PER_SECOND)

  return `Bell in the last ${String(seconds)} s`
}

const toWorkingLabel = (params: { settings: IAppSettings | null }): string => {
  if (params.settings === null) {
    return 'Running, recent output'
  }

  const seconds = Math.round(params.settings.sessionWorkingMs / MS_PER_SECOND)

  return `Running, output in last ${String(seconds)} s`
}

export const sessionDotLegendUtil = {
  toDotItems(params: { settings: IAppSettings | null }): ISessionDotLegendItem[] {
    return [
      {
        className: 'sidebar-session-dot is-fill-working is-blink-on',
        key: 'working',
        label: toWorkingLabel(params),
      },
      {
        className: 'sidebar-session-dot is-fill-active',
        key: 'active',
        label: 'Running, no recent output',
      },
      {
        className: 'sidebar-session-dot is-fill-finished',
        key: 'finished',
        label: 'Finished, not opened yet',
      },
      {
        className: 'sidebar-session-dot is-ring-app is-fill-open',
        key: 'open',
        label: 'The session you have open',
      },
      { className: 'sidebar-session-dot', key: 'idle', label: 'Idle, nothing running' },
      {
        className: 'sidebar-session-dot is-bell-active is-blink-on',
        key: 'bell',
        label: toBellLabel(params),
      },
    ]
  },

  toGroups(params: { settings: IAppSettings | null }): ISessionDotLegendGroup[] {
    return [
      { items: RING_ITEMS, title: 'Ring' },
      { items: sessionDotLegendUtil.toDotItems(params), title: 'Dot (working and bell blink)' },
    ]
  },
}

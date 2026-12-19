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

const MS_PER_MINUTE = 60 * 1000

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

const toIdleLabel = (params: { settings: IAppSettings | null }): string => {
  if (params.settings === null) {
    return 'Idle, no output for a while'
  }

  const minutes = Math.round(params.settings.sessionIdleMs / MS_PER_MINUTE)

  return `Idle, no output for ${String(minutes)} min`
}

const toWorkingLabel = (params: { settings: IAppSettings | null }): string => {
  if (params.settings === null) {
    return 'Working, recent output'
  }

  const seconds = Math.round(params.settings.sessionWorkingMs / MS_PER_SECOND)

  return `Working, output in last ${String(seconds)} s`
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
        label: 'Active or running, not idle',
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
      { className: 'sidebar-session-dot', key: 'idle', label: toIdleLabel(params) },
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

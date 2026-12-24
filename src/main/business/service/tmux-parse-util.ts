import { type ISessionInfo } from '#src/shared/session-model'

export interface ITmuxClientRow {
  activity: number
  session: string
  tty: string
}

export interface ITmuxSessionRow {
  attachedCount: number
  lastAttached: number
  name: string
  windows: number
}

export interface ITmuxSnapshotRows {
  clientRows: ITmuxClientRow[]
  paneRows: ITmuxPaneRow[]
  sessionRows: ITmuxSessionRow[]
}

export interface ITmuxSnapshotTags {
  client: string
  pane: string
  session: string
}

export interface ITmuxPaneRow {
  activity: number
  commandName: string
  hasBell: boolean
  isDead: boolean
  pid: number
  sessionName: string
}

export type ITmuxKillPlan = { name: string; type: 'switch' } | { type: 'terminate' }

export interface ITmuxPaneScrollState {
  historySize: number
  isAlternateOn: boolean
  isInCopyMode: boolean
  scrollPosition: number
}

const CONTROL_NOTIFICATION_SESSIONS_CHANGED = '%sessions-changed'

const CONTROL_NOTIFICATION_SESSION_RENAMED = '%session-renamed'

const MS_PER_SECOND = 1000

const NO_CLIENTS_SENTINELS = ['no clients', 'no server running']

const NO_SESSIONS_SENTINELS = ['no server running', 'no sessions']

const NO_TARGET_SENTINEL = 'no current target'

const SHELL_COMMAND_NAMES = [
  'ash',
  'bash',
  'csh',
  'dash',
  'elvish',
  'fish',
  'ksh',
  'mksh',
  'nu',
  'powershell',
  'pwsh',
  'sh',
  'tcsh',
  'xonsh',
  'zsh',
]

export const tmuxParseUtil = {
  _hasForegroundCommand(params: { paneRow: ITmuxPaneRow }): boolean {
    const { commandName, isDead } = params.paneRow
    const commandBasename = commandName.replace(/^-/, '').split('/').pop() ?? ''

    if (isDead || commandBasename === '') {
      return false
    }

    return !SHELL_COMMAND_NAMES.includes(commandBasename)
  },

  _isAbsentOutput(params: { sentinels: readonly string[]; stderr: string }): boolean {
    return params.sentinels.some((sentinel) => {
      return params.stderr.includes(sentinel)
    })
  },

  _sortByMostRecent(params: { rows: ITmuxSessionRow[] }): ITmuxSessionRow[] {
    return [...params.rows].sort((left, right) => {
      if (left.lastAttached !== right.lastAttached) {
        return right.lastAttached - left.lastAttached
      }

      return left.name.localeCompare(right.name)
    })
  },

  _toActiveSessionName(params: { activeSessionName: string | null; rows: ITmuxSessionRow[] }): string | null {
    if (params.activeSessionName !== null) {
      const isClientSessionOwned = params.rows.some((row) => {
        return row.name === params.activeSessionName
      })

      if (isClientSessionOwned) {
        return params.activeSessionName
      }
    }

    const mostRecentRow = params.rows[0]

    if (mostRecentRow === undefined || mostRecentRow.lastAttached <= 0) {
      return null
    }

    return mostRecentRow.name
  },

  _toClientRow(params: { line: string }): ITmuxClientRow | null {
    const fields = params.line.split('\t')

    if (fields.length !== 3) {
      return null
    }

    const tty = fields[0] ?? ''

    if (tty === '') {
      return null
    }

    return {
      activity: tmuxParseUtil._toNumericValue({ value: fields[2] ?? '' }),
      session: fields[1] ?? '',
      tty,
    }
  },

  _toClientRows(params: { lines: string[] }): ITmuxClientRow[] {
    return params.lines
      .map((line) => {
        return tmuxParseUtil._toClientRow({ line })
      })
      .filter((row): row is ITmuxClientRow => {
        return row !== null
      })
  },

  _toClientSessionName(params: { clientRows: ITmuxClientRow[]; clientTty: string | null }): string | null {
    if (params.clientTty === null) {
      return null
    }

    return tmuxParseUtil.toClientSessionName({ clientRows: params.clientRows, clientTty: params.clientTty })
  },

  _toLines(params: { stdout: string }): string[] {
    return params.stdout.split('\n').filter((line) => {
      return line !== ''
    })
  },

  _toNumericValue(params: { value: string }): number {
    const parsedValue = Number.parseInt(params.value, 10)

    if (Number.isNaN(parsedValue)) {
      return 0
    }

    return parsedValue
  },

  _toPaneRow(params: { line: string }): ITmuxPaneRow | null {
    const fields = params.line.split('\t')

    if (fields.length !== 6) {
      return null
    }

    return {
      activity: tmuxParseUtil._toNumericValue({ value: fields[1] ?? '' }),
      commandName: fields[5] ?? '',
      hasBell: fields[2] === '1',
      isDead: fields[4] === '1',
      pid: tmuxParseUtil._toNumericValue({ value: fields[3] ?? '' }),
      sessionName: fields[0] ?? '',
    }
  },

  _toPaneRows(params: { lines: string[] }): ITmuxPaneRow[] {
    return params.lines
      .map((line) => {
        return tmuxParseUtil._toPaneRow({ line })
      })
      .filter((row): row is ITmuxPaneRow => {
        return row !== null
      })
  },

  _toSectionLines(params: { lines: string[]; prefix: string }): string[] {
    return params.lines
      .filter((line) => {
        return line.startsWith(params.prefix)
      })
      .map((line) => {
        return line.slice(params.prefix.length)
      })
  },

  _toSessionInfo(params: {
    activeSessionName: string | null
    clientRows: ITmuxClientRow[]
    clientTty: string | null
    paneRows: ITmuxPaneRow[]
    row: ITmuxSessionRow
  }): ISessionInfo {
    const { activeSessionName, clientRows, clientTty, paneRows, row } = params
    const sessionClients = clientRows.filter((clientRow) => {
      return clientRow.session === row.name
    })
    const sessionPaneRows = paneRows.filter((paneRow) => {
      return paneRow.sessionName === row.name
    })

    return {
      active: row.name === activeSessionName,
      hasBell: sessionPaneRows.some((paneRow) => {
        return paneRow.hasBell
      }),
      hasForegroundCommand: sessionPaneRows.some((paneRow) => {
        return tmuxParseUtil._hasForegroundCommand({ paneRow })
      }),
      isAttachedByApp: sessionClients.some((clientRow) => {
        return clientRow.tty === clientTty
      }),
      isAttachedElsewhere: sessionClients.some((clientRow) => {
        return clientRow.tty !== clientTty
      }),
      lastOutputAtMs:
        sessionPaneRows.reduce((latestActivity, paneRow) => {
          return Math.max(latestActivity, paneRow.activity)
        }, 0) * MS_PER_SECOND,
      name: row.name,
      panePids: sessionPaneRows
        .filter((paneRow) => {
          return !paneRow.isDead
        })
        .map((paneRow) => {
          return paneRow.pid
        }),
      windows: row.windows,
    }
  },

  _toSessionRow(params: { line: string }): ITmuxSessionRow | null {
    const fields = params.line.split('\t')

    if (fields.length !== 4) {
      return null
    }

    return {
      attachedCount: tmuxParseUtil._toNumericValue({ value: fields[2] ?? '' }),
      lastAttached: tmuxParseUtil._toNumericValue({ value: fields[3] ?? '' }),
      name: fields[0] ?? '',
      windows: tmuxParseUtil._toNumericValue({ value: fields[1] ?? '' }),
    }
  },

  _toSessionRows(params: { lines: string[] }): ITmuxSessionRow[] {
    return params.lines
      .map((line) => {
        return tmuxParseUtil._toSessionRow({ line })
      })
      .filter((row): row is ITmuxSessionRow => {
        return row !== null
      })
  },

  isAbsentClientOutput(params: { stderr: string }): boolean {
    return tmuxParseUtil._isAbsentOutput({ sentinels: NO_CLIENTS_SENTINELS, stderr: params.stderr })
  },

  isAbsentSessionOutput(params: { stderr: string }): boolean {
    return tmuxParseUtil._isAbsentOutput({ sentinels: NO_SESSIONS_SENTINELS, stderr: params.stderr })
  },

  isAbsentSnapshotOutput(params: { stderr: string; stdout: string }): boolean {
    if (params.stdout.trim() !== '') {
      return false
    }

    return (
      params.stderr.includes(NO_TARGET_SENTINEL) ||
      tmuxParseUtil.isAbsentSessionOutput({ stderr: params.stderr }) ||
      tmuxParseUtil.isAbsentClientOutput({ stderr: params.stderr })
    )
  },

  isControlRefreshNotification(params: { line: string }): boolean {
    const notificationName = params.line.split(' ')[0]

    return (
      notificationName === CONTROL_NOTIFICATION_SESSIONS_CHANGED ||
      notificationName === CONTROL_NOTIFICATION_SESSION_RENAMED
    )
  },

  parsePaneScrollState(params: { stdout: string }): ITmuxPaneScrollState | null {
    const line = tmuxParseUtil._toLines({ stdout: params.stdout })[0]

    if (line === undefined) {
      return null
    }

    const fields = line.split('\t')

    if (fields.length !== 4) {
      return null
    }

    return {
      historySize: tmuxParseUtil._toNumericValue({ value: fields[3] ?? '' }),
      isAlternateOn: fields[0] === '1',
      isInCopyMode: fields[1] === '1',
      scrollPosition: tmuxParseUtil._toNumericValue({ value: fields[2] ?? '' }),
    }
  },

  parseSnapshotOutput(params: { stdout: string; tags: ITmuxSnapshotTags }): ITmuxSnapshotRows {
    const { stdout, tags } = params
    const lines = tmuxParseUtil._toLines({ stdout })

    return {
      clientRows: tmuxParseUtil._toClientRows({
        lines: tmuxParseUtil._toSectionLines({ lines, prefix: `${tags.client}\t` }),
      }),
      paneRows: tmuxParseUtil._toPaneRows({
        lines: tmuxParseUtil._toSectionLines({ lines, prefix: `${tags.pane}\t` }),
      }),
      sessionRows: tmuxParseUtil._toSessionRows({
        lines: tmuxParseUtil._toSectionLines({ lines, prefix: `${tags.session}\t` }),
      }),
    }
  },

  toClientSessionName(params: { clientRows: ITmuxClientRow[]; clientTty: string }): string | null {
    return (
      params.clientRows.find((row) => {
        return row.tty === params.clientTty
      })?.session ?? null
    )
  },

  toClientTty(params: { clientRows: ITmuxClientRow[]; sessionName: string }): string | null {
    const startSessionRows = params.clientRows.filter((row) => {
      return row.session === params.sessionName
    })
    const mostRecentRow = [...startSessionRows].sort((left, right) => {
      return right.activity - left.activity
    })[0]

    return mostRecentRow?.tty ?? null
  },

  toKillPlan(params: { rows: ITmuxSessionRow[]; victimName: string }): ITmuxKillPlan {
    const otherRows = tmuxParseUtil._sortByMostRecent({
      rows: params.rows.filter((row) => {
        return row.name !== params.victimName
      }),
    })
    const mostRecentOther = otherRows[0]

    if (mostRecentOther !== undefined) {
      return { name: mostRecentOther.name, type: 'switch' }
    }

    return { type: 'terminate' }
  },

  toSessionInfos(params: {
    clientRows: ITmuxClientRow[]
    clientTty: string | null
    paneRows: ITmuxPaneRow[]
    rows: ITmuxSessionRow[]
  }): ISessionInfo[] {
    const { clientRows, clientTty, paneRows, rows } = params
    const activeSessionName = tmuxParseUtil._toActiveSessionName({
      activeSessionName: tmuxParseUtil._toClientSessionName({ clientRows, clientTty }),
      rows: tmuxParseUtil._sortByMostRecent({ rows }),
    })

    return rows
      .map((row) => {
        return tmuxParseUtil._toSessionInfo({ activeSessionName, clientRows, clientTty, paneRows, row })
      })
      .sort((left, right) => {
        return left.name.localeCompare(right.name)
      })
  },
}

// Covers: SettingsRepo.onInstancesChange; electron-store cannot run outside Electron, so it is mocked.
import { expect, test, vi } from 'vitest'

import { SettingsRepo } from '#src/main/business/repo/settings-repo'

vi.mock('electron-store', () => {
  return {
    default: class {
      protected _content: Record<string, unknown>

      protected _listeners = new Map<string, Set<(value: unknown) => void>>()

      constructor(params: { defaults: Record<string, unknown> }) {
        this._content = { ...params.defaults }
      }

      get(key: string): unknown {
        return this._content[key]
      }

      onDidChange(key: string, callback: (value: unknown) => void): () => void {
        const listeners = this._listeners.get(key) ?? new Set()

        this._listeners.set(key, listeners.add(callback))

        return () => {
          listeners.delete(callback)
        }
      }

      set(key: string, value: unknown): void {
        this._content[key] = value
        this._listeners.get(key)?.forEach((callback) => {
          callback(value)
        })
      }
    },
  }
})

test('onInstancesChange reports instance edits until unsubscribed', () => {
  const settingsRepo = new SettingsRepo()
  const callback = vi.fn()
  const unsubscribe = settingsRepo.onInstancesChange({ callback })

  settingsRepo.setLastSession({ fullSessionName: 'main', instanceId: 'local' })
  unsubscribe()
  settingsRepo.saveInstances({ instances: [] })

  expect(callback).toHaveBeenCalledTimes(1)
  expect(callback).toHaveBeenCalledWith([{ id: 'local', label: 'Local', lastSession: 'main', type: 'local' }])
})

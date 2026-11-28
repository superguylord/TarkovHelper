import type { IpcMain } from 'electron'
import type { GameData, GameMode, Progress, Profile } from '@shared/types'

// Дополнения своей сборки подключаются вместо этой заглушки (см. electron.vite.config.ts).
// В публичной сборке их нет.

export interface ExtrasHost {
  ipcMain: IpcMain
  getData(): GameData | null
  getProgress(): Progress
  profile(): Profile
  mode(): GameMode
}

export const extrasBuild = false

export function initExtras(_host: ExtrasHost): void {}

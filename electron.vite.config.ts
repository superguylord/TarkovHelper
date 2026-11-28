import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Дополнения своей сборки лежат в src/main/private и src/renderer/src/private (их нет в репозитории).
// Публичная сборка (TH_PUBLIC=1, её делает scripts/release.ps1) и сборка без этих папок берут пустые заглушки.
const withExtras =
  !process.env.TH_PUBLIC && existsSync(resolve('src/main/private/index.ts')) && existsSync(resolve('src/renderer/src/private/index.tsx'))
const extras = (own: string, stub: string) => resolve(withExtras ? own : stub)

export default defineConfig({
  main: {
    resolve: {
      alias: { '@shared': resolve('src/shared'), '@extras': extras('src/main/private/index.ts', 'src/main/extrasStub.ts') }
    }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@extras': extras('src/renderer/src/private/index.tsx', 'src/renderer/src/extrasStub.ts')
      }
    },
    // явный IPv4: иначе dev-сервер может слушать только ::1, а Electron идёт на 127.0.0.1
    server: { host: '127.0.0.1' },
    plugins: [react()]
  }
})

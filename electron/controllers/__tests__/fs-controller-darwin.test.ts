import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { registerFSController } from '../fs-controller'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>())
vi.mock('electron', () => ({
  app: { isPackaged: false },
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, fn) },
}))
vi.mock('../../database', () => ({ getCurrentProjectPath: () => path.resolve('test') }))
vi.mock('../../services/project-access', () => ({
  projectAccess: { assertCurrentProjectContext: () => ({ rootPath: path.resolve('test') }) },
}))

// Use the real executable resolved by the development build, with no helper injection.
it.runIf(process.platform === 'darwin')('checks optional project folders before AI generation on macOS', async () => {
  registerFSController()
  const projectPath = path.resolve('test')
  const session = { projectPath, projectId: 'fixture', leaseId: 'fixture' }
  const exists = (relative: string) => handlers.get('fs:check-exists')!({}, path.join(projectPath, relative), projectPath, session)
  await expect(exists('.ai-novel/prompts')).resolves.toBe(false)
  await expect(exists('.ai-novel/skills')).resolves.toBe(false)
  await expect(exists('helpers')).resolves.toBe(true)
  await expect(exists('../package.json')).rejects.toThrow('PROJECT_FILE_OUTSIDE_PROJECT')
})

import fs from 'node:fs'
import path from 'node:path'
import { mapBounded, PROMPT_FILE_READ_CONCURRENCY } from '../../src/shared/bounded-map'
import { planPromptNormalization } from '../../src/shared/prompt-file-normalization'
import { CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { createSecureFileCapability, windowsSafeFileSystem, type SecureFileSystem } from '../security/windows-safe-file-system'
import { writeJsonFile } from '../utils/config-utils'
import { retryWhileWindowsFileBusy } from '../utils/windows-file-busy-retry'

export function backupLegacyPrompt(promptsDirectory: string, name: string): void {
  const file = path.join(promptsDirectory, name)
  if (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').trim()) return
  const legacyDirectory = path.join(promptsDirectory, '.legacy')
  fs.mkdirSync(legacyDirectory, { recursive: true })
  let backup = path.join(legacyDirectory, `${name}.bak`)
  for (let n = 1; fs.existsSync(backup); n++) {
    backup = path.join(legacyDirectory, `${name}.${n}.bak`)
  }
  retryWhileWindowsFileBusy(() => fs.renameSync(file, backup))
}

export function normalizeGlobalPrompts(promptsDirectory: string): void {
  try {
    if (!fs.existsSync(promptsDirectory)) return
    const files = fs.readdirSync(promptsDirectory, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .map(({ name }) => ({ name, content: fs.readFileSync(path.join(promptsDirectory, name), 'utf8') }))
    for (const group of planPromptNormalization(files)) {
      try {
        for (const step of group) {
          if (step.kind === 'write') {
            writeJsonFile(path.join(promptsDirectory, step.name), step.value)
          } else {
            backupLegacyPrompt(promptsDirectory, step.name)
          }
        }
      } catch {
        console.error('[prompts] 规整提示词失败:', path.join(promptsDirectory, group[0].name))
      }
    }
  } catch {
    console.error('[prompts] 规整提示词失败:', promptsDirectory)
  }
}

export async function retireProjectLegacyPrompt(
  projectRoot: string,
  name: string,
  fileSystem: SecureFileSystem = windowsSafeFileSystem,
  beforeRename: () => void = () => undefined,
): Promise<void> {
  const at = (file: string) => createSecureFileCapability(projectRoot, path.join(projectRoot, CANONICAL_PROJECT_DIRECTORY, 'prompts', file))
  await fileSystem.mkdir(at('.legacy'))
  const source = at(name)
  for (let n = 0; ; n++) {
    const target = n === 0 ? `.legacy/${name}.bak` : `.legacy/${name}.${n}.bak`
    beforeRename()
    try {
      await fileSystem.renameWithoutReplacing(source, at(target).relativePath)
      return
    } catch (error) {
      if (!(error instanceof Error && error.message === 'SECURE_FS_ALREADY_EXISTS')) throw error
    }
  }
}

export async function normalizeProjectPrompts(
  projectRoot: string,
  fileSystem: SecureFileSystem = windowsSafeFileSystem,
): Promise<void> {
  const directory = path.join(projectRoot, CANONICAL_PROJECT_DIRECTORY, 'prompts')
  const at = (name: string) => createSecureFileCapability(projectRoot, path.join(directory, name))
  const read = (name: string) => fileSystem.readText(at(name))
  const write = (name: string, content: string) => fileSystem.writeTextAtomically(at(name), content)
  try {
    const listed = await fileSystem.listDirectory(at('')).catch((error: unknown) => {
      if ((error as Error).message === 'SECURE_FS_NOT_FOUND' || (error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    })
    const entries = listed.filter(entry => !entry.isDirectory && entry.name.endsWith('.json'))
    const files = await mapBounded(entries, PROMPT_FILE_READ_CONCURRENCY, async ({ name }) => ({ name, content: await read(name) }))
    for (const group of planPromptNormalization(files)) {
      try {
        for (const step of group) {
          if (step.kind === 'write') await write(step.name, JSON.stringify(step.value, null, 2))
          else await retireProjectLegacyPrompt(projectRoot, step.name, fileSystem)
        }
      } catch (error) {
        console.error('[prompts] 规整提示词失败:', path.join(directory, group[0].name), error)
      }
    }
  } catch (error) {
    console.error('[prompts] 规整提示词失败:', directory, error)
  }
}

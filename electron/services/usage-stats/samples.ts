import fs from 'node:fs'
import path from 'node:path'
import type BetterSqlite3 from 'better-sqlite3'
import { parseJsonOrUndefined } from '../../../src/shared/ignore-failure'
import type { GlobalConfig } from '../../../src/shared/ipc-channels'
import { isGenerationModel, parseStageModelIds } from '../../../src/shared/model-stage-routing'
import { CANONICAL_PROJECT_DIRECTORY } from '../../../src/shared/project-format'
import { isLocalModelEndpoint } from '../../../src/shared/provider-presets'
import { IMPORTED_FINALIZATION_PREFIX } from '../../repositories/finalized-draft-import-repository'
import { createSecureFileCapability, windowsSafeFileSystem } from '../../security/windows-safe-file-system'
import {
  DEFAULT_GLOBAL_CONFIG,
  GLOBAL_CONFIG_PATH,
  isGlobalConfigRecord,
  MODELS_CONFIG_PATH,
  readJsonFile,
  RECENT_PROJECTS_PATH,
  tryReadJsonFile,
  VELA_HOME,
} from '../../utils/config-utils'
import { normalizeModelProfiles, type StoredModelProfile } from '../../utils/model-profiles'
import type { UsageStatsChoice } from './service'
import type { Possession, UsageProfile } from './state'

export function storedChoice(): UsageStatsChoice {
  const config = tryReadJsonFile<unknown>(GLOBAL_CONFIG_PATH)
  if (config.status === 'missing') return 'unasked'
  if (config.status === 'error' || !isGlobalConfigRecord(config.value)) return 'unavailable'
  return config.value.usageStats ?? 'unasked'
}

const generationModels = () =>
  normalizeModelProfiles(readJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH, [])).filter(isGenerationModel)

function modelEndpoint(): UsageProfile['modelEndpoint'] {
  const local = new Set(generationModels().map(isLocalModelEndpoint))
  if (local.size === 2) return 'both'
  return local.size === 0 ? 'none' : local.has(true) ? 'local' : 'cloud'
}

function globalFolderHas(folder: string, matches: (entry: fs.Dirent) => boolean): boolean {
  const directory = path.join(VELA_HOME, folder)
  return fs.existsSync(directory) && fs.readdirSync(directory, { withFileTypes: true }).some(matches)
}

export function currentSettings(): Pick<UsageProfile, 'modelEndpoint' | 'has'> {
  const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
  const has: Possession[] = []
  if (Object.keys(parseStageModelIds(config.stageModelIds)).length > 0) has.push('hasStageModels')
  if (globalFolderHas('prompts', entry => entry.isFile() && entry.name.endsWith('.json'))) has.push('hasCustomPrompts')
  if (globalFolderHas('skills', entry => entry.isDirectory())) has.push('hasWritingSkills')
  return { modelEndpoint: modelEndpoint(), has }
}

export function startsFromScratch(): boolean {
  const models = tryReadJsonFile<StoredModelProfile[]>(MODELS_CONFIG_PATH)
  const recent = tryReadJsonFile<unknown[]>(RECENT_PROJECTS_PATH)
  if (models.status === 'error' || recent.status === 'error') return false
  return generationModels().length === 0 && (recent.status === 'missing' || recent.value.length === 0)
}

export function sampleWork(database: BetterSqlite3.Database): { has: Possession[]; finalizedChapters: number } {
  const found = (sql: string) => database.prepare(sql).get() !== undefined
  const has: Possession[] = []
  if (found("SELECT 1 FROM project_core WHERE TRIM(COALESCE(premise, '') || COALESCE(worldbuilding, '') || COALESCE(characters_arch, '') || COALESCE(synopsis, '')) <> ''")) has.push('hasArchitecture')
  if (found('SELECT 1 FROM blueprints LIMIT 1')) has.push('hasBlueprint')
  if (found("SELECT 1 FROM import_runs WHERE purpose = 'reference' LIMIT 1")) has.push('hasImitation')
  if (found("SELECT 1 FROM import_runs WHERE purpose = 'author-manuscript' LIMIT 1")
    || found('SELECT 1 FROM finalized_draft_import_operations LIMIT 1')) has.push('hasImportedManuscript')
  const { chapters } = database.prepare(`
    SELECT COUNT(DISTINCT chapter_number) AS chapters FROM drafts WHERE status = 'finalized' AND NOT EXISTS (
      SELECT 1 FROM finalization_outbox_all published
      WHERE published.draft_id = drafts.id AND published.finalization_id LIKE ? || '%'
    )
  `).get(IMPORTED_FINALIZATION_PREFIX) as { chapters: number }
  return { has, finalizedChapters: chapters }
}

export async function sampleWorkCustomization(projectRoot: string): Promise<Possession[]> {
  const at = (name: string) => createSecureFileCapability(projectRoot, path.join(projectRoot, CANONICAL_PROJECT_DIRECTORY, name))
  const has: Possession[] = []
  if (await windowsSafeFileSystem.exists(at('prompts'))) {
    for (const { name, isDirectory } of await windowsSafeFileSystem.listDirectory(at('prompts'))) {
      if (isDirectory || !name.endsWith('.json') || !(await windowsSafeFileSystem.readText(at(`prompts/${name}`))).trim()) continue
      has.push('hasCustomPrompts')
      break
    }
  }
  if (await windowsSafeFileSystem.exists(at('writing-skills.json'))) {
    const file = parseJsonOrUndefined(await windowsSafeFileSystem.readText(at('writing-skills.json')), '写作 Skill 绑定读不出') as { bindings?: object } | undefined
    if (Object.keys(file?.bindings ?? {}).length > 0) has.push('hasWritingSkills')
  }
  return has
}

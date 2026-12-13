import { mapBounded, PROMPT_FILE_READ_CONCURRENCY } from '../shared/bounded-map'
import { CANONICAL_PROJECT_DIRECTORY } from '../shared/project-format'
import { isValidPromptTemplate } from '../shared/prompt-template-validity'
import type { PromptLoadDiagnostic, ProjectSessionContext } from '../shared/ipc-channels'
import { sameProjectSessionContext } from '../shared/project-session-context'
import { ipc } from './ipc-client'
import { requireIpcSuccess } from './ipc-result'
import { currentInterfaceLocale } from '../stores/locale-store'
import { catalogNote, caughtFailure, failureText, authorError, IPC_HANDLER_FAILED, isRegisteredErrorCode, resultFailure } from '../i18n/app-errors'
import { AuthorError, authorOwned, codeOf, failureCode, note, type Failure } from '../shared/failure'
import type { PromptTemplate } from './prompt-templates'
import { resolveWritingLanguage, type WritingLanguage } from '../shared/writing-language'

const PROMPT_FILE_UNREADABLE = 'PROMPT_FILE_UNREADABLE'
const SHOWN_FILES = 3
const damagedFilesNote = (names: readonly string[]) => {
  const files = authorOwned(names.slice(0, SHOWN_FILES).join(', '))
  if (names.length === 1) return catalogNote('error.promptFileDamaged', { file: files })
  return names.length > SHOWN_FILES ? catalogNote('error.promptFilesDamagedMore', { files, count: names.length }) : catalogNote('error.promptFilesDamaged', { files })
}
const diagnosticsFailure = (diagnostics: readonly PromptLoadDiagnostic[]): Failure => {
  const rejected = diagnostics.find(item => item.failure)?.failure
  if (rejected) return rejected
  const names = diagnostics.map(item => item.path.split(/[\\/]/u).at(-1)!)
  return { code: failureCode(diagnostics[0]!.error) ?? PROMPT_FILE_UNREADABLE, note: damagedFilesNote(names) }
}
/** 单个文件读不出的码，与内容损坏一样列进文件名。 */
const FILE_READ_CODES: ReadonlySet<string> = new Set([IPC_HANDLER_FAILED, 'PROJECT_FILE_READ_FAILED', 'PROJECT_FILE_NOT_FOUND', 'PROJECT_FILE_OUTSIDE_PROJECT'])
/** 只有对所有文件都成立的读取层原因（会话已换、租约过期）才留它的说明。 */
const diagnosticOf = (failure: Failure | undefined): Pick<PromptLoadDiagnostic, 'error' | 'failure'> => {
  const code = failure && codeOf(failure)
  return { error: code ?? PROMPT_FILE_UNREADABLE, ...(failure && !(code && FILE_READ_CODES.has(code)) && (failure.note || isRegisteredErrorCode(code)) ? { failure } : {}) }
}

const sessionChangedError = () => authorError(currentInterfaceLocale(), { note: note('项目会话已变化，已拒绝读取项目提示词', 'The book session changed, so project prompts were not read.', 'プロジェクトのセッションが切り替わったため、プロジェクトのプロンプトを読み込みませんでした。') })

export type PromptSource = 'builtin' | 'global' | 'project'

export interface ResolvedPrompt {
  template: PromptTemplate
  source: PromptSource
}

export type PromptCommit =
  | { action: 'save'; scope: 'global'; template: PromptTemplate }
  | { action: 'delete'; scope: 'global'; key: string; writingLanguage?: WritingLanguage }
  | { action: 'save'; scope: 'project'; projectSession: ProjectSessionContext; template: PromptTemplate }
  | { action: 'delete'; scope: 'project'; projectSession: ProjectSessionContext; key: string; writingLanguage?: WritingLanguage }

export interface PromptPersistence {
  loadGlobal(): Promise<PromptLoadReceipt>
  loadProject(projectSession: ProjectSessionContext): Promise<PromptLoadReceipt>
  saveGlobal(template: PromptTemplate): Promise<void>
  saveProject(projectSession: ProjectSessionContext, template: PromptTemplate): Promise<void>
  deleteGlobal(key: string, writingLanguage?: WritingLanguage): Promise<void>
  deleteProject(projectSession: ProjectSessionContext, key: string, writingLanguage?: WritingLanguage): Promise<void>
}

export interface PromptListing {
  prompts: ResolvedPrompt[]
  globalError?: unknown
  projectError?: unknown
}

export interface PromptLoadReceipt {
  templates: PromptTemplate[]
  diagnostics: PromptLoadDiagnostic[]
}

export class PromptLoadDiagnosticsError extends AuthorError {
  constructor(readonly diagnostics: readonly PromptLoadDiagnostic[]) {
    const failure = diagnosticsFailure(diagnostics)
    super(failure, failureText(currentInterfaceLocale(), failure))
    this.name = 'PromptLoadDiagnosticsError'
  }
}

function diagnosticsError(
  diagnostics: readonly PromptLoadDiagnostic[],
  writingLanguage: WritingLanguage,
): PromptLoadDiagnosticsError | undefined {
  const relevant = diagnostics.filter(item => diagnosticMatchesLanguage(item, writingLanguage))
  return relevant.length > 0 ? new PromptLoadDiagnosticsError(relevant) : undefined
}

function freezeSession(projectSession: ProjectSessionContext): ProjectSessionContext {
  return Object.freeze({ ...projectSession })
}

function sessionKey(projectSession: ProjectSessionContext): string {
  return `${projectSession.projectId}\u0000${projectSession.leaseId}\u0000${projectSession.projectPath}`
}

function localizedKey(key: string, writingLanguage: WritingLanguage): string {
  return `${key}\u0000${writingLanguage}`
}

function diagnosticMatchesLanguage(
  diagnostic: PromptLoadDiagnostic,
  writingLanguage: WritingLanguage,
): boolean {
  return diagnostic.key === undefined
    || resolveWritingLanguage(diagnostic.writingLanguage) === writingLanguage
}

function keepDiagnosticAfterChange(
  diagnostic: PromptLoadDiagnostic,
  key: string,
  writingLanguage: WritingLanguage,
): boolean {
  return diagnostic.key !== key
    || resolveWritingLanguage(diagnostic.writingLanguage) !== writingLanguage
}

function setLocalizedTemplate(target: Map<string, PromptTemplate>, template: PromptTemplate): void {
  target.set(localizedKey(template.key, template.writingLanguage), template)
}

function promptKeyFromFilename(filename: string): string {
  return filename.replace(/\.json$/u, '').replace(/\.(?:zh-CN|en-US)$/u, '')
}

function promptLanguageFromFilename(filename: string): WritingLanguage | undefined {
  const match = filename.match(/\.(zh-CN|en-US)\.json$/u)
  return match?.[1] as WritingLanguage | undefined
}

interface ProjectLayer {
  owner: ProjectSessionContext
  prompts: ReadonlyMap<string, PromptTemplate>
  diagnostics: readonly PromptLoadDiagnostic[]
}

export class PromptCatalog {
  private readonly builtins: ReadonlyMap<string, PromptTemplate>
  private globalPrompts = new Map<string, PromptTemplate>()
  private globalDiagnostics: readonly PromptLoadDiagnostic[] = []
  private globalLoad: Promise<void> | null = null
  private globalLoaded = false
  private projectCache: ProjectLayer | null = null
  private projectLoads = new Map<string, Promise<void>>()

  constructor(
    builtins: readonly PromptTemplate[],
    private readonly persistence: PromptPersistence,
    private readonly currentProjectSession: () => ProjectSessionContext | null,
  ) {
    this.builtins = new Map(builtins.map((template) => [template.key, template]))
  }

  async resolve(
    key: string,
    projectSession?: ProjectSessionContext,
    writingLanguage: WritingLanguage = 'zh-CN',
  ): Promise<ResolvedPrompt | undefined> {
    await this.ensureGlobalLoaded()
    if (projectSession) await this.ensureProjectLoaded(projectSession)
    const projectLayer = this.projectLayerFor(projectSession)
    if (projectSession && !projectLayer) throw sessionChangedError()
    const localized = localizedKey(key, writingLanguage)
    const project = projectLayer?.prompts.get(localized)
    if (project) return { template: project, source: 'project' }
    this.throwIfTargetDamaged(key, writingLanguage, projectLayer?.diagnostics ?? [])

    const global = this.globalPrompts.get(localized)
    if (global) return { template: global, source: 'global' }
    this.throwIfTargetDamaged(key, writingLanguage, this.globalDiagnostics)

    const builtin = this.builtins.get(key)
    return builtin ? { template: builtin, source: 'builtin' } : undefined
  }

  async list(
    projectSession?: ProjectSessionContext,
    writingLanguage: WritingLanguage = 'zh-CN',
  ): Promise<PromptListing> {
    const [globalError, projectLoadError] = await Promise.all([
      this.ensureGlobalLoaded().then(
        () => diagnosticsError(this.globalDiagnostics, writingLanguage),
        (error: unknown) => error,
      ),
      projectSession && this.ensureProjectLoaded(projectSession).then(() => undefined, (error: unknown) => error),
    ])
    const projectLayer = this.projectLayerFor(projectSession)
    const projectError = projectLoadError
      ?? (projectSession && (projectLayer ? diagnosticsError(projectLayer.diagnostics, writingLanguage) : sessionChangedError()))
    const projectPrompts = projectLayer?.prompts
    const keys = new Set(this.builtins.keys())
    for (const template of this.globalPrompts.values()) keys.add(template.key)
    for (const template of projectPrompts?.values() ?? []) keys.add(template.key)
    const prompts = [...keys].flatMap((key): ResolvedPrompt[] => {
      const localized = localizedKey(key, writingLanguage)
      const project = projectPrompts?.get(localized)
      if (project) return [{ template: project, source: 'project' }]
      const global = this.globalPrompts.get(localized)
      if (global) return [{ template: global, source: 'global' }]
      const builtin = this.builtins.get(key)
      return builtin ? [{ template: builtin, source: 'builtin' }] : []
    })
    return {
      prompts,
      ...(globalError === undefined ? {} : { globalError }),
      ...(projectError === undefined ? {} : { projectError }),
    }
  }

  async commit(change: PromptCommit): Promise<boolean> {
    try {
      await this.ensureGlobalLoaded()
      if (change.scope === 'global') {
        if (change.action === 'save') {
          await this.persistence.saveGlobal(change.template)
          setLocalizedTemplate(this.globalPrompts, change.template)
          this.globalDiagnostics = this.globalDiagnostics.filter(item => keepDiagnosticAfterChange(
            item,
            change.template.key,
            change.template.writingLanguage,
          ))
        } else {
          const writingLanguage = resolveWritingLanguage(change.writingLanguage)
          await this.persistence.deleteGlobal(change.key, writingLanguage)
          this.globalPrompts.delete(localizedKey(change.key, writingLanguage))
          this.globalDiagnostics = this.globalDiagnostics.filter(item => keepDiagnosticAfterChange(
            item,
            change.key,
            writingLanguage,
          ))
        }
        return true
      }

      const owner = freezeSession(change.projectSession)
      await this.ensureProjectLoaded(owner)
      if (!this.projectLayerFor(owner)) return false

      if (change.action === 'save') {
        await this.persistence.saveProject(owner, change.template)
      } else {
        await this.persistence.deleteProject(owner, change.key, resolveWritingLanguage(change.writingLanguage))
      }

      const current = this.projectLayerFor(owner)
      if (!current) return false
      const next = new Map(current.prompts)
      if (change.action === 'save') setLocalizedTemplate(next, change.template)
      else next.delete(localizedKey(change.key, resolveWritingLanguage(change.writingLanguage)))
      const changedKey = change.action === 'save' ? change.template.key : change.key
      const changedLanguage = change.action === 'save'
        ? change.template.writingLanguage
        : resolveWritingLanguage(change.writingLanguage)
      this.projectCache = {
        owner,
        prompts: next,
        diagnostics: current.diagnostics.filter(item => keepDiagnosticAfterChange(
          item,
          changedKey,
          changedLanguage,
        )),
      }
      return true
    } catch {
      return false
    }
  }

  private async ensureGlobalLoaded(): Promise<void> {
    if (this.globalLoaded) return
    if (!this.globalLoad) {
      this.globalLoad = this.persistence.loadGlobal()
        .then((receipt) => {
          const loaded = new Map<string, PromptTemplate>()
          for (const template of receipt.templates) {
            if (isValidPromptTemplate(template)) setLocalizedTemplate(loaded, template)
          }
          this.globalPrompts = loaded
          this.globalDiagnostics = receipt.diagnostics
          this.globalLoaded = true
        })
        .finally(() => { this.globalLoad = null })
    }
    await this.globalLoad
  }

  private async ensureProjectLoaded(projectSession: ProjectSessionContext): Promise<void> {
    const owner = freezeSession(projectSession)
    if (!this.isCurrent(owner) || this.projectLayerFor(owner)) return
    const key = sessionKey(owner)

    let loading = this.projectLoads.get(key)
    if (!loading) {
      loading = this.persistence.loadProject(owner)
        .then((receipt) => {
          if (!this.isCurrent(owner)) return
          const prompts = new Map<string, PromptTemplate>()
          for (const template of receipt.templates) {
            if (isValidPromptTemplate(template)) setLocalizedTemplate(prompts, template)
          }
          this.projectCache = { owner, prompts, diagnostics: receipt.diagnostics }
        })
        .finally(() => { this.projectLoads.delete(key) })
      this.projectLoads.set(key, loading)
    }
    await loading
  }

  private isCurrent(projectSession: ProjectSessionContext): boolean {
    return sameProjectSessionContext(projectSession, this.currentProjectSession())
  }

  private projectLayerFor(projectSession: ProjectSessionContext | undefined): ProjectLayer | null {
    if (
      !projectSession
      || !this.projectCache
      || !this.isCurrent(projectSession)
      || !sameProjectSessionContext(projectSession, this.projectCache.owner)
    ) return null
    return this.projectCache
  }

  private throwIfTargetDamaged(
    key: string,
    writingLanguage: WritingLanguage,
    diagnostics: readonly PromptLoadDiagnostic[],
  ): void {
    const relevant = diagnostics.filter((item) => (
      (item.key === undefined || item.key === key)
      && diagnosticMatchesLanguage(item, writingLanguage)
    ))
    if (relevant.length > 0) throw new PromptLoadDiagnosticsError(relevant)
  }
}

async function retireProjectLegacyPrompt(session: ProjectSessionContext, key: string) {
  const result = await ipc.invokeWithProjectSession(session, 'fs:retire-legacy-prompt', key, session.projectPath)
  if (!result.success) throw result.failure
}

export const ipcPromptPersistence: PromptPersistence = {
  async loadGlobal() {
    if (!ipc.isElectron) return { templates: [], diagnostics: [] }
    return await ipc.invoke('prompt:load-global') as unknown as PromptLoadReceipt
  },

  async loadProject(projectSession) {
    const dirPath = `${projectSession.projectPath}/${CANONICAL_PROJECT_DIRECTORY}/prompts`
    const exists = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:check-exists',
      dirPath,
      projectSession.projectPath,
    )
    if (!exists) return { templates: [], diagnostics: [] }

    const files = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:list-dir',
      dirPath,
      projectSession.projectPath,
    )
    const jsonFiles = files.filter((entry) => !entry.isDir && entry.name.endsWith('.json'))
    const loaded = await mapBounded(jsonFiles, PROMPT_FILE_READ_CONCURRENCY, async (file): Promise<{ prompt?: PromptTemplate, diagnostic?: PromptLoadDiagnostic }> => {
      const damaged = (failure: Failure | undefined) => ({ diagnostic: {
        key: promptKeyFromFilename(file.name),
        ...(promptLanguageFromFilename(file.name)
          ? { writingLanguage: promptLanguageFromFilename(file.name) }
          : {}),
        path: file.path,
        ...diagnosticOf(failure),
      } })
      try {
        const result = await ipc.invokeWithProjectSession(
          projectSession,
          'fs:read-file',
          file.path,
          projectSession.projectPath,
        )
        if (!result.success) return damaged(resultFailure(result))
        if (!result.content.trim()) return {}
        const parsed = JSON.parse(result.content) as PromptTemplate
        if (!isValidPromptTemplate(parsed)) throw new Error('PROMPT_TEMPLATE_INVALID')
        const filenameKey = file.name.slice(0, -'.json'.length)
        const expectedFilename = `${parsed.key}.${parsed.writingLanguage}`
        if (expectedFilename !== filenameKey) throw new Error('PROMPT_FILENAME_MISMATCH')
        return { prompt: parsed }
      } catch (error) {
        return damaged(caughtFailure(error))
      }
    })
    const prompts = loaded.flatMap(item => item.prompt ?? [])
    const diagnostics = loaded.flatMap(item => item.diagnostic ?? [])
    return {
      templates: prompts,
      diagnostics: diagnostics.filter(item => item.writingLanguage || !prompts.some(
        prompt => prompt.key === item.key && prompt.writingLanguage === 'zh-CN',
      )),
    }
  },

  async saveGlobal(template) {
    requireIpcSuccess(
      await ipc.invoke('prompt:save-global', { ...template }),
      ['保存自定义提示词', 'save the custom prompt', 'カスタムプロンプトの保存'],
    )
  },

  async saveProject(projectSession, template) {
    const dirPath = `${projectSession.projectPath}/${CANONICAL_PROJECT_DIRECTORY}/prompts`
    const exists = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:check-exists',
      dirPath,
      projectSession.projectPath,
    )
    if (!exists) {
      requireIpcSuccess(await ipc.invokeWithProjectSession(
        projectSession,
        'fs:mkdir',
        `${projectSession.projectPath}/${CANONICAL_PROJECT_DIRECTORY}`,
        projectSession.projectPath,
      ), ['创建项目配置目录', 'create the project settings folder', 'プロジェクト設定フォルダーの作成'])
      requireIpcSuccess(await ipc.invokeWithProjectSession(
        projectSession,
        'fs:mkdir',
        dirPath,
        projectSession.projectPath,
      ), ['创建项目提示词目录', 'create the project prompt folder', 'プロジェクトのプロンプトフォルダーの作成'])
    }
    requireIpcSuccess(await ipc.invokeWithProjectSession(
      projectSession,
      'fs:write-file',
      `${dirPath}/${template.key}.${template.writingLanguage}.json`,
      JSON.stringify(template, null, 2),
      projectSession.projectPath,
    ), ['保存项目提示词', 'save the project prompt', 'プロジェクトのプロンプトの保存'])
    if (template.writingLanguage === 'zh-CN') {
      const legacyName = `${template.key}.json`
      try {
        await retireProjectLegacyPrompt(projectSession, template.key)
      } catch (error) {
        console.error('[prompts] 规整提示词失败:', `${dirPath}/${legacyName}`, error)
      }
    }
  },

  async deleteGlobal(key, writingLanguage = 'zh-CN') {
    requireIpcSuccess(
      await ipc.invoke('prompt:delete-global', key, writingLanguage),
      ['删除自定义提示词', 'delete the custom prompt', 'カスタムプロンプトの削除'],
    )
  },

  async deleteProject(projectSession, key, writingLanguage = 'zh-CN') {
    const dirPath = `${projectSession.projectPath}/${CANONICAL_PROJECT_DIRECTORY}/prompts`
    const filePath = `${dirPath}/${key}.${writingLanguage}.json`
    if (writingLanguage === 'zh-CN') await retireProjectLegacyPrompt(projectSession, key)
    const exists = await ipc.invokeWithProjectSession(
      projectSession,
      'fs:check-exists',
      filePath,
      projectSession.projectPath,
    )
    if (exists) {
      requireIpcSuccess(await ipc.invokeWithProjectSession(
        projectSession,
        'fs:write-file',
        filePath,
        '',
        projectSession.projectPath,
      ), ['删除项目提示词', 'delete the project prompt', 'プロジェクトのプロンプトの削除'])
    }
  },
}

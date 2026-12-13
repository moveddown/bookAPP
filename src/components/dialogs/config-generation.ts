import type { LocalizedText } from '../../i18n/core'
import type { NovelConfig } from '../../shared/ipc-channels'
import { createConfigGenerationWorkflow } from '../../services/workflows/architecture-workflow'
import { routeModelId } from '../../services/model-routing'
import { activeInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { draftUnitsText } from '../../shared/draft-units'
import { resolveWritingLanguage } from '../../shared/writing-language'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore, workflowResourceConflictMessage } from '../../stores/workflow-store'
import { toast } from '../ui/Toast'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { pluralEn } from '../../shared/plural-en'
import { configText } from '../../shared/novel-config-ai-sources'

export function configFieldsToExpand(config: Partial<NovelConfig> | undefined, text: LocalizedText): string[] {
  const labels: [unknown, string][] = [
    [config?.coreOutline, text('核心大纲', 'Core outline', 'コアアウトライン')],
    [config?.worldSetting, text('世界观设定', 'World setting', '世界観の設定')],
    [config?.goldenFinger, text('金手指体系', 'Special advantage', '特殊能力の仕組み')],
    [config?.protagonistProfile, text('主角人设', 'Protagonist profile', '主人公の設定')],
    [config?.globalGuidance, text('全局写作要求', 'Global writing guidance', '作品全体の執筆指示')],
    [config?.writingStyle, text('文风', 'Writing style', '文体')],
    [config?.referenceWorks, text('参考作品', 'Reference works', '参考作品')],
    [config?.subGenre, text('细分类型', 'Subgenre', 'サブジャンル')],
  ]
  return labels.filter(([value]) => configText(value).trim()).map(([, label]) => label)
}

export function startConfigGeneration({ idea, projectSession, onGenerated }: {
  idea: string
  projectSession: ProjectSessionContext
  onGenerated: (config: Partial<NovelConfig>) => void
}): boolean {
  const text = useLocaleStore.getState().text
  const { addLog, startWorkflow } = useWorkflowStore.getState()
  if (!routeModelId('generate-global-config')) {
    addLog('error', text('请先在设置中配置 AI 模型', 'Configure an AI model in Settings first.', '先に「設定」でAIモデルを設定してください。'))
    return false
  }
  const config = useProjectStore.getState().currentProject?.novelConfig
  const totalChapters = config?.totalChapters || 100
  const wordsPerChapter = config?.wordsPerChapter || 3000
  const perChapter = draftUnitsText(wordsPerChapter, resolveWritingLanguage(config?.writingLanguage), activeInterfaceLocale(useLocaleStore.getState()))
  const workflow = createConfigGenerationWorkflow({
    projectPath: projectSession.projectPath,
    projectSession,
    idea,
    totalChapters,
    wordsPerChapter,
    onGenerated,
  })
  const conflict = useWorkflowStore.getState().getResourceConflict(workflow)
  if (conflict) {
    toast.warning(workflowResourceConflictMessage(useLocaleStore.getState().locale, conflict.title))
    return false
  }
  toast.info(text('正在根据脑洞生成小说配置...', 'Generating novel configuration from your idea...', 'アイデアをもとに作品設定を生成しています。'))
  addLog('info', text(`正在根据创作脑洞生成小说配置（规模：${totalChapters} 章，每章 ${perChapter}）...`, `Generating novel configuration (${totalChapters} ${pluralEn(totalChapters, 'chapter')}, ${perChapter} per chapter)...`, `アイデアをもとに作品設定を生成しています（全${totalChapters}章、1章あたり${perChapter}）。`))
  void startWorkflow(workflow)
  return true
}

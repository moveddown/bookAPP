import { subscriptionActive } from '../../../shared/codex'
import { useState, type ReactNode } from 'react'
import { ExternalLink, Plus } from 'lucide-react'
import type { ModelProfile } from '../../../shared/ipc-channels'
import { MODEL_STAGES, routeStageModel } from '../../../shared/model-stage-routing'
import { BUILTIN_PRESETS } from '../../../shared/provider-presets'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { openModelProviderResource } from '../../settings/model-provider-resource'
import { leaveSettings, useUnsavedSettings } from '../../settings/unsaved-settings'
import { ModelForm } from '../../settings/ModelForm'
import { useModelSection } from '../../settings/use-model-section'
import { Button } from '../../ui/Button'
import { DangerConfirm } from '../../ui/DangerConfirm'
import { EmptyState } from '../../ui/EmptyState'
import { Notice } from '../../ui/Notice'
import ModelProfileList from './ModelProfileList'

export default function ModelsSection({ purposes, header }: { purposes: ModelProfile['purposes']; header: (action: ReactNode) => ReactNode }) {
  const text = useLocaleStore(s => s.text)
  const section = useModelSection(purposes)
  useUnsavedSettings(section.editingDirty)
  const [deleting, setDeleting] = useState<ModelProfile | null>(null)
  const retrieval = section.isEmbeddingSection
  const kind = retrieval ? text('检索模型', 'retrieval model', '検索モデル') : text('模型', 'model', 'モデル')
  const subscription = useLLMStore(s => subscriptionActive(s.models, s))
  const embeddingMissing = useLLMStore(s => retrieval && s.loaded && !s.defaultEmbeddingModelId)
  const stagesAssigned = useLLMStore(s => !retrieval && MODEL_STAGES.some(stage => {
    const route = routeStageModel(stage, s)
    return route.source === 'stage' && route.modelId !== s.defaultModelId
  }))
  const signUp = () => void openModelProviderResource('siliconflow-invite', text)
  const add = <Button variant="secondary" onClick={section.add}><Plus size={14} aria-hidden="true" />{text(`添加${kind}`, `Add ${kind}`, `${kind}を追加`)}</Button>

  if (section.editingModel) {
    return (
      <>
        {header(null)}
        <ModelForm
          key={section.editingModel.id}
          model={section.editingModel}
          onChange={section.setEditingModel}
          onSave={() => void section.save()}
          onCancel={section.cancelEdit}
          saving={section.saving}
          purposeOptions={purposes}
          presets={BUILTIN_PRESETS}
        />
      </>
    )
  }

  const deletingDefault = deleting !== null && deleting.id === section.defaultId
  return (
    <>
      {header(section.models.length > 0 ? add : null)}
      {subscription && (
        <Notice tone="warn" title={text('Codex 订阅模式', 'Codex subscription mode', 'Codex サブスクリプション')}>
          {text('默认或分工模型使用了 Codex。为避免额外费用，已暂停其他生成模型、向量检索和重排。写作可使用本地全文检索。请检查分工模型。', 'Codex is assigned. Other generation services, embeddings and reranking are paused to avoid extra charges. Local full-text search remains available. Check stage models.', '追加料金を防ぐため他の生成モデル、ベクトル検索と再ランクを停止しています。全文検索は利用できます。')}
        </Notice>
      )}
      {retrieval && !subscription && (embeddingMissing
        ? (
          <Notice
            tone="warn"
            title={text('检索模型是必需配置', 'A retrieval model is required', '検索モデルの設定が必要です。')}
            actions={<Button variant="secondary" onClick={signUp}><ExternalLink size={14} aria-hidden="true" />{text('去 SiliconFlow 免费注册', 'Sign up free at SiliconFlow', 'SiliconFlow に無料登録')}</Button>}
          >
            <p>{text('知识库靠它按意思找回伏笔、人物和前文。不配就借用生成模型，多数生成模型做不了。SiliconFlow 免费提供 BAAI/bge-m3，注册后填入密钥就能用。', 'The knowledge base uses it to recall foreshadowing, characters and earlier chapters by meaning. Without one, it borrows the generation model, and most cannot do this. SiliconFlow offers BAAI/bge-m3 for free: sign up and add your key.', 'ナレッジベースで伏線や人物、前の章の文章を意味で探すには検索モデルが必要です。未設定のときに代用する生成モデルの多くは検索に対応しませんが、SiliconFlow に登録し、API Key を入力すれば無料の BAAI/bge-m3 を使えます。')}</p>
            {section.models.length > 0 && <p>{text('已经添加过的话，在下面的「更多」菜单里把它设为默认。', 'If you already added one, make it the default from its “More” menu below.', '追加済みの場合は、下の「その他の操作」メニューからデフォルトに設定してください。')}</p>}
          </Notice>
        )
        : (
          <Notice
            tone="info"
            title={text('免费的检索模型', 'A free retrieval model', '無料の検索モデル')}
            actions={<Button variant="secondary" size="sm" onClick={signUp}><ExternalLink size={14} aria-hidden="true" />{text('去 SiliconFlow 注册', 'Sign up at SiliconFlow', 'SiliconFlow に登録')}</Button>}
          >
            {text('SiliconFlow 提供免费的 BAAI/bge-m3，注册后填上密钥就能用。', 'SiliconFlow offers BAAI/bge-m3 for free. Sign up and add your key.', 'SiliconFlow の BAAI/bge-m3 は無料です。登録して API Key を入力すると利用できます。')}
          </Notice>
        ))}
      {stagesAssigned && (
        <Notice
          tone="info"
          title={text('部分环节在「分工模型」里另有指定', 'Some stages use their own model', '一部の工程には「工程別モデル」で別のモデルが指定されています。')}
          actions={<Button variant="secondary" size="sm" onClick={() => leaveSettings(() => useLayoutStore.setState({ settingsSection: 'stage-models' }))}>{text('去分工模型', 'Go to Models by stage', '「工程別モデル」を開く')}</Button>}
        >
          {text('这些环节不用这里的默认模型。', 'Those stages do not use the default set here.', 'これらの工程では、ここで設定したデフォルトモデルは使いません。')}
        </Notice>
      )}
      {section.models.length === 0
        ? (
          <div className="stage-set-card">
            <EmptyState
              heading={retrieval ? text('还没有检索模型', 'No retrieval model yet', '検索モデルがまだありません。') : text('还没有添加模型', 'No models yet', 'モデルがまだありません。')}
              description={retrieval
                ? text('添加一个之后，知识库就能按意思找到相关段落。', 'Add one so the knowledge base can find passages by meaning.', 'モデルを追加すると、ナレッジベースで意味の近い段落を探せます。')
                : text('写作、审稿、修稿都要用到它。添加的第一个会成为默认模型。', 'Writing, reviews and revisions all need one. The first you add becomes the default.', '執筆、レビュー、改稿に使います。最初に追加したモデルがデフォルトになります。')}
              action={<Button variant="primary" onClick={section.add}><Plus size={14} aria-hidden="true" />{text(`添加${kind}`, `Add ${kind}`, `${kind}を追加`)}</Button>}
            />
          </div>
        )
        : (
          <ModelProfileList
            models={section.models}
            defaultId={section.defaultId}
            label={retrieval ? text('检索模型', 'Retrieval models', '検索モデル') : text('AI 模型', 'AI models', 'AIモデル')}
            onEdit={section.edit}
            onSetDefault={modelId => void section.setDefault(modelId)}
            onDelete={setDeleting}
          />
        )}
      <DangerConfirm
        open={deleting !== null}
        onOpenChange={open => { if (!open) setDeleting(null) }}
        title={text(`删除「${deleting ? deleting.name || deleting.modelName : ''}」？`, `Delete “${deleting ? deleting.name || deleting.modelName : ''}”?`, `「${deleting ? deleting.name || deleting.modelName : ''}」を削除しますか？`)}
        consequence={deletingDefault
          ? text(`它是默认${kind}。删除后要先另选一个默认${kind}，${retrieval ? '知识库才能按意思检索' : '才能继续用 AI 写作、审稿'}。`, `It is the default ${kind}. After deleting it, choose another default before ${retrieval ? 'the knowledge base can search by meaning' : 'AI writing and reviews work again'}.`, `デフォルトの${kind}です。削除後は別のデフォルトの${kind}を選ぶまで、${retrieval ? 'ナレッジベースで意味の近い文章を検索できません' : 'AIでの執筆やレビューを続けられません'}。`)
          : text('这个模型的名称、接口地址和密钥会从本机删除。', 'Its name, endpoint and key are removed from this computer.', 'このモデルの名前、エンドポイントのアドレス、API Key をこのパソコンから削除します。')}
        recoverability={text('删除后无法恢复，需要时重新添加。', 'This cannot be undone. Add it again if you need it.', '削除すると元に戻せません。必要になったらもう一度追加してください。')}
        cancelLabel={text('取消', 'Cancel', 'キャンセル')}
        confirmLabel={text('删除模型', 'Delete model', 'モデルを削除')}
        onConfirm={() => { if (deleting) void section.remove(deleting.id) }}
      />
    </>
  )
}

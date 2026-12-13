import { useLocaleStore } from '../../stores/locale-store'
import { navigate } from '../../stores/navigation/navigation-intents'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'

export default function ModelMissingNotice() {
  const text = useLocaleStore(s => s.text)
  return (
    <Notice
      tone="info"
      title={text('还没有连接 AI 模型', 'No AI model connected yet', 'AIモデルが未接続です')}
      actions={(
        <Button variant="secondary" size="sm" onClick={() => navigate({ kind: 'settings', section: 'llm' })}>
          {text('添加模型', 'Add a model', 'モデルを追加')}
        </Button>
      )}
    >
      {text('不用模型也能新建作品、手写设定；写作、审稿、修稿和 AI 填充要用到它。', 'You can start a book and write its setup without one. Writing, reviews, revisions and AI fill need it.', 'モデルがなくても作品を作成し、作品設定を手で書けます。AIでの執筆、レビュー、改稿、自動入力にはモデルが必要です。')}
    </Notice>
  )
}

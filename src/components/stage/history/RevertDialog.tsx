import { RotateCcw } from 'lucide-react'
import { useLocaleStore } from '../../../stores/locale-store'
import { Button } from '../../ui/Button'
import { InkDialog } from '../InkDialog'

interface RevertDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  chapterNumber: number
  source: string
  nextVersion: number
  current: string
  finalized: boolean
  busy: boolean
  onConfirm: () => void
}

export default function RevertDialog({ open, onOpenChange, chapterNumber, source, nextVersion, current, finalized, busy, onConfirm }: RevertDialogProps) {
  const text = useLocaleStore(s => s.text)
  return (
    <InkDialog
      open={open}
      onOpenChange={onOpenChange}
      title={text(`回退到${source}？`, `Revert to ${source}?`, `${source}に戻しますか？`)}
      description={text(
        `会用${source}的内容新建一份草稿 v${nextVersion}，作为第 ${chapterNumber} 章的当前稿。`,
        `This creates draft v${nextVersion} from ${source} and makes it the current draft of chapter ${chapterNumber}.`,
        `${source}の内容で草稿 v${nextVersion}を作成し、第${chapterNumber}章の現在の原稿にします。`,
      )}
      footer={(
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>{text('取消', 'Cancel', 'キャンセル')}</Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm}>
            <RotateCcw size={14} aria-hidden="true" />{text('新建回滚草稿', 'Create rollback draft', '巻き戻し用の草稿を作成')}
          </Button>
        </>
      )}
    >
      <p className="pi-dialog-text">{text(`现在的${current}和所有历史版本都会保留，随时可以再切回去。`, `${current} and every earlier version stay, so you can switch back at any time.`, `現在の${current}と過去の全バージョンは保持され、いつでも切り替えられます。`)}</p>
      {finalized && (
        <p className="pi-dialog-text">{text(
          `这一章已定稿：回退会重新打开第 ${chapterNumber} 章，新稿定稿后替换现在的定稿，在那之前仍用现在的定稿。`,
          `This chapter is finalized, so reverting reopens chapter ${chapterNumber}. Finalizing the new draft replaces the current final; until then, the current final still applies.`,
          `定稿済みの第${chapterNumber}章を開き直します。新しい草稿を定稿するまでは現在の定稿を使い、その後は新しい定稿に差し替えます。`,
        )}</p>
      )}
    </InkDialog>
  )
}

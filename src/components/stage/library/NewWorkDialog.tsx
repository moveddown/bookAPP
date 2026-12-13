import { useId } from 'react'
import { FolderOpen } from 'lucide-react'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useNewProjectForm } from '../../dialogs/use-new-project-form'
import { Button } from '../../ui/Button'
import { InkDialog } from '../InkDialog'

export default function NewWorkDialog() {
  const text = useLocaleStore(s => s.text)
  const open = useLayoutStore(s => s.newProjectOpen)
  const close = useLayoutStore(s => s.closeNewProject)
  const form = useNewProjectForm(open, close)
  const nameId = useId()
  const folderId = useId()
  const reasonId = useId()
  const reason = form.creating ? null
    : !form.path ? text('先选保存位置，作品会建在那个文件夹里。', 'Choose a location first; the book is created in that folder.', '先に保存先を選んでください。そのフォルダー内に作品を作成します。')
      : !form.name.trim() ? text('先起个作品名。', 'Give the book a title first.', '先に作品名を入力してください。') : null

  return (
    <InkDialog
      open={open}
      onOpenChange={next => { if (!next) close() }}
      title={text('新建作品', 'New book', '作品を新規作成')}
      description={text('起个名字，选好保存位置。类型、篇幅这些在下一步的设定里填。', 'Give it a title and choose where to keep it. Genre, length and the rest come next, in setup.', '作品名と保存先を指定してください。ジャンルや分量は次の「作品設定」で入力します。')}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{text('取消', 'Cancel', 'キャンセル')}</Button>
          <Button variant="primary" disabled={!form.canCreate} aria-describedby={reason ? reasonId : undefined} onClick={() => void form.create()}>
            {form.creating ? text('正在创建…', 'Creating…', '作成中…') : text('创建作品', 'Create book', '作品を作成')}
          </Button>
        </>
      )}
    >
      <div className="pi-field">
        <label htmlFor={nameId}>{text('作品名', 'Title', '作品名')}</label>
        <input
          id={nameId}
          className="pi-input"
          value={form.name}
          autoFocus
          autoComplete="off"
          placeholder={text('如：雨夜列车', 'e.g. The Night Train', '例：雨の夜の列車')}
          onChange={event => form.setName(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && form.canCreate) void form.create()
          }}
        />
      </div>
      <div className="pi-field">
        <label htmlFor={folderId}>{text('保存位置', 'Location', '保存先')}</label>
        <div className="stage-field-row">
          <input
            id={folderId}
            className="pi-input"
            value={form.path?.displayName ?? ''}
            readOnly
            placeholder={text('选择一个文件夹，作品会建在它里面', 'Choose a folder; the book is created inside it', '作品を作成するフォルダーを選んでください。')}
          />
          <Button variant="secondary" onClick={() => void form.selectFolder()}>
            <FolderOpen size={14} aria-hidden="true" />
            {text('选择', 'Choose', '選択')}
          </Button>
        </div>
      </div>
      {reason && <p id={reasonId} className="stage-dialog-hint">{reason}</p>}
    </InkDialog>
  )
}

import { BLUEPRINT_BRIDGE_FIELDS } from '../../../shared/blueprint-bridge-fields'
import { useEditorStore, type EditorTab } from '../../../stores/editor-store'
import { useLocaleStore } from '../../../stores/locale-store'
import CodeMirrorEditor from '../../editor/CodeMirrorEditor'
import { planningRemainingText } from '../../run/run-recovery'
import { Notice } from '../../ui/Notice'
import { PlanningRecoveryFrame } from '../PlanningRecoveryFrame'
import { useBlueprintRecovery } from './use-blueprint-recovery'

export default function BlueprintRecovery({ tab, projectKey }: { tab: EditorTab; projectKey: string }) {
  const text = useLocaleStore(state => state.text)
  const recovery = useBlueprintRecovery(tab, projectKey)
  const { currentTab, context, busy, sessionCurrent } = recovery
  const candidate = context?.blueprintRecovery
  const continuation = context?.planningContinuation
  const editRange = tab.planningRecovery?.blueprintRecovery?.editRange
  const saved = currentTab.planningSaveSnapshot?.status === 'saved'
  const keptBridges = saved ? currentTab.planningSaveSnapshot?.keptBridges ?? [] : []
  const unavailable = candidate?.writeState === 'unavailable'
  const canSave = !busy && sessionCurrent && !saved
    && (candidate?.writeState === 'ready' || Boolean(candidate?.saved && currentTab.planningSaveSnapshot?.status === 'pending'))
  const canContinue = !busy && sessionCurrent && Boolean(continuation?.remainingRange) && ['ready', 'continued'].includes(continuation?.state ?? '')

  return (
    <PlanningRecoveryFrame
      label={text('蓝图恢复', 'Blueprint recovery', 'ブループリントの復元')}
      eyebrow={text('蓝图 · 恢复稿', 'Blueprint · Recovery draft', 'ブループリント · 復元稿')}
      heading={text('补齐中断的蓝图', 'Finish the interrupted blueprints', '中断したブループリントを完成させる')}
      busy={busy}
      end={{ value: recovery.end, min: editRange?.from, max: editRange?.to, disabled: unavailable, onChange: recovery.setEnd }}
      proceed={{ disabled: !canContinue, onClick: () => { void recovery.continuePlanning() } }}
      save={{ label: text('保存恢复蓝图', 'Save recovered blueprints', '復元したブループリントを保存'), disabled: !canSave, onClick: () => { void recovery.save() } }}
      primary="save"
      error={recovery.error}
      original={tab.originalContent}
      notices={<>
        {saved && <Notice tone="ok" title={text('本次恢复已保存，后续修改仅供复制。', 'This recovery is saved. Further edits can only be copied.', 'この復元は保存済みです。以降の編集はコピー用です。')} />}
        {keptBridges.length > 0 && (
          <Notice title={text('这些衔接项保留了原先定好的内容', 'These continuity fields kept their earlier values', '次のつながり項目は確定済みの内容のままです')}>
            {BLUEPRINT_BRIDGE_FIELDS.flatMap(({ key, label: [zh, en, ja] }) => {
              const chapters = keptBridges.filter(({ fields }) => fields.includes(key)).map(({ chapterNumber }) => chapterNumber)
              return chapters.length ? [text(`${zh}：第 ${chapters.join('、')} 章`, `${en}: chapter ${chapters.join(', ')}`, `${ja}：第${chapters.join('、')}章`)] : []
            }).join(text('；', '; ', '；'))}
            {text('。要改请到章节蓝图的「前后衔接与视角」里改。', '. To change them, open Continuity and point of view on the chapter blueprint.', '。変更するには章のブループリントの「前後のつながりと視点」を開いてください。')}
          </Notice>
        )}
        {unavailable ? (
          <Notice
            tone="warn"
            title={candidate.diagnostic.code === 'GENERATION_BLUEPRINTS_CLEARED'
              ? text('蓝图已清空，旧恢复稿不能保存或续接', 'Blueprints were cleared. This recovery draft cannot be saved or continued.', 'ブループリントをすべて消去したため、以前の復元稿は保存も再開もできません。')
              : candidate.diagnostic.code === 'GENERATION_DIRECTORY_PROGRESS_INVALID'
                ? text('蓝图生成进度校验失败，旧恢复稿不能保存或续接', 'Blueprint generation progress failed validation. This recovery draft cannot be saved or continued.', 'ブループリントの生成進捗を検証できず、以前の復元稿は保存も再開もできません。')
                : text('蓝图作者保存记录校验失败，旧恢复稿不能保存或续接', 'The blueprint author save record failed validation. This recovery draft cannot be saved or continued.', 'ブループリントを手動で保存した記録を検証できず、以前の復元稿は保存も再開もできません。')}
          >
            {text('原文已保留，可继续编辑或复制', 'The original text is preserved. You can still edit or copy it.', '原文は残っています。引き続き編集やコピーができます。')}
          </Notice>
        ) : (
          <Notice title={text('蓝图未完整生成，原文已保留', 'The incomplete blueprint text is preserved', 'ブループリントの生成は未完了ですが、原文は残っています。')}>
            {text('请补齐 JSON 中的引号、括号和必填内容，只保留要保存的连续完整章节。保存只写入本地，不会调用模型。', 'Complete the JSON quotes, brackets and required fields. Keep only complete consecutive chapters to save. Saving is local and does not call a model.', 'JSONの引用符、括弧、必須項目を補い、保存したい連続した完全な章だけを残してください。保存先はローカルで、モデルは呼び出しません。')}
            {continuation?.remainingRange && (
              <> {planningRemainingText(continuation.remainingRange, recovery.planningTarget(continuation.targetUnits), text)}</>
            )}
          </Notice>
        )}
        {candidate && ['in-flight', 'source-changed', 'continued'].includes(candidate.writeState) && (
          <Notice tone="warn" title={text('当前正式内容不能覆盖。可继续编辑或复制恢复稿。', 'Saved content cannot currently be replaced. You can still edit or copy this recovery draft.', '現在の正式な内容は上書きできません。復元稿は引き続き編集やコピーができます。')} />
        )}
      </>}
    >
      <CodeMirrorEditor
        mode="document"
        content={currentTab.content ?? ''}
        hideStatusBar
        onChange={value => useEditorStore.getState().updateTabContent(tab.id, value)}
        onSave={() => recovery.save()}
      />
    </PlanningRecoveryFrame>
  )
}

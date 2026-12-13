import type { LocalizedText } from '../../i18n/core'
import type { CharacterRosterSnapshot } from '../../shared/character-roster'

export type CharacterRosterRepairPresentationKind =
  | 'empty'
  | 'ready'
  | 'repair_required'
  | 'adoption_required'
  | 'inconsistent'
  | 'failed_with_data_preserved'

export interface CharacterRosterRepairPresentation {
  kind: CharacterRosterRepairPresentationKind
  label: string
  description: string
  actionLabel?: string
  actionTitle?: string
}

export function getCharacterRosterRepairPresentation(
  snapshot: CharacterRosterSnapshot | null,
  text: LocalizedText,
  failure?: string | null,
): CharacterRosterRepairPresentation | null {
  if (failure) {
    return {
      kind: 'failed_with_data_preserved',
      label: text('修复未完成，数据已保留', 'Repair did not complete; data was preserved', '修復は未完了です。データは保持されています。'),
      description: text(
        `旧版角色名单原文和已有角色卡均未被覆盖。原因：${failure}`,
        `The legacy cast text and existing cards were not overwritten. Reason: ${failure}`,
        `旧版の登場人物一覧の原文と既存の人物カードは保持されています。原因：${failure}`,
      ),
      actionLabel: text('重试安全修复', 'Retry safe repair', '安全な修復を再試行'),
      actionTitle: text('重试不会覆盖既有角色卡；仅在完整校验成功后原子提交', 'A retry preserves existing cards and commits only after complete validation', '既存の人物カードを保持し、すべての検証に成功してから一括で保存します。'),
    }
  }
  if (!snapshot) return null

  switch (snapshot.status) {
    case 'empty':
      return {
        kind: 'empty',
        label: text('尚未生成角色名单', 'Cast not generated', '登場人物一覧はまだ生成されていません'),
        description: text('请通过 AI 生成角色名单，系统会同步建立角色卡。', 'Generate the cast with AI to create its cards together.', 'AIで登場人物一覧を生成してください。人物カードも同時に作成されます。'),
      }
    case 'ready':
      return {
        kind: 'ready',
        label: text('角色名单已就绪', 'Cast ready', '登場人物一覧の準備ができました'),
        description: text('角色卡和角色名单全文已通过同一份结构化名单同步。', 'Cards and the cast text are synchronized from the same structured cast.', '人物カードと登場人物一覧の全文は、同じ構造化データから同期されています。'),
      }
    case 'legacy_repair_required':
      return {
        kind: 'repair_required',
        label: text('旧项目需要安全修复', 'Legacy project needs safe repair', '旧プロジェクトの修復が必要です'),
        description: text('检测到旧版角色名单原文但没有角色卡。原文已保留；修复会先校验完整 JSON，再一次性写入。', 'Legacy cast text has no cards. Its original text is preserved; repair validates complete JSON before one atomic write.', '旧版の登場人物一覧の原文は残っていますが、人物カードがありません。修復ではJSON全体を検証してから一括で保存します。'),
        actionLabel: text('修复角色名单', 'Repair cast', '登場人物一覧を修復'),
        actionTitle: text('从保留的旧版原文建立角色卡；失败时不覆盖任何数据', 'Build cards from the preserved legacy text; failures overwrite no data', '保持した旧版の原文から人物カードを作成します。失敗してもデータは保持されます。'),
      }
    case 'inconsistent':
      if (snapshot.migrationState === 'legacy_cards_preserved' && snapshot.entries.length > 0) {
        return {
          kind: 'adoption_required',
          label: text('既有角色卡待验证', 'Existing character cards need validation', '既存の人物カードは検証待ちです'),
          description: text('已有角色卡受到保护。请显式重建只读的角色名单全文，不会从旧 Markdown 覆盖角色卡。', 'Existing cards are protected. Explicitly rebuild the read-only cast text; legacy Markdown will not overwrite cards.', '既存の人物カードは保護されており、旧版のMarkdownで上書きされません。登場人物一覧の読み取り専用の全文を再構築してください。'),
          actionLabel: text('重建角色名单全文', 'Rebuild cast text', '登場人物一覧の全文を再構築'),
          actionTitle: text('只校验并采用现有角色卡；不会调用模型或改写角色卡', 'Validate and adopt existing cards only; no model call or card overwrite', '既存の人物カードだけを検証して使用します。モデルの呼び出しやカードの書き換えは行いません。'),
        }
      }
      return {
        kind: 'inconsistent',
        label: text('角色名单状态异常', 'Cast state is inconsistent', '登場人物一覧の状態に問題があります'),
        description: text('为避免覆盖数据，系统不会自动修复。请保留项目并联系支持。', 'To avoid overwriting data, the app will not repair automatically. Preserve the project and contact support.', 'データの上書きを防ぐため、自動修復は行いません。プロジェクトを保持したままサポートにご連絡ください。'),
      }
  }
}

export function canExplicitlyRepairCharacterRoster(
  presentation: CharacterRosterRepairPresentation | null,
): boolean {
  return presentation?.kind === 'repair_required'
    || presentation?.kind === 'adoption_required'
    || presentation?.kind === 'failed_with_data_preserved'
}

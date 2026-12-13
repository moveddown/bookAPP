import type { StepCopy } from './run-step-names'

type StepRetry = 'prompt' | 'described' | 'never' | { after: string; rerunIfSucceeded?: true }

export const CHAPTER_RESTORED_REPROJECTION_PENDING = 'CHAPTER_RESTORED_REPROJECTION_PENDING'

export const POST_PROCESS_INTERRUPTED = 'POST_PROCESS_INTERRUPTED'
/** 后处理步骤失败但报错没有码：落库只写这个标记，原文只进控制台。它不在步骤表里，重试规则与任意未知失败相同。 */
export const POST_PROCESS_STEP_FAILED = 'POST_PROCESS_STEP_FAILED'

const FINALIZATION_STEP_ERRORS: { code: RegExp; zh: string; en: string; ja: string; enMany?: string; retry: StepRetry }[] = [
  { code: /^FINALIZATION_GENERATION_INCOMPLETE$/, retry: 'prompt',
    zh: '模型这次没有返回完整结果（连接中断或输出被截断）。', en: 'The model did not return a complete result (the connection dropped or the output was cut off).',
    ja: '接続の中断または出力の打ち切りで、モデルから完全な結果が返りませんでした。' },
  { code: /^FINALIZATION_GENERATION_(ARTIFACT_REQUIRED|OUTCOME_UNKNOWN)$/, retry: 'prompt',
    zh: '正文定稿已保存，这一步没有拿到模型的结果（例如连接中断）。', en: 'The finalized chapter text is saved, but this step got no result from the model (for example, the connection dropped).',
    ja: '定稿の本文は保存済みですが、接続の中断などでこのステップの結果を受け取れませんでした。' },
  { code: /^FINALIZATION_GENERATION_RESULT_UNUSABLE$/, retry: 'prompt',
    zh: '模型返回了内容，但结果不可用（例如为空）。', en: 'The model returned a response, but the result was unusable (for example, empty).',
    ja: 'モデルの応答が空などの理由で、結果を使えませんでした。' },
  { code: /^GENERATION_FINALIZATION_RECOVERY_UNAVAILABLE$/, retry: 'prompt',
    zh: '这一步的生成记录已变化，本次没有重新生成。', en: "This step's generation record changed, so it was not generated again.",
    ja: '生成記録が変わったため、このステップは再生成していません。' },
  { code: /^GENERATION_DISPATCH_BLOCKED$/, retry: 'prompt',
    zh: '这一步还有模型请求未结束，本次没有重新生成。', en: 'A model request for this step is still unfinished, so it was not generated again.',
    ja: 'モデルのリクエストがまだ終わっていないため、このステップは再生成していません。' },
  { code: /^GENERATION_CONTEXT_LENGTH_EXCEEDED$/, retry: 'never',
    zh: '提示词超出了模型能接受的长度，再点「重试」结果也一样。请换用上下文更长的模型或调低最大输出 Tokens，再重新定稿本章。',
    en: 'The prompt is longer than the model accepts, and retrying gives the same result. Switch to a model with a longer context or lower Max output tokens, then finalize this chapter again.',
    ja: 'プロンプトがモデルの上限を超えているため、再試行しても結果は変わりません。より長い入力に対応するモデルに替えるか最大出力トークン数を減らし、この章を定稿し直してください。' },
  { code: /^CODEX_UNAVAILABLE$/, retry: 'prompt',
    zh: '未找到 Codex CLI 或无法启动。请检查安装和终端路径。', en: 'Check the Codex CLI installation and PATH.', ja: 'Codex CLI のインストールと PATH を確認してください。' },
  { code: /^CODEX_LOGIN$/, retry: 'prompt',
    zh: '请运行 codex login 并使用 ChatGPT 登录。', en: 'Sign in with ChatGPT using codex login.', ja: 'codex login で ChatGPT にログインしてください。' },
  { code: /^CODEX_LIMIT$/, retry: 'prompt',
    zh: 'Codex 额度不足或请求受限，请稍后再试。', en: 'Codex usage or rate limit reached. Try later.', ja: 'Codex の利用上限に達しました。時間をおいてください。' },
  { code: /^CODEX_TIMEOUT$/, retry: 'prompt',
    zh: 'Codex 响应超时，已停止。', en: 'Codex timed out and stopped.', ja: 'Codex がタイムアウトしました。' },
  { code: /^CODEX_INCOMPLETE$/, retry: 'prompt',
    zh: 'Codex 未返回完整有效的结果，请检查模型和网络。', en: 'Incomplete Codex result. Check the model and network.', ja: 'Codex の結果が不完全です。モデルと接続を確認してください。' },
  { code: /^CODEX_BLOCKED$/, retry: 'prompt',
    zh: '订阅模式已阻止其他模型或不兼容配置。请检查默认模型与分工设置。', en: 'Subscription mode blocked another model or incompatible settings. Check default and stage models.', ja: 'サブスクリプション設定で別のモデルまたは非互換な設定をブロックしました。' },
  { code: /^CODEX_TOOLS$/, retry: 'prompt',
    zh: '发现外部工具或不安全的线程配置，已停止 Codex。', en: 'Codex stopped due to external tools or unsafe thread settings.', ja: '外部ツールまたは安全でない設定のため Codex を停止しました。' },
  { code: /^GENERATION_PROVIDER_AUTH_FAILED$/, retry: 'described',
    zh: '正文定稿已保存，但这一步没有完成：模型服务拒绝了 API Key，可能填错、过期、没有权限或账户余额不足。到「设置」的「AI 模型」里检查 API Key，再点「重试」。',
    en: 'The finalized chapter text is saved, but this step did not finish: the model service rejected the API key. The key may be wrong, expired, or lack permission, or the account balance may be too low. Check the API key in Settings > AI models, then select Retry.',
    ja: '本文は定稿済みですが、モデルサービスが API Key を拒否したため、このステップは完了していません。誤り、期限切れ、権限不足、またはアカウント残高不足の可能性があります。「設定」の「AIモデル」で API Key を確認してから、「再試行」を選んでください。' },
  { code: /^(ROOT_BUDGET_EXHAUSTED|USAGE_EXCEEDED_RESERVATION)$/, retry: 'never',
    zh: '这次后处理的模型调用额度已用完（请求超时或用量超出预留），再点「重试」也不会重新生成。',
    en: 'The model-call budget for this post-processing run is used up (a request timed out or exceeded its reserved usage). Retrying will not generate this step again.',
    ja: 'タイムアウトまたは予約した使用量の超過で、後処理のモデル呼び出し枠を使い切りました。「再試行」を選んでも再生成できません。' },
  { code: /^(FINALIZATION_GENERATION_SOURCE_CHANGED|GENERATION_FINALIZATION_SOURCE_CHANGED|GENERATION_SOURCE_CHANGED|GENERATION_SOURCE_CHANGED_MODEL|GENERATION_MODEL_CHANGED)$/, retry: 'never',
    zh: '定稿正文或模型设置已变化，这一步不能沿用原记录。请重新定稿本章后再处理。', en: 'The finalized manuscript or model settings changed, so this step cannot reuse its record. Finalize this chapter again, then retry.',
    ja: '定稿の本文またはモデル設定が変わり、生成記録を再利用できません。この章を定稿し直してください。' },
  { code: /^GENERATION_STORAGE_FAILED$/, retry: 'never',
    zh: '后处理的生成记录没能保存，已停止，再点「重试」也不会重新生成。请检查磁盘空间后重新定稿本章。',
    en: 'The post-processing record could not be saved, so it stopped. Retrying will not generate this step again. Check disk space, then finalize this chapter again.',
    ja: '生成記録を保存できず、後処理が停止しました。再試行では再生成できないため、ディスクの空き容量を確認し、この章を定稿し直してください。' },
  { code: /^GENERATION_FINALIZATION_ARTIFACT_INVALID$/, retry: 'never',
    zh: '这一步的生成记录不完整或已失效，不能沿用。请重新定稿本章后再处理。', en: "This step's generation record is incomplete or no longer valid, so it cannot be reused. Finalize this chapter again, then retry.",
    ja: '生成記録が不完全か無効になり、再利用できません。この章を定稿し直してください。' },
  { code: /^FINALIZED_CHARACTER_SOURCE_CONFLICT$/, retry: 'described',
    zh: '正文定稿已保存，但角色卡没有自动更新：有字段已被后面章节的定稿改过，或来源对不上。项目从备份恢复、且失败发生在升级前的，可以点「重试」；重试仍失败或不属于这种情况，到角色页「当前状态」手动改。',
    en: "The finalized chapter text is saved, but the character card was not updated: a later finalized chapter already changed some fields, or their source does not match. If the project was restored from a backup and this failed before you updated the app, you can retry. If Retry still fails, or this is not your case, edit them in the character's Current state view.",
    ja: '本文は定稿済みですが、後の章での変更や出典の不一致があり、人物カードを更新していません。バックアップから復元した作品で更新前の失敗なら「再試行」を選び、それ以外の場合や再び失敗した場合は人物の「現在の状態」を手動で編集してください。' },
  { code: /^FINALIZED_CHARACTER_IDENTITY_REQUIRED$/, retry: 'described',
    zh: '正文定稿已保存，但这一步没有完成：模型返回的角色和本章角色名单对不上。点「重试」；反复失败就在「分工模型」给「定稿后处理」换个模型。',
    en: "The finalized chapter text is saved, but this step did not finish: a character in the model's reply did not match this chapter's cast. Select Retry. If it keeps failing, choose another model for After finalizing in Models by stage.",
    ja: '本文は定稿済みですが、モデルが返した人物がこの章の登場人物と一致しません。「再試行」でも失敗する場合は、「工程別モデル」で「定稿後処理」のモデルを変更してください。' },
  { code: /^FINALIZED_CHARACTER_(UPDATES_INVALID|UPDATE_INVALID|EVIDENCE_MISSING|EVIDENCE_NOT_UNIQUE|EVIDENCE_INVALID|FIELD_INVALID|DUPLICATE_ID)$/, retry: 'described',
    zh: '正文定稿已保存，但角色卡没有自动更新：模型几次返回的角色状态格式都不对。点「重试」；反复失败就在「分工模型」给「定稿后处理」换个模型。',
    en: "The finalized chapter text is saved, but the character cards were not updated: the model's character-state replies were in the wrong format several times. Select Retry. If it keeps failing, choose another model for After finalizing in Models by stage.",
    ja: '本文は定稿済みですが、モデルが繰り返し誤った形式で応答したため、人物カードを更新していません。「再試行」でも失敗する場合は、「工程別モデル」で「定稿後処理」のモデルを変更してください。' },
  { code: /^FINALIZED_CHARACTER_FIELD_CONFLICT$/, retry: 'never',
    zh: '正文定稿已保存，但角色卡没有自动更新：生成期间这个角色的状态被改过，改动已保留，再点「重试」结果也一样。需要本章的变化，到角色页「当前状态」手动改。',
    en: "The finalized chapter text is saved, but the character card was not updated: this character's current state changed while this step was running, and that change is kept. Retrying gives the same result. To apply this chapter's changes, edit the character's Current state view by hand.",
    ja: '本文は定稿済みで、生成中に編集した人物の状態も保持されています。この章の変化は再試行しても反映されないため、「現在の状態」を手動で編集してください。' },
  { code: /^(GENERATION_FINALIZATION_IDENTITY_CHANGED|FINALIZED_CHARACTER_CONTEXT_CHANGED)$/, retry: 'never',
    zh: '正文定稿已保存，但这一步没有写入：生成期间有其他章节重新定稿或被删除，再点「重试」结果也一样。请重新定稿本章。',
    en: 'The finalized chapter text is saved, but this step was not saved: another chapter was finalized again or deleted while it was running. Retrying gives the same result. Finalize this chapter again.',
    ja: '本文は定稿済みですが、生成中に別の章が再定稿または削除されたため、この結果は保存していません。再試行しても結果は変わらないため、この章を定稿し直してください。' },
  { code: /^FINALIZED_CHARACTER_ID_RETIRED$/, retry: 'never',
    zh: '正文定稿已保存，但这一步没有写入：本章的角色有的后来被删除了，再点「重试」结果也一样。请重新定稿本章。',
    en: "The finalized chapter text is saved, but this step was not saved: a character in this chapter's cast has since been deleted. Retrying gives the same result. Finalize this chapter again.",
    ja: '本文は定稿済みですが、この章の登場人物が削除されたため、この結果は保存していません。再試行しても結果は変わらないため、この章を定稿し直してください。' },
  { code: /^GENERATION_FINALIZATION_NOTES_CHANGED$/, retry: 'described',
    zh: '生成期间本章的「章节要点」有改动，改动已保留。点「重试失败步骤」会重新生成要点并更新角色状态；你改的要点可能被新结果换掉，想留就先复制一份。',
    en: "Chapter notes changed while this step was running. The change is kept. Select Retry failed steps to generate the notes again and update the character state. Your edited notes may be replaced by the new ones, so copy them first to keep them.",
    ja: '生成中に編集した章の要点は保持されています。「失敗したステップを再試行」で要点が再生成され、人物の状態も更新されるため、今の要点を残すには先にコピーしてください。' },
  { code: /^KNOWLEDGE_BASE_VOLUME_UNSUPPORTED$/, retry: 'described',
    zh: '正文定稿已保存，但没能收进知识库：作品所在位置不支持知识库要用的硬链接（常见于 exFAT、FAT32 磁盘）。请退出书童，把作品文件夹移到本地 NTFS 磁盘（Mac 用 APFS），从新位置打开后再点「重试」。',
    en: "The finalized chapter text is saved, but it could not be added to the knowledge base: this location does not support the hard links the knowledge base needs (common on exFAT and FAT32 drives). Quit Pagekin, move the book folder to a local NTFS drive (APFS on a Mac), open it from there, then select Retry.",
    ja: '本文は定稿済みですが、作品の保存先がハードリンクに対応していないため、ナレッジベースに取り込めません。アプリを終了し、作品フォルダーをローカルのNTFSドライブ（MacではAPFS）に移し、開き直して「再試行」を選んでください。' },
  { code: /^GENERATION_FINALIZATION_PREDECESSOR_REQUIRED$/, retry: { after: 'chapter_notes', rerunIfSucceeded: true },
    zh: '需要先完成「章节剧情要点」。', en: 'Chapter plot notes must finish first.',
    ja: '先に「章のプロット要点」を完了してください。' },
  { code: /^FINALIZATION_REPLACED_KNOWLEDGE_IMPORT_REQUIRED$/, retry: { after: 'kb_import' },
    zh: '需要先完成「导入知识库」。新定稿收进知识库之前，旧版本的那一份先留着。',
    en: 'Import into knowledge base must finish first. The replaced version stays in the knowledge base until the new final version is added.',
    ja: '新しい定稿を取り込むまで、旧版はナレッジベースに残ります。先に「ナレッジベースに取り込む」を完了してください。' },
  { code: /^FINALIZATION_REPLACED_KNOWLEDGE_EDITED$/, retry: 'never',
    zh: '知识库里旧版本那份和旧定稿对不上（可能改过），所以留着没删，写作时仍可能查到。再点「重试」结果也一样。',
    en: "The replaced version's knowledge-base copy differs from its text (it may have been edited), so it was kept. Writing may still find it. Retrying gives the same result.",
    ja: 'ナレッジベースの旧版は元の定稿と異なるため残してあり、執筆時の検索結果に出ることがあります。再試行しても結果は変わりません。' },
  { code: /^FINALIZATION_REPLACED_KNOWLEDGE_NOT_REMOVED$/, retry: 'described',
    zh: '旧版本收进知识库的文档没能删除，知识库可能正忙。稍后点「重试」。',
    en: "The replaced version's knowledge-base document could not be removed; the knowledge base may be busy. Select Retry later.",
    ja: 'ナレッジベースが使用中の可能性があり、旧版の文書を削除できませんでした。しばらく待って「再試行」を選んでください。' },
  { code: /^FINALIZATION_REPLACED_MANUSCRIPT_PUBLICATION_REQUIRED$/, retry: 'described',
    zh: '新定稿的正文文件还没写入，旧版本的正文文件先留着。请先重新写入本章的正文文件，再点「重试」。',
    en: "The new final version's manuscript file is not written yet, so the replaced version's file stays for now. Write this chapter's manuscript file again first, then select Retry.",
    ja: '新しい定稿の本文ファイルがまだ書き込まれていないため、旧版は残っています。この章の本文ファイルを書き直してから「再試行」を選んでください。' },
  { code: /^FINALIZATION_REPLACED_MANUSCRIPT_KEPT(?::.*)?$/su, retry: 'described',
    zh: '旧版本的正文文件{names}定稿后被改过，没有删除。不需要的话自己删除或改名，再点「重试」。',
    en: "The replaced version's manuscript file {names} was changed after it was finalized, so it was kept. If you no longer need it, delete or rename it yourself, then select Retry.",
    enMany: "The replaced versions' manuscript files {names} were changed after they were finalized, so they were kept. If you no longer need them, delete or rename them yourself, then select Retry.",
    ja: '旧版の本文ファイル{names}は定稿後に編集されたため残っています。不要なら削除するか名前を変更し、「再試行」を選んでください。' },
  { code: /^FINALIZATION_REPLACED_MANUSCRIPT_BUSY(?::.*)?$/su, retry: 'described',
    zh: '旧版本的正文文件{names}被其他程序占用或只读，删不掉。关掉占用的程序或去掉只读，再点「重试」。',
    en: "The replaced version's manuscript file {names} is open in another program or read-only, so it could not be deleted yet. Close that program or clear read-only, then select Retry.",
    enMany: "The replaced versions' manuscript files {names} are open in another program or read-only, so they could not be deleted yet. Close those programs or clear read-only, then select Retry.",
    ja: '旧版の本文ファイル{names}は使用中または読み取り専用のため削除できません。使用中のアプリを閉じるか読み取り専用を解除し、「再試行」を選んでください。' },
  { code: /^FINALIZATION_REPLACED_CLEANUP_PENDING$/, retry: 'described',
    zh: '被替换的旧定稿留下的内容还没清理。点「重试」清理；和旧定稿对不上（可能改过）的会留着。',
    en: 'Content left by a replaced final version has not been cleaned up yet. Select Retry to clean it up; anything that differs from that version (it may have been edited) is kept.',
    ja: '旧版の定稿に由来する内容が残っています。「再試行」で片付けると、元の定稿と異なる内容は保持されます。' },
  { code: /^POST_PROCESS_INTERRUPTED$/, retry: 'described',
    zh: '后处理中途停了，这一步没做完。点「重试」接着做。', en: 'Post-processing stopped before this step finished. Select Retry to run it.',
    ja: '後処理が中断し、このステップは未完了です。「再試行」で続けてください。' },
  { code: /^CHAPTER_RESTORED_REPROJECTION_PENDING$/, retry: 'described',
    zh: '这一章从回收站恢复了，还没重新收进知识库。点「重试」收进去。',
    en: 'This chapter was restored from the trash and is not in the knowledge base yet. Select Retry to add it.',
    ja: '章はゴミ箱から復元済みですが、ナレッジベースにはまだ取り込まれていません。「再試行」で取り込んでください。' },
]

const IPC_PREFIX = /^Error invoking remote method '[^']+': Error: /u

const entryOf = (error: string) => FINALIZATION_STEP_ERRORS.find(item => item.code.test(error.replace(IPC_PREFIX, '')))
const retryOf = (error: string | undefined): StepRetry => (error && entryOf(error)?.retry) || 'prompt'

export function finalizationStepErrorCode(message: string): string | undefined {
  return entryOf(message) ? message.replace(IPC_PREFIX, '') : undefined
}

function detailNames(error: string): string[] {
  const detail = /^[A-Z][A-Z0-9_]*:(\[.*\])$/su.exec(error.replace(IPC_PREFIX, ''))?.[1]
  if (!detail) return []
  try {
    const parsed: unknown = JSON.parse(detail)
    return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

export function describeFinalizationStepError(error: string, text: (zhCNText: string, enUSText: string, jaJPText: string) => string): string | undefined {
  const entry = entryOf(error)
  if (!entry) return undefined
  const names = detailNames(error)
  const prompt = entry.retry === 'prompt'
  return text(
    entry.zh.replace('{names}', () => names.map(name => `「${name}」`).join('、')) + (prompt ? '请点「重试」重新生成这一步。' : ''),
    (names.length > 1 && entry.enMany ? entry.enMany : entry.en).replace('{names}', () => names.map(name => `“${name}”`).join(', ')) + (prompt ? ' Select Retry to generate this step again.' : ''),
    entry.ja.replace('{names}', () => names.map(name => `「${name}」`).join('、')) + (prompt ? '「再試行」でこのステップを生成し直してください。' : ''),
  )
}

const FINALIZE_POST_PROCESS_STEP_KEYS = ['kb_import', 'chapter_notes', 'character_cards', 'remove_replaced_knowledge', 'remove_replaced_manuscripts'] as const
export type FinalizePostProcessStepKey = typeof FINALIZE_POST_PROCESS_STEP_KEYS[number]
const CURRENT_STEPS: ReadonlySet<string> = new Set(FINALIZE_POST_PROCESS_STEP_KEYS)

export type ReplacedFinalCleanupStepKey = Extract<FinalizePostProcessStepKey, `remove_replaced_${string}`>

export const FINALIZE_POST_PROCESS_STEP_NAMES: Readonly<Record<FinalizePostProcessStepKey, StepCopy>> = {
  kb_import: ['导入知识库', 'Import into knowledge base', 'ナレッジベースに取り込む'],
  chapter_notes: ['章节剧情要点', 'Chapter plot notes', '章のプロット要点'],
  character_cards: ['角色状态更新', 'Update character state', 'キャラクターの状態を更新'],
  remove_replaced_knowledge: ['删除旧版本的知识库文档', 'Remove the replaced version from the knowledge base', '置き換えられた版をナレッジベースから削除'],
  remove_replaced_manuscripts: ['删除旧版本的正文文件', "Delete the replaced version's manuscript file", '置き換えられた版の原稿ファイルを削除'],
}

export function planFinalizationRetry(steps: Readonly<Record<string, { ok: boolean; error?: string }>>): { rows: ReadonlyMap<string, readonly string[]>; card: readonly string[]; retired: ReadonlySet<string> } {
  const entries = Object.entries(steps)
  const retired = new Set(entries.map(([key]) => key).filter(key => !CURRENT_STEPS.has(key)))
  const succeeded = new Set(entries.filter(([, step]) => step.ok).map(([key]) => key))
  const unfinished = entries.filter(([key, step]) => !step.ok && !retired.has(key)).map(([key, step]) => ({ key, retry: retryOf(step.error) }))
  const direct = new Set(unfinished.filter(step => step.retry === 'prompt' || step.retry === 'described').map(step => step.key))
  const pick = (ready: (key: string) => boolean) => unfinished
    .filter(step => direct.has(step.key) || typeof step.retry === 'object' && ready(step.retry.after))
    .map(step => step.key)
  const withSucceededPredecessors = (keys: readonly string[]) => {
    const rerun = unfinished.flatMap(step => keys.includes(step.key) && typeof step.retry === 'object' && step.retry.rerunIfSucceeded && succeeded.has(step.retry.after) ? [step.retry.after] : [])
    return entries.map(([key]) => key).filter(key => keys.includes(key) || rerun.includes(key))
  }
  return { rows: new Map(pick(key => succeeded.has(key)).map(key => [key, withSucceededPredecessors([key])])), card: withSucceededPredecessors(pick(key => succeeded.has(key) || direct.has(key))), retired }
}

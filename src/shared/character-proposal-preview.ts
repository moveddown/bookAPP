import type { ApproveCharacterProposalRequest, CharacterProposalBatch } from './character-proposal'
import { getCharacterRoleLabels } from './character-role'

type Text = (zhCNText: string, enUSText: string, jaJPText: string) => string
export function defaultCharacterProposalSelections(batch: CharacterProposalBatch) {
  return batch.items.map(item => item.resolution.status === 'resolved'
    ? { selectionKey: item.selectionKey, action: 'map' as const, characterId: item.resolution.characterId }
    : item.resolution.status === 'unresolved' && item.resolution.candidateIds.length === 0
      ? { selectionKey: item.selectionKey, action: 'create' as const }
      : { selectionKey: item.selectionKey, action: 'keep-unresolved' as const })
}
type Identity = { characterId: string; name: string; role?: string }
type Relationship = NonNullable<ApproveCharacterProposalRequest['relationships']>[number]
function relationTarget(batch: CharacterProposalBatch, relation: CharacterProposalBatch['items'][number]['relationships'][number],
  identities: readonly Identity[], selections: ApproveCharacterProposalRequest['selections']): { targetSelectionKey: string } | { targetCharacterId: string } | undefined {
  if (relation.targetSelectionKey) return { targetSelectionKey: relation.targetSelectionKey }
  const candidates = batch.items.filter(candidate => candidate.fields.name === relation.targetName)
  const mapped = new Set(selections.flatMap(selection => selection.action === 'map' && candidates.some(candidate => candidate.selectionKey === selection.selectionKey) ? [selection.characterId] : []))
  const matches = identities.filter(identity => identity.name === relation.targetName && !mapped.has(identity.characterId))
  if (candidates.length + matches.length !== 1) return undefined
  return candidates.length ? { targetSelectionKey: candidates[0].selectionKey } : { targetCharacterId: matches[0].characterId }
}
export function adoptableRelationships(selections: ApproveCharacterProposalRequest['selections'], relationships: readonly Relationship[]) {
  const endpoint = (key: string) => { const selection = selections.find(item => item.selectionKey === key); return selection?.action === 'map' ? selection.characterId : key }
  const seen = new Set<string>()
  return relationships.filter(relation => {
    const from = endpoint(relation.sourceSelectionKey), to = relation.targetSelectionKey ? endpoint(relation.targetSelectionKey) : relation.targetCharacterId
    const key = JSON.stringify([from, to, relation.relation])
    if (from === to || seen.has(key)) return false
    seen.add(key)
    return true
  })
}
export const sameRelationship = (a: Relationship, b: Relationship) => a.sourceSelectionKey === b.sourceSelectionKey
  && a.targetSelectionKey === b.targetSelectionKey && a.targetCharacterId === b.targetCharacterId && a.relation === b.relation
export function proposalRelations(batch: CharacterProposalBatch, identities: readonly Identity[], selections: ApproveCharacterProposalRequest['selections']) {
  const active = new Set(selections.filter(item => item.action !== 'keep-unresolved').map(item => item.selectionKey))
  return batch.items.flatMap(item => item.relationships.map(relation => {
    const target = relationTarget(batch, relation, identities, selections)
    const edge: Relationship | undefined = target && { sourceSelectionKey: item.selectionKey, ...target, relation: relation.relation }
    const adoptable = !!edge && active.has(item.selectionKey) && (!edge.targetSelectionKey || active.has(edge.targetSelectionKey))
      && adoptableRelationships(selections, [edge]).length > 0
    return { sourceSelectionKey: item.selectionKey, targetName: relation.targetName, relation: relation.relation, edge, adoptable }
  }))
}
export function formatCharacterProposalPreview(batch: CharacterProposalBatch, text: Text): string {
  if (!batch.items.length) return text('未发现明确角色，角色名单尚未更改。', 'No explicit characters were found; the roster is unchanged.', '明確に特定できる登場人物がいないため、登場人物一覧は元のままです。')
  const labels: Record<string, string> = {
    role: text('角色定位', 'Role', '役割'), gender: text('性别', 'Gender', '性別'), age: text('年龄', 'Age', '年齢'),
    appearance: text('外貌', 'Appearance', '外見'), personality: text('性格', 'Personality', '性格'),
    background: text('背景', 'Background', '背景'), abilities: text('能力', 'Abilities', '能力'),
    motivation: text('动机', 'Motivation', '動機'), arc: text('弧光', 'Arc', '成長の軌跡'), notes: text('其他事实', 'Notes', 'その他の事実'),
  }
  const decisions = defaultCharacterProposalSelections(batch)
  return [batch.status === 'pending-approval' ? text('## 待确认角色提议', '## Character proposals awaiting confirmation', '## 確認待ちの人物案')
    : text('## 已保存角色提议', '## Saved character proposals', '## 保存済みの人物案'),
    batch.status === 'pending-approval'
      ? text('候选已保存，尚未写入正式角色。确认仅采用以下明确项；身份不明的候选继续保留。',
        'Candidates are saved but are not formal characters. Confirmation adopts only clear items below; unresolved candidates remain available.', '候補は保存済みです。確定すると以下の明確な項目だけが登場人物に反映され、特定できない候補は残ります。')
      : batch.status === 'approved' ? text('采用决策已保存，未采用候选继续保留。', 'Adoption decisions are saved; unadopted candidates remain available.', '採用結果を保存しました。採用しなかった候補も残っています。')
        : text('本次采用已取消，候选继续保留。', 'Adoption was cancelled; candidates remain available.', '採用を取り消しました。候補は残っています。'),
    ...batch.items.map((item, index) => [
      `### ${index + 1}. ${item.fields.name}`,
      `${text('来源', 'Source', '出典')}：${item.sourceId}`,
      batch.status !== 'pending-approval' ? '' : decisions[index].action === 'create' ? text('确认后：新建角色', 'On confirmation: create a character', '確定後：登場人物を新規作成')
        : decisions[index].action === 'map' ? text('确认后：采用到已确定的角色', 'On confirmation: adopt into the identified character', '確定後：特定した登場人物に反映')
          : text('暂不采用：身份尚未明确，候选保持可读', 'Not adopted: identity is unresolved; the candidate remains readable', '保留：人物を特定できないため、候補として閲覧できます'),
      ...Object.entries(item.fields).flatMap(([key, value]) => key !== 'name' && typeof value === 'string' && value
        ? [`- ${labels[key] ?? key}：${key === 'role' ? text(getCharacterRoleLabels(value).zhCN, getCharacterRoleLabels(value).enUS, getCharacterRoleLabels(value).jaJP) : value}`] : []),
      ...(batch.source.kind === 'legacy-roster-generation' ? [text('原始当前状态仅保留为候选；本次批准不将其写入定稿状态。', 'Original current state is retained as a candidate only; approval does not adopt it as finalized state.', '元の状態は候補として残ります。承認しても確定済みの状態には反映されません。'), JSON.stringify(item.rawValue, null, 2)] : []),
      ...item.relationships.map(relation => `- ${text('关系提议', 'Proposed relationship', '関係の提案')}：${relation.targetName ?? batch.items.find(candidate => candidate.selectionKey === relation.targetSelectionKey)?.fields.name ?? text('待确认对象', 'Unresolved target', '未確定の相手')} · ${relation.relation}`),
    ].join('\n')),
  ].join('\n\n')
}

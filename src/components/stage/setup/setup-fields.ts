import type { NovelConfig } from '../../../shared/ipc-channels'
import type { SetupField } from '../../../stores/navigation/stage-progress'
import type { GeneratableField } from '../../../services/workflows/commands/generate-field.command'
import { AI_SOURCE_FIELDS, type AiSourceField } from '../../../shared/novel-config-ai-sources'

type Pair = readonly [string, string, string]

export const POV_OPTIONS: readonly (readonly [NovelConfig['narrativePOV'], Pair])[] = [
  ['third_limited', ['第三人称有限', 'Third-person limited', '三人称限定視点']],
  ['first_person', ['第一人称', 'First person', '一人称']],
  ['third_omniscient', ['第三人称全知', 'Third-person omniscient', '三人称全知視点']],
  ['multi_pov', ['多视角轮换', 'Multiple POV', '複数視点の切り替え']],
]

export const STRUCTURE_OPTIONS: readonly (readonly [NovelConfig['plotStructure'], Pair])[] = [
  ['three_act', ['三幕结构', 'Three-act', '三幕構成']],
  ['heros_journey', ['英雄之旅', 'Hero’s journey', '英雄の旅']],
  ['save_the_cat', ['节拍表', 'Beat sheet', 'ビートシート']],
  ['kishotenketsu', ['起承转合', 'Kishōtenketsu', '起承転結']],
  ['multi_thread', ['多线叙事', 'Multi-thread', '複線構成']],
  ['freeform', ['自由结构', 'Freeform', '自由構成']],
]

export const REQUIRED_NAMES: Record<SetupField, Pair> = {
  coreOutline: ['核心大纲', 'core outline', 'コアアウトライン'],
  genre: ['类型', 'genre', 'ジャンル'],
  length: ['篇幅', 'length', '分量'],
  targetAudience: ['目标读者', 'target readers', '想定読者'],
}

export const ONE_MISSING_HINT: Record<SetupField, Pair> = {
  coreOutline: ['写下核心大纲就能继续', 'Write the core outline to continue', 'コアアウトラインを書くと次に進めます。'],
  genre: ['选好类型就能继续', 'Choose a genre to continue', 'ジャンルを選ぶと次に進めます。'],
  length: ['填好篇幅就能继续', 'Set the length to continue', '分量を入力すると次に進めます。'],
  targetAudience: ['选好目标读者就能继续', 'Choose target readers to continue', '想定読者を選ぶと次に進めます。'],
}

export type SheetField = { id: AiSourceField; name: Pair; desc: Pair; placeholder: Pair; aiField?: GeneratableField }

const SHEET_COPY: Record<AiSourceField, Omit<SheetField, 'id'>> = {
  protagonistProfile: { name: ['主角人设', 'Protagonist', '主人公の設定'], aiField: 'protagonistProfile',
    desc: ['性格、来历与核心目标。生成架构时 AI 会补全关系与成长弧线。', 'Personality, backstory and goal. AI fills in relationships and arc later.', '性格、来歴、主な目標を書いてください。物語の構成を生成するときに、AIが人間関係と成長の過程を補います。'],
    placeholder: ['主角的性格特征、背景故事、核心目标……', 'Personality traits, backstory, central goal…', '主人公の性格、生い立ち、主な目標など'] },
  worldSetting: { name: ['世界观', 'World', '世界観'], aiField: 'worldSetting',
    desc: ['背景、时代与力量体系；某章必须写到的内容另起一行写【第N章必现】。', 'Background, era and power system. Put must-show details on their own line as 【第N章必现】.', '舞台、時代、力の仕組みを書いてください。特定の章に必ず入れる内容は、別の行に【第N章必现】を付けてください。'],
    placeholder: ['故事发生的背景、时代、社会结构……', 'Where and when the story happens, and how its world works…', '物語の舞台、時代、社会の仕組みなど'] },
  goldenFinger: { name: ['金手指', 'Core hook', '特殊能力'], aiField: 'goldenFinger',
    desc: ['主角与众不同的优势或故事的核心卖点。', 'The protagonist’s distinctive edge, or the story’s core hook.', '主人公ならではの強みや、物語の魅力の核を書いてください。'],
    placeholder: ['获取方式、核心能力、成长路径……', 'How it is gained, what it does, how it grows…', '能力の入手方法、主な効果、成長の過程など'] },
  writingStyle: { name: ['文风', 'Writing style', '文体'], aiField: 'writingStyle',
    desc: ['写稿、修稿时 AI 会严格遵循这里的风格要求。', 'AI follows this style when drafting and revising.', 'AIは執筆や改稿の際に、ここで指定した文体に従います。'],
    placeholder: ['句子长短、用词、节奏、叙述距离……', 'Sentence length, diction, rhythm, narrative distance…', '文の長さ、言葉選び、リズム、語り手との距離など'] },
  globalGuidance: { name: ['全局写作要求', 'Global guidance', '作品全体の執筆指示'], aiField: 'globalGuidance',
    desc: ['贯穿全书的规则：禁忌、节奏、必须遵守的写法。', 'Book-wide rules: what to avoid, pacing, house style.', '避けたい表現、テンポ、守ってほしい書き方など、作品全体のルールを書いてください。'],
    placeholder: ['全局的写作风格要求、禁忌事项、特殊规则……', 'Style requirements, restrictions, special rules…', '作品全体の文体、避けたいこと、独自のルールなど'] },
  referenceWorks: { name: ['参考作品', 'References', '参考作品'],
    desc: ['参考哪些作品的风格、设定或机制。', 'Works whose style, setting or mechanics to draw on.', 'どの作品の文体、設定、仕組みを参考にするかを書いてください。'],
    placeholder: ['如：参考《证道》的修炼体系', 'e.g. the magic system of a favourite series', '例：『証道』の修行体系を参考にする'] },
}

export const SHEET_FIELDS: readonly SheetField[] = AI_SOURCE_FIELDS.map(id => ({ id, ...SHEET_COPY[id] }))

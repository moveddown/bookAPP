import type { WritingLanguage } from './writing-language'

type LocalizedLabel = Readonly<{ zhCN: string; enUS: string }>

type InterfaceLabel = LocalizedLabel & Readonly<{ jaJP: string }>

const GENRE_LABELS: Readonly<Record<string, InterfaceLabel>> = {
  玄幻: { zhCN: '玄幻', enUS: 'Eastern fantasy', jaJP: '東洋ファンタジー' },
  仙侠: { zhCN: '仙侠', enUS: 'Xianxia', jaJP: '仙俠' },
  都市: { zhCN: '都市', enUS: 'Urban', jaJP: '現代' },
  科幻: { zhCN: '科幻', enUS: 'Science fiction', jaJP: 'SF' },
  历史: { zhCN: '历史', enUS: 'Historical', jaJP: '歴史' },
  军事: { zhCN: '军事', enUS: 'Military', jaJP: 'ミリタリー' },
  游戏: { zhCN: '游戏', enUS: 'Game', jaJP: 'ゲーム' },
  末世: { zhCN: '末世', enUS: 'Post-apocalyptic', jaJP: '終末もの' },
  悬疑: { zhCN: '悬疑', enUS: 'Mystery', jaJP: 'ミステリー' },
  灵异: { zhCN: '灵异', enUS: 'Supernatural', jaJP: '怪奇' },
  言情: { zhCN: '言情', enUS: 'Romance', jaJP: '恋愛' },
  古言: { zhCN: '古言', enUS: 'Historical romance', jaJP: '時代恋愛' },
  现言: { zhCN: '现言', enUS: 'Contemporary romance', jaJP: '現代恋愛' },
  奇幻: { zhCN: '奇幻', enUS: 'Fantasy', jaJP: 'ファンタジー' },
  武侠: { zhCN: '武侠', enUS: 'Wuxia', jaJP: '武俠' },
  轻小说: { zhCN: '轻小说', enUS: 'Light novel', jaJP: 'ライトノベル' },
  同人: { zhCN: '同人', enUS: 'Fan fiction', jaJP: '二次創作' },
  职场: { zhCN: '职场', enUS: 'Workplace', jaJP: 'お仕事もの' },
}

const AUDIENCE_LABELS: Readonly<Record<string, InterfaceLabel>> = {
  男频: { zhCN: '男频', enUS: 'Male-oriented', jaJP: '男性向け' },
  女频: { zhCN: '女频', enUS: 'Female-oriented', jaJP: '女性向け' },
  双性向: { zhCN: '双性向', enUS: 'All audiences', jaJP: '男女向け' },
  全龄: { zhCN: '全龄', enUS: 'All ages', jaJP: '全年齢向け' },
}

const PLOT_STRUCTURE_LABELS: Readonly<Record<string, LocalizedLabel>> = {
  three_act: { zhCN: '三幕结构', enUS: 'Three-act' },
  三幕式: { zhCN: '三幕式', enUS: 'Three-act' },
  heros_journey: { zhCN: '英雄之旅', enUS: 'Hero’s journey' },
  save_the_cat: { zhCN: '节拍表', enUS: 'Beat sheet' },
  kishotenketsu: { zhCN: '起承转合', enUS: 'Kishōtenketsu' },
  multi_thread: { zhCN: '多线叙事', enUS: 'Multi-thread' },
  freeform: { zhCN: '自由结构', enUS: 'Freeform' },
}

const NARRATIVE_POV_LABELS: Readonly<Record<string, LocalizedLabel>> = {
  third_limited: { zhCN: '第三人称有限', enUS: 'Third-person limited' },
  第三人称限知: { zhCN: '第三人称限知', enUS: 'Third-person limited' },
  first_person: { zhCN: '第一人称', enUS: 'First person' },
  third_omniscient: { zhCN: '第三人称全知', enUS: 'Third-person omniscient' },
  multi_pov: { zhCN: '多视角', enUS: 'Multiple viewpoints' },
}

function localize(value: string | undefined, labels: Readonly<Record<string, LocalizedLabel>>, language: WritingLanguage): string {
  if (!value) return ''
  const label = labels[value]
  return label ? (language === 'en-US' ? label.enUS : label.zhCN) : value
}

type ModelFactConfig = Partial<Record<'genre' | 'targetAudience' | 'plotStructure' | 'narrativePOV', string>>

export function localizeNovelConfigFacts(config: ModelFactConfig, language: WritingLanguage) {
  return {
    genre: localize(config.genre, GENRE_LABELS, language),
    targetAudience: localize(config.targetAudience, AUDIENCE_LABELS, language),
    plotStructure: localize(config.plotStructure, PLOT_STRUCTURE_LABELS, language),
    narrativePOV: localize(config.narrativePOV, NARRATIVE_POV_LABELS, language),
  }
}

function englishLabels(labels: Readonly<Record<string, LocalizedLabel>>): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(
    Object.entries(labels).map(([value, label]) => [value, label.enUS]),
  ))
}

function japaneseLabels(labels: Readonly<Record<string, InterfaceLabel>>): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(
    Object.entries(labels).map(([value, label]) => [value, label.jaJP]),
  ))
}

export const GENRE_EN = englishLabels(GENRE_LABELS)
export const AUDIENCE_EN = englishLabels(AUDIENCE_LABELS)
export const GENRE_JA = japaneseLabels(GENRE_LABELS)
export const AUDIENCE_JA = japaneseLabels(AUDIENCE_LABELS)

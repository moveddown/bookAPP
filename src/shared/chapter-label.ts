import type { LocalizedText } from '../i18n/core'

export function chapterLabel(chapterNumber: number, text: LocalizedText): string {
  return text(`第 ${chapterNumber} 章`, `Chapter ${chapterNumber}`, `第${chapterNumber}章`)
}

export function chapterTabName(chapterNumber: number, title: string, text: LocalizedText): string {
  const label = chapterLabel(chapterNumber, text)
  return title ? `${label} · ${title}` : label
}

import type { InterfaceLocale } from '../../../i18n/types'
import { localize } from '../../../i18n/core'
import { assertMechanicallyCompleteVisibleText } from '../../../shared/visible-text-integrity'
import { AuthorError, note } from '../../../shared/failure'

const MATERIALLY_SHORT = note('修稿结果明显短于原稿，可能仍不完整，结果未被保存。请重试或缩短本次修稿范围。', 'The revision is materially shorter than the source and may be incomplete. Nothing was saved; retry or narrow the revision scope.', '改稿が元の原稿より大幅に短く、未完成の可能性があるため、保存しませんでした。もう一度試すか、改稿の範囲を狭めてください。')

const MIN_REFINEMENT_COMPLETION_RATIO = 0.6
const MIN_REFINEMENT_UNITS = 200
const CHINESE_CHARACTER_PATTERN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/gu
const ENGLISH_WORD_PATTERN = /[A-Za-z]+(?:['’][A-Za-z]+)*/g
const WHITESPACE_OR_PUNCTUATION_PATTERN = /[\s\p{P}\p{S}]/gu

function countVisibleProseUnits(text: string): number {
  const englishWords = text.match(ENGLISH_WORD_PATTERN)?.length ?? 0
  const withoutEnglishWords = text.replace(ENGLISH_WORD_PATTERN, '')
  const chineseCharacters = withoutEnglishWords.match(CHINESE_CHARACTER_PATTERN)?.length ?? 0
  const otherCharacters = withoutEnglishWords
    .replace(CHINESE_CHARACTER_PATTERN, '')
    .replace(WHITESPACE_OR_PUNCTUATION_PATTERN, '')
    .length
  return chineseCharacters + englishWords + otherCharacters
}

export function assertMateriallyCompleteRevision(
  source: string,
  revision: string,
  targetUnits: number,
  uiLocale: InterfaceLocale,
): void {
  assertMechanicallyCompleteVisibleText(revision, uiLocale, source)
  const sourceUnits = countVisibleProseUnits(source)
  const revisionUnits = countVisibleProseUnits(revision)
  const boundedTarget = Number.isSafeInteger(targetUnits) && targetUnits > 0
    ? Math.min(sourceUnits, targetUnits)
    : sourceUnits
  const minimumUnits = Math.min(
    sourceUnits,
    Math.max(MIN_REFINEMENT_UNITS, Math.floor(boundedTarget * MIN_REFINEMENT_COMPLETION_RATIO)),
  )
  if (revisionUnits < minimumUnits) {
    throw new AuthorError({ note: MATERIALLY_SHORT }, localize(uiLocale, MATERIALLY_SHORT.copy!.zh, MATERIALLY_SHORT.copy!.en, MATERIALLY_SHORT.copy!.ja))
  }
}

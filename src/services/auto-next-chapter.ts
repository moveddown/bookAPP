import type { ChapterWritePrefill } from '../stores/layout-store'
import { filledBlueprintBridge, type BlueprintBridge } from '../shared/blueprint-bridge-fields'

export interface NextChapterBlueprint extends BlueprintBridge {
  chapterNumber: number
  title: string
  role: string
  purpose: string
  keyEvents: string
  characters: string[]
  suspenseHook?: string
  userGuidance: string
}

export function getAutoNextChapterPrefill(
  enabled: boolean,
  completedChapter: number,
  blueprint: NextChapterBlueprint | null,
  hasExistingDraft: boolean,
): ChapterWritePrefill | null {
  if (!enabled || hasExistingDraft || !blueprint || blueprint.chapterNumber !== completedChapter + 1) {
    return null
  }

  return {
    title: blueprint.title,
    role: blueprint.role,
    purpose: blueprint.purpose,
    keyEvents: blueprint.keyEvents,
    characters: blueprint.characters.join('、'),
    suspenseHook: blueprint.suspenseHook || '',
    userGuidance: blueprint.userGuidance || '',
    ...filledBlueprintBridge(blueprint),
  }
}

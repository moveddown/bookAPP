import { draftUnitName, draftUnitsText } from '../shared/draft-units'
import { resolveWritingLanguage, type WritingLanguage } from '../shared/writing-language'
import { activeInterfaceLocale, useLocaleStore } from '../stores/locale-store'
import { useProjectStore } from '../stores/project-store'

export function useDraftUnits(fixedLanguage?: WritingLanguage) {
  const interfaceLocale = useLocaleStore(activeInterfaceLocale)
  const locale = useLocaleStore(s => s.locale)
  const projectLanguage = useProjectStore(s => resolveWritingLanguage(s.currentProject?.novelConfig.writingLanguage))
  const language = fixedLanguage ?? projectLanguage
  return {
    amount: (count: number, shown = count.toLocaleString(locale)) => draftUnitsText(count, language, interfaceLocale, shown),
    name: (count?: number) => draftUnitName(language, interfaceLocale, count),
  }
}

import { translate } from '../i18n/core'
import type { InterfaceLocale } from '../i18n/types'

export const OFFICIAL_HOMEPAGE_URL = 'https://github.com/EthanYoQ/Pagekin'

export function getOfficialHomepageOpenError(locale: InterfaceLocale): string {
  return translate(locale, 'error.officialHomepageOpenFailed')
}

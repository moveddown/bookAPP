import { describe, expect, it } from 'vitest'

import {
  getOfficialHomepageOpenError,
  OFFICIAL_HOMEPAGE_URL,
} from '../../shared/official-homepage'

describe('official homepage renderer contract', () => {
  it('keeps the only trusted destination fixed and exposes localized failure copy', () => {
    expect(OFFICIAL_HOMEPAGE_URL).toBe('https://github.com/EthanYoQ/Pagekin')
    expect(getOfficialHomepageOpenError('zh-CN')).toBe('无法打开书童的 GitHub 页面，请稍后重试。')
    expect(getOfficialHomepageOpenError('en-US')).toBe('Unable to open Pagekin on GitHub. Please try again later.')
  })
})

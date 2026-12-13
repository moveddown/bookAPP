import { describe, expect, it } from 'vitest'
import {
  INITIAL_APPEARANCE, parseAppearanceProfile, serializeAppearanceProfile,
} from '../appearance-profile'

describe('v3 的存储格式', () => {
  const stored = (fields: Record<string, unknown> = {}) => JSON.stringify({
    schemaVersion: 3, revision: 4, colorTheme: 'dark', zoom: 1.1, writingFont: 'inter', uiFont: 'system',
    origin: 'author', legacyImportCompleted: true, ...fields,
  })

  it('读回再写出与原文逐字节相同，内存里不带版本号', () => {
    const profile = parseAppearanceProfile(stored())
    expect(profile).not.toHaveProperty('schemaVersion')
    expect(serializeAppearanceProfile(profile)).toBe(stored())
  })

  it.each([0, 2])('带 legacyFontDefaultsVersion=%i 的已存配置照常读回并逐字节写出', version => {
    const raw = stored({ legacyFontDefaultsVersion: version })
    const profile = parseAppearanceProfile(raw)
    expect(profile.legacyFontDefaultsVersion).toBe(version)
    expect(serializeAppearanceProfile(profile)).toBe(raw)
  })

  it.each([
    [{ legacyFontDefaultsVersion: -1 }, 'APPEARANCE_PROFILE_INVALID'],
    [{ legacyFontDefaultsVersion: 1.5 }, 'APPEARANCE_PROFILE_INVALID'],
    [{ legacyFontDefaultsVersion: '0' }, 'APPEARANCE_PROFILE_INVALID'],
    [{ schemaVersion: 1 }, 'APPEARANCE_PROFILE_INVALID'],
    [{ schemaVersion: 2 }, 'APPEARANCE_PROFILE_INVALID'],
    [{ colorTheme: 'paper' }, 'APPEARANCE_PROFILE_INVALID'],
    [{ colorTheme: 'galaxy' }, 'APPEARANCE_PROFILE_INVALID'],
    [{ revision: 0 }, 'APPEARANCE_PROFILE_INVALID'],
    [{ zoom: null }, 'APPEARANCE_PROFILE_INVALID'],
    [{ shellPreference: 'stage' }, 'APPEARANCE_UNKNOWN_FIELDS'],
  ])('拒绝 %j', (fields, code) => {
    expect(() => parseAppearanceProfile(stored(fields))).toThrow(code)
  })

  it.each(['classic', 'anime', 'custom'])('拒绝皮肤字段 backgroundSkin=%s', skin => {
    expect(() => parseAppearanceProfile(stored({ backgroundSkin: skin }))).toThrow('APPEARANCE_UNKNOWN_FIELDS')
  })

  it('坏 JSON 拒绝；写入前同样校验', () => {
    expect(() => parseAppearanceProfile('{bad-json')).toThrow('APPEARANCE_JSON_INVALID')
    expect(() => serializeAppearanceProfile({ ...INITIAL_APPEARANCE, zoom: 9 })).toThrow('APPEARANCE_PROFILE_INVALID')
  })
})

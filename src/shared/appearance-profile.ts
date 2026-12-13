export const APPEARANCE_STORAGE_KEY = 'ai-novel-writer-appearance-v3'

export type ColorTheme = 'light' | 'dark'
export type AppearanceFont = 'inter' | 'noto-sans-sc' | 'lxgw-wenkai' | 'noto-serif-sc' | 'system'

export interface CanonicalAppearanceProfile {
  revision: number
  colorTheme: ColorTheme
  zoom: number
  writingFont: AppearanceFont
  uiFont: AppearanceFont
  origin: 'legacy-import' | 'author'
  legacyImportCompleted: boolean
  legacyFontDefaultsVersion?: number
}

export const INITIAL_APPEARANCE: Readonly<CanonicalAppearanceProfile> = Object.freeze({
  revision: 1, colorTheme: 'light', zoom: 1, writingFont: 'lxgw-wenkai', uiFont: 'noto-sans-sc', origin: 'legacy-import', legacyImportCompleted: true,
})

const FONTS = ['inter', 'noto-sans-sc', 'lxgw-wenkai', 'noto-serif-sc', 'system']
const V3_FIELDS = ['schemaVersion', 'revision', 'colorTheme', 'zoom', 'writingFont', 'uiFont', 'origin', 'legacyImportCompleted', 'legacyFontDefaultsVersion']

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export class AppearanceProfileError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'AppearanceProfileError' }
}

function parseJson(raw: string, code: string): unknown {
  try { return JSON.parse(raw) } catch { throw new AppearanceProfileError(code) }
}

function sharedFieldsValid(value: Record<string, unknown>): boolean {
  return Number.isSafeInteger(value.revision) && Number(value.revision) >= 1
    && typeof value.zoom === 'number' && Number.isFinite(value.zoom) && value.zoom >= 0.7 && value.zoom <= 1.5
    && typeof value.writingFont === 'string' && FONTS.includes(value.writingFont)
    && typeof value.uiFont === 'string' && FONTS.includes(value.uiFont)
    && typeof value.origin === 'string' && ['legacy-import', 'author'].includes(value.origin) && value.legacyImportCompleted === true
    && (value.legacyFontDefaultsVersion === undefined
      || (Number.isSafeInteger(value.legacyFontDefaultsVersion) && Number(value.legacyFontDefaultsVersion) >= 0))
}

function canonical(value: Record<string, unknown>, colorTheme: ColorTheme): CanonicalAppearanceProfile {
  const profile: CanonicalAppearanceProfile = {
    revision: value.revision as number, colorTheme, zoom: value.zoom as number,
    writingFont: value.writingFont as AppearanceFont, uiFont: value.uiFont as AppearanceFont,
    origin: value.origin as CanonicalAppearanceProfile['origin'], legacyImportCompleted: true,
  }
  if (value.legacyFontDefaultsVersion !== undefined) profile.legacyFontDefaultsVersion = value.legacyFontDefaultsVersion as number
  return profile
}

function assertV3(value: unknown): asserts value is Record<string, unknown> {
  if (!record(value) || value.schemaVersion !== 3 || !sharedFieldsValid(value)
    || (value.colorTheme !== 'light' && value.colorTheme !== 'dark')) throw new AppearanceProfileError('APPEARANCE_PROFILE_INVALID')
  if (Object.keys(value).some(key => !V3_FIELDS.includes(key))) throw new AppearanceProfileError('APPEARANCE_UNKNOWN_FIELDS')
}

export function parseAppearanceProfile(raw: string): CanonicalAppearanceProfile {
  const value = parseJson(raw, 'APPEARANCE_JSON_INVALID')
  assertV3(value)
  return canonical(value, value.colorTheme as ColorTheme)
}

export function serializeAppearanceProfile(profile: CanonicalAppearanceProfile): string {
  const stored = { schemaVersion: 3, ...profile }
  assertV3(stored)
  return JSON.stringify(stored)
}

export type AppearancePatch = Partial<Pick<CanonicalAppearanceProfile, 'colorTheme' | 'zoom' | 'writingFont' | 'uiFont'>>

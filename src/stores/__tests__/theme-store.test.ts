import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APPEARANCE_STORAGE_KEY } from '../../shared/appearance-profile'

class MemoryStorage {
  private data = new Map<string, string>()
  getItem(key: string) { return this.data.get(key) ?? null }
  setItem(key: string, value: string) { this.data.set(key, value) }
}
function installDomStubs() {
  const classes = new Set<string>()
  Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage(), configurable: true })
  Object.defineProperty(globalThis, 'window', { value: { matchMedia: () => ({ matches: false }) }, configurable: true })
  Object.defineProperty(globalThis, 'document', { value: { documentElement: {
    classList: { toggle: (name: string, force: boolean) => { if (force) classes.add(name); else classes.delete(name) } },
    style: { setProperty: vi.fn() },
  } }, configurable: true })
}
async function stores() {
  const { createAppearanceStore } = await import('../appearance-bootstrap')
  const { createThemeStore } = await import('../theme-store')
  const appearance = createAppearanceStore()
  const theme = createThemeStore(appearance)
  const bootstrap = () => appearance.getState().bootstrap({
    waitForMainReady: async () => ({ state: 'ready', globalGeneration: 'fixture-generation' }),
    acknowledgeReadback: async () => true,
    storage: () => localStorage,
  })
  return { appearance, theme, bootstrap }
}
describe('theme projection through the single appearance writer', () => {
  beforeEach(() => { vi.resetModules(); installDomStubs() })
  it('does not hydrate or write defaults before main readiness', async () => {
    const { theme } = await stores()
    theme.getState().initTheme()
    theme.getState().setTheme('dark')
    expect(theme.getState().theme).toBe('light')
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBeNull()
  })
  it('starts in light without reading or changing either old key', async () => {
    localStorage.setItem('ai-novel-writer-appearance', '{bad appearance')
    localStorage.setItem('ai-novel-writer-theme', '{bad theme')
    const { theme, bootstrap } = await stores()
    const getItem = vi.spyOn(localStorage, 'getItem')
    expect(await bootstrap()).toBe(true)
    expect(getItem.mock.calls.every(([key]) => key === APPEARANCE_STORAGE_KEY)).toBe(true)
    expect(theme.getState().theme).toBe('light')
    expect(localStorage.getItem('ai-novel-writer-appearance')).toBe('{bad appearance')
    expect(localStorage.getItem('ai-novel-writer-theme')).toBe('{bad theme')
  })
  it('blocks a corrupt profile; setTheme neither rewrites storage nor changes the projected theme', async () => {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, '{bad-json')
    localStorage.setItem('fixture-unrelated', 'preserved')
    const { appearance, theme, bootstrap } = await stores()
    expect(await bootstrap()).toBe(false)
    theme.getState().setTheme('dark')
    expect(appearance.getState().phase).toBe('blocked')
    expect(theme.getState().theme).toBe('light')
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe('{bad-json')
    expect(localStorage.getItem('fixture-unrelated')).toBe('preserved')
  })
  it('writes canonical preferences', async () => {
    const { theme, bootstrap } = await stores()
    await bootstrap()
    theme.getState().setTheme('dark')
    theme.getState().setWritingFont('noto-serif-sc')
    theme.getState().setZoom(1.2)
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)
    expect(saved).toMatchObject({ schemaVersion: 3, colorTheme: 'dark', writingFont: 'noto-serif-sc', zoom: 1.2 })
    expect(saved).not.toHaveProperty('shellPreference')
    expect(theme.getState().theme).toBe('dark')
  })
  it('retains zoom steps, bounds, reset and both font projections', async () => {
    const { theme, bootstrap } = await stores()
    await bootstrap()
    theme.getState().zoomIn()
    expect(theme.getState().zoom).toBe(1.05)
    theme.getState().zoomOut()
    expect(theme.getState().zoom).toBe(1)
    theme.getState().setZoom(9)
    theme.getState().zoomIn()
    expect(theme.getState().zoom).toBe(1.5)
    theme.getState().setZoom(-1)
    theme.getState().zoomOut()
    expect(theme.getState().zoom).toBe(0.7)
    theme.getState().zoomReset()
    expect(theme.getState().zoom).toBe(1)
    theme.getState().setUiFont('inter')
    theme.getState().setWritingFont('system')
    expect(theme.getState()).toMatchObject({ uiFont: 'inter', writingFont: 'system' })
    expect(document.documentElement.style.setProperty).toHaveBeenCalledWith('--font-sans', expect.stringContaining('Inter'))
    expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({ zoom: 1, uiFont: 'inter', writingFont: 'system' })
  })
})

describe('font option labels', () => {
  it('日文名写出实际加载的 Noto SC 字体', async () => {
    installDomStubs()
    vi.resetModules()
    const { FONT_OPTIONS } = await import('../theme-store')
    for (const id of ['noto-sans-sc', 'noto-serif-sc']) {
      const option = FONT_OPTIONS.find(candidate => candidate.id === id)!
      expect(option.family).toContain(option.labelJa)
    }
  })
})

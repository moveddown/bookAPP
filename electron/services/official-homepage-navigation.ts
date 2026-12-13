import { OFFICIAL_HOMEPAGE_URL } from '../../src/shared/official-homepage'

export { OFFICIAL_HOMEPAGE_URL } from '../../src/shared/official-homepage'

type OpenExternal = (url: string) => Promise<void>

interface OfficialHomepageWindowOpenHandlerOptions {
  openExternal: OpenExternal
  onOpenExternalError?: (error: unknown) => void
}

export function isOfficialHomepageUrl(url: string): boolean {
  return url === OFFICIAL_HOMEPAGE_URL
}

export function createOfficialHomepageWindowOpenHandler({
  openExternal,
  onOpenExternalError = () => {},
}: OfficialHomepageWindowOpenHandlerOptions) {
  return ({ url }: { url: string }) => {
    if (isOfficialHomepageUrl(url)) {
      void openExternal(OFFICIAL_HOMEPAGE_URL).catch(onOpenExternalError)
    }
    return { action: 'deny' as const }
  }
}

export function preventRendererNavigation(event: { preventDefault: () => void }): void {
  event.preventDefault()
}

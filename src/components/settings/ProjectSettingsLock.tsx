import type { ReactNode } from 'react'
import { useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { Notice } from '../ui/Notice'

export default function ProjectSettingsLock({ children }: { children: ReactNode }) {
  const text = useLocaleStore(s => s.text)
  const opening = useProjectStore(s => s.opening)
  return (
    <fieldset className="contents" disabled={opening}>
      {opening && <Notice title={text('正在打开作品…', 'Opening the book…', '作品を開いています…')} />}
      {children}
    </fieldset>
  )
}

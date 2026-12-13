import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { useLocaleStore } from '../../../stores/locale-store'
import { resetPromptLedger } from '../../star-prompt/__tests__/ledger-fixture'
import AboutSection from '../settings/AboutSection'

vi.mock('../../../shared/user-survey', () => ({ TENCENT_SURVEY_URL: '' }))
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalLocale = useLocaleStore.getState()
let root: Root
let host: HTMLDivElement

beforeEach(() => {
  resetPromptLedger()
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useLocaleStore.setState(originalLocale, true)
})

it('问卷链接为空时，中文关于页没有问卷行，Star 条照常', async () => {
  await act(async () => root.render(<AboutSection />))
  expect(host.textContent).not.toContain('说说你怎么用书童')
  expect(host.querySelector('.star-strip')).not.toBeNull()
})

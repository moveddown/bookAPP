import { expectTypeOf } from 'vitest'
import { localize, selectCopy, type LocalizedText } from '../core'
import type { InterfaceLocale, Locale } from '../types'

export function japaneseCopyComesBeforeParams(text: LocalizedText, locale: InterfaceLocale, runLocale: Locale): void {
  type BilingualInterfaceCopy = (locale: InterfaceLocale, zh: string, en: string) => string
  expectTypeOf(localize).not.toMatchTypeOf<BilingualInterfaceCopy>()
  expectTypeOf(selectCopy).not.toMatchTypeOf<BilingualInterfaceCopy>()
  expectTypeOf(text).not.toMatchTypeOf<(zh: string, en: string) => string>()
  localize(runLocale, '保存', 'Save')
  selectCopy(runLocale, '保存', 'Save')
  selectCopy(locale, '保存', 'Save', '保存する')
  const params = { n: 1 }
  text('第 {n} 章', 'Chapter {n}', '第 {n} 章', params)
  localize(locale, '第 {n} 章', 'Chapter {n}', '第 {n} 章', params)
  // @ts-expect-error 参数对象不能放在日文之前
  text('第 {n} 章', 'Chapter {n}', params, '第 {n} 章')
  // @ts-expect-error 参数对象不能放在日文之前
  localize(locale, '第 {n} 章', 'Chapter {n}', params, '第 {n} 章')
  // @ts-expect-error 参数对象只有一个
  text('第 {n} 章', 'Chapter {n}', params, params)
  // @ts-expect-error 日文之后只能是参数对象
  text('保存', 'Save', '保存', '保存')
  // @ts-expect-error 界面语言必须给日文
  localize(locale, '保存', 'Save')
  // @ts-expect-error 界面语言必须给日文，参数对象不能顶替日文
  selectCopy(locale, '第 {n} 章', 'Chapter {n}', params)
}

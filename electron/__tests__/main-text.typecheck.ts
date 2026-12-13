import { expectTypeOf } from 'vitest'
import { mainText } from '../i18n'

export function mainJapaneseCopyComesBeforeParams(systemLocale: string | undefined): void {
  expectTypeOf(mainText).not.toMatchTypeOf<(system: string | undefined, zh: string, en: string) => string>()
  const params = { n: 1 }
  mainText(systemLocale, '{n} 个文件', '{n} files', '{n} 件のファイル', params)
  // @ts-expect-error 参数对象不能放在日文之前
  mainText(systemLocale, '{n} 个文件', '{n} files', params, '{n} 件のファイル')
}

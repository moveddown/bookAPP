import { expect, it } from 'vitest'
import { planPromptNormalization } from '../prompt-file-normalization'

const template = { key: 'draft', content: '  作者原文\n', extra: { keep: true } }
const legacy = { name: 'draft.json', content: JSON.stringify(template) }
const tagged = { ...template, writingLanguage: 'zh-CN' }
const localized = { name: 'draft.zh-CN.json', content: JSON.stringify(tagged) }
const backup = { kind: 'backup', name: legacy.name }
const write = { kind: 'write', name: localized.name, value: tagged }

it('writes the marked copy before backing up the only legacy file', () => {
  expect(planPromptNormalization([legacy])).toEqual([[write, backup]])
})

it('keeps an existing localized file, including a damaged one', () => {
  expect(planPromptNormalization([legacy, { ...localized, content: '{' }])).toEqual([[backup]])
})

it('treats a blank localized file as absent', () => {
  expect(planPromptNormalization([legacy, { ...localized, content: '  ' }])).toEqual([[write, backup]])
})

it('adds the filename language in place', () => {
  expect(planPromptNormalization([{ ...legacy, name: 'draft.en-US.json' }])).toEqual([
    [{ kind: 'write', name: 'draft.en-US.json', value: { ...template, writingLanguage: 'en-US' } }],
  ])
})

it('resumes at backup after an interrupted write', () => {
  expect(planPromptNormalization([legacy, localized])).toEqual([[backup]])
  expect(planPromptNormalization([{ ...legacy, content: ' \n' }, localized])).toEqual([])
})

it.each(['{', 'null', '[]', '{"key":"other"}', '{"key":"draft","writingLanguage":"en-US"}'])(
  'leaves unconvertible legacy content alone (%s)', content => {
    expect(planPromptNormalization([{ ...legacy, content }])).toEqual([])
  },
)

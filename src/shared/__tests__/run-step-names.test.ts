import { expect, it } from 'vitest'

import { RUN_STEP_KEYS, runStepCopy } from '../run-step-names'

const placeholders = (copy: string) => [...copy.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()

it('每个步骤名的英文、日文文案与中文用同一组占位符', () => {
  const mismatched = RUN_STEP_KEYS.filter(key => {
    const [zhCN, enUS, jaJP] = runStepCopy(key)
    return String(placeholders(enUS)) !== String(placeholders(zhCN)) || String(placeholders(jaJP)) !== String(placeholders(zhCN))
  })
  expect(RUN_STEP_KEYS.length).toBeGreaterThan(0)
  expect(mismatched).toEqual([])
})

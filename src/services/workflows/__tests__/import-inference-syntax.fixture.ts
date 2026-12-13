import { readFileSync } from 'node:fs'

export const unclosedNovelConfig = readFileSync(new URL('./fixtures/import-inference-unclosed-novel-config.txt', import.meta.url), 'utf8')
export const closedNovelConfig = unclosedNovelConfig.replace(',"architectureFiles"', '},"architectureFiles"')

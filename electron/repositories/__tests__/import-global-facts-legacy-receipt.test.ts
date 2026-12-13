import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeProjectDatabase, getProjectDb } from '../../database'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { ProjectCoreRepository } from '../project-core-repository'
import { CharacterRosterRepository, refreshCharacterIdentityProjection } from '../character-roster-repository'
import { ImportGlobalFactsRepository } from '../import-global-facts-repository'
import type { ImportGlobalFactsCore, ImportGlobalFactsReceipt } from '../../../src/shared/import-global-facts'

let root = ''

function coreSnapshot(): ImportGlobalFactsCore {
  const core = ProjectCoreRepository.get()!
  return {
    genre: core.genre, subGenre: core.subGenre, targetAudience: core.targetAudience,
    totalChapters: core.totalChapters, wordsPerChapter: core.wordsPerChapter,
    plotStructure: core.plotStructure as ImportGlobalFactsCore['plotStructure'],
    narrativePov: core.narrativePov as ImportGlobalFactsCore['narrativePov'],
    goldenFinger: core.goldenFinger, globalGuidance: core.globalGuidance, coreOutline: core.coreOutline,
    worldSetting: core.worldSetting, protagonistProfile: core.protagonistProfile,
    premise: core.premise, worldbuilding: core.worldbuilding, synopsis: core.synopsis,
  }
}

function seedLegacyReceipt(operationId: string, rosterFactHash: string): void {
  ImportGlobalFactsRepository.getCommittedOperation('seed-probe-missing')
  const snapshot = CharacterRosterRepository.read()
  const receipt: ImportGlobalFactsReceipt = {
    operationId,
    payloadHash: 'b'.repeat(64),
    idempotent: false,
    core: coreSnapshot(),
    roster: {
      operationId: `${operationId}:roster`,
      payloadHash: 'c'.repeat(64),
      revision: snapshot.revision,
      idempotent: false,
      snapshot: { ...snapshot, factHash: rosterFactHash },
    },
  }
  getProjectDb()!.prepare('INSERT INTO import_global_fact_operations(operation_id,payload_hash,receipt_json) VALUES(?,?,?)')
    .run(operationId, receipt.payloadHash, JSON.stringify(receipt))
}

beforeEach(() => {
  const cache = path.resolve('.runtime/.cache/novel-quality-modernization/s09c-legacy-receipt')
  fs.mkdirSync(cache, { recursive: true })
  root = fs.mkdtempSync(path.join(cache, 'case-'))
  initProjectDatabase(root)
  ProjectCoreRepository.init('历史回执项目')
  getProjectDb()!.exec("INSERT INTO characters(character_id,name,role) VALUES('同名甲','沈砺','supporting'),('同名乙','沈砺','supporting')")
  getProjectDb()!.transaction(() => refreshCharacterIdentityProjection(getProjectDb()!))()
})

afterEach(() => {
  closeProjectDatabase()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('legacy import receipt survives gaining the identity schema', () => {
  it('keeps the public hash distinct from the persisted name-only hash', () => {
    const snapshot = CharacterRosterRepository.read()
    expect(snapshot.factHash).not.toBe(snapshot.nameOnlyFactHash)
    expect(snapshot.nameOnlyFactHash).toMatch(/^[a-f0-9]{64}$/u)
  })

  it('validates an idempotent ACK retry against the persisted name-only hash', () => {
    const nameOnly = CharacterRosterRepository.read().nameOnlyFactHash
    seedLegacyReceipt('legacy-import-1', nameOnly)
    expect(ImportGlobalFactsRepository.getCommittedOperation('legacy-import-1')).toMatchObject({ operationId: 'legacy-import-1' })
  })

  it('still refuses a receipt whose recorded facts really changed', () => {
    seedLegacyReceipt('legacy-import-2', 'd'.repeat(64))
    expect(() => ImportGlobalFactsRepository.getCommittedOperation('legacy-import-2'))
      .toThrow('IMPORT_GLOBAL_FACTS_SUPERSEDED')
  })
})

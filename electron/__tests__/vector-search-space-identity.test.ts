import fs from 'node:fs'
import path from 'node:path'
import { Field, FixedSizeList, Float32, Int32, Schema, Utf8 } from 'apache-arrow'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareCanonicalStorageFixture } from '../../test/helpers/canonical-project-fixture'
import {
  addChunks, closeConnection, getChunksWithoutVectors, getConnection, getEmbeddingSpaces, getStats,
  planEmbeddingRebuild, search,
  type EmbeddingVectors,
} from '../vector-store'
import { removeDirectoryWithWindowsRetry } from '../utils/remove-directory'

const modelA = { modelFingerprint: 'openai|https://a.example|emb-a', distanceMetric: 'l2' }
const storedVector = Array.from({ length: 8 }, (_, i) => i / 8)
const queryVector = Array.from({ length: 8 }, (_, i) => (8 - i) / 8)
const NO_TEXT_MATCH = 'zzzz'

describe('向量检索必须带空间身份', () => {
  const projects: string[] = []
  afterEach(async () => {
    for (const project of projects.splice(0)) {
      closeConnection(project)
      await removeDirectoryWithWindowsRetry(project)
    }
  })

  function newProject(): string {
    fs.mkdirSync(path.resolve('.runtime/.cache'), { recursive: true })
    const project = fs.mkdtempSync(path.resolve('.runtime/.cache', 'vector-identity-'))
    projects.push(project)
    prepareCanonicalStorageFixture(project)
    return project
  }

  it('不带身份的查询向量不参与排序，降级全文', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: modelA }))
      .toEqual({ success: true, chunkCount: 1 })

    // @ts-expect-error 缺空间身份的查询向量，类型上应写不出来。
    await expect(search(project, NO_TEXT_MATCH, { queryVector }, 5)).resolves.toEqual([])
  })

  it('写入的向量缺空间身份，类型上写不出来', () => {
    // @ts-expect-error 缺 embeddingSpace
    const embedding: EmbeddingVectors = { vectors: [storedVector] }
    expect(embedding.vectors).toEqual([storedVector])
  })

  it('空白指纹的向量不登记新空间，注册表保持可读', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: { modelFingerprint: '  ' } }))
      .toEqual({ success: false, chunkCount: 0, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' })
    expect(await addChunks(project, 'doc-b', 'b.txt', ['灯塔守夜']))
      .toEqual({ success: true, chunkCount: 1 })
    await expect(planEmbeddingRebuild(project, { modelFingerprint: '' }, storedVector))
      .resolves.toEqual({ success: false, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' })

    await expect(getEmbeddingSpaces(project)).resolves.toMatchObject({ spaces: [] })
  })

  it('已有向量空间时，空白指纹的写入和重建规划都按未配置模型拒绝', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: modelA }))
      .toEqual({ success: true, chunkCount: 1 })
    const before = await getEmbeddingSpaces(project)
    const blank = { modelFingerprint: '  ' }

    expect(await addChunks(project, 'doc-b', 'b.txt', ['灯塔守夜'], { vectors: [storedVector], embeddingSpace: blank }))
      .toEqual({ success: false, chunkCount: 0, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' })
    await expect(planEmbeddingRebuild(project, blank, storedVector))
      .resolves.toEqual({ success: false, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' })
    await expect(getEmbeddingSpaces(project)).resolves.toEqual(before)
  })

  it('身份与当前空间一致时按向量命中', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: modelA }))
      .toEqual({ success: true, chunkCount: 1 })

    await expect(search(project, NO_TEXT_MATCH, { queryVector, embeddingSpace: modelA }, 5))
      .resolves.toEqual([expect.objectContaining({ fileName: 'a.txt', text: '红帆船靠岸' })])
  })

  it('空白指纹、别的模型的身份都不参与排序', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: modelA }))
      .toEqual({ success: true, chunkCount: 1 })

    const modelB = { modelFingerprint: 'openai|https://b.example|emb-b', distanceMetric: 'l2' }
    await expect(search(project, NO_TEXT_MATCH, { queryVector, embeddingSpace: { modelFingerprint: '  ' } }, 5)).resolves.toEqual([])
    await expect(search(project, NO_TEXT_MATCH, { queryVector, embeddingSpace: modelB }, 5)).resolves.toEqual([])
  })

  it('照抄旧版无身份写入的占位指纹当身份，查询向量也不参与排序', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: { modelFingerprint: 'legacy:dimension:8' } }))
      .toEqual({ success: true, chunkCount: 1 })

    await expect(search(project, NO_TEXT_MATCH, { queryVector, embeddingSpace: { modelFingerprint: 'legacy:dimension:8' } }, 5))
      .resolves.toEqual([])
  })

  it('照抄未登记旧库的占位指纹当身份，查询向量也不参与排序', async () => {
    const project = newProject()
    const db = await getConnection(project)
    await db.createTable('chunks', [{
      id: 'legacy-chunk', docId: 'legacy-doc', fileName: 'legacy.txt', chapterNumber: null, chapterTitle: null,
      text: '红帆船靠岸', vector: storedVector, chunkIndex: 0, totalChunks: 1, importedAt: '2026-01-01T00:00:00.000Z',
    }], { schema: new Schema([
      new Field('id', new Utf8()),
      new Field('docId', new Utf8()),
      new Field('fileName', new Utf8()),
      new Field('chapterNumber', new Int32(), true),
      new Field('chapterTitle', new Utf8(), true),
      new Field('text', new Utf8()),
      new Field('vector', new FixedSizeList(8, new Field('item', new Float32())), true),
      new Field('chunkIndex', new Int32()),
      new Field('totalChunks', new Int32()),
      new Field('importedAt', new Utf8()),
    ]) })
    await expect(getEmbeddingSpaces(project)).resolves.toMatchObject({
      spaces: [expect.objectContaining({ modelFingerprint: 'legacy:unknown', vectorDimension: 8, status: 'active' })],
    })

    await expect(search(project, NO_TEXT_MATCH, { queryVector, embeddingSpace: { modelFingerprint: 'legacy:unknown' } }, 5))
      .resolves.toEqual([])
  })

  it('已有 legacy:dimension 空间照常可读：统计、全文检索、补齐计数和重建规划都不变', async () => {
    const project = newProject()
    const legacySpace = { modelFingerprint: 'legacy:dimension:8' }
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: legacySpace }))
      .toEqual({ success: true, chunkCount: 1 })
    await expect(getEmbeddingSpaces(project)).resolves.toMatchObject({
      spaces: [expect.objectContaining({ modelFingerprint: 'legacy:dimension:8', vectorDimension: 8, status: 'active' })],
    })

    await expect(getStats(project)).resolves.toEqual({ documentCount: 1, totalChunks: 1, vectorDimension: 8, hasVectors: true })
    await expect(search(project, NO_TEXT_MATCH, { queryVector, embeddingSpace: modelA }, 5)).resolves.toEqual([])
    await expect(search(project, '红帆船', { queryVector, embeddingSpace: modelA }, 5))
      .resolves.toEqual([{ fileName: 'a.txt', text: '红帆船靠岸', score: 0.5 }])
    await expect(getChunksWithoutVectors(project, legacySpace)).resolves.toEqual({ count: 0 })
    await expect(getChunksWithoutVectors(project, modelA)).resolves.toEqual({ count: 1 })
    await expect(planEmbeddingRebuild(project, modelA, queryVector)).resolves.toMatchObject({
      success: true,
      plan: { mode: 'rebuild', vectorDimension: 8, chunks: [expect.objectContaining({ text: '红帆船靠岸' })] },
    })
  })

  it('缺身份时按全文找到正文', async () => {
    const project = newProject()
    expect(await addChunks(project, 'doc-a', 'a.txt', ['红帆船靠岸'], { vectors: [storedVector], embeddingSpace: modelA }))
      .toEqual({ success: true, chunkCount: 1 })

    // @ts-expect-error 缺空间身份的查询向量，类型上应写不出来。
    await expect(search(project, '红帆船', { queryVector }, 5))
      .resolves.toEqual([{ fileName: 'a.txt', text: '红帆船靠岸', score: 0.5 }])
  })
})

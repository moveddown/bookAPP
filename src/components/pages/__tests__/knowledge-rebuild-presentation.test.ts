import { describe, expect, it } from 'vitest'
import { getVectorRebuildPresentation } from '../knowledge-rebuild-presentation'

describe('知识库向量重建入口', () => {
  it('未配置可用 Embedding 模型时不展示入口，也不会诱导调用重建', () => {
    expect(getVectorRebuildPresentation({
      embeddingConfigured: false,
      canRebuild: false,
      totalChunks: 12,
      vectorlessCount: 12,
      activeVectorDimension: 0,
    })).toBeNull()
  })

  it('当前模型下全部段落都缺索引时提示向量索引待补全', () => {
    expect(getVectorRebuildPresentation({
      embeddingConfigured: true,
      canRebuild: true,
      totalChunks: 12,
      vectorlessCount: 12,
      activeVectorDimension: 768,
    })).toMatchObject({
      kind: 'missing-vectors',
      title: { zhCN: '向量索引待补全', enUS: 'Vector index needs completion', jaJP: 'ベクトルインデックスに不足あり' },
    })
  })

  it('在满旧索引时仍展示中英文检查并重建入口，而不是仅依赖缺失向量数量', () => {
    expect(getVectorRebuildPresentation({
      embeddingConfigured: true,
      canRebuild: true,
      totalChunks: 12,
      vectorlessCount: 0,
      activeVectorDimension: 768,
    })).toEqual({
      kind: 'check-current-model',
      title: {
        zhCN: '检查当前模型的向量索引',
        enUS: 'Check the current model vector index',
        jaJP: '現在のモデルのベクトルインデックスを確認',
      },
      action: {
        zhCN: '检查并重建向量索引',
        enUS: 'Check and rebuild vector index',
        jaJP: 'ベクトルインデックスを確認して再構築',
      },
    })
  })
})

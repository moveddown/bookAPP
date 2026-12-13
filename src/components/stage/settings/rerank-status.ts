import type { ModelProfile } from '../../../shared/ipc-channels'
import type { RerankConfig } from '../../../shared/rerank-config'

export function rerankStatus(config: RerankConfig, models: readonly ModelProfile[]): readonly [string, string, string] {
  switch (config.kind) {
    case 'none':
      return ['提升取材精度', 'Picks more relevant passages', '資料検索の精度を向上']
    case 'reuse-embedding':
      return ['已启用：跟随检索模型的服务', 'On: follows your retrieval service', '有効：検索モデルと同じサービスを使用']
    case 'explicit': {
      const profile = models.find(model => model.id === config.profileId)
      const name = profile?.name || config.endpoint.modelName
      return [`已启用：${name}`, `On: ${name}`, `有効：${name}`]
    }
  }
}

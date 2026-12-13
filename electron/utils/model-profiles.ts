import type { ModelProfile } from '../../src/shared/ipc-channels'

export type StoredModelProfile = Omit<ModelProfile, 'protocol' | 'purposes'> &
  Partial<Pick<ModelProfile, 'protocol' | 'purposes'>>

export function normalizeModelProfiles(models: readonly StoredModelProfile[]): ModelProfile[] {
  return models.map(({ protocol = 'openai', purposes = ['generation'], ...profile }) => ({
    ...profile, protocol, purposes,
  }))
}

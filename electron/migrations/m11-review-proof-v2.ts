import type { MigrationImplementation, SchemaReader } from './registry'

export function createM11Migration(deps: { verifyKnownSchema(reader: SchemaReader): boolean }): MigrationImplementation {
  return { id: 'M11', from: 11, to: 12, owner: 'review-proof-v2',
    migrate: () => undefined, verify: reader => deps.verifyKnownSchema(reader) }
}

export const LEGACY_VECTOR_MIGRATION_BLOCKED = 'LEGACY_VECTOR_MIGRATION_BLOCKED' as const

export class LegacyVectorMigrationBlockedError extends Error {
  readonly code = LEGACY_VECTOR_MIGRATION_BLOCKED

  constructor(readonly migrationError: string) {
    super(migrationError)
    this.name = 'LegacyVectorMigrationBlockedError'
  }
}

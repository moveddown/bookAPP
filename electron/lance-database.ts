import { connect, type Connection } from '@lancedb/lancedb'

export { Index } from '@lancedb/lancedb'

export function openLanceDatabase(directory: string): Promise<Connection> {
  return connect(directory, { storageOptions: { new_table_data_storage_version: '2.0' } })
}

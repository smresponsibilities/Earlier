export * from './vault.ts';
export { VaultClient } from './client.ts';
export type { Request } from './client.ts';
export { searchMonth, searchVault, vaultMonths, type VaultSearchHit } from './search-storage.ts';
export { applyShardPatches, buildShardChanges, writeShardChanges, type ShardPatch } from './search-sync.ts';

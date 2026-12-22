import { VaultClient } from '../../../packages/storage/src/client.ts';
import VaultWorker from '../../../packages/storage/src/vault-worker.ts?worker';

export function makeVaultClient() {
  return new VaultClient(new VaultWorker());
}

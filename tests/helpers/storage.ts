import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setStorageForTesting, type MediaStorage } from "@/lib/storage";
import { createLocalStorage } from "@/lib/storage/local";

/** Disk-backed storage in a throwaway directory, installed as the app's storage. */
export async function createTestStorage(): Promise<{ storage: MediaStorage; dir: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), "socialflow-test-"));
  const storage = createLocalStorage(dir);
  setStorageForTesting(storage);
  return {
    storage,
    dir,
    close: async () => {
      setStorageForTesting(undefined);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** Deterministic bytes, so that range reads can be checked for content and not just length. */
export function patternBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = i % 251;
  return bytes;
}

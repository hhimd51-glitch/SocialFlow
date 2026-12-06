import "server-only";

import type { ProviderId } from "@/lib/domain";
import { instagram } from "./instagram";
import { createSandboxProvider } from "./sandbox";
import { telegram } from "./telegram";
import { tiktok } from "./tiktok";
import type { Provider } from "./types";
import { youtube } from "./youtube";

const REAL: Record<ProviderId, Provider> = { tiktok, instagram, youtube, telegram };

const SANDBOX: Record<ProviderId, Provider> = {
  tiktok: createSandboxProvider(tiktok),
  instagram: createSandboxProvider(instagram),
  youtube: createSandboxProvider(youtube),
  telegram: createSandboxProvider(telegram),
};

let overrides: Partial<Record<ProviderId, Provider>> = {};

export function getProvider(id: ProviderId): Provider {
  return overrides[id] ?? REAL[id];
}

/** The adapter that should handle this account: the real network, or the sandbox for sandbox accounts. */
export function providerFor(account: { provider: ProviderId; sandbox: boolean }): Provider {
  return account.sandbox ? SANDBOX[account.provider] : getProvider(account.provider);
}

/** Tests replace a network with a scripted fake. */
export function setProviderForTesting(id: ProviderId, provider: Provider | undefined): void {
  if (provider) overrides[id] = provider;
  else {
    const { [id]: _removed, ...rest } = overrides;
    void _removed;
    overrides = rest;
  }
}

export * from "./types";

"use server";

import { refresh } from "next/cache";
import { isSandboxEnabled } from "@/lib/env";
import { listAccounts } from "@/lib/services/accounts";
import { seedDemo } from "@/lib/services/demo";
import { fail, inWorkspace, localeOf, type Result } from "./shared";

/** Fills an empty workspace with demo accounts and posts. Only where sandbox accounts are allowed. */
export async function seedDemoAction(slug: string, localeInput: unknown): Promise<Result> {
  return inWorkspace(slug, "admin", async ({ access, db }) => {
    if (!isSandboxEnabled()) return fail("sandbox_disabled");
    if ((await listAccounts(db, access.workspace.id)).length > 0) return fail("not_empty");
    await seedDemo(db, { workspace: access.workspace, userId: access.user.id, locale: localeOf(localeInput) });
    refresh();
    return { ok: true };
  });
}

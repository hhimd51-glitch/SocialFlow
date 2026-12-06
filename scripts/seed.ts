import "./env";

import { eq } from "drizzle-orm";
import { localUserId } from "@/lib/auth/local-id";
import { getDb } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { isLocale } from "@/lib/domain";
import { isLocalMode } from "@/lib/env";
import { seedDemo } from "@/lib/services/demo";
import { createWorkspace } from "@/lib/services/workspaces";

/**
 * Creates a workspace filled with demo data: sandbox accounts for all four
 * networks, queue slots, ten days of published posts and a few scheduled ones.
 *
 *   npm run db:seed                         local mode, user demo@socialflow.local
 *   npm run db:seed -- you@example.com en   for an existing user, in English
 *
 * In local mode, stop `npm run dev` first: the embedded database can only be
 * opened by one process at a time. (While the app is running, the same data
 * is one click away: an empty workspace offers "Fill with demo data".)
 *
 * With a real database, the user has to have signed in once already — the
 * script looks them up by email.
 */
async function main(): Promise<number> {
  const email = (process.argv[2] ?? "demo@socialflow.local").trim().toLowerCase();
  const locale = isLocale(process.argv[3]) ? process.argv[3] : "ru";

  const db = await getDb();
  let [user] = await db.select().from(users).where(eq(users.email, email));

  if (!user) {
    if (!isLocalMode()) {
      console.error(`No user with the email ${email}. Sign in to the app once, then run this again.`);
      return 1;
    }
    [user] = await db
      .insert(users)
      .values({ id: localUserId(email), email, name: locale === "ru" ? "Демо" : "Demo" })
      .returning();
  }

  const workspace = await createWorkspace(db, user.id, {
    name: locale === "ru" ? "Демо" : "Demo",
    timezone: "Asia/Almaty",
  });
  await seedDemo(db, { workspace, userId: user.id, locale });

  console.log(`Workspace "${workspace.name}" is ready: /${locale}/w/${workspace.slug}`);
  if (isLocalMode()) console.log(`Start the app with "npm run dev" and sign in as ${email}.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error("Seeding failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);

import { createHash } from "node:crypto";

/** A stable UUID for an email address, so local users keep their identity across sign-ins. */
export function localUserId(email: string): string {
  const hex = createHash("sha256").update(`socialflow-local:${email.trim().toLowerCase()}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

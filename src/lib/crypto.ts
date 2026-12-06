import "server-only";

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env, isLocalMode } from "@/lib/env";

/**
 * Access tokens are encrypted before they are written to the database
 * (AES-256-GCM, a fresh 96-bit nonce per value). A leaked database dump is
 * then not enough to post on anyone's behalf: the key lives only in the
 * server environment.
 *
 * Format: `v1.<nonce>.<ciphertext>.<tag>`, each part base64url.
 */

let cachedKey: Buffer | undefined;

function loadKey(): Buffer {
  if (cachedKey) return cachedKey;

  const configured = env.encryptionKey;
  if (configured) {
    const key = Buffer.from(configured, "base64");
    if (key.length !== 32) {
      throw new Error("ENCRYPTION_KEY must be 32 bytes, base64-encoded. Generate one with: openssl rand -base64 32");
    }
    return (cachedKey = key);
  }

  if (!isLocalMode()) {
    throw new Error("ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32");
  }

  // Local mode: keep a generated key next to the embedded database so that
  // stored tokens stay readable across restarts.
  const file = path.resolve(env.localDataDir, "encryption.key");
  try {
    return (cachedKey = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64"));
  } catch {
    const key = randomBytes(32);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, key.toString("base64"), { mode: 0o600 });
    return (cachedKey = key);
  }
}

export function encrypt(plaintext: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", loadKey(), nonce);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), body.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(
    ".",
  );
}

export function decrypt(payload: string): string {
  const [version, nonce, body, tag] = payload.split(".");
  if (version !== "v1" || !nonce || body === undefined || !tag) {
    throw new Error("Unrecognised ciphertext format");
  }
  const decipher = createDecipheriv("aes-256-gcm", loadKey(), Buffer.from(nonce, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}

export function encryptJson(value: unknown): string {
  return encrypt(JSON.stringify(value));
}

export function decryptJson<T>(payload: string): T {
  return JSON.parse(decrypt(payload)) as T;
}

/** HMAC-SHA256 keyed with the encryption key; used to sign cookies and local storage URLs. */
export function sign(data: string): string {
  return createHmac("sha256", loadKey()).update(data).digest("base64url");
}

export function verifySignature(data: string, signature: string): boolean {
  const expected = Buffer.from(sign(data));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Compares two secrets without leaking, through timing, how much of them matched. */
export function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

export function sha256(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** For tests only. */
export function setEncryptionKeyForTesting(key: Buffer | undefined): void {
  cachedKey = key;
}

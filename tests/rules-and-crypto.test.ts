import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { decrypt, decryptJson, encrypt, encryptJson, setEncryptionKeyForTesting, sign, verifySignature } from "@/lib/crypto";
import { parseFolderId } from "@/lib/drive/client";
import {
  countHashtags,
  countMentions,
  defaultOptions,
  deriveYouTubeTitle,
  hasErrors,
  validateTarget,
  type MediaFacts,
  type TikTokCreatorInfo,
} from "@/lib/providers/rules";
import { summarizeTargets } from "@/lib/services/post-status";
import { captionFromTemplate } from "@/lib/services/sources";
import { resumableEndpoint } from "@/lib/storage/supabase";

const MB = 1024 * 1024;
const clip: MediaFacts = { kind: "video", mime: "video/mp4", sizeBytes: 12 * MB, durationMs: 24_000, width: 1080, height: 1920 };
const photo: MediaFacts = { kind: "image", mime: "image/jpeg", sizeBytes: 2 * MB, width: 1080, height: 1350 };
const codes = (issues: ReturnType<typeof validateTarget>) => issues.map((i) => `${i.level}:${i.code}`);

describe("per-network rules", () => {
  it("accepts an ordinary vertical clip everywhere once the required choices are made", () => {
    expect(validateTarget({ provider: "tiktok", caption: "hi", options: { privacyLevel: "PUBLIC_TO_EVERYONE" }, media: [clip] })).toEqual([]);
    expect(validateTarget({ provider: "instagram", caption: "hi", options: { format: "reel" }, media: [clip] })).toEqual([]);
    expect(validateTarget({ provider: "youtube", caption: "hi", options: {}, media: [clip] })).toEqual([]);
    expect(validateTarget({ provider: "telegram", caption: "hi", options: {}, media: [clip] })).toEqual([]);
  });

  it("TikTok: visibility must be chosen and still be offered by the creator", () => {
    expect(codes(validateTarget({ provider: "tiktok", caption: "", options: {}, media: [clip] }))).toEqual(["error:privacy_required"]);

    const creator: TikTokCreatorInfo = {
      nickname: "n",
      username: "u",
      privacyLevelOptions: ["SELF_ONLY"],
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      maxVideoDurationSec: 20,
    };
    const issues = validateTarget({ provider: "tiktok", caption: "", options: { privacyLevel: "PUBLIC_TO_EVERYONE" }, media: [clip], creatorInfo: creator });
    // The clip is 24 s but this creator may only post 20 s.
    expect(codes(issues).sort()).toEqual(["error:privacy_not_allowed", "error:video_too_long"]);
    expect(issues.find((i) => i.code === "video_too_long")?.params).toEqual({ max: 20 });

    expect(codes(validateTarget({ provider: "tiktok", caption: "", options: { privacyLevel: "SELF_ONLY", brandContent: true }, media: [clip] }))).toEqual([
      "error:branded_not_private",
    ]);
    expect(codes(validateTarget({ provider: "tiktok", caption: "", options: { privacyLevel: "SELF_ONLY" }, media: [photo] }))).toEqual([
      "error:media_kind_unsupported",
    ]);
    expect(codes(validateTarget({ provider: "tiktok", caption: "", options: { privacyLevel: "SELF_ONLY" }, media: [] }))).toEqual(["error:video_required"]);
  });

  it("Instagram: formats, lengths and tag limits", () => {
    const png: MediaFacts = { ...photo, mime: "image/png" };
    expect(codes(validateTarget({ provider: "instagram", caption: "", options: { format: "post" }, media: [png] }))).toEqual(["error:format_unsupported"]);

    const short: MediaFacts = { ...clip, durationMs: 2_000 };
    expect(codes(validateTarget({ provider: "instagram", caption: "", options: { format: "reel" }, media: [short] }))).toEqual(["error:video_too_short"]);

    const long: MediaFacts = { ...clip, durationMs: 90_000 };
    expect(validateTarget({ provider: "instagram", caption: "", options: { format: "reel" }, media: [long] })).toEqual([]);
    expect(codes(validateTarget({ provider: "instagram", caption: "", options: { format: "story" }, media: [long] }))).toEqual(["error:video_too_long"]);

    const tags = Array.from({ length: 31 }, (_, i) => `#тег${i}`).join(" ");
    expect(codes(validateTarget({ provider: "instagram", caption: tags, options: { format: "reel" }, media: [clip] }))).toEqual(["error:too_many_hashtags"]);
    // Stories carry no caption, so its content is irrelevant there.
    expect(validateTarget({ provider: "instagram", caption: tags, options: { format: "story" }, media: [clip] })).toEqual([]);
  });

  it("YouTube: a title is required and long or landscape videos are flagged as not Shorts", () => {
    expect(codes(validateTarget({ provider: "youtube", caption: "", options: {}, media: [clip] }))).toEqual(["error:title_required"]);
    expect(codes(validateTarget({ provider: "youtube", caption: "x", options: { title: "a".repeat(101) }, media: [clip] }))).toEqual(["error:title_too_long"]);
    expect(codes(validateTarget({ provider: "youtube", caption: "x", options: { title: "a <b>" }, media: [clip] }))).toEqual(["error:title_invalid_chars"]);

    const landscape: MediaFacts = { ...clip, width: 1920, height: 1080 };
    const issues = validateTarget({ provider: "youtube", caption: "Title", options: {}, media: [landscape] });
    expect(codes(issues)).toEqual(["warning:youtube_not_short"]);
    expect(hasErrors(issues)).toBe(false);
  });

  it("Telegram: text-only posts are fine, captions are shorter than plain messages", () => {
    expect(validateTarget({ provider: "telegram", caption: "a".repeat(4096), options: {}, media: [] })).toEqual([]);
    expect(codes(validateTarget({ provider: "telegram", caption: "a".repeat(4097), options: {}, media: [] }))).toEqual(["error:caption_too_long"]);
    expect(codes(validateTarget({ provider: "telegram", caption: "a".repeat(1025), options: {}, media: [clip] }))).toEqual(["error:caption_too_long"]);
    expect(codes(validateTarget({ provider: "telegram", caption: "  ", options: {}, media: [] }))).toEqual(["error:text_required"]);
    const big: MediaFacts = { ...clip, sizeBytes: 51 * MB };
    expect(codes(validateTarget({ provider: "telegram", caption: "", options: {}, media: [big] }))).toEqual(["error:file_too_large"]);
  });

  it("counts hashtags and mentions in Cyrillic text", () => {
    expect(countHashtags("Привет #мир и #world_2026, но не # пусто")).toBe(2);
    expect(countMentions("Спасибо @user.name и @other! почта a@b.com не считается")).toBe(2);
  });

  it("derives a YouTube title from the first line of the caption", () => {
    expect(deriveYouTubeTitle("\n  Заголовок \nописание")).toBe("Заголовок");
    const long = deriveYouTubeTitle("я".repeat(150));
    expect(long).toHaveLength(100);
    expect(long.endsWith("…")).toBe(true);
  });

  it("starts TikTok with no visibility and interactions off, as its guidelines require", () => {
    expect(defaultOptions("tiktok", [clip])).toEqual({ allowComment: false, allowDuet: false, allowStitch: false });
    expect(defaultOptions("instagram", [photo]).format).toBe("post");
    expect(defaultOptions("instagram", [clip]).format).toBe("reel");
  });
});

describe("post status summary", () => {
  it("summarises targets", () => {
    expect(summarizeTargets([])).toBe("draft");
    expect(summarizeTargets(["draft", "draft"])).toBe("draft");
    expect(summarizeTargets(["scheduled", "published"])).toBe("scheduled");
    expect(summarizeTargets(["scheduled", "processing"])).toBe("publishing");
    expect(summarizeTargets(["published", "published"])).toBe("published");
    expect(summarizeTargets(["published", "failed"])).toBe("partial");
    expect(summarizeTargets(["published", "canceled"])).toBe("published");
    expect(summarizeTargets(["failed", "canceled"])).toBe("failed");
    expect(summarizeTargets(["canceled"])).toBe("canceled");
  });
});

describe("encryption", () => {
  beforeAll(() => setEncryptionKeyForTesting(randomBytes(32)));

  it("round-trips and never produces the same ciphertext twice", () => {
    const a = encrypt("секрет 🔐");
    const b = encrypt("секрет 🔐");
    expect(a).not.toBe(b);
    expect(a).not.toContain("секрет");
    expect(decrypt(a)).toBe("секрет 🔐");
    expect(decryptJson(encryptJson({ accessToken: "t", n: 1 }))).toEqual({ accessToken: "t", n: 1 });
  });

  it("rejects tampered ciphertext and a different key", () => {
    const payload = encrypt("token");
    const parts = payload.split(".");
    const flipped = [parts[0], parts[1], parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA"), parts[3]].join(".");
    expect(() => decrypt(flipped)).toThrow();
    expect(() => decrypt("garbage")).toThrow();

    setEncryptionKeyForTesting(randomBytes(32));
    expect(() => decrypt(payload)).toThrow();
  });

  it("signs and verifies", () => {
    const signature = sign("GET\nkey\n123");
    expect(verifySignature("GET\nkey\n123", signature)).toBe(true);
    expect(verifySignature("GET\nkey\n124", signature)).toBe(false);
    expect(verifySignature("GET\nkey\n123", signature.slice(1))).toBe(false);
  });
});

describe("small parsers", () => {
  it("finds the folder id in any Drive link", () => {
    expect(parseFolderId("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
    expect(parseFolderId("https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
    expect(parseFolderId("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
    expect(parseFolderId("1AbCdEfGhIjKlMnOpQrStUvWxYz")).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
    expect(parseFolderId("not a link")).toBeNull();
  });

  it("builds captions from file names", () => {
    expect(captionFromTemplate("{name}", "Утро в горах.mp4")).toBe("Утро в горах");
    expect(captionFromTemplate("{name} #shorts", "clip_01.MOV")).toBe("clip_01 #shorts");
    expect(captionFromTemplate("  ", "a.b.mp4")).toBe("a.b");
  });

  it("derives Supabase's resumable upload host", () => {
    expect(resumableEndpoint("https://abcdefgh.supabase.co")).toBe("https://abcdefgh.storage.supabase.co/storage/v1/upload/resumable");
    expect(resumableEndpoint("https://supabase.example.com")).toBe("https://supabase.example.com/storage/v1/upload/resumable");
  });
});

import { z } from "zod";
import { INSTAGRAM_FORMATS, TIKTOK_PRIVACY_LEVELS, YOUTUBE_PRIVACY } from "@/lib/domain";

/** Per-network post settings as they arrive from the browser. Mirrors `TargetOptions` in src/lib/domain.ts. */
export const targetOptionsSchema = z.object({
  privacyLevel: z.enum(TIKTOK_PRIVACY_LEVELS).optional(),
  allowComment: z.boolean().optional(),
  allowDuet: z.boolean().optional(),
  allowStitch: z.boolean().optional(),
  brandOrganic: z.boolean().optional(),
  brandContent: z.boolean().optional(),
  isAiGenerated: z.boolean().optional(),
  format: z.enum(INSTAGRAM_FORMATS).optional(),
  shareToFeed: z.boolean().optional(),
  title: z.string().max(300).optional(),
  privacy: z.enum(YOUTUBE_PRIVACY).optional(),
  madeForKids: z.boolean().optional(),
  tags: z.array(z.string().max(100)).max(60).optional(),
  silent: z.boolean().optional(),
});

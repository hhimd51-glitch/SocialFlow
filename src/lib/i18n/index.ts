import type { Locale } from "@/lib/domain";
import { createTranslator, type Dictionary, type MessageKey, type Translate, type _EnglishMatches } from "./core";
import { en } from "./en";
import { ru } from "./ru";

// Fails to compile if en.ts and ru.ts drift apart.
const englishMatches: _EnglishMatches = true;
void englishMatches;

const DICTIONARIES: Record<Locale, Dictionary> = { ru, en: en as unknown as Dictionary };

export function getDictionary(locale: Locale): Dictionary {
  return DICTIONARIES[locale];
}

export function translatorFor(locale: Locale): Translate {
  return createTranslator(locale, DICTIONARIES[locale]);
}

/**
 * Looks up a key that is only known at run time (an error code from a network,
 * a validation issue). Returns null when the dictionary has no entry, so the
 * caller can fall back to the original message.
 */
export function translateDynamic(t: Translate, key: string, params?: Record<string, string | number>): string | null {
  const text = t(key as MessageKey, params);
  return text === key ? null : text;
}

export type { Dictionary, MessageKey, Translate };

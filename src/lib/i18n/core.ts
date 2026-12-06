import type { Locale } from "@/lib/domain";
import type { en } from "./en";
import type { ru } from "./ru";

/**
 * A deliberately small i18n layer: nested dictionaries, `{name}` placeholders
 * and plural forms picked with Intl.PluralRules. Russian is the reference
 * dictionary; TypeScript checks every other locale against its shape and every
 * `t("…")` call against its keys.
 */

/** Plural forms. Russian needs one / few / many; English only one / other. */
export type Plural = { one: string; few?: string; many?: string; other: string };

type Leaf = string | Plural;
export type DictionaryShape<T> = { [K in keyof T]: T[K] extends Leaf ? Leaf : DictionaryShape<T[K]> };

export type Dictionary = typeof ru;
/** Compile-time proof that the English dictionary has exactly the Russian one's keys. */
export type _EnglishMatches = typeof en extends DictionaryShape<Dictionary> ? true : never;

type Join<P extends string, K extends string> = P extends "" ? K : `${P}.${K}`;
type Keys<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends Leaf ? Join<P, K> : Keys<T[K], Join<P, K>>;
}[keyof T & string];

export type MessageKey = Keys<Dictionary>;
export type MessageParams = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: MessageParams) => string;

function lookup(dict: unknown, key: string): Leaf | undefined {
  let node: unknown = dict;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" || (node !== null && typeof node === "object" && "other" in node)
    ? (node as Leaf)
    : undefined;
}

const pluralRules = new Map<string, Intl.PluralRules>();

export function createTranslator(locale: Locale, dict: unknown): Translate {
  return (key, params) => {
    const leaf = lookup(dict, key);
    if (leaf === undefined) return key;

    let template: string;
    if (typeof leaf === "string") {
      template = leaf;
    } else {
      let rules = pluralRules.get(locale);
      if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)));
      const category = rules.select(Number(params?.count ?? 0)) as keyof Plural;
      template = leaf[category] ?? leaf.other;
    }
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
  };
}

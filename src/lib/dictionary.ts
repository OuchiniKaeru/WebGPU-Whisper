import type { DictionaryEntry } from "../types";

export function applyDictionary(text: string, dictionary: DictionaryEntry[]) {
  const enabledEntries = dictionary
    .filter((entry) => entry.enabled && entry.source.trim() && entry.target.trim())
    .sort((a, b) => b.source.length - a.source.length);

  return enabledEntries.reduce(
    (current, entry) => current.replaceAll(entry.source.trim(), entry.target.trim()),
    text
  );
}

export function createDictionaryEntry(): DictionaryEntry {
  return {
    id: crypto.randomUUID(),
    source: "",
    target: "",
    enabled: true
  };
}

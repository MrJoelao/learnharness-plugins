export interface SearchableModel {
  provider: string;
  id: string;
  name?: string;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[\s_\-:/.]+/g, "");
}

/** Keeps models whose name, id or provider contain every typed word, in catalog order. */
export function filterModels<T extends SearchableModel>(models: readonly T[], query: string): T[] {
  const terms = query.toLowerCase().split(/\s+/).map(normalize).filter(Boolean);
  if (terms.length === 0) return [...models];
  return models.filter((model) => {
    const haystack = normalize(`${model.name ?? ""} ${model.id} ${model.provider}`);
    return terms.every((term) => haystack.includes(term));
  });
}

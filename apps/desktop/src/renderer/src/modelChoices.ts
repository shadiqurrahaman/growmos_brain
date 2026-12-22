import type { ProviderModelChoices } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";

export const TAG_LABEL = { best: "Best quality", balanced: "Balanced", budget: "Lowest cost" } as const;

export function priceLine(p: number | null, c: number | null): string | null {
  if (p === null && c === null) return null;
  const f = (n: number | null) => (n === null ? "?" : `$${n < 1 ? n.toFixed(2) : n.toFixed(1)}`);
  return `${f(p)} in \u00b7 ${f(c)} out per 1M`;
}

/** Which provider a model id belongs to (OpenRouter ids have no prefix). */
export function providerOf(modelId: string): "anthropic" | "openai" | "google" | "openrouter" {
  const m = /^(anthropic|openai|google):/.exec(modelId);
  return (m?.[1] as "anthropic" | "openai" | "google" | undefined) ?? "openrouter";
}

/** The suggested models of every provider that has a working key. */
export function useModelChoices() {
  const [choices, setChoices] = useState<ProviderModelChoices[]>([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    window.growmos.ai
      .modelChoices()
      .then(setChoices)
      .catch(() => setChoices([]))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  return { choices, loading, reload: load };
}

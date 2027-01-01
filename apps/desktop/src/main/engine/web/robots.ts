/** robots.txt (RFC 9309), read without regular expressions: it comes from strangers. */

const MAX_RULES = 500;
const MAX_PATTERN = 300;

type Rule = { allow: boolean; pattern: string };

/** The rules for our agent name, else those for everyone. */
export function parseRobots(text: string, agent: string): Rule[] {
  const own: Rule[] = [];
  const all: Rule[] = [];
  let named = false;
  let forUs = false;
  let forAll = false;
  let inRules = true;
  for (const raw of text.split("\n")) {
    const hash = raw.indexOf("#");
    const line = (hash < 0 ? raw : raw.slice(0, hash)).trim();
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      // Several names in a row share the rules below them.
      if (inRules) forUs = forAll = false;
      inRules = false;
      if (value === "*") forAll = true;
      else if (value.toLowerCase() === agent.toLowerCase()) forUs = named = true;
      continue;
    }
    if (key !== "allow" && key !== "disallow") continue;
    inRules = true;
    if (!value) continue;
    const rule = { allow: key === "allow", pattern: value.slice(0, MAX_PATTERN) };
    if (forUs && own.length < MAX_RULES) own.push(rule);
    if (forAll && all.length < MAX_RULES) all.push(rule);
  }
  return named ? own : all;
}

/** `*` matches anything, a final `$` the end of the path. */
function matches(path: string, pattern: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (anchored && i === parts.length - 1) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return !anchored || at === path.length;
}

/** The longest matching rule decides; a tie allows. */
export function allowedBy(rules: Rule[], path: string): boolean {
  let best: Rule | null = null;
  for (const rule of rules) {
    if (!matches(path, rule.pattern)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

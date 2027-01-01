import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** Base and plugins stay apart: the base never imports a plugin's folder, and a plugin never imports another one. */

const SRC = __dirname;
/** Where the plugin folders are, and the only base files that may import from them. */
const SIDES = [
  { plugins: "main/engine/plugins", registries: ["main/engine/plugins/index.ts", "main/engine/plugins/catalog.ts"] },
  { plugins: "renderer/src/plugins", registries: ["renderer/src/plugins/index.ts", "renderer/src/plugins/index.tsx"] },
];
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}(?:\/[^"']*)?)["']/g;

const slashed = (path: string) => path.replace(/\\/g, "/");

function sources(folder: string): string[] {
  return (readdirSync(join(SRC, folder), { recursive: true }) as string[])
    .map((name) => `${folder}/${slashed(name)}`)
    .filter((name) => /\.tsx?$/.test(name) && statSync(join(SRC, name)).isFile());
}

/** The plugin folder a path (under src) is in, or null for the base. */
function pluginOf(path: string): string | null {
  for (const side of SIDES) {
    if (!path.startsWith(`${side.plugins}/`)) continue;
    const [first, ...rest] = path.slice(side.plugins.length + 1).split("/");
    // A file right in plugins/ is base; so is "plugins/x.ts" written as an import without its ending.
    const folder = join(SRC, side.plugins, first!);
    if (rest.length || statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return `${side.plugins}/${first}`;
  }
  return null;
}

describe("base and plugins", () => {
  it("the base imports no plugin folder, and no plugin imports another", () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const file of [...sources("main"), ...sources("renderer/src")]) {
      const own = pluginOf(file);
      for (const [, spec] of readFileSync(join(SRC, file), "utf8").matchAll(IMPORT)) {
        const target = pluginOf(slashed(relative(SRC, resolve(SRC, dirname(file), spec!))));
        if (!target) continue;
        seen++;
        if (own === target) continue;
        if (own === null && SIDES.some((side) => side.registries.includes(file))) continue;
        wrong.push(`${file} imports ${spec}`);
      }
    }
    expect(wrong).toEqual([]);
    // Guards the check itself: the registries do import plugins.
    expect(seen).toBeGreaterThan(3);
  });
});

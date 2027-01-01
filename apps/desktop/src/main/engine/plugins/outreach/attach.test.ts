import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { attachPicked } from "./attach";
import { cleanAttachments } from "./common";

let dir: string;
let folder: string;
const put = (path: string, content: string) => (writeFileSync(path, content), path);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "growmos-attach-"));
  folder = join(dir, "GrowMos");
  mkdirSync(join(folder, "offers"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("uses files of the folder as they are and copies others in without overwriting", () => {
  const inside = put(join(folder, "offers", "price.pdf"), "in");
  put(join(folder, "deck.pdf"), "mine");
  const outside = put(join(dir, "deck.pdf"), "other");
  const names = attachPicked(folder, [inside, outside]);
  expect(names).toEqual(["offers/price.pdf", "deck (2).pdf"]);
  expect(readFileSync(join(folder, "deck.pdf"), "utf8")).toBe("mine");
  expect(readFileSync(join(folder, "deck (2).pdf"), "utf8")).toBe("other");
  expect(cleanAttachments(folder, names)).toEqual(names);
});

it("gives a copied file a name that can stand in a list, and a plain sentence for one it can't read", () => {
  const name = attachPicked(folder, [put(join(dir, "a, b;c.txt"), "x")]);
  expect(cleanAttachments(folder, name.join(";"))).toEqual(name);
  expect(() => attachPicked(folder, [join(dir, "gone.pdf")])).toThrow('"gone.pdf" couldn\'t be added.');
  expect(() => attachPicked(folder, Array(11).fill(name))).toThrow("At most 10");
});

import { constants, copyFileSync, existsSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { UserError } from "../../knowledge";
import { LIMITS } from "./common";

/**
 * File names an email can attach, for files the owner picked. Only files inside the GrowMos files folder can be sent,
 * so one from elsewhere is copied there first, under a free name: nothing is ever overwritten.
 */
export function attachPicked(filesFolder: string, picked: string[]): string[] {
  if (picked.length > LIMITS.attachments) throw new UserError(`At most ${LIMITS.attachments} files can be attached.`);
  const root = resolve(filesFolder);
  return picked.map((file) => {
    const inside = relative(root, resolve(file));
    if (inside && !inside.startsWith("..") && !isAbsolute(inside)) return inside.replace(/\\/g, "/");
    const ext = extname(file);
    // These separate names in a list of attachments.
    const stem = basename(file, ext).replace(/[;,]+/g, " ").trim() || "file";
    try {
      if (!statSync(file).isFile()) throw new Error("not a file");
      let name = `${stem}${ext}`;
      for (let n = 2; existsSync(join(root, name)); n++) name = `${stem} (${n})${ext}`;
      copyFileSync(file, join(root, name), constants.COPYFILE_EXCL);
      return name;
    } catch {
      throw new UserError(`"${basename(file)}" couldn't be added.`);
    }
  });
}

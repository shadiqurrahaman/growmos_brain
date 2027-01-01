import { UserError } from "../../knowledge";
import { boundedZip } from "../../zip";

/** What the parts of a workbook may add up to once unpacked. */
export const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
const MAX_PARTS = 1_000;
/** Rows x columns up to the last cell of a sheet. */
const MAX_CELLS = 2_000_000;
const tooBig = () => new UserError("That file is too big once opened.");
const unreadable = () => new Error("not a readable .xlsx file");

/**
 * The library fills every row and column up to the last cell, so one stray cell at the very end of a sheet would take
 * all memory. Refused before that.
 */
function checkExtent(sheet: Buffer) {
  let rows = 0;
  let columns = 0;
  let last = "";
  for (const [, letters, digits] of sheet.toString("latin1").matchAll(/\sr\s*=\s*["']([A-Z]*)(\d+)["']/gi)) {
    let column = 0;
    for (const c of letters.toUpperCase()) column = column * 26 + c.charCodeAt(0) - 64;
    if (letters && (Number(digits) >= rows || column > columns)) last = letters + digits;
    rows = Math.max(rows, Number(digits));
    columns = Math.max(columns, column);
  }
  if (rows * Math.max(columns, 1) > MAX_CELLS) {
    throw new UserError(`A sheet in this file goes on until cell ${last.slice(0, 12) || rows}. Copy your list to a new file and choose that one.`);
  }
}

/** The parts of a workbook the library reads, unpacked under a limit (see `boundedZip`). */
export function boundedXlsx(file: Buffer): Buffer {
  return boundedZip(file, {
    maxBytes: MAX_UNPACKED_BYTES,
    maxParts: MAX_PARTS,
    wanted: (name) => /\.xml(\.rels)?$/.test(name),
    tooBig,
    unreadable,
    check: (name, data) => {
      if (/worksheets\//i.test(name)) checkExtent(data);
    },
  });
}

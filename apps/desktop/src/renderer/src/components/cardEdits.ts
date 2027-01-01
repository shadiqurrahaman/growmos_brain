import { keyed } from "./keyed";

/** What the owner changed on a proposal card, as planned at `updatedAt`. `half` = date fields left half typed. */
export type CardEdit = {
  updatedAt: string;
  texts: Record<string, string>;
  items: Record<string, { include: boolean; cells: Record<string, string> }>;
  half: string[];
};
export const cardEdits = keyed<CardEdit>();

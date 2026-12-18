import type { Action } from "../model";

export type OpenAction = Extract<Action, { type: "open" }>;
export type PickOptions = {
  selected?: string;
  preview?: (id: string | null) => void;
};
/** IDEs side by side in one window: each keeps room for its sidebar, code and panel. */
export const MAX_IDES = 2;

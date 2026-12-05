import { describe, expect, it } from "vitest";
import { findMatches, findPattern } from "./previewSearch";

const off = { caseSensitive: false, wholeWord: false, regex: false };
const find = (text: string, search: string, options = off) =>
  findMatches(text, findPattern(search, options)!);

describe("Markdown preview find", () => {
  it("takes the search literally and ignores case unless asked", () => {
    expect(find("a.b A.B axb", "a.b")).toEqual([
      [0, 3],
      [4, 7],
    ]);
    expect(find("a.b A.B", "a.b", { ...off, caseSensitive: true })).toEqual([
      [0, 3],
    ]);
  });
  it("matches whole words, also in other scripts", () => {
    expect(find("çay çaylar çay", "çay", { ...off, wholeWord: true })).toEqual([
      [0, 3],
      [11, 14],
    ]);
  });
  it("uses regular expressions, skipping empty matches and invalid ones", () => {
    expect(find("ab12cd3", "[0-9]*", { ...off, regex: true })).toEqual([
      [2, 4],
      [6, 7],
    ]);
    expect(findPattern("a(", { ...off, regex: true })).toBeNull();
  });
});

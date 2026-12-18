import { expect, it } from "vitest";
import { currentOffset, positionAt } from "./currentPlace";

it("finds an older text's place in the current one, and refuses a changed part", () => {
  const old = "int a;\nint gone;\nint b;\n";
  const now = "// new\nint a;\nint b;\n";
  const at = (text: string) => currentOffset(old, now, old.indexOf(text));
  expect(at("a;")).toBe(now.indexOf("a;"));
  expect(at("b;")).toBe(now.indexOf("b;"));
  expect(at("gone")).toBeNull();
  expect(currentOffset(now, now, 5)).toBe(5);
  expect(positionAt(now, now.indexOf("b;"))).toEqual({ line: 2, character: 4 });
});

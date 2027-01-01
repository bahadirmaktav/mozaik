import { describe, expect, it } from "vitest";
import { createOrder } from "./listOrder";

const own = (name: string) => [name];

describe("the order of the Agent's list", () => {
  it("keeps every item's place and puts new ones last", () => {
    const arrange = createOrder();
    expect(arrange(["a", "b", "c"], own)).toEqual(["a", "b", "c"]);
    expect(arrange(["c", "a", "b"], own)).toEqual(["a", "b", "c"]);
    expect(arrange(["c", "b"], own)).toEqual(["b", "c"]);
    expect(arrange(["new", "c", "b"], own)).toEqual(["b", "c", "new"]);
    // One that left comes back as a new one.
    expect(arrange(["a", "new", "c", "b"], own)).toEqual([
      "b",
      "c",
      "new",
      "a",
    ]);
  });

  it("knows an item by any of its names", () => {
    const arrange = createOrder();
    const list = (items: string[][]) => arrange(items, (item) => item);
    list([["key"], ["other"]]);
    // A new session gets its conversation's id, then is closed: only the id is left.
    list([["other"], ["key", "id"]]);
    expect(list([["other"], ["id"]])).toEqual([["id"], ["other"]]);
  });
});

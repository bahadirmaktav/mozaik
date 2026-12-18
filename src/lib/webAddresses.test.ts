import { expect, it } from "vitest";
import { webAddressAt } from "./webAddresses";

it("finds the address under the pointer without the sentence's punctuation", () => {
  const line = "See (https://example.com/a?b=1#c), or https://x.org/w_(y).";
  expect(webAddressAt(line, 10)?.url).toBe("https://example.com/a?b=1#c");
  expect(webAddressAt(line, 45)?.url).toBe("https://x.org/w_(y)");
  expect(webAddressAt(line, 1)).toBeNull();
  expect(webAddressAt("file:///C:/x javascript:alert(1)", 4)).toBeNull();
  expect(webAddressAt("[a](http://a.b/c)", 8)?.url).toBe("http://a.b/c");
});

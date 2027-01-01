import { describe, expect, it } from "vitest";
import { pictureFile } from "./images";
import { pictureData } from "./pictures";

describe("a shown picture's file", () => {
  it("is named after its source, with the extension of its type", () => {
    expect(pictureFile("docs/a%20plan.JPEG?raw=1", "image/jpeg")).toEqual({
      name: "a plan.jpeg",
      extension: "jpeg",
    });
    expect(pictureFile("C:\\shots\\one.png", "image/png").name).toBe("one.png");
    // The name of what it was drawn from, or a wrong one, gets the type's own.
    expect(pictureFile("Mermaid diagram", "image/svg+xml")).toEqual({
      name: "Mermaid diagram.svg",
      extension: "svg",
    });
    expect(pictureFile("100%.webp", "image/png").name).toBe("100%.png");
  });

  it("is read back from a data URL", async () => {
    const blob = pictureData("data:image/png;base64,AAEC")!;
    expect(blob.type).toBe("image/png");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 1, 2]);
    expect(pictureData("https://example.com/x.png")).toBeNull();
  });
});

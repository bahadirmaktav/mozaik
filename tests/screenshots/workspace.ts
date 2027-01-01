import type { Page } from "@playwright/test";

const DESIGN = `# Coupons

How a coupon changes the cart's total.

## Rules

- A coupon is a percentage, **clamped to 0–100**
- The discount applies to the **whole cart**, never per item
- The total rounds **half up, once**, after the discount

| Cart | Coupon | Total |
| --- | ---: | ---: |
| 3 × 3.35 | 10% | 9.05 |
| 2 × 4.50 + 2.75 | 10% | 10.58 |
| 1 × 9.99 | — | 9.99 |

## Open questions

- [x] Can two coupons stack? No, the last one wins
- [ ] Do coupons expire? See the task *Coupons that expire*
`;

export const DIAGRAM = `classDiagram
  class Cart {
    -vector~Item~ items_
    -int discount_percent_
    +add(Item item)
    +remove(string name) bool
    +apply_coupon(int percent)
    +total() int
    +count() int
  }
  class Item {
    +string name
    +int price_cents
    +int quantity
  }
  class Pricing {
    +with_tax(int cents, int percent)$ int
  }
  Cart "1" *-- "*" Item : holds
  Cart ..> Pricing : uses
`;

/** A notes folder of the made-up projects, on an in-memory Notes adapter. */
export function fakeNotesAndDiagrams(page: Page) {
  return page.evaluate(
    async ({ design, diagram }) => {
      const loaded = (path: string) =>
        performance
          .getEntriesByType("resource")
          .map((e) => e.name)
          .find((url) => new URL(url).pathname === path) ?? path;
      const notes = (await import(loaded("/src/services/notes.ts")))
        .notesBackend;
      const prefs = (await import(loaded("/src/services/preferences.ts")))
        .preferencesBackend;
      await prefs.set({ ...(await prefs.get()), notesFolder: "/notes" });
      const files: Record<string, string> = {
        "cart/Coupons.md": design,
        "cart/Release checklist.md": "# Release checklist\n",
        "storefront/Checkout.md": "# Checkout\n",
        "Ideas.md": "# Ideas\n",
      };
      const revision = (text: string) => `r${text.length}`;
      notes.snapshot = async () => ({
        root: "/notes",
        groups: ["cart", "storefront"],
        notes: Object.keys(files)
          .sort()
          .map((path) => ({
            path,
            title: path.slice(path.lastIndexOf("/") + 1, -3),
            modified: 1,
          })),
        truncated: false,
      });
      notes.read = async (path: string) => ({
        path: `/notes/${path}`,
        name: path,
        text: files[path],
        revision: revision(files[path]),
        bom: false,
        ending: "lf",
      });
      notes.write = async (path: string, text: string, file: any) => {
        files[path] = text;
        return { ...file, text, revision: revision(text) };
      };
      notes.claimPanel = async () => true;
      notes.releasePanel = async () => {};
      const drawings = (await import(loaded("/src/services/drawings.ts")))
        .drawingsBackend;
      // The diagram the last session left open comes back with the module.
      const file = {
        path: "/work/cart/docs/cart.mmd",
        name: "cart.mmd",
        text: diagram,
        revision: "r1",
        bom: false,
        ending: "lf",
      };
      drawings.open = async () => ({ kind: "opened", file });
      drawings.read = async () => file;
      drawings.check = async () => null;
      drawings.setOpen = async () => {};
      const pending = [file.path];
      drawings.takePending = async (kind: string) =>
        kind === "mermaid" ? pending.splice(0) : [];
      drawings.closeWindow = async () => {};
    },
    { design: DESIGN, diagram: DIAGRAM },
  );
}

/**
 * Keeps what a list shows where it is: an item has the place it first had, whatever happens to
 * the others, and a new one comes last. One that left the list and comes back is new.
 */
export function createOrder() {
  let places = new Map<string, number>();
  let last = 0;
  /** `ids`: every name of an item; one that gets another name later keeps its place. */
  return <T>(items: T[], ids: (item: T) => string[]): T[] => {
    const now = new Map<string, number>();
    const placed = items.map((item) => {
      const names = ids(item);
      const known = names.find((name) => places.has(name));
      const place = known === undefined ? ++last : places.get(known)!;
      for (const name of names) now.set(name, place);
      return { item, place };
    });
    places = now;
    return placed.sort((a, b) => a.place - b.place).map(({ item }) => item);
  };
}

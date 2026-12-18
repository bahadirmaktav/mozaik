/** The http(s) addresses in a text, as a click on them opens. */
export interface WebAddress {
  from: number;
  to: number;
  url: string;
}
/** Global, as CodeMirror's MatchDecorator needs it; `trimAddress` cuts what follows. */
export const WEB_ADDRESS = /https?:\/\/[^\s"'<>`{}|\\^]+/gi;

const CLOSING: Record<string, string> = { ")": "(", "]": "[" };
/** Without the punctuation of the sentence around it; balanced brackets stay. */
export function trimAddress(match: string) {
  let url = match;
  for (;;) {
    const last = url[url.length - 1];
    const opening = CLOSING[last];
    const unbalanced =
      opening && url.split(last).length > url.split(opening).length;
    if (!unbalanced && !/[.,;:!?*_]/.test(last)) return url;
    url = url.slice(0, -1);
  }
}
/** The address at `column` of a line. */
export function webAddressAt(line: string, column: number): WebAddress | null {
  for (const match of line.matchAll(WEB_ADDRESS)) {
    const url = trimAddress(match[0]);
    const to = match.index + url.length;
    if (column >= match.index && column <= to)
      return { from: match.index, to, url };
  }
  return null;
}

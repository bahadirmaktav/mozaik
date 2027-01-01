/**
 * The pictures shown by a blob URL, with their data: the content security policy lets a URL be
 * shown but not read again, and saving one needs its bytes.
 */
const shown = new Map<string, Blob>();

export function pictureUrl(blob: Blob) {
  const url = URL.createObjectURL(blob);
  shown.set(url, blob);
  return url;
}
export function releasePicture(url: string) {
  shown.delete(url);
  URL.revokeObjectURL(url);
}
/** The data behind a shown picture: one of `pictureUrl`, or a `data:` URL. */
export function pictureData(url: string): Blob | null {
  const inline = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!inline) return shown.get(url) ?? null;
  const bytes = Uint8Array.from(atob(inline[2]), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: inline[1] });
}

import type { Document } from "./documents";

/**
 * The encodings a text file opens and saves in, by their WHATWG names (what Rust's
 * `encoding_rs` reports), with VS Code's descriptions. A file that is not UTF-8 opens in the
 * one its bytes suggest; the user may reopen or save it in another.
 */
export const ENCODINGS: { name: string; label: string; short: string }[] = [
  { name: "UTF-8", label: "UTF-8", short: "UTF-8" },
  { name: "UTF-16LE", label: "UTF-16 LE", short: "UTF-16 LE" },
  { name: "UTF-16BE", label: "UTF-16 BE", short: "UTF-16 BE" },
  {
    name: "windows-1254",
    label: "Turkish (Windows 1254)",
    short: "Windows 1254",
  },
  {
    name: "windows-1252",
    label: "Western (Windows 1252)",
    short: "Windows 1252",
  },
  { name: "ISO-8859-15", label: "Western (ISO 8859-15)", short: "ISO 8859-15" },
  {
    name: "windows-1250",
    label: "Central European (Windows 1250)",
    short: "Windows 1250",
  },
  {
    name: "ISO-8859-2",
    label: "Central European (ISO 8859-2)",
    short: "ISO 8859-2",
  },
  {
    name: "windows-1251",
    label: "Cyrillic (Windows 1251)",
    short: "Windows 1251",
  },
  { name: "KOI8-R", label: "Cyrillic (KOI8-R)", short: "KOI8-R" },
  {
    name: "windows-1253",
    label: "Greek (Windows 1253)",
    short: "Windows 1253",
  },
  {
    name: "windows-1255",
    label: "Hebrew (Windows 1255)",
    short: "Windows 1255",
  },
  {
    name: "windows-1256",
    label: "Arabic (Windows 1256)",
    short: "Windows 1256",
  },
  {
    name: "windows-1257",
    label: "Baltic (Windows 1257)",
    short: "Windows 1257",
  },
  {
    name: "windows-1258",
    label: "Vietnamese (Windows 1258)",
    short: "Windows 1258",
  },
  { name: "windows-874", label: "Thai (Windows 874)", short: "Windows 874" },
  { name: "Shift_JIS", label: "Japanese (Shift JIS)", short: "Shift JIS" },
  { name: "EUC-JP", label: "Japanese (EUC-JP)", short: "EUC-JP" },
  { name: "GBK", label: "Simplified Chinese (GBK)", short: "GBK" },
  {
    name: "gb18030",
    label: "Simplified Chinese (GB 18030)",
    short: "GB 18030",
  },
  { name: "Big5", label: "Traditional Chinese (Big5)", short: "Big5" },
  { name: "EUC-KR", label: "Korean (EUC-KR)", short: "EUC-KR" },
];

export const encodingOf = (doc: Pick<Document, "encoding">) =>
  doc.encoding ?? "UTF-8";

/** The status bars' encoding: `UTF-8`, `UTF-8 BOM`, `Windows 1254`... */
export function encodingLabel(doc: Pick<Document, "encoding" | "bom">) {
  const name = encodingOf(doc);
  const short = ENCODINGS.find((e) => e.name === name)?.short ?? name;
  return name === "UTF-8" && doc.bom ? "UTF-8 BOM" : short;
}

use encoding_rs::{Encoding, UTF_8, UTF_16BE, UTF_16LE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
};

/// Where save locks live: the app's local data, never the user's folders.
static LOCKS: OnceLock<PathBuf> = OnceLock::new();
pub fn set_lock_directory(directory: PathBuf) {
    let _ = LOCKS.set(directory);
}
fn lock_directory() -> Result<PathBuf, String> {
    let directory = LOCKS
        .get()
        .cloned()
        .unwrap_or_else(|| std::env::temp_dir().join("mozaik-locks"));
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    Ok(directory)
}

// Allocation safety limit, not a performance promise. Lower-cost editor mode is separate.
const MAX_BYTES: u64 = 64 * 1024 * 1024;
#[derive(Debug, Clone, Serialize)]
pub struct FileData {
    pub path: String,
    pub name: String,
    pub text: String,
    pub revision: String,
    pub bom: bool,
    /// `lf`, `crlf` or `cr`: the ending a save writes. For a file with mixed endings, the one
    /// most of its lines use, as VS Code chooses.
    pub ending: String,
    /// The file mixes line endings; saving it writes `ending` on every line.
    pub mixed: bool,
    /// The encoding's WHATWG name (`UTF-8`, `UTF-16LE`, `windows-1254`, ...): the one a save
    /// writes. A file that is not UTF-8 is read in the legacy encoding its bytes suggest, as
    /// VS Code's guess does, and only when that encoding gives back the very same bytes.
    pub encoding: String,
}
/// Serde's default for requests that do not name an encoding.
pub fn utf8() -> String {
    UTF_8.name().into()
}
#[derive(Deserialize)]
pub struct SaveRequest {
    pub path: Option<String>,
    pub text: String,
    pub revision: Option<String>,
    pub bom: bool,
    pub ending: String,
    #[serde(default = "utf8")]
    pub encoding: String,
    pub name: String,
    #[serde(default, rename = "excludedPaths")]
    pub excluded_paths: Vec<String>,
}
pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub const CHANGED_ON_DISK: &str = "The file changed or disappeared on disk. Reload it or use Save As; your edits are still in memory.";
pub fn bytes(path: &Path) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|e| format!("Cannot open file: {e}"))?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("Only regular files can be opened".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("File exceeds the 64 MiB allocation safety limit".into());
    }
    Ok(bytes)
}
/// An encoding by its name or label; only those a text file can be saved in.
pub fn encoding(label: &str) -> Result<&'static Encoding, String> {
    Encoding::for_label(label.trim().as_bytes())
        .filter(|e| e.output_encoding() == *e || *e == UTF_16LE || *e == UTF_16BE)
        .ok_or_else(|| format!("Unsupported encoding: {label}"))
}
/// The legacy encoding bytes that are not UTF-8 most likely use (Firefox's detector).
fn guess(bytes: &[u8]) -> &'static Encoding {
    let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    detector.guess(None, chardetng::Utf8Detection::Deny)
}
pub fn decode(path: &Path, bytes: &[u8]) -> Result<FileData, String> {
    decode_as(path, bytes, None)
}
/// Reads `bytes` as text: a byte order mark decides first, then the `chosen` encoding, then
/// UTF-8 when the bytes are valid UTF-8, else the guessed legacy encoding.
pub fn decode_as(
    path: &Path,
    bytes: &[u8],
    chosen: Option<&'static Encoding>,
) -> Result<FileData, String> {
    let (encoding, body, bom) = match bytes {
        [0xef, 0xbb, 0xbf, rest @ ..] => (UTF_8, rest, true),
        [0xff, 0xfe, rest @ ..] => (UTF_16LE, rest, true),
        [0xfe, 0xff, rest @ ..] => (UTF_16BE, rest, true),
        _ => {
            let encoding = match chosen {
                Some(encoding) => encoding,
                None if std::str::from_utf8(bytes).is_ok() => UTF_8,
                // A NUL byte outside UTF-16 is binary data, never a legacy text.
                None if bytes.contains(&0) => {
                    return Err(
                        "This appears to be a binary file; it was not opened as text".into(),
                    );
                }
                None => guess(bytes),
            };
            (encoding, bytes, false)
        }
    };
    let text: std::borrow::Cow<str> = if encoding == UTF_8 {
        std::str::from_utf8(body)
            .map_err(|_| "The file is not valid UTF-8 text; reopen it with its encoding")?
            .into()
    } else {
        let text = encoding
            .decode_without_bom_handling_and_without_replacement(body)
            .ok_or_else(|| format!("The file is not valid {} text", encoding.name()))?;
        // Saving must give back these very bytes; an encoding that cannot is not used.
        if encode_body(&text, encoding).as_deref() != Ok(body) {
            return Err(format!(
                "The file cannot be read faithfully as {}; reopen it with another encoding",
                encoding.name()
            ));
        }
        text
    };
    let text = text.as_ref();
    if text
        .chars()
        .any(|c| c == '\0' || (c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\u{c}')))
    {
        return Err("This appears to be a binary file; it was not opened as text".into());
    }
    let crlf = text.matches("\r\n").count();
    let cr = text.matches('\r').count() - crlf;
    let lf = text.matches('\n').count() - crlf;
    let kinds = [crlf, lf, cr].iter().filter(|&&n| n > 0).count();
    // The most used ending; a tie keeps CRLF before LF before CR.
    let ending = if crlf > 0 && crlf >= lf && crlf >= cr {
        "crlf"
    } else if cr > lf {
        "cr"
    } else {
        "lf"
    };
    Ok(FileData {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        text: text.replace("\r\n", "\n").replace('\r', "\n"),
        revision: digest(bytes),
        bom,
        ending: ending.into(),
        mixed: kinds > 1,
        encoding: encoding.name().into(),
    })
}
pub fn read(path: &Path) -> Result<FileData, String> {
    read_as(path, None)
}
pub fn read_as(path: &Path, chosen: Option<&'static Encoding>) -> Result<FileData, String> {
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("File is missing or inaccessible: {e}"))?;
    decode_as(&canonical, &bytes(&canonical)?, chosen)
}
/// The text's bytes in `encoding`, without a byte order mark; an error names a character the
/// encoding cannot hold instead of writing a replacement.
fn encode_body(text: &str, encoding: &'static Encoding) -> Result<Vec<u8>, String> {
    if encoding == UTF_8 {
        return Ok(text.as_bytes().to_vec());
    }
    if encoding == UTF_16LE || encoding == UTF_16BE {
        let little = encoding == UTF_16LE;
        return Ok(text
            .encode_utf16()
            .flat_map(|unit| {
                if little {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                }
            })
            .collect());
    }
    let (bytes, _, unmappable) = encoding.encode(text);
    if unmappable {
        let character = text
            .chars()
            .find(|c| encoding.encode(c.encode_utf8(&mut [0; 4])).2)
            .unwrap_or('?');
        return Err(format!(
            "{} cannot hold the character \"{character}\"; use Save with Encoding to save the file as UTF-8",
            encoding.name()
        ));
    }
    Ok(bytes.into_owned())
}
pub fn encode(text: &str, bom: bool, ending: &str, encoding: &str) -> Result<Vec<u8>, String> {
    if text.len() as u64 > MAX_BYTES {
        return Err("Document exceeds the 64 MiB safety limit".into());
    }
    let content = match ending {
        "lf" => text.to_owned(),
        "crlf" => text.replace('\n', "\r\n"),
        "cr" => text.replace('\n', "\r"),
        _ => return Err("Unsupported line ending mode".into()),
    };
    let encoding = self::encoding(encoding)?;
    let mut output = Vec::with_capacity(content.len() + 3);
    // A byte order mark exists only for UTF-8 and UTF-16.
    match (bom, encoding) {
        (true, e) if e == UTF_8 => output.extend_from_slice(&[0xef, 0xbb, 0xbf]),
        (true, e) if e == UTF_16LE => output.extend_from_slice(&[0xff, 0xfe]),
        (true, e) if e == UTF_16BE => output.extend_from_slice(&[0xfe, 0xff]),
        _ => (),
    }
    output.extend(encode_body(&content, encoding)?);
    Ok(output)
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("File must have a parent directory")?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("Cannot create save file: {e}"))?;
    if let Ok(metadata) = fs::metadata(path) {
        if metadata.permissions().readonly() {
            return Err("File is read-only; use Save As".into());
        }
        temp.as_file()
            .set_permissions(metadata.permissions())
            .map_err(|e| e.to_string())?;
    }
    temp.write_all(bytes)
        .map_err(|e| format!("Write failed; original file is intact: {e}"))?;
    temp.as_file().sync_all().map_err(|e| e.to_string())?;
    temp.persist(path)
        .map_err(|e| format!("Replace failed; original file is intact: {}", e.error))?;
    #[cfg(unix)]
    fs::File::open(parent)
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("Saved, but directory synchronization failed: {e}"))?;
    Ok(())
}
pub fn save(
    path: &Path,
    request: &SaveRequest,
    expected: Option<&str>,
) -> Result<FileData, String> {
    // Serialize Mozaik writers across windows and processes. Non-cooperating external
    // writers are detected by content hash immediately before replacement.
    // Keyed by path and kept out of the file's folder, so projects stay clean.
    path.parent().ok_or("Invalid path")?;
    let lock_path = lock_directory()?.join(format!(
        "{}.lock",
        digest(path.to_string_lossy().as_bytes())
    ));
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_path)
        .map_err(|e| e.to_string())?;
    fs2::FileExt::lock_exclusive(&lock).map_err(|e| e.to_string())?;
    match (expected, path.exists()) {
        (Some(revision), true) if digest(&bytes(path)?) == revision => (),
        (None, false) => (),
        _ => return Err(CHANGED_ON_DISK.into()),
    }
    let output = encode(
        &request.text,
        request.bom,
        &request.ending,
        &request.encoding,
    )?;
    let encoding = encoding(&request.encoding)?;
    decode_as(path, &output, Some(encoding))?;
    atomic_write(path, &output)?;
    // Return the exact revision we wrote, even if another process changes the file
    // immediately afterwards. A reread here could bless unseen external content.
    decode_as(
        &path.canonicalize().map_err(|e| e.to_string())?,
        &output,
        Some(encoding),
    )
}
/// The canonical form of a path picked in a save dialog, which may not exist yet.
pub fn chosen(selected: &Path) -> Result<PathBuf, String> {
    Ok(if selected.exists() {
        selected.canonicalize().map_err(|e| e.to_string())?
    } else {
        selected
            .parent()
            .ok_or("File has no parent")?
            .canonicalize()
            .map_err(|e| e.to_string())?
            .join(selected.file_name().ok_or("File has no name")?)
    })
}
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}
/// Reads a text file; `encoding` reopens it in an encoding the user chose.
#[tauri::command]
pub async fn read_file(path: String, encoding: Option<String>) -> Result<FileData, String> {
    let chosen = encoding.as_deref().map(self::encoding).transpose()?;
    blocking(move || read_as(Path::new(&path), chosen)).await
}
#[tauri::command]
pub async fn open_file(path: Option<String>) -> Result<Option<FileData>, String> {
    let path = match path {
        Some(path) => PathBuf::from(path),
        None => match rfd::AsyncFileDialog::new()
            .set_title("Open text file")
            .pick_file()
            .await
        {
            Some(file) => file.path().to_path_buf(),
            None => return Ok(None),
        },
    };
    blocking(move || read(&path).map(Some)).await
}
/// A folder picked in the native dialog, shown beside a Text Editor panel; the renderer lists
/// it with the File Manager's listing and opens its files with `open_file`.
#[tauri::command]
pub async fn choose_folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Open folder")
        .pick_folder()
        .await
        .map(|folder| folder.path().to_string_lossy().into_owned())
}
#[tauri::command]
pub async fn check_file(
    path: String,
    revision: Option<String>,
) -> Result<Option<FileData>, String> {
    blocking(move || {
        let file = read(Path::new(&path))?;
        Ok(if Some(&file.revision) == revision.as_ref() {
            None
        } else {
            Some(file)
        })
    })
    .await
}
#[tauri::command]
pub async fn save_file(request: SaveRequest) -> Result<Option<FileData>, String> {
    let (path, expected) = if let Some(path) = &request.path {
        (PathBuf::from(path), request.revision.clone())
    } else {
        let selected = rfd::AsyncFileDialog::new()
            .set_title("Save text file")
            .set_file_name(&request.name)
            .save_file()
            .await;
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = chosen(selected.path())?;
        if request
            .excluded_paths
            .iter()
            .any(|other| Path::new(other).canonicalize().ok().as_ref() == Some(&path))
        {
            return Err("That file is already open in another tab. Choose a different name or close that tab first.".into());
        }
        // Dialog explicitly confirmed replacement; bind that decision to this disk version.
        let expected = if path.exists() {
            Some(digest(&bytes(&path)?))
        } else {
            None
        };
        (path, expected)
    };
    blocking(move || save(&path, &request, expected.as_deref()).map(Some)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encoding_round_trip() {
        for raw in [
            b"hello\nworld\n".as_slice(),
            b"\xef\xbb\xbfhello\r\nworld\r\n",
            "Türkçe 🌱\n".as_bytes(),
            b"classic\rmac\r",
        ] {
            let doc = decode(Path::new("test.txt"), raw).unwrap();
            assert!(!doc.mixed && !doc.text.contains('\r'));
            assert_eq!(
                encode(&doc.text, doc.bom, &doc.ending, &doc.encoding).unwrap(),
                raw
            );
        }
    }
    #[test]
    fn mixed_endings_open_with_the_most_used_one() {
        for (raw, ending, text) in [
            (b"a\r\nb\r\nc\n".as_slice(), "crlf", "a\nb\nc\n"),
            (b"a\nb\nc\r\n", "lf", "a\nb\nc\n"),
            (b"a\rb\rc\n", "cr", "a\nb\nc\n"),
            (b"a\r\nb\n", "crlf", "a\nb\n"),
        ] {
            let doc = decode(Path::new("x"), raw).unwrap();
            assert!(doc.mixed);
            assert_eq!(doc.ending, ending);
            assert_eq!(doc.text, text);
            // A save writes one ending on every line, and the result reads back unmixed.
            let saved = decode(
                Path::new("x"),
                &encode(&doc.text, false, ending, "UTF-8").unwrap(),
            );
            assert!(!saved.unwrap().mixed);
        }
    }
    #[test]
    fn rejects_binary() {
        for raw in [b"a\0b".as_slice(), b"\x01\x02\xff\x03"] {
            assert!(decode(Path::new("x"), raw).is_err());
        }
        // Bytes that are not UTF-8 never reopen as UTF-8.
        assert!(decode_as(Path::new("x"), &[0xc4], Some(UTF_8)).is_err());
    }
    #[test]
    fn legacy_and_utf16_files_open_and_save_back_unchanged() {
        // A C++ header with Turkish comments in Windows-1254, as older Windows editors wrote.
        let (turkish, _, _) = encoding_rs::WINDOWS_1254
            .encode("// Değişken ağırlığı: şimdilik İstanbul için çözüm\r\nint x;\r\n");
        let doc = decode(Path::new("a.h"), &turkish).unwrap();
        assert_eq!(doc.encoding, "windows-1254");
        assert!(doc.text.contains("Değişken ağırlığı"));
        let saved = encode(&doc.text, doc.bom, &doc.ending, &doc.encoding).unwrap();
        assert_eq!(saved, turkish.as_ref());
        // A character the encoding cannot hold stops the save instead of being replaced.
        assert!(encode("€ 🌱", false, "lf", "windows-1254").is_err());
        let utf16 = [0xff, 0xfe, b'h', 0, 0x5f, 0x01, b'\r', 0, b'\n', 0];
        let doc = decode(Path::new("w.txt"), &utf16).unwrap();
        assert_eq!(
            (doc.text.as_str(), doc.encoding.as_str()),
            ("hş\n", "UTF-16LE")
        );
        assert_eq!(
            encode(&doc.text, doc.bom, &doc.ending, &doc.encoding).unwrap(),
            utf16
        );
        // The user's choice reopens bytes in another encoding.
        let latin = decode_as(
            Path::new("x"),
            b"caf\xe9",
            Some(encoding("windows-1252").unwrap()),
        );
        assert_eq!(latin.unwrap().text, "café");
    }
    #[test]
    fn stale_save_never_overwrites_external_edits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        fs::write(&path, b"original").unwrap();
        let doc = read(&path).unwrap();
        let request = SaveRequest {
            path: Some(doc.path),
            text: "local".into(),
            revision: Some(doc.revision.clone()),
            bom: false,
            ending: "lf".into(),
            encoding: utf8(),
            name: "note.txt".into(),
            excluded_paths: vec![],
        };
        fs::write(&path, b"external").unwrap();
        assert!(save(&path, &request, Some(&doc.revision)).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"external");
    }
    #[test]
    fn safe_save_and_deleted_file_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.txt");
        let mut request = SaveRequest {
            path: None,
            text: "first\n".into(),
            revision: None,
            bom: true,
            ending: "crlf".into(),
            encoding: utf8(),
            name: "note.txt".into(),
            excluded_paths: vec![],
        };
        let doc = save(&path, &request, None).unwrap();
        request.text = "second\n".into();
        assert!(save(&path, &request, Some(&doc.revision)).is_ok());
        // Nothing but the file itself is left in its folder.
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        fs::remove_file(&path).unwrap();
        assert!(save(&path, &request, Some(&doc.revision)).is_err());
        assert!(!path.exists());
    }
}

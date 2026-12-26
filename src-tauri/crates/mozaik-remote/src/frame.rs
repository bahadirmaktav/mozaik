//! Frames on the agent's stdio: an 8-byte prefix (header and body lengths, big-endian), a JSON
//! header, then raw body bytes. Bodies carry file contents without base64.
use std::io::{self, Read, Write};

/// Headers are small JSON objects; anything larger is a broken peer.
pub const MAX_HEADER: u32 = 1 << 20;
/// A body is at most one file within the save limit.
pub const MAX_BODY: u32 = files_core::MAX_BYTES as u32;

pub fn write<W: Write + ?Sized>(out: &mut W, header: &[u8], body: &[u8]) -> io::Result<()> {
    let header_len = u32::try_from(header.len())
        .ok()
        .filter(|n| *n <= MAX_HEADER)
        .ok_or_else(|| invalid("Frame header too large"))?;
    let body_len = u32::try_from(body.len())
        .ok()
        .filter(|n| *n <= MAX_BODY)
        .ok_or_else(|| invalid("Frame body exceeds the 64 MiB limit"))?;
    let mut prefix = [0; 8];
    prefix[..4].copy_from_slice(&header_len.to_be_bytes());
    prefix[4..].copy_from_slice(&body_len.to_be_bytes());
    out.write_all(&prefix)?;
    out.write_all(header)?;
    out.write_all(body)?;
    out.flush()
}

/// The next frame, or `None` when the stream ends cleanly between frames.
pub fn read(input: &mut impl Read) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
    let mut prefix = [0; 8];
    let mut filled = 0;
    while filled < prefix.len() {
        match input.read(&mut prefix[filled..])? {
            0 if filled == 0 => return Ok(None),
            0 => return Err(io::ErrorKind::UnexpectedEof.into()),
            n => filled += n,
        }
    }
    let header_len = u32::from_be_bytes(prefix[..4].try_into().unwrap_or_default());
    let body_len = u32::from_be_bytes(prefix[4..].try_into().unwrap_or_default());
    if header_len > MAX_HEADER || body_len > MAX_BODY {
        return Err(invalid("Frame exceeds the protocol's limits"));
    }
    let mut header = vec![0; header_len as usize];
    input.read_exact(&mut header)?;
    let mut body = vec![0; body_len as usize];
    input.read_exact(&mut body)?;
    Ok(Some((header, body)))
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip_and_end_cleanly() {
        let mut stream = Vec::new();
        write(&mut stream, b"{\"a\":1}", b"\0\xffbytes").unwrap();
        write(&mut stream, b"{}", b"").unwrap();
        let mut input = stream.as_slice();
        assert_eq!(
            read(&mut input).unwrap(),
            Some((b"{\"a\":1}".to_vec(), b"\0\xffbytes".to_vec()))
        );
        assert_eq!(read(&mut input).unwrap(), Some((b"{}".to_vec(), vec![])));
        assert_eq!(read(&mut input).unwrap(), None);
    }

    #[test]
    fn truncated_and_oversized_frames_are_errors() {
        let mut stream = Vec::new();
        write(&mut stream, b"{}", b"body").unwrap();
        assert!(read(&mut &stream[..stream.len() - 1]).is_err());
        assert!(read(&mut &stream[..3]).is_err());
        let mut huge = (MAX_HEADER + 1).to_be_bytes().to_vec();
        huge.extend([0; 4]);
        assert!(read(&mut huge.as_slice()).is_err());
    }
}

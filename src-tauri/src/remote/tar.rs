//! A minimal POSIX ustar writer: folders and regular files with their modes, owned by root,
//! enough for `docker cp -` to place the agent.
pub enum Item<'a> {
    Folder(&'a str, u32),
    File(&'a str, u32, &'a [u8]),
}

fn octal(field: &mut [u8], value: u64) {
    // Zero-padded octal digits, then a NUL.
    let digits = format!("{value:0width$o}", width = field.len() - 1);
    field[..digits.len()].copy_from_slice(digits.as_bytes());
    field[field.len() - 1] = 0;
}

fn header(name: &str, mode: u32, size: u64, folder: bool) -> [u8; 512] {
    let mut block = [0u8; 512];
    let name = if folder {
        format!("{name}/")
    } else {
        name.to_owned()
    };
    assert!(name.len() < 100, "tar names here are short");
    block[..name.len()].copy_from_slice(name.as_bytes());
    octal(&mut block[100..108], u64::from(mode));
    octal(&mut block[108..116], 0);
    octal(&mut block[116..124], 0);
    octal(&mut block[124..136], size);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    octal(&mut block[136..148], now);
    block[156] = if folder { b'5' } else { b'0' };
    block[257..263].copy_from_slice(b"ustar\0");
    block[263..265].copy_from_slice(b"00");
    // The checksum counts its own field as spaces.
    block[148..156].copy_from_slice(b"        ");
    let sum: u32 = block.iter().map(|&b| u32::from(b)).sum();
    let digits = format!("{sum:06o}\0 ");
    block[148..156].copy_from_slice(digits.as_bytes());
    block
}

pub fn archive(items: &[Item]) -> Vec<u8> {
    let mut out = Vec::new();
    for item in items {
        match item {
            Item::Folder(name, mode) => out.extend(header(name, *mode, 0, true)),
            Item::File(name, mode, bytes) => {
                out.extend(header(name, *mode, bytes.len() as u64, false));
                out.extend_from_slice(bytes);
                out.resize(out.len().div_ceil(512) * 512, 0);
            }
        }
    }
    out.extend([0; 1024]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archives_are_blocks_with_valid_checksums() {
        let tar = archive(&[Item::Folder("a", 0o755), Item::File("a/b", 0o755, b"hello")]);
        assert_eq!(tar.len(), 512 * 5);
        let file = &tar[512..1024];
        assert_eq!(&file[..4], b"a/b\0");
        assert_eq!(&file[100..108], b"0000755\0");
        assert_eq!(&file[124..136], b"00000000005\0");
        assert_eq!(&tar[1024..1029], b"hello");
        let stored = std::str::from_utf8(&file[148..154]).unwrap();
        let mut copy = file.to_vec();
        copy[148..156].copy_from_slice(b"        ");
        let sum: u32 = copy.iter().map(|&b| u32::from(b)).sum();
        assert_eq!(u32::from_str_radix(stored, 8).unwrap(), sum);
        assert_eq!(tar[0], b'a');
        assert_eq!(tar[1], b'/');
        assert_eq!(tar[156], b'5');
    }
}

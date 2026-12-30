//! Turns a name chosen by another device into a path that is safe to create here.
//! The content of a file is never touched, and a name changes only when it has to.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Target {
    Windows,
    Android,
    Unix,
}

impl Target {
    pub fn current() -> Self {
        if cfg!(windows) {
            Target::Windows
        } else if cfg!(target_os = "android") {
            Target::Android
        } else {
            Target::Unix
        }
    }
}

const MAX_PART_BYTES: usize = 240;

/// `None` means the path tries to leave the receive folder and must be refused.
pub fn safe_relative_path(raw: &str, target: Target) -> Option<String> {
    if raw.is_empty() || raw.len() > 4096 || raw.starts_with('/') || raw.starts_with('\\') {
        return None;
    }
    // A backslash is a separator on Windows. Refuse it everywhere, so both sides agree on structure.
    if raw.contains('\\') || raw.contains('\0') {
        return None;
    }
    let mut parts = Vec::new();
    for part in raw.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
        parts.push(safe_part(part, target));
    }
    if parts.len() > 64 {
        return None;
    }
    Some(parts.join("/"))
}

fn safe_part(part: &str, target: Target) -> String {
    let mut out = String::with_capacity(part.len());
    for c in part.chars() {
        let replaced = match c {
            // Direction overrides can make "gpj.exe" look like "exe.jpg".
            '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' => '_',
            c if c.is_control() => '_',
            '<' | '>' | ':' | '"' | '|' | '?' | '*' if target != Target::Unix => match c {
                '<' => '＜',
                '>' => '＞',
                ':' => '：',
                '"' => '＂',
                '|' => '｜',
                '?' => '？',
                _ => '＊',
            },
            c => c,
        };
        out.push(replaced);
    }
    if target == Target::Windows {
        if out.ends_with('.') || out.ends_with(' ') {
            out.push('_');
        }
        let stem = out.split('.').next().unwrap_or("").trim_end().to_uppercase();
        if is_reserved(&stem) {
            out.insert(0, '_');
        }
    }
    shorten(out)
}

fn is_reserved(stem: &str) -> bool {
    if matches!(stem, "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    for prefix in ["COM", "LPT"] {
        if let Some(rest) = stem.strip_prefix(prefix) {
            let mut chars = rest.chars();
            if let (Some(c), None) = (chars.next(), chars.next()) {
                return matches!(c, '1'..='9' | '¹' | '²' | '³');
            }
        }
    }
    false
}

/// Shortens a name but always keeps its extension.
fn shorten(name: String) -> String {
    if name.len() <= MAX_PART_BYTES {
        return name;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 && name.len() - i <= 32 => name.split_at(i),
        _ => (name.as_str(), ""),
    };
    let mut end = MAX_PART_BYTES - ext.len();
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{}", &stem[..end], ext)
}

/// `photo.jpg` -> `photo (1).jpg`
pub fn numbered(name: &str, n: u32) -> String {
    let (dir, file) = match name.rfind('/') {
        Some(i) => name.split_at(i + 1),
        None => ("", name),
    };
    match file.rfind('.') {
        Some(i) if i > 0 => format!("{dir}{} ({n}){}", &file[..i], &file[i..]),
        _ => format!("{dir}{file} ({n})"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_names_do_not_change() {
        for name in ["photo.jpg", "صورة العيد.heic", "👨‍👩‍👧.png", "a/b/c.txt", "IMG_2041.HEIC", ".hidden"] {
            for target in [Target::Windows, Target::Android, Target::Unix] {
                assert_eq!(safe_relative_path(name, target).as_deref(), Some(name));
            }
        }
    }

    #[test]
    fn escaping_paths_are_refused() {
        for name in ["", "/etc/passwd", "..", "../x", "a/../../x", "a//b", "./x", "\\\\host\\x", "a\\..\\x", "C:\\x", "a\0b"] {
            assert_eq!(safe_relative_path(name, Target::Windows), None, "{name:?}");
        }
    }

    #[test]
    fn windows_rules() {
        let w = |s| safe_relative_path(s, Target::Windows).unwrap();
        assert_eq!(w("CON"), "_CON");
        assert_eq!(w("nul.txt"), "_nul.txt");
        assert_eq!(w("com1.log"), "_com1.log");
        assert_eq!(w("console.txt"), "console.txt");
        assert_eq!(w("a:b.jpg"), "a：b.jpg");
        assert_eq!(w("C:/x"), "C：/x");
        assert_eq!(w("end."), "end._");
        assert_eq!(w("photo\u{202E}gpj.exe"), "photo_gpj.exe");
    }

    #[test]
    fn long_names_keep_their_extension() {
        let long = format!("{}.jpg", "م".repeat(400));
        let out = safe_relative_path(&long, Target::Android).unwrap();
        assert!(out.len() <= MAX_PART_BYTES && out.ends_with(".jpg"));
    }

    #[test]
    fn numbering() {
        assert_eq!(numbered("a/photo.jpg", 2), "a/photo (2).jpg");
        assert_eq!(numbered("README", 1), "README (1)");
        assert_eq!(numbered(".env", 1), ".env (1)");
    }
}

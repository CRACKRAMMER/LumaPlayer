//! Wayland compositors look up the desktop entry on the host, outside the
//! AppImage mount. GTK 3 cannot send a window icon over Wayland.
use gtk::glib;
use std::{fs, path::Path};

// Preserve the portable desktop entry and pinned launchers from 0.1.0.
// The Tauri identifier already ends in .desktop, the launcher suffix.
const ID: &str = "app.luma.player";
const MARKER: &str = "X-Luma-Portable=true";
const ICON: &[u8] = include_bytes!("../icons/icon.png");

pub(crate) fn configure() {
    if std::env::var_os("WAYLAND_DISPLAY").is_none()
        || std::env::var("GDK_BACKEND").as_deref() == Ok("x11")
    {
        return;
    }
    // Tauri installs Luma.desktop for native Linux packages. Portable builds
    // need an entry that remains valid when the temporary mount goes away.
    let id = match (std::env::var_os("APPIMAGE"), std::env::var_os("APPDIR")) {
        (Some(image), Some(dir))
            if std::env::current_exe().is_ok_and(|exe| exe.starts_with(&dir)) =>
        {
            if let Err(err) = register(&glib::user_data_dir(), Path::new(&image)) {
                eprintln!("Luma could not register its Wayland icon: {err}");
                return;
            }
            ID
        }
        _ => "Luma",
    };
    glib::set_prgname(Some(id));
}

fn quoted_exec(path: &Path) -> Option<String> {
    let path = path.to_str()?;
    if path.chars().any(char::is_control) || !Path::new(path).is_absolute() {
        return None;
    }
    // Escape desktop field codes and the four special characters inside
    // double quotes. KeyFile handles the separate INI escaping layer.
    let mut out = String::from("\"");
    for ch in path.chars() {
        match ch {
            '%' => out.push('%'),
            '\\' | '"' | '$' | '`' => out.push('\\'),
            _ => {}
        }
        out.push(ch);
    }
    out.push_str("\" %F");
    Some(out)
}

fn register(data: &Path, image: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let command = quoted_exec(image).ok_or("invalid AppImage path")?;
    let entry = data.join("applications").join(format!("{ID}.desktop"));
    let icon = data.join(ID).join("icon.png");
    if entry.try_exists()?
        && !fs::read_to_string(&entry)?
            .lines()
            .any(|line| line == MARKER)
    {
        return Ok(()); // Respect a manually installed launcher.
    }
    let file = glib::KeyFile::new();
    for (key, value) in [
        ("Type", "Application"),
        ("Name", "Luma"),
        ("NoDisplay", "true"),
        ("X-Luma-Portable", "true"),
        ("StartupWMClass", ID),
        ("Exec", &command),
        ("Icon", icon.to_str().ok_or("invalid icon path")?),
    ] {
        file.set_string("Desktop Entry", key, value);
    }
    let text = file.to_data();
    for (path, bytes) in [(&icon, ICON), (&entry, text.as_bytes())] {
        if fs::read(path).as_deref().ok() != Some(bytes) {
            fs::create_dir_all(path.parent().ok_or("invalid data directory")?)?;
            glib::file_set_contents(path, bytes)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn escaped_exec_is_one_program_and_one_file_list() {
        assert_eq!(
            quoted_exec(Path::new("/my files/$x%U`a\"b\\c")).unwrap(),
            r#""/my files/\$x%%U\`a\"b\\c" %F"#
        );
        assert!(quoted_exec(Path::new("/tmp/file\nExec=other")).is_none());
        assert!(quoted_exec(Path::new("relative")).is_none());
    }
}

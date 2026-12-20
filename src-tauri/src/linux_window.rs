//! Use KWin's window frame on KDE Wayland instead of Tauri's GTK title bar.

// GTK checks GTK_CSD while realizing its first window. Changing the title
// bar later remaps the surface and can briefly show two different frames.
pub(crate) fn configure_decorations() {
    if is_kde_wayland_session(
        std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
        std::env::var("XDG_SESSION_DESKTOP").ok().as_deref(),
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
        std::env::var("GDK_BACKEND").ok().as_deref(),
    ) {
        std::env::set_var("GTK_CSD", "0");
    }
}

fn is_kde_wayland_session(
    current_desktop: Option<&str>,
    session_desktop: Option<&str>,
    session_type: Option<&str>,
    gdk_backend: Option<&str>,
) -> bool {
    let kde = current_desktop
        .unwrap_or_default()
        .split([':', ';'])
        .any(|part| part.eq_ignore_ascii_case("KDE") || part.eq_ignore_ascii_case("Plasma"))
        || session_desktop.is_some_and(|desktop| desktop.eq_ignore_ascii_case("plasma"));
    kde && session_type.is_some_and(|kind| kind.eq_ignore_ascii_case("wayland"))
        && !gdk_backend.is_some_and(|backend| backend.eq_ignore_ascii_case("x11"))
}

#[cfg(test)]
mod tests {
    use super::is_kde_wayland_session;

    #[test]
    fn targets_native_kde_wayland_only() {
        assert!(is_kde_wayland_session(
            Some("KDE"),
            None,
            Some("wayland"),
            None
        ));
        assert!(is_kde_wayland_session(
            Some("GNOME:KDE"),
            None,
            Some("wayland"),
            None
        ));
        assert!(!is_kde_wayland_session(
            Some("KDE"),
            None,
            Some("x11"),
            None
        ));
        assert!(!is_kde_wayland_session(
            Some("KDE"),
            None,
            Some("wayland"),
            Some("x11")
        ));
        assert!(!is_kde_wayland_session(
            Some("GNOME"),
            None,
            Some("wayland"),
            None
        ));
    }
}

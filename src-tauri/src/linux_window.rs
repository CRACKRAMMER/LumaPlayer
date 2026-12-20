//! Use KWin's window frame on KDE Wayland instead of Tauri's GTK title bar.

use gtk::prelude::GtkWindowExt;
use tauri::Manager;

// Tao explicitly installs a HeaderBar on Wayland regardless of GTK_CSD.
// Keep only the KDE window hidden until we can clear it before first map.
pub(crate) fn defer_main_window(context: &mut tauri::Context<tauri::Wry>) -> bool {
    if !is_kde_wayland_session(
        std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
        std::env::var("XDG_SESSION_DESKTOP").ok().as_deref(),
        std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
        std::env::var("GDK_BACKEND").ok().as_deref(),
    ) {
        return false;
    }
    let Some(main) = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main" && window.visible && window.decorations)
    else {
        return false;
    };
    main.visible = false;
    true
}

pub(crate) fn show_with_kwin_frame(app: &tauri::App) -> tauri::Result<()> {
    if let Some(main) = app.get_webview_window("main") {
        main.gtk_window()?.set_titlebar(None::<&gtk::Widget>);
        main.show()?;
    }
    Ok(())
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

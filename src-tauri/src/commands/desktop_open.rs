//! Native actions receive only validated web links or canonical granted files.
//! Never route renderer strings through a shell or an implicit PATH search.

use std::path::Path;

#[cfg(target_os = "linux")]
pub(super) fn link(url: &str) -> Result<(), ()> {
    gtk::gio::AppInfo::launch_default_for_uri(url, None::<&gtk::gio::AppLaunchContext>)
        .map_err(|_| ())
}

#[cfg(target_os = "linux")]
fn show_items_args(path: &Path) -> gtk::glib::Variant {
    use gtk::gio::prelude::*;
    let uri = gtk::gio::File::for_path(path).uri();
    (vec![uri.as_str()], "").to_variant()
}

#[cfg(target_os = "linux")]
pub(super) fn reveal(path: &Path) -> Result<(), ()> {
    use gtk::gio::{self, prelude::*};
    let service = "org.freedesktop.FileManager1";
    let result = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).and_then(|bus| {
        bus.call_sync(
            Some(service),
            "/org/freedesktop/FileManager1",
            service,
            "ShowItems",
            Some(&show_items_args(path)),
            None,
            gio::DBusCallFlags::NONE,
            5_000,
            gio::Cancellable::NONE,
        )
    });
    if result.is_ok() {
        return Ok(());
    }
    // Some desktops offer only a default handler for directory URIs.
    let folder = gio::File::for_path(path.parent().ok_or(())?);
    link(folder.uri().as_str())
}

#[cfg(target_os = "windows")]
pub(super) fn link(url: &str) -> Result<(), ()> {
    use winsafe::{co, prelude::*, HWND};
    HWND::NULL
        .ShellExecute("open", url, None, None, co::SW::SHOWNORMAL)
        .map_err(|_| ())
}

#[cfg(target_os = "windows")]
pub(super) fn reveal(path: &Path) -> Result<(), ()> {
    use std::{ffi::OsString, process::Command};
    // GetSystemDirectory is independent of CWD and environment variables.
    let system = std::path::PathBuf::from(winsafe::GetSystemDirectory().map_err(|_| ())?);
    let explorer = system.parent().ok_or(())?.join("explorer.exe");
    let mut selection = OsString::from("/select,");
    selection.push(dunce::simplified(path));
    let mut child = Command::new(explorer)
        .arg(selection)
        .spawn()
        .map_err(|_| ())?;
    // Explorer may forward to a running process or keep this process open.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_open(args: &[&std::ffi::OsStr]) -> Result<(), ()> {
    std::process::Command::new("/usr/bin/open")
        .args(args)
        .status()
        .map_err(|_| ())?
        .success()
        .then_some(())
        .ok_or(())
}

#[cfg(target_os = "macos")]
pub(super) fn link(url: &str) -> Result<(), ()> {
    launch_open(&["--".as_ref(), url.as_ref()])
}

#[cfg(target_os = "macos")]
pub(super) fn reveal(path: &Path) -> Result<(), ()> {
    launch_open(&["-R".as_ref(), "--".as_ref(), path.as_os_str()])
}

// Android routes both actions through the web adapter and registers no desktop IPC.
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub(super) fn link(_: &str) -> Result<(), ()> {
    Err(())
}
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
pub(super) fn reveal(_: &Path) -> Result<(), ()> {
    Err(())
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn file_manager_argument_is_one_escaped_file_uri() {
    let args = show_items_args(Path::new("/media/user/clip #7?x%.mp4"));
    assert_eq!(args.type_().as_str(), "(ass)");
    assert_eq!(
        args.get::<(Vec<String>, String)>().unwrap(),
        (
            vec!["file:///media/user/clip%20%237%3Fx%25.mp4".to_owned()],
            String::new()
        ),
    );
}

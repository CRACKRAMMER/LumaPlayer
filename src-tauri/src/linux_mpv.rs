//! Linux GTK3 + Wayland/X11 transparent-overlay surface for `libmpv`.
//!
//! Uses a `gtk::Overlay` whose base layer is a `gtk::Layout` (zero minimum size
//! propagation, so child geometry can never lock window shrinking or trigger a
//! `ResizeObserver` growth loop) hosting a positioned `gtk::GLArea` driven by
//! `libmpv`'s OpenGL Render API, with Tauri's `webkit2gtk::WebView` layered
//! directly on top. All GTK widget operations stay strictly on the GTK main
//! thread with zero `unsafe` code.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use gtk::prelude::*;
use tokio::sync::mpsc::{self, UnboundedSender};
use webkit2gtk::WebViewExt;

use luma_mpv::MpvCore;

/// Viewport geometry & visibility synchronized from the frontend `[data-slot="player-viewport"]`.
#[derive(Debug, Clone)]
pub(crate) struct ViewportUpdate {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub visible: bool,
    pub bg_hex: Option<String>,
}

enum SurfaceCmd {
    Render,
    SetViewport(ViewportUpdate),
    Shutdown,
}

/// Thread-safe handle for positioning and shutting down the Linux `GtkGLArea` surface.
#[derive(Clone)]
pub(crate) struct LinuxMpvSurface {
    tx: UnboundedSender<SurfaceCmd>,
}

impl LinuxMpvSurface {
    /// Attach a `GtkOverlay` + `GtkLayout` + `GtkGLArea` underneath the main `WebKitWebView`.
    pub(crate) fn attach(window: &tauri::WebviewWindow, core: Arc<MpvCore>) -> tauri::Result<Self> {
        let (tx, mut rx) = mpsc::unbounded_channel::<SurfaceCmd>();
        let tx_for_render = tx.clone();

        window.with_webview(move |platform_webview| {
            let webview = platform_webview.inner();
            let Some(parent) = webview.parent() else {
                return;
            };
            let Ok(vbox) = parent.downcast::<gtk::Box>() else {
                return;
            };

            let overlay = gtk::Overlay::new();
            // `gtk::Layout` reports 0×0 preferred minimum size regardless of its
            // children's coordinates or size requests, preventing `gl_area` from
            // blocking window shrinking or causing subpixel ResizeObserver feedback loops.
            let stage_layout = gtk::Layout::new(gtk::Adjustment::NONE, gtk::Adjustment::NONE);
            stage_layout.set_widget_name("luma-mpv-stage");
            stage_layout.set_hexpand(true);
            stage_layout.set_vexpand(true);

            let css_provider = gtk::CssProvider::new();
            let default_bg = "#09090b";
            let _ = css_provider.load_from_data(
                format!("#luma-mpv-stage {{ background-color: {default_bg}; }}").as_bytes(),
            );
            stage_layout
                .style_context()
                .add_provider(&css_provider, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);

            let gl_area = gtk::GLArea::new();
            gl_area.set_auto_render(false);
            gl_area.set_has_alpha(false);
            gl_area.set_has_depth_buffer(false);
            gl_area.set_has_stencil_buffer(false);
            gl_area.set_can_focus(false);
            // Keep realized at 1×1 behind the opaque WebView until video plays so
            // `mpv_render_context_create` completes before the first `loadfile`.
            gl_area.set_size_request(1, 1);

            stage_layout.put(&gl_area, 0, 0);
            overlay.add(&stage_layout);

            vbox.remove(&webview);
            overlay.add_overlay(&webview);
            overlay.set_overlay_pass_through(&webview, false);
            vbox.pack_start(&overlay, true, true, 0);

            let viewport_visible = Arc::new(AtomicBool::new(false));
            let render_queued = Arc::new(AtomicBool::new(false));

            {
                let core_realize = Arc::clone(&core);
                let tx_wake = tx_for_render.clone();
                let queued_wake = Arc::clone(&render_queued);
                gl_area.connect_realize(move |area| {
                    area.make_current();
                    if area.error().is_some() {
                        return;
                    }
                    let tx_cb = tx_wake.clone();
                    let queued_cb = Arc::clone(&queued_wake);
                    if let Err(err) = core_realize.init_gl_renderer(move || {
                        if !queued_cb.swap(true, Ordering::AcqRel) {
                            let _ = tx_cb.send(SurfaceCmd::Render);
                        }
                    }) {
                        eprintln!("Luma libmpv GL render context init failed: {err}");
                    }
                });
            }

            {
                let core_unrealize = Arc::clone(&core);
                gl_area.connect_unrealize(move |area| {
                    area.make_current();
                    core_unrealize.free_gl_renderer();
                });
            }

            {
                let core_render = Arc::clone(&core);
                let visible_render = Arc::clone(&viewport_visible);
                let queued_render = Arc::clone(&render_queued);
                gl_area.connect_render(move |area, _ctx| {
                    // Clear the coalescing flag right as GTK actually renders so
                    // multiple mpv frame wakeups between vsyncs collapse to one draw.
                    queued_render.store(false, Ordering::Release);
                    if visible_render.load(Ordering::Acquire) {
                        let scale = area.scale_factor().max(1);
                        let pixel_w = area.allocated_width().max(1) * scale;
                        let pixel_h = area.allocated_height().max(1) * scale;
                        let _ = core_render.render_gl_frame(pixel_w, pixel_h);
                    } else {
                        core_render.skip_gl_frame_if_needed();
                    }
                    gtk::glib::Propagation::Stop
                });
            }

            gl_area.show();
            stage_layout.show();
            overlay.show();
            webview.show();

            let core_loop = Arc::clone(&core);
            let visible_loop = Arc::clone(&viewport_visible);
            let queued_loop = Arc::clone(&render_queued);
            let mut active_bg = default_bg.to_string();
            let mut is_transparent = false;
            let mut last_rect: Option<(i32, i32, i32, i32)> = None;

            gtk::glib::MainContext::default().spawn_local(async move {
                while let Some(cmd) = rx.recv().await {
                    match cmd {
                        SurfaceCmd::Render => {
                            if visible_loop.load(Ordering::Acquire) {
                                gl_area.queue_render();
                            } else {
                                // Drain hidden video frames (e.g. MiniPlayerBar playback)
                                // without drawing so mpv's VO queue never backs up.
                                queued_loop.store(false, Ordering::Release);
                                if gl_area.is_realized() {
                                    gl_area.make_current();
                                    core_loop.skip_gl_frame_if_needed();
                                }
                            }
                        }
                        SurfaceCmd::SetViewport(vp) => {
                            let mut bg_changed = false;
                            if let Some(clean_bg) =
                                vp.bg_hex.as_deref().and_then(sanitize_hex_color)
                            {
                                if clean_bg != active_bg {
                                    active_bg = clean_bg.to_string();
                                    bg_changed = true;
                                    let css = format!(
                                        "#luma-mpv-stage {{ background-color: {active_bg}; }}"
                                    );
                                    let _ = css_provider.load_from_data(css.as_bytes());
                                }
                            }

                            if vp.visible && vp.width > 0 && vp.height > 0 {
                                let max_w = overlay.allocated_width().max(1);
                                let max_h = overlay.allocated_height().max(1);
                                let cx = vp.x.clamp(0, max_w - 1);
                                let cy = vp.y.clamp(0, max_h - 1);
                                let cw = vp.width.clamp(1, (max_w - cx).max(1));
                                let ch = vp.height.clamp(1, (max_h - cy).max(1));
                                let next_rect = (cx, cy, cw, ch);

                                let was_visible = visible_loop.swap(true, Ordering::AcqRel);
                                if !is_transparent {
                                    is_transparent = true;
                                    webview.set_background_color(&gtk::gdk::RGBA::new(
                                        0.0, 0.0, 0.0, 0.0,
                                    ));
                                }

                                if last_rect != Some(next_rect) {
                                    last_rect = Some(next_rect);
                                    stage_layout.set_size(max_w as u32, max_h as u32);
                                    stage_layout.move_(&gl_area, cx, cy);
                                    gl_area.set_size_request(cw, ch);
                                    gl_area.queue_render();
                                } else if !was_visible {
                                    gl_area.queue_render();
                                }
                            } else {
                                visible_loop.store(false, Ordering::Release);
                                if is_transparent || bg_changed {
                                    is_transparent = false;
                                    let opaque = parse_hex_rgba(&active_bg);
                                    webview.set_background_color(&opaque);
                                }
                                let hidden_rect = (0, 0, 1, 1);
                                if last_rect != Some(hidden_rect) {
                                    last_rect = Some(hidden_rect);
                                    stage_layout.move_(&gl_area, 0, 0);
                                    gl_area.set_size_request(1, 1);
                                }
                            }
                        }
                        SurfaceCmd::Shutdown => {
                            visible_loop.store(false, Ordering::Release);
                            if gl_area.is_realized() {
                                gl_area.make_current();
                                core_loop.free_gl_renderer();
                            }
                            break;
                        }
                    }
                }
            });
        })?;

        Ok(Self { tx })
    }

    /// Synchronize the `GtkGLArea` bounds and WebView transparency on the GTK main thread.
    pub(crate) fn set_viewport(&self, update: ViewportUpdate) {
        let _ = self.tx.send(SurfaceCmd::SetViewport(update));
    }

    /// Tear down the OpenGL render context cleanly on the GTK main thread.
    pub(crate) fn shutdown(&self) {
        let _ = self.tx.send(SurfaceCmd::Shutdown);
    }
}

fn sanitize_hex_color(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed[1..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        Some(trimmed)
    } else {
        None
    }
}

fn parse_hex_rgba(hex: &str) -> gtk::gdk::RGBA {
    let clean = sanitize_hex_color(hex).unwrap_or("#09090b");
    let r = u8::from_str_radix(&clean[1..3], 16).unwrap_or(9) as f64 / 255.0;
    let g = u8::from_str_radix(&clean[3..5], 16).unwrap_or(9) as f64 / 255.0;
    let b = u8::from_str_radix(&clean[5..7], 16).unwrap_or(11) as f64 / 255.0;
    gtk::gdk::RGBA::new(r, g, b, 1.0)
}

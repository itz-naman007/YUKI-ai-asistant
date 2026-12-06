//! On-demand screen capture of a user-chosen monitor or window. No capture loop lives here.
use anyhow::{anyhow, Result};
use base64::Engine;
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use xcap::{Monitor, Window};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub kind: String, // "monitor" | "window"
    pub id: u32,
    pub title: String,
    pub app: String,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

#[derive(Deserialize, Clone, Debug)]
pub struct SourceRef {
    pub kind: String,
    pub id: u32,
}

pub fn list() -> Result<Vec<Source>> {
    let mut v = Vec::new();
    for m in Monitor::all()? {
        v.push(Source {
            kind: "monitor".into(),
            id: m.id()?,
            title: m.friendly_name().or_else(|_| m.name()).unwrap_or_else(|_| "Display".into()),
            app: String::new(),
            width: m.width()?,
            height: m.height()?,
            primary: m.is_primary().unwrap_or(false),
        });
    }
    let me = std::process::id();
    for w in Window::all()? {
        let title = w.title().unwrap_or_default();
        if title.trim().is_empty() || w.is_minimized().unwrap_or(true) || w.pid().unwrap_or(0) == me {
            continue;
        }
        let (width, height) = (w.width().unwrap_or(0), w.height().unwrap_or(0));
        if width < 120 || height < 80 {
            continue;
        }
        let app = w.app_name().unwrap_or_default();
        if ["Windows Input Experience", "Program Manager", "Settings"].contains(&title.as_str()) && app.is_empty() {
            continue;
        }
        v.push(Source { kind: "window".into(), id: w.id()?, title, app, width, height, primary: false });
    }
    Ok(v)
}

pub fn capture(src: &SourceRef) -> Result<RgbaImage> {
    let img = match src.kind.as_str() {
        "monitor" => Monitor::all()?
            .into_iter()
            .find(|m| m.id().ok() == Some(src.id))
            .ok_or_else(|| anyhow!("display not found"))?
            .capture_image()?,
        "window" => {
            let w = Window::all()?
                .into_iter()
                .find(|w| w.id().ok() == Some(src.id))
                .ok_or_else(|| anyhow!("The shared window was closed"))?;
            if w.is_minimized().unwrap_or(false) {
                return Err(anyhow!("The shared window is minimized"));
            }
            w.capture_image()?
        }
        _ => return Err(anyhow!("bad source kind")),
    };
    Ok(img)
}

pub fn jpeg_b64(img: &RgbaImage, max_side: u32, quality: u8) -> Result<String> {
    let (w, h) = img.dimensions();
    let scale = (max_side as f32 / w.max(h) as f32).min(1.0);
    let rgb = image::DynamicImage::ImageRgba8(if scale < 1.0 {
        image::imageops::resize(img, ((w as f32 * scale) as u32).max(1), ((h as f32 * scale) as u32).max(1), image::imageops::FilterType::Triangle)
    } else {
        img.clone()
    })
    .to_rgb8();
    let mut buf = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode_image(&rgb)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(buf))
}

/// Exclude our own window from every screen capture (Windows 10 2004+).
pub fn exclude_from_capture(hwnd: isize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE};
    unsafe {
        let _ = SetWindowDisplayAffinity(HWND(hwnd as *mut _), WDA_EXCLUDEFROMCAPTURE);
    }
}

//! OCR using the OCR engine built into Windows 10/11 (no install, nothing resident),
//! with the Tesseract CLI as an optional fallback when it is on PATH.
use anyhow::{anyhow, Result};
use image::RgbaImage;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

fn com_init() {
    // Safe to call repeatedly; returns S_FALSE/RPC_E_CHANGED_MODE if already initialised.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

pub fn windows_ocr_available() -> bool {
    com_init();
    OcrEngine::TryCreateFromUserProfileLanguages().is_ok()
}

/// Returns recognised text, one OCR line per output line. Blocking: call from spawn_blocking.
pub fn recognize(img: &RgbaImage) -> Result<String> {
    match windows_ocr(img) {
        Ok(t) => Ok(t),
        Err(e) => {
            if crate::engines::which("tesseract.exe").is_some() {
                tesseract(img)
            } else {
                Err(e)
            }
        }
    }
}

fn windows_ocr(img: &RgbaImage) -> Result<String> {
    com_init();
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .map_err(|e| anyhow!("Windows OCR unavailable (install an OCR language pack): {e}"))?;
    let max = OcrEngine::MaxImageDimension().unwrap_or(2600);
    let longest = img.width().max(img.height());
    // Small UI fonts OCR much better when enlarged; very large captures must be shrunk to the engine limit.
    let target = if longest < 1600 { (longest * 2).min(max).min(2400) } else { longest.min(max) };
    let owned;
    let img = if target != longest {
        let scale = target as f32 / longest as f32;
        owned = image::imageops::resize(
            img,
            ((img.width() as f32 * scale) as u32).max(1),
            ((img.height() as f32 * scale) as u32).max(1),
            image::imageops::FilterType::CatmullRom,
        );
        &owned
    } else {
        img
    };
    // RGBA -> BGRA
    let mut bgra = img.as_raw().clone();
    for px in bgra.chunks_exact_mut(4) {
        px.swap(0, 2);
    }
    let writer = DataWriter::new()?;
    writer.WriteBytes(&bgra)?;
    let buffer = writer.DetachBuffer()?;
    let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        img.width() as i32,
        img.height() as i32,
        BitmapAlphaMode::Premultiplied,
    )?;
    let result = engine.RecognizeAsync(&bitmap)?.join()?;
    let lines = result.Lines()?;
    let mut out = String::new();
    for i in 0..lines.Size()? {
        let l = lines.GetAt(i)?;
        out.push_str(&l.Text()?.to_string_lossy());
        out.push('\n');
    }
    Ok(out)
}

fn tesseract(img: &RgbaImage) -> Result<String> {
    let p = std::env::temp_dir().join(format!("yuki-ocr-{}.png", std::process::id()));
    img.save(&p)?;
    let out = std::process::Command::new("tesseract.exe")
        .arg(&p)
        .arg("stdout")
        .creation_flags_compat()
        .output()?;
    let _ = std::fs::remove_file(&p);
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

trait NoWindow {
    fn creation_flags_compat(&mut self) -> &mut Self;
}
impl NoWindow for std::process::Command {
    fn creation_flags_compat(&mut self) -> &mut Self {
        use std::os::windows::process::CommandExt;
        self.creation_flags(crate::stt::CREATE_NO_WINDOW)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn ocr_reads_rendered_text() {
        // Render "HELLO 42" with a crude 5x7 bitmap font scaled up, then OCR it.
        let font: &[(char, [u8; 7])] = &[
            ('H', [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11]),
            ('E', [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f]),
            ('L', [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f]),
            ('O', [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e]),
            (' ', [0; 7]),
            ('4', [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02]),
            ('2', [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f]),
        ];
        let text = "HELLO 42";
        let s = 8u32;
        let mut img = image::RgbaImage::from_pixel(text.len() as u32 * 6 * s + 40, 7 * s + 40, image::Rgba([255, 255, 255, 255]));
        for (ci, ch) in text.chars().enumerate() {
            let rows = font.iter().find(|(c, _)| *c == ch).unwrap().1;
            for (ry, row) in rows.iter().enumerate() {
                for rx in 0..5 {
                    if row & (0x10 >> rx) != 0 {
                        for dy in 0..s {
                            for dx in 0..s {
                                img.put_pixel(20 + (ci as u32 * 6 + rx) * s + dx, 20 + ry as u32 * s + dy, image::Rgba([0, 0, 0, 255]));
                            }
                        }
                    }
                }
            }
        }
        let out = super::recognize(&img).unwrap();
        assert!(out.to_uppercase().contains("HELLO"), "got {out:?}");
    }
}

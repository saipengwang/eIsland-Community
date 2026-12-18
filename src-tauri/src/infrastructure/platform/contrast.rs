/*
 * eIsland - A sleek, Apple Dynamic Island inspired floating widget for Windows, built with Electron.
 * https://github.com/JNTMTMTM/eIsland
 *
 * Copyright (C) 2026 JNTMTMTM
 * Copyright (C) 2026 pyisland.com
 *
 * Original author: JNTMTMTM[](https://github.com/JNTMTMTM)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 */

//! 灵动岛轮廓对比度自适应：采样岛周环带背景亮度，按 WCAG 对比度决定轮廓颜色与不透明度。

use image::RgbaImage;

/// 轮廓建议：RGB 颜色与不透明度。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct OutlineAdvice {
    pub rgb: (u8, u8, u8),
    pub alpha: f32,
}

/// sRGB 相对亮度（WCAG 定义），输入 8bit 颜色，输出 0–1。
pub(crate) fn luminance(r: u8, g: u8, b: u8) -> f32 {
    fn linear(c: u8) -> f32 {
        let c = f32::from(c) / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/// WCAG 对比度，范围 1–21，参数顺序无关。
pub(crate) fn contrast_ratio(a: f32, b: f32) -> f32 {
    let (hi, lo) = if a >= b { (a, b) } else { (b, a) };
    (hi + 0.05) / (lo + 0.05)
}

/// 主题默认轮廓：暗色主题白环 / 亮色主题黑环，低不透明度。
pub(crate) fn default_advice(dark: bool) -> OutlineAdvice {
    OutlineAdvice {
        rgb: if dark { (255, 255, 255) } else { (0, 0, 0) },
        alpha: 0.16,
    }
}

/// 对比度不足 3.0 时按背景明暗切换反差色并提高不透明度，否则保持主题默认环。
pub(crate) fn decide(bg_l: f32, island_l: f32, dark: bool) -> OutlineAdvice {
    if contrast_ratio(bg_l, island_l) < 3.0 {
        OutlineAdvice {
            rgb: if bg_l < 0.5 { (255, 255, 255) } else { (0, 0, 0) },
            alpha: 0.45,
        }
    } else {
        default_advice(dark)
    }
}

/// 生成岛周 12 个采样点（捕获区域内像素坐标）：四边各 3 个，沿边比例 0.25/0.5/0.75
/// 避开圆角，距岛边界 distance，落在轮廓外的环带内。
pub(crate) fn ring_points(
    island_w: f64,
    island_h: f64,
    margin: f64,
    distance: f64,
) -> Vec<(f64, f64)> {
    let mut points = Vec::with_capacity(12);
    for t in [0.25, 0.5, 0.75] {
        let x = margin + island_w * t;
        let y = margin + island_h * t;
        points.push((x, margin - distance)); // 上边
        points.push((x, margin + island_h + distance)); // 下边
        points.push((margin - distance, y)); // 左边
        points.push((margin + island_w + distance, y)); // 右边
    }
    points
}

/// 环带采样点亮度的中位数（偶数个取中间两数平均），避免个别异常像素干扰。
pub(crate) fn median_ring_luminance(
    img: &RgbaImage,
    island_w: f64,
    island_h: f64,
    margin: f64,
    distance: f64,
) -> f32 {
    let max_x = img.width().saturating_sub(1) as f64;
    let max_y = img.height().saturating_sub(1) as f64;
    let mut values: Vec<f32> = ring_points(island_w, island_h, margin, distance)
        .into_iter()
        .map(|(x, y)| {
            let px = x.round().clamp(0.0, max_x) as u32;
            let py = y.round().clamp(0.0, max_y) as u32;
            let p = img.get_pixel(px, py).0;
            luminance(p[0], p[1], p[2])
        })
        .collect();
    values.sort_by(f32::total_cmp);
    let mid = values.len() / 2;
    if values.len() % 2 == 0 {
        (values[mid - 1] + values[mid]) / 2.0
    } else {
        values[mid]
    }
}

/// 截取岛周环带并给出轮廓建议；捕获失败时静默降级为主题默认环，不影响调用方。
#[cfg(windows)]
pub(crate) fn advise(
    rect: crate::shared::geometry::Rect,
    scale_factor: f64,
    island_l: f32,
    dark: bool,
) -> OutlineAdvice {
    // 外扩边距与采样距离按 DPI 缩放，保证物理像素上始终落在轮廓外 4–8px 环带。
    let margin = (8.0 * scale_factor).round().max(8.0);
    let distance = (6.0 * scale_factor).round().clamp(4.0, margin);
    let x = (rect.x - margin).round() as i32;
    let y = (rect.y - margin).round() as i32;
    let width = (rect.width + 2.0 * margin).round() as i32;
    let height = (rect.height + 2.0 * margin).round() as i32;
    match super::screenshot::capture_region(x, y, width, height) {
        Ok(img) => {
            let bg_l = median_ring_luminance(&img, rect.width, rect.height, margin, distance);
            decide(bg_l, island_l, dark)
        }
        Err(_) => default_advice(dark),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn luminance_black_is_zero_and_white_is_one() {
        assert!(luminance(0, 0, 0).abs() < 1e-6);
        assert!((luminance(255, 255, 255) - 1.0).abs() < 1e-4);
    }

    #[test]
    fn contrast_ratio_matches_wcag_known_pairs() {
        assert!((contrast_ratio(0.0, 1.0) - 21.0).abs() < 1e-3);
        assert!((contrast_ratio(1.0, 0.0) - 21.0).abs() < 1e-3);
        assert!((contrast_ratio(0.5, 0.5) - 1.0).abs() < 1e-6);
        // WCAG 已知值：#808080 对纯黑对比度约 5.32。
        let gray = luminance(128, 128, 128);
        assert!((contrast_ratio(gray, 0.0) - 5.32).abs() < 0.05);
    }

    #[test]
    fn decide_boosts_outline_when_contrast_is_low() {
        // 纯黑背景配黑岛：必须换白环并提高不透明度。
        let advice = decide(0.0, 0.0, true);
        assert_eq!(advice.rgb, (255, 255, 255));
        assert!(advice.alpha >= 0.349);
        // 近白背景 #f5f5f7（L≈0.913）配亮色主题：必须换黑环。
        let island_l = luminance(245, 245, 247);
        let advice = decide(1.0, island_l, false);
        assert_eq!(advice.rgb, (0, 0, 0));
        assert!(advice.alpha >= 0.416);
    }

    #[test]
    fn decide_keeps_default_when_contrast_is_enough() {
        // 中灰背景对黑岛对比度 ≥3，保持低不透明度默认环。
        let gray = luminance(128, 128, 128);
        assert!(contrast_ratio(gray, 0.0) >= 3.0);
        let advice = decide(gray, 0.0, false);
        assert_eq!(advice.rgb, (0, 0, 0));
        assert!((advice.alpha - 0.16).abs() < 1e-6);
        let advice = decide(gray, 0.0, true);
        assert_eq!(advice.rgb, (255, 255, 255));
        assert!((advice.alpha - 0.16).abs() < 1e-6);
    }

    #[test]
    fn ring_points_stay_outside_island_within_band() {
        let (w, h, margin, distance) = (184.0, 84.0, 8.0, 6.0);
        let points = ring_points(w, h, margin, distance);
        assert_eq!(points.len(), 12);
        for (x, y) in points {
            // 全部落在岛矩形之外、捕获区域之内。
            let outside = x < margin || x > margin + w || y < margin || y > margin + h;
            assert!(outside, "采样点 ({x},{y}) 落入岛体");
            assert!(x >= 0.0 && x <= w + 2.0 * margin);
            assert!(y >= 0.0 && y <= h + 2.0 * margin);
            // 到岛边界距离在 4–8px 环带内。
            let dx = (margin - x).max(x - (margin + w)).max(0.0);
            let dy = (margin - y).max(y - (margin + h)).max(0.0);
            let dist = (dx * dx + dy * dy).sqrt();
            assert!(
                (4.0..=8.0).contains(&dist),
                "采样点 ({x},{y}) 距离 {dist} 超出环带"
            );
        }
    }

    #[test]
    fn median_ring_luminance_avoids_island_pixels() {
        // 岛 184×84 位于 (8,8) 填白、岛外填黑：中位数为 0 证明采样避开岛体，无自反馈。
        let img = RgbaImage::from_fn(200, 100, |x, y| {
            if (8..192).contains(&x) && (8..92).contains(&y) {
                Rgba([255, 255, 255, 255])
            } else {
                Rgba([0, 0, 0, 255])
            }
        });
        assert_eq!(median_ring_luminance(&img, 184.0, 84.0, 8.0, 6.0), 0.0);
        // 全白图中位数应为 1。
        let white = RgbaImage::from_fn(200, 100, |_, _| Rgba([255, 255, 255, 255]));
        assert!((median_ring_luminance(&white, 184.0, 84.0, 8.0, 6.0) - 1.0).abs() < 1e-4);
    }

    /// 真实屏幕 GDI 冒烟：验证 capture_region 与 advise 的截屏链路在本机可用。
    /// 运行：cargo test --manifest-path src-tauri/Cargo.toml contrast_gdi_smoke -- --ignored
    #[test]
    #[cfg(windows)]
    #[ignore = "需要真实屏幕；手动运行验证 GDI 采样链路"]
    fn contrast_gdi_smoke() {
        let img = super::super::screenshot::capture_region(0, 0, 32, 32)
            .expect("GDI 截取 32×32 区域失败");
        assert_eq!((img.width(), img.height()), (32, 32));
        let advice = advise(
            crate::shared::geometry::Rect {
                x: 100.0,
                y: 100.0,
                width: 200.0,
                height: 60.0,
            },
            1.0,
            0.0,
            true,
        );
        assert!(
            advice.alpha == 0.16 || advice.alpha == 0.45,
            "alpha 应为默认 0.16 或增强 0.45，实际 {}",
            advice.alpha
        );
    }
}

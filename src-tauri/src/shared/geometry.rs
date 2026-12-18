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

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub fn centered(center: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            x: (center - width / 2.0).round(),
            y: y.round(),
            width: width.round(),
            height: height.round(),
        }
    }
}

/// 按形态、界面状态尺寸和用户缩放计算原生窗口。
/// pill（灵动岛胶囊）形态下横条类状态收窄，贴近真机灵动岛的胶囊比例。
pub fn state_size(mode: &str, scale: f64, shape: &str) -> Option<(f64, f64)> {
    let (width, height) = match mode {
        "collapse" => (260., 42.),
        "expand" | "expand-lyrics-translation" => (500., 60.),
        "expand-notification" => (500., 88.),
        "expand-lyrics" => (500., 42.),
        "expand-full" => (860., 150.),
        "expand-settings" => (860., 400.),
        _ => return None,
    };
    let (width, height) = match (shape, mode) {
        // pill 形态下通知卡宽度恢复 420、高度减半到 44，CLI 状态条保持 420×42。
        ("pill", "expand-notification") => (420., 44.),
        ("pill", "expand-lyrics") => (420., height),
        _ => (width, height),
    };
    Some((
        (width * scale / 100.0).round(),
        (height * scale / 100.0).round(),
    ))
}

/// minimal 分离角标的单侧槽位宽度（角标 34 + 间距 10）。
pub const DETACHED_SLOT_WIDTH: f64 = 44.;

/// 在状态尺寸基础上为分离角标预留对称双槽：岛体恒居中，仅一个角标时左槽留空。
pub fn state_size_with_detached(
    mode: &str,
    scale: f64,
    shape: &str,
    detached: u32,
) -> Option<(f64, f64)> {
    let (width, height) = state_size(mode, scale, shape)?;
    if detached == 0 {
        return Some((width, height));
    }
    let extra = (2. * DETACHED_SLOT_WIDTH * scale / 100.).round();
    Some((width + extra, height))
}

/// Keep backing width stable while the renderer springs between visible sizes.
pub fn backing_rect(target: Rect, backing_width: f64) -> Rect {
    let width = backing_width.max(target.width);
    Rect {
        x: (target.x - (width - target.width) / 2.0).round(),
        width,
        ..target
    }
}

pub fn menu_rect(anchor: Point, area: Rect, height: f64) -> Rect {
    let width = 272.0_f64.min(area.width);
    let height = height.min(area.height);
    let x = if anchor.x + width <= area.x + area.width {
        anchor.x
    } else {
        anchor.x - width
    };
    let y = if anchor.y + height <= area.y + area.height {
        anchor.y
    } else {
        anchor.y - height
    };
    Rect {
        x: x.clamp(area.x, area.x + area.width - width),
        y: y.clamp(area.y, area.y + area.height - height),
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scale_matches_shared_renderer_dimensions() {
        assert_eq!(state_size("expand-settings", 125., "notch"), Some((1075., 500.)));
        assert_eq!(state_size("collapse", 50., "notch"), Some((130., 21.)));
        assert_eq!(state_size("collapse", 125., "notch"), Some((325., 53.)));
        assert_eq!(state_size("untrusted", 100., "notch"), None);
    }

    #[test]
    fn pill_shape_narrows_bar_like_states() {
        // pill 形态下 CLI 状态条保持 420×42，通知卡 420×44（高度减半），其余状态与 notch 一致。
        assert_eq!(state_size("expand-lyrics", 100., "pill"), Some((420., 42.)));
        assert_eq!(state_size("expand-notification", 100., "pill"), Some((420., 44.)));
        assert_eq!(state_size("expand-lyrics", 100., "notch"), Some((500., 42.)));
        assert_eq!(state_size("expand-notification", 100., "notch"), Some((500., 88.)));
        assert_eq!(state_size("collapse", 100., "pill"), Some((260., 42.)));
        assert_eq!(state_size("expand-full", 100., "pill"), Some((860., 150.)));
    }
    #[test]
    fn detached_slots_widen_symmetrically_and_scale() {
        // 0 个角标时与 state_size 完全一致；1/2 个角标都预留对称双槽，岛体保持居中。
        assert_eq!(
            state_size_with_detached("collapse", 100., "notch", 0),
            state_size("collapse", 100., "notch")
        );
        assert_eq!(
            state_size_with_detached("collapse", 100., "notch", 1),
            Some((348., 42.))
        );
        assert_eq!(
            state_size_with_detached("collapse", 100., "notch", 2),
            Some((348., 42.))
        );
        assert_eq!(
            state_size_with_detached("collapse", 125., "notch", 2),
            Some((435., 53.))
        );
        assert_eq!(
            state_size_with_detached("expand-notification", 100., "pill", 1),
            Some((508., 44.))
        );
        assert_eq!(state_size_with_detached("untrusted", 100., "notch", 2), None);
    }

    #[test]
    fn shrinking_retains_center_and_backing_width() {
        let target = Rect::centered(-960., 0., 260., 42.);
        let backing = backing_rect(target, 860.);
        assert_eq!(backing.x + backing.width / 2., -960.);
        assert_eq!((backing.width - target.width) / 2., 300.);
    }
    #[test]
    fn tray_flips_and_clamps_on_negative_origin_display() {
        let area = Rect {
            x: -1920.,
            y: -1080.,
            width: 1920.,
            height: 1040.,
        };
        let rect = menu_rect(Point { x: -5., y: -45. }, area, 373.);
        assert_eq!(
            rect,
            Rect {
                x: -277.,
                y: -418.,
                width: 272.,
                height: 373.
            }
        );
    }
}

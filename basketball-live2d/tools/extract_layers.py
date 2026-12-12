#!/usr/bin/env python3
"""
Extract 16 high-resolution Live2D transparent PNG layers + manifest.json
from the aligned hybrid source textures (864x1152).
"""
import json
import math
import os
from collections import deque
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

BASE_BRAIN = "/Users/liuxiaofei/.gemini/antigravity/brain/00ff8497-3c22-4c6e-a590-f9da51825341"
OUT_ROOT = "/Users/liuxiaofei/.gemini/antigravity/scratch/basketball-live2d"
LAYERS_DIR = os.path.join(OUT_ROOT, "layers")
SCRATCH_DIR = os.path.join(BASE_BRAIN, "scratch")
os.makedirs(LAYERS_DIR, exist_ok=True)
os.makedirs(SCRATCH_DIR, exist_ok=True)


def shift_image(arr: np.ndarray, dx: int, dy: int, fill=255) -> np.ndarray:
    """Shift image so out[y, x] = arr[y + dy, x + dx]."""
    H, W = arr.shape[:2]
    out = np.full_like(arr, fill)
    src_y0 = max(0, dy)
    src_y1 = min(H, H + dy)
    src_x0 = max(0, dx)
    src_x1 = min(W, W + dx)
    dst_y0 = max(0, -dy)
    dst_y1 = dst_y0 + (src_y1 - src_y0)
    dst_x0 = max(0, -dx)
    dst_x1 = dst_x0 + (src_x1 - src_x0)
    out[dst_y0:dst_y1, dst_x0:dst_x1] = arr[src_y0:src_y1, src_x0:src_x1]
    return out


def blur_mask(mask_f: np.ndarray, radius: float) -> np.ndarray:
    im = Image.fromarray(np.clip(mask_f * 255.0, 0, 255).astype(np.uint8), mode="L")
    if radius > 0:
        im = im.filter(ImageFilter.GaussianBlur(radius=radius))
    return np.array(im, dtype=np.float32) / 255.0


def dilate_mask(mask_bool: np.ndarray, iterations: int = 1) -> np.ndarray:
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    for _ in range(iterations):
        im = im.filter(ImageFilter.MaxFilter(3))
    return np.array(im) > 127


def erode_mask(mask_bool: np.ndarray, iterations: int = 1) -> np.ndarray:
    im = Image.fromarray((mask_bool.astype(np.uint8) * 255), mode="L")
    for _ in range(iterations):
        im = im.filter(ImageFilter.MinFilter(3))
    return np.array(im) > 127


def flood_fill_bg(rgb: np.ndarray, thresh: float = 240.0) -> np.ndarray:
    """Flood-fill near-white background starting from image borders."""
    H, W, _ = rgb.shape
    lum = rgb.mean(axis=2)
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    is_white = (lum > thresh) & (sat < 16)
    bg = np.zeros((H, W), dtype=bool)
    q = deque()
    for x in range(W):
        if is_white[0, x]:
            bg[0, x] = True
            q.append((0, x))
        if is_white[H - 1, x]:
            bg[H - 1, x] = True
            q.append((H - 1, x))
    for y in range(H):
        if is_white[y, 0] and not bg[y, 0]:
            bg[y, 0] = True
            q.append((y, 0))
        if is_white[y, W - 1] and not bg[y, W - 1]:
            bg[y, W - 1] = True
            q.append((y, W - 1))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < H and 0 <= nx < W and not bg[ny, nx] and is_white[ny, nx]:
                bg[ny, nx] = True
                q.append((ny, nx))
    return bg


def compute_fg_alpha_and_decontam(rgb: np.ndarray):
    """
    Remove pure white studio background with smooth anti-aliased edge
    and white-halo color decontamination.
    """
    H, W, _ = rgb.shape
    # Floor shadow is faint grey under y=1025; exclude faint shadow from solid body
    # Body pixels have lum < 235 OR noticeable color saturation (yellow/olive/orange)
    bg_hard = flood_fill_bg(rgb, thresh=232.0)
    # In the floor region (y >= 1030), also treat soft grey shadow (lum > 180 and low sat) as bg
    lum = rgb.mean(axis=2)
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    yy = np.arange(H)[:, None]
    floor_shadow = (yy >= 1020) & (lum > 140) & (sat < 22)
    # Keep actual grey pants above y=1060 except where disconnected from pants;
    # feet are strongly olive (sat > 30) or very dark (lum < 120)
    bg_seed = bg_hard | ((yy >= 1055) & (lum > 135) & (sat < 20))
    # Also flood-fill floor shadow from bottom with lower threshold
    is_floor_bg = (lum > 205) & (sat < 16)
    bg = bg_seed.copy()
    q = deque(zip(*np.where(bg_hard)))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < H and 0 <= nx < W and not bg[ny, nx]:
                if (ny >= 1015 and is_floor_bg[ny, nx]) or (lum[ny, nx] > 243 and sat[ny, nx] < 12):
                    bg[ny, nx] = True
                    q.append((ny, nx))

    fg = ~bg
    # Soft boundary band (2px around fg edge)
    fg_eroded = erode_mask(fg, 2)
    fg_dilated = dilate_mask(fg, 2)
    band = fg_dilated & (~fg_eroded)

    alpha = fg.astype(np.float32)
    # Estimate true fractional alpha in boundary band via distance from white
    # For pixels in band, compute local interior RGB average via blurred interior
    fg_rgb = rgb.copy()
    fg_rgb[~fg_eroded] = 0.0
    w_int = fg_eroded.astype(np.float32)
    # Smooth interior color outward into band
    num = np.stack([blur_mask(fg_rgb[:, :, c] / 255.0, 3.0) * 255.0 for c in range(3)], axis=2)
    den = blur_mask(w_int, 3.0)[:, :, None]
    local_fg = np.where(den > 1e-4, num / np.maximum(den, 1e-4), rgb)

    # Along band: pixel = alpha * local_fg + (1 - alpha) * 255
    # => alpha = dot(255 - pixel, 255 - local_fg) / ||255 - local_fg||^2
    v_obs = 255.0 - rgb
    v_fg = 255.0 - local_fg
    denom = np.sum(v_fg * v_fg, axis=2)
    est_a = np.where(denom > 25.0, np.sum(v_obs * v_fg, axis=2) / np.maximum(denom, 25.0), alpha)
    est_a = np.clip(est_a, 0.0, 1.0)
    # Zero out outside dilated fg
    alpha = np.where(band, est_a, alpha)
    alpha = np.where(fg_eroded, 1.0, alpha)
    alpha = np.where(~fg_dilated, 0.0, alpha)

    # Decontaminate RGB in band so semi-transparent pixels carry pure foreground color
    decontam = np.where(band[:, :, None], local_fg, rgb)
    return decontam, alpha


def keep_largest_cc(mask: np.ndarray) -> np.ndarray:
    """Keep largest connected component of boolean mask."""
    H, W = mask.shape
    visited = np.zeros((H, W), dtype=bool)
    best_pixels = []
    ys, xs = np.where(mask)
    for y0, x0 in zip(ys, xs):
        if visited[y0, x0]:
            continue
        comp = []
        q = deque([(y0, x0)])
        visited[y0, x0] = True
        while q:
            y, x = q.popleft()
            comp.append((y, x))
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < H and 0 <= nx < W and mask[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))
        if len(comp) > len(best_pixels):
            best_pixels = comp
    out = np.zeros((H, W), dtype=bool)
    if best_pixels:
        by, bx = zip(*best_pixels)
        out[by, bx] = True
    return out


def make_polygon_mask(H: int, W: int, pts) -> np.ndarray:
    im = Image.new("L", (W, H), 0)
    ImageDraw.Draw(im).polygon(pts, fill=255)
    return np.array(im, dtype=np.float32) / 255.0


def save_layer(name: str, rgb: np.ndarray, alpha: np.ndarray, pivot: tuple, z_index: int,
               group: str, description: str, pad: int = 8, meta_extra: dict = None):
    H, W = alpha.shape
    a = np.clip(alpha, 0.0, 1.0)
    nz = a > 0.008
    if not np.any(nz):
        raise RuntimeError(f"Layer {name} is empty!")
    ys, xs = np.where(nz)
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(W, int(xs.max()) + pad + 1)
    y1 = min(H, int(ys.max()) + pad + 1)

    crop_rgb = np.clip(rgb[y0:y1, x0:x1], 0, 255).astype(np.uint8)
    crop_a = np.clip(a[y0:y1, x0:x1] * 255.0, 0, 255).astype(np.uint8)
    rgba = np.dstack([crop_rgb, crop_a])
    fname = f"{name}.png"
    Image.fromarray(rgba, mode="RGBA").save(os.path.join(LAYERS_DIR, fname), optimize=True)

    entry = {
        "id": name,
        "file": f"layers/{fname}",
        "zIndex": z_index,
        "group": group,
        "description": description,
        "x": x0,
        "y": y0,
        "width": x1 - x0,
        "height": y1 - y0,
        "pivotX": float(pivot[0]),
        "pivotY": float(pivot[1]),
    }
    if meta_extra:
        entry.update(meta_extra)
    print(f"  [Layer {z_index:02d}] {fname:26s} bbox=({x0},{y0},{x1-x0}x{y1-y0}) pivot={pivot}")
    return entry, rgba, (x0, y0, x1, y1)


def main():
    print("Loading aligned 864x1152 master textures...")
    raw_face = np.array(Image.open(f"{BASE_BRAIN}/inpaint_face_1797090034118.jpg").convert("RGB"), dtype=np.float32)
    raw_torso = np.array(Image.open(f"{BASE_BRAIN}/inpaint_torso_1797090049788.jpg").convert("RGB"), dtype=np.float32)
    raw_ball = np.array(Image.open(f"{BASE_BRAIN}/inpaint_basketball_1797090033931.jpg").convert("RGB"), dtype=np.float32)

    H, W, _ = raw_face.shape
    # Align torso (dx=-1) and ball (dx=+12) to face coordinate space
    img_face = raw_face
    img_torso = shift_image(raw_torso, dx=-1, dy=0, fill=255)
    img_ball = shift_image(raw_ball, dx=12, dy=0, fill=255)

    # Verify alignment error on pants region
    err_t = np.mean(np.abs(img_face[720:1020, 200:650] - img_torso[720:1020, 200:650]))
    err_b = np.mean(np.abs(img_face[720:1020, 200:650] - img_ball[720:1020, 200:650]))
    print(f"Post-alignment MAE (pants): torso={err_t:.2f}, ball={err_b:.2f}")

    # Foreground matte & decontaminated RGB for each source
    rgb_face, alpha_face = compute_fg_alpha_and_decontam(img_face)
    rgb_torso, alpha_torso = compute_fg_alpha_and_decontam(img_torso)
    rgb_ball, alpha_ball = compute_fg_alpha_and_decontam(img_ball)

    yy, xx = np.mgrid[0:H, 0:W]
    manifest_layers = []
    full_layers_for_check = []

    # =========================================================================
    # 00. GROUND SHADOW (soft studio shadow beneath both feet)
    # =========================================================================
    # Build ultra-clean elliptical studio contact shadows matched to the real shadow intensity
    shadow_a = np.zeros((H, W), dtype=np.float32)
    # Left foot shadow ellipse
    d_l = ((xx - 295.0) / 138.0) ** 2 + ((yy - 1072.0) / 28.0) ** 2
    s_l = np.exp(-d_l * 2.2) * 0.24
    # Right foot shadow ellipse
    d_r = ((xx - 485.0) / 132.0) ** 2 + ((yy - 1106.0) / 29.0) ** 2
    s_r = np.exp(-d_r * 2.1) * 0.27
    # Soft broader ambient occlusion floor glow
    d_amb = ((xx - 395.0) / 255.0) ** 2 + ((yy - 1090.0) / 48.0) ** 2
    s_amb = np.exp(-d_amb * 1.8) * 0.09
    shadow_a = np.clip(np.maximum(s_l, s_r) + s_amb, 0.0, 0.34)
    shadow_a = np.where(shadow_a < 0.004, 0.0, shadow_a)
    shadow_rgb = np.full((H, W, 3), 38.0, dtype=np.float32)
    shadow_rgb[:, :, 0] = 44.0
    shadow_rgb[:, :, 1] = 40.0
    shadow_rgb[:, :, 2] = 36.0
    manifest_layers.append(save_layer(
        "00_ground_shadow", shadow_rgb, shadow_a,
        pivot=(395, 1088), z_index=0, group="environment",
        description="地面柔光棚拍接触阴影"
    )[0])
    full_layers_for_check.append((shadow_rgb, shadow_a))

    # =========================================================================
    # Color helper maps on rgb_torso / rgb_face
    # =========================================================================
    R_t, G_t, B_t = rgb_torso[:, :, 0], rgb_torso[:, :, 1], rgb_torso[:, :, 2]
    lum_t = (R_t + G_t + B_t) / 3.0

    # =========================================================================
    # 01 & 02. FEET (olive-green webbed feet, extended slightly upward into cuffs)
    # =========================================================================
    # Olive-green foot pixels: warm olive tone (R > B + 16 or very dark shadow under sole)
    foot_color = ((R_t - B_t > 14) & (G_t - B_t > 8)) | ((lum_t < 72) & (yy > 1030))
    foot_all = foot_color & (alpha_torso > 0.05) & (yy > 1005) & (yy < 1135)

    foot_left_mask = keep_largest_cc(foot_all & (xx < 395) & (yy < 1098))
    foot_right_mask = keep_largest_cc(foot_all & (xx >= 380) & (yy > 1040))

    def build_foot_layer(mask_bool, pants_mask, min_ankle_x, ankle_extend_px=16):
        # Extend ONLY the hidden ankle edge directly under the pant cuff!
        rgb_out = rgb_torso.copy()
        a_out = np.where(mask_bool, alpha_torso, 0.0)
        ys_m, xs_m = np.where(mask_bool)
        for x in range(max(int(xs_m.min()), min_ankle_x), int(xs_m.max()) + 1):
            col_ys = np.where(mask_bool[:, x])[0]
            if len(col_ys) < 6:
                continue
            top_y = int(col_ys.min())
            if top_y >= 10 and np.any(pants_mask[max(0, top_y - 10):top_y + 2, x]):
                sample_y = min(H - 1, top_y + 5)
                col_color = rgb_torso[sample_y, x]
                for dy in range(1, ankle_extend_px + 1):
                    ny = top_y - dy
                    if ny >= 0:
                        rgb_out[ny, x] = col_color * (1.0 - 0.015 * dy)
                        a_out[ny, x] = max(a_out[ny, x], 1.0 if dy <= ankle_extend_px - 4 else (ankle_extend_px + 1 - dy) / 5.0)
        pants_near = dilate_mask(pants_mask, 3)
        inner_soft = blur_mask(a_out, 0.8)
        a_final = np.where(pants_near, inner_soft, np.where(mask_bool, alpha_torso, 0.0))
        return rgb_out, np.clip(a_final, 0.0, 1.0)

    # Compute pants first so build_foot_layer knows exact ankle-cuff contact!
    sat_t = rgb_torso.max(axis=2) - rgb_torso.min(axis=2)
    is_grey_fabric = (lum_t > 62) & (sat_t < 26) & (alpha_torso > 0.05) & (yy > 505) & (yy < 1075)
    waist_line_pts = [
        (0, 585), (170, 588), (210, 622), (275, 636), (365, 632),
        (450, 606), (550, 566), (645, 510), (720, 495), (W, 495),
        (W, H), (0, H)
    ]
    below_waist = make_polygon_mask(H, W, waist_line_pts) > 0.5
    not_feet = ~(foot_left_mask | foot_right_mask)
    pants_seed = is_grey_fabric & below_waist & not_feet
    pants_bool = keep_largest_cc(pants_seed)
    inv_p = ~pants_bool
    ext_p = np.zeros((H, W), dtype=bool)
    q = deque([(0, 0), (0, W - 1), (H - 1, 0), (H - 1, W - 1)])
    for sy, sx in q:
        ext_p[sy, sx] = True
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < H and 0 <= nx < W and not ext_p[ny, nx] and inv_p[ny, nx]:
                ext_p[ny, nx] = True
                q.append((ny, nx))
    pants_filled = (~ext_p) & not_feet

    fl_rgb, fl_a = build_foot_layer(foot_left_mask, pants_filled, 260, 16)
    fr_rgb, fr_a = build_foot_layer(foot_right_mask, pants_filled, 445, 16)

    manifest_layers.append(save_layer(
        "01_foot_left", fl_rgb, fl_a,
        pivot=(320, 1026), z_index=1, group="lower_body",
        description="左脚（远景橄榄绿脚掌）"
    )[0])
    full_layers_for_check.append((fl_rgb, fl_a))

    manifest_layers.append(save_layer(
        "02_foot_right", fr_rgb, fr_a,
        pivot=(495, 1062), z_index=2, group="lower_body",
        description="右脚（前景橄榄绿脚掌）"
    )[0])
    full_layers_for_check.append((fr_rgb, fr_a))

    # =========================================================================
    # 03. PANTS (grey pleated trousers from aligned_torso, clean waistband)
    # =========================================================================

    # Compute smooth pants alpha: outer contour uses alpha_torso, top waist seam feathered slightly + extended 10px upward behind torso
    pants_rgb = rgb_torso.copy()
    pants_a = np.where(pants_filled, alpha_torso, 0.0)
    # Extend waistband 10px up behind black sweater so breathing never shows a white crack
    ys_p, xs_p = np.where(pants_filled)
    for x in range(int(xs_p.min()) + 4, int(xs_p.max()) - 4):
        col_ys = np.where(pants_filled[:, x])[0]
        if len(col_ys) < 20:
            continue
        top_y = int(col_ys.min())
        if top_y < 660:
            sample_rgb = rgb_torso[min(H - 1, top_y + 4), x]
            for dy in range(1, 12):
                ny = top_y - dy
                if ny >= 0 and pants_a[ny, x] < 0.99:
                    pants_rgb[ny, x] = sample_rgb * (1.0 - 0.02 * dy)
                    pants_a[ny, x] = max(pants_a[ny, x], 1.0 if dy <= 8 else (12 - dy) / 4.0)

    # Smooth the internal cut boundary against the feet
    foot_border = dilate_mask(foot_left_mask | foot_right_mask, 3)
    pants_a_soft = blur_mask(pants_a, 0.8)
    pants_a = np.where(foot_border, pants_a_soft, pants_a)

    manifest_layers.append(save_layer(
        "03_pants", pants_rgb, pants_a,
        pivot=(415, 650), z_index=3, group="lower_body",
        description="灰色宽松褶皱西裤"
    )[0])
    full_layers_for_check.append((pants_rgb, pants_a))

    # =========================================================================
    # 04. HEAD (yellow clay head + extended neck behind collar, from img_face)
    # =========================================================================
    R_f, G_f, B_f = rgb_face[:, :, 0], rgb_face[:, :, 1], rgb_face[:, :, 2]
    lum_f = (R_f + G_f + B_f) / 3.0
    # Yellow skin + green eyes in top region (y < 290):
    # Black turtleneck collar has lum < 68, while yellow head has R > 150, G > 110 (or green eye G > 90)
    is_head_color = ((R_f > 115) & (G_f > 95) & (R_f + G_f - 2 * B_f > 55)) | ((G_f > 85) & (G_f - B_f > 18))
    head_bool = keep_largest_cc(is_head_color & (alpha_face > 0.05) & (yy < 300) & (xx > 235) & (xx < 560))

    # Build clean head RGB and extend yellow neck downward by 48px behind the black turtleneck collar!
    head_rgb = rgb_face.copy()
    head_a = np.where(head_bool, alpha_face, 0.0)

    # Also locate both green eyes cleanly on img_face (sage green: G > R - 18 and G > B + 20, or distinct hue)
    # Wait: yellow skin has R >> G (R ~ 245, G ~ 195, B ~ 55 -> R - G ~ 50).
    # Green eye sclera has G > R (R ~ 125, G ~ 160, B ~ 95 -> G - R > -5)!
    is_green_eye = ((G_f - R_f) > -10) & ((G_f - B_f) > 15) & (lum_f > 55) & head_bool & (yy > 85) & (yy < 165)
    eye_left_bool = keep_largest_cc(is_green_eye & (xx < 305))
    eye_right_bool = keep_largest_cc(is_green_eye & (xx >= 310))

    # Check dark eye rim around each green eye (ambient occlusion rim belongs to eye socket / eye white)
    # Slightly expand eye mask by 1px and feather for buttery blend
    eye_left_a = blur_mask(dilate_mask(eye_left_bool, 1).astype(np.float32), 0.7) * head_a
    eye_right_a = blur_mask(dilate_mask(eye_right_bool, 1).astype(np.float32), 0.7) * head_a

    # Extend yellow neck downward ONLY inside the black turtleneck collar (never outside left chin!)
    ys_h, xs_h = np.where(head_bool)
    neck_extend = 44
    # Collar interior horizontal range on img_face: x in [312..526] where black turtleneck sits directly below!
    for x in range(310, 526):
        col_ys = np.where(head_bool[:, x])[0]
        if len(col_ys) < 10:
            continue
        bot_y = int(col_ys.max())
        # Verify black turtleneck sweater actually exists directly below bot_y at this column!
        if bot_y >= 225 and bot_y + 12 < H and np.mean(lum_f[bot_y + 3:bot_y + 12, x]) < 75 and alpha_face[bot_y + 8, x] > 0.8:
            sy = max(0, bot_y - 6)
            col_c = rgb_face[sy, x].copy()
            # Taper alpha horizontally near left/right collar edges so neck stays tucked strictly inside collar
            edge_taper = min(1.0, (x - 310) / 10.0, (526 - x) / 10.0)
            for dy in range(0, neck_extend):
                ny = bot_y - 2 + dy
                if 0 <= ny < H:
                    shade = max(0.76, 1.0 - dy * 0.005)
                    if dy < 3:
                        t = dy / 3.0
                        head_rgb[ny, x] = head_rgb[ny, x] * (1 - t) + (col_c * shade) * t
                    else:
                        head_rgb[ny, x] = col_c * shade
                    fa = (1.0 if dy < neck_extend - 6 else (neck_extend - dy) / 6.0) * edge_taper
                    head_a[ny, x] = max(head_a[ny, x], fa)

    # Also smooth the neck side edges slightly for the extended section
    # Find left & right neck boundaries at bot_y to taper nicely
    manifest_layers.append(save_layer(
        "04_head", head_rgb, head_a,
        pivot=(398, 245), z_index=4, group="head",
        description="黄色哑光头部与颈部底图（含延伸颈部，无瞳孔与嘴线）"
    )[0])
    full_layers_for_check.append((head_rgb, head_a))

    # =========================================================================
    # 05 & 06. EYE WHITES (clean 3D-shaded sage-green eyeballs from img_face)
    # =========================================================================
    el_ys, el_xs = np.where(eye_left_bool)
    er_ys, er_xs = np.where(eye_right_bool)
    el_center = (float(el_xs.mean()), float(el_ys.mean()))
    er_center = (float(er_xs.mean()), float(er_ys.mean()))
    print(f"  Eye left center={el_center}, size=({el_xs.max()-el_xs.min()}x{el_ys.max()-el_ys.min()})")
    print(f"  Eye right center={er_center}, size=({er_xs.max()-er_xs.min()}x{er_ys.max()-er_ys.min()})")

    manifest_layers.append(save_layer(
        "05_eye_left_white", rgb_face, eye_left_a,
        pivot=el_center, z_index=5, group="eyes",
        description="左眼绿色眼白（无瞳孔3D立体底色）",
        meta_extra={"eyeCenter": list(el_center), "eyeRadiusX": float((el_xs.max()-el_xs.min())/2), "eyeRadiusY": float((el_ys.max()-el_ys.min())/2)}
    )[0])
    full_layers_for_check.append((rgb_face, eye_left_a))

    manifest_layers.append(save_layer(
        "06_eye_right_white", rgb_face, eye_right_a,
        pivot=er_center, z_index=6, group="eyes",
        description="右眼绿色眼白（无瞳孔3D立体底色）",
        meta_extra={"eyeCenter": list(er_center), "eyeRadiusX": float((er_xs.max()-er_xs.min())/2), "eyeRadiusY": float((er_ys.max()-er_ys.min())/2)}
    )[0])
    full_layers_for_check.append((rgb_face, eye_right_a))

    # =========================================================================
    # 07 & 08. PUPILS (exact glossy dark pupils extracted via diff img_face - img_torso)
    # =========================================================================
    diff_eye = np.maximum(0.0, lum_f - lum_t)
    # Left pupil: strictly inside eye_left_bool AND actually dark black on img_torso (no left-contour ghost!)
    pl_zone = eye_left_bool
    pl_dark = np.where(pl_zone, np.clip((68.0 - lum_t) / 42.0, 0.0, 1.0), 0.0)
    pl_cc = dilate_mask(keep_largest_cc(pl_dark > 0.35), 1) & pl_zone
    pl_a = blur_mask(np.where(pl_cc, pl_dark, 0.0), 0.5)
    pl_ys, pl_xs = np.where(pl_a > 0.3)
    pl_center = (float(pl_xs.mean()), float(pl_ys.mean()))

    pr_zone = eye_right_bool
    pr_dark = np.where(pr_zone, np.clip((68.0 - lum_t) / 42.0, 0.0, 1.0), 0.0)
    pr_cc = dilate_mask(keep_largest_cc(pr_dark > 0.35), 1) & pr_zone
    pr_a = blur_mask(np.where(pr_cc, pr_dark, 0.0), 0.5)
    pr_ys, pr_xs = np.where(pr_a > 0.3)
    pr_center = (float(pr_xs.mean()), float(pr_ys.mean()))

    # Preserve exact dark glossy pupil + subtle catchlight from img_torso!
    # Notice catchlight is bright inside the dark pupil, so fill interior of pupil mask so catchlight isn't punched out!
    def fill_pupil_interior(a_map):
        core = a_map > 0.35
        # Convex / flood-fill holes inside pupil
        inv = ~core
        ext = np.zeros_like(core)
        q = deque([(0, 0)])
        ext[0, 0] = True
        while q:
            y, x = q.popleft()
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < H and 0 <= nx < W and not ext[ny, nx] and inv[ny, nx]:
                    ext[ny, nx] = True
                    q.append((ny, nx))
        filled = ~ext
        return np.where(filled, np.maximum(a_map, 0.98), a_map)

    pl_a = fill_pupil_interior(pl_a)
    pr_a = fill_pupil_interior(pr_a)

    # Decontaminate pupil edge against green sclera so moving pupils carry zero green halo
    pl_rgb = np.where((pl_a > 0.7)[:, :, None], rgb_torso, rgb_torso * 0.25)
    pr_rgb = np.where((pr_a > 0.7)[:, :, None], rgb_torso, rgb_torso * 0.25)

    manifest_layers.append(save_layer(
        "07_pupil_left", pl_rgb, pl_a,
        pivot=pl_center, z_index=7, group="eyes",
        description="左眼黑瞳孔（含原图微高光，支持视线追踪）",
        meta_extra={"clipTo": "05_eye_left_white", "restOffset": [pl_center[0] - el_center[0], pl_center[1] - el_center[1]]}
    )[0])
    full_layers_for_check.append((pl_rgb, pl_a))

    manifest_layers.append(save_layer(
        "08_pupil_right", pr_rgb, pr_a,
        pivot=pr_center, z_index=8, group="eyes",
        description="右眼黑瞳孔（含原图微高光，支持视线追踪）",
        meta_extra={"clipTo": "06_eye_right_white", "restOffset": [pr_center[0] - er_center[0], pr_center[1] - er_center[1]]}
    )[0])
    full_layers_for_check.append((pr_rgb, pr_a))

    # =========================================================================
    # 09 & 10. EYELIDS (yellow matte 3D-shaded eyelids matching surrounding clay skin)
    # =========================================================================
    def build_eyelid_layer(eye_bool, eye_a, center, is_left=False):
        ey, ex = np.where(eye_bool)
        cy, cx = center[1], center[0]
        rx = (ex.max() - ex.min()) / 2.0 + 3.0
        ry = (ey.max() - ey.min()) / 2.0 + 3.0

        # Sample surrounding yellow skin color just above and beside the eye
        ring = dilate_mask(eye_bool, 10) & (~dilate_mask(eye_bool, 3)) & head_bool & (~eye_left_bool) & (~eye_right_bool)
        ry_pts, rx_pts = np.where(ring)
        # Fit linear color plane (R,G,B) = a*x + b*y + c to match the exact 3D clay light gradient!
        A_mat = np.column_stack([rx_pts, ry_pts, np.ones_like(rx_pts)])
        lid_rgb = np.zeros((H, W, 3), dtype=np.float32)
        for c in range(3):
            vals = rgb_face[ry_pts, rx_pts, c]
            coef, _, _, _ = np.linalg.lstsq(A_mat, vals, rcond=None)
            lid_rgb[:, :, c] = coef[0] * xx + coef[1] * yy + coef[2]

        # Add subtle spherical dome highlight & soft dark eyelid lash-crease rim at the bottom!
        nx = (xx - cx) / max(rx, 1.0)
        ny = (yy - cy) / max(ry, 1.0)
        # Dome shading matching upper-left studio light
        dome = 1.0 + 0.06 * (-0.3 * nx - 0.5 * ny) - 0.08 * np.clip(ny, 0, 1) ** 2
        lid_rgb = np.clip(lid_rgb * dome[:, :, None], 0, 255)

        # Bottom eyelid crease line (gentle warm brownish-olive shadow line along bottom curve of eye)
        # Shape covers the full eye socket (so in WebGL we slide/squash it downward from top edge to blink!)
        dist_ell = nx * nx + ny * ny
        lid_mask = np.clip((1.06 - dist_ell) / 0.14, 0.0, 1.0) * head_a
        # Add subtle crease rim near ny in [0.72, 0.96]
        crease = np.exp(-((ny - 0.86) / 0.12) ** 2) * np.clip(1.0 - 0.35 * nx * nx, 0, 1)
        lid_rgb = lid_rgb * (1.0 - 0.34 * crease[:, :, None])
        return lid_rgb, lid_mask

    lid_l_rgb, lid_l_a = build_eyelid_layer(eye_left_bool, eye_left_a, el_center, is_left=True)
    lid_r_rgb, lid_r_a = build_eyelid_layer(eye_right_bool, eye_right_a, er_center, is_left=False)

    manifest_layers.append(save_layer(
        "09_eyelid_left", lid_l_rgb, lid_l_a,
        pivot=(el_center[0], el_ys.min()), z_index=9, group="eyes",
        description="左眼哑光眼皮（支持自动眨眼与摸头眯眼）",
        meta_extra={"clipTo": "05_eye_left_white", "defaultVisible": False}
    )[0])
    manifest_layers.append(save_layer(
        "10_eyelid_right", lid_r_rgb, lid_r_a,
        pivot=(er_center[0], er_ys.min()), z_index=10, group="eyes",
        description="右眼哑光眼皮（支持自动眨眼与摸头眯眼）",
        meta_extra={"clipTo": "06_eye_right_white", "defaultVisible": False}
    )[0])

    # =========================================================================
    # 11. MOUTH (exact 3D shaded mouth line extracted via diff img_face - img_torso)
    # =========================================================================
    mouth_roi = (xx >= 265) & (xx <= 345) & (yy >= 165) & (yy <= 200) & head_bool
    mouth_diff = np.where(mouth_roi, np.linalg.norm(rgb_face - rgb_torso, axis=2), 0.0)
    # Keep dark mouth groove + subtle shadow directly underneath
    mouth_a = np.clip((mouth_diff - 10.0) / 38.0, 0.0, 1.0)
    mouth_cc = dilate_mask(keep_largest_cc(mouth_a > 0.22), 3)
    mouth_a = blur_mask(np.where(mouth_cc, mouth_a, 0.0), 0.6)
    my, mx = np.where(mouth_a > 0.2)
    m_center = (float(mx.mean()), float(my.mean()))
    manifest_layers.append(save_layer(
        "11_mouth", rgb_torso, mouth_a,
        pivot=m_center, z_index=11, group="head",
        description="嘴部线条（含原图立体唇影，支持微笑与微张变形）"
    )[0])
    full_layers_for_check.append((rgb_torso, mouth_a))

    # =========================================================================
    # 12. TORSO (complete inpainted black knitted turtleneck + suspenders from aligned_torso)
    # =========================================================================
    # Everything on aligned_torso that is NOT head and NOT pants and NOT feet!
    # Wait: keep the silver trouser clips overlapping the top of the waistband on the torso!
    # Let's check where the two silver clips are:
    # Left clip: x=[175..205], y=[595..655]
    # Right clip: x=[358..395], y=[605..670]
    clips_box = (((xx >= 175) & (xx <= 205) & (yy >= 585) & (yy <= 655)) |
                 ((xx >= 355) & (xx <= 395) & (yy >= 595) & (yy <= 665)))
    # On aligned_torso, pants start at pants_filled, except the two shiny metal clips!
    is_metal_clip = clips_box & (lum_t > 140) & (sat_t < 20)
    # Head ends cleanly where black turtleneck collar starts (lum_t < 75 OR grey suspender)
    torso_bool = (alpha_torso > 0.05) & (~head_bool) & ((~pants_filled) | is_metal_clip) & (yy > 215) & (yy < 670)
    torso_bool = keep_largest_cc(torso_bool)
    # Also keep any clip pixels attached
    torso_bool = torso_bool | (is_metal_clip & (alpha_torso > 0.05))

    # Gently smooth the subtle curved armhole shadow crease on the right side of the black sweater
    # (x=[465..605], y=[295..480]) so it looks uniform if arm lifts slightly
    torso_rgb = rgb_torso.copy()
    # Keep original knitted texture intact — only lift the very faint curved shadow line slightly if needed
    # Actually let's check: it sits behind arm_right anyway, and looks like natural fabric fold!
    torso_a = np.where(torso_bool, alpha_torso, 0.0)
    # Feather internal collar seam & waist seam 0.7px for clean blending
    seam_band = dilate_mask(head_bool, 2) | dilate_mask(pants_filled & (~is_metal_clip), 2)
    torso_a_soft = blur_mask(torso_a, 0.7)
    torso_a = np.where(seam_band, torso_a_soft, torso_a)

    manifest_layers.append(save_layer(
        "12_torso", torso_rgb, torso_a,
        pivot=(405, 585), z_index=12, group="upper_body",
        description="黑色高领针织毛衣与双背带（完整补全遮挡区，领口自然遮挡颈部）"
    )[0])
    full_layers_for_check.append((torso_rgb, torso_a))

    # =========================================================================
    # 13. ARM LEFT SLEEVE (viewer's left black sleeve behind basketball)
    # =========================================================================
    # Compare img_face vs img_torso on viewer's left (x < 310, y in 280..600)
    # Also exclude the olive-green left hand and the orange basketball!
    is_orange_ball = (R_f > 110) & (R_f - B_f > 55) & (R_f > G_f + 22) & (xx > 165) & (xx < 365) & (yy > 430) & (yy < 635)
    is_olive_hand_l = (R_f - B_f > 22) & (G_f - B_f > 15) & (R_f - G_f < 30) & (xx >= 140) & (xx <= 205) & (yy >= 485) & (yy <= 605)

    # On img_face, the left black sleeve protrudes outside the armless torso contour AND extends up to the left shoulder!
    # Outside armless torso: (alpha_face > 0.1) & (alpha_torso < 0.2) & (xx < 305) & (yy > 280) & (yy < 605)
    left_protrusion = (alpha_face > 0.05) & (~is_olive_hand_l) & (~is_orange_ball) & (xx < 275) & (yy > 300) & (yy < 605)
    # Keep dark black sleeve pixels (lum_f < 82) and fill dark knit behind the basketball & left wrist so there is ZERO white crescent!
    left_sleeve_poly = make_polygon_mask(H, W, [
        (268, 325), (305, 355), (270, 485), (235, 580),
        (175, 595), (132, 560), (132, 470), (200, 360)
    ]) > 0.5
    arm_l_visible = (alpha_face > 0.05) & (~is_olive_hand_l) & left_sleeve_poly & (lum_f < 82)
    arm_l_visible = keep_largest_cc(arm_l_visible)
    # Also fill solid black knit under the left wrist/ball junction (x in [145..215], y in [470..565]) behind basketball & left hand
    arm_l_backfill = make_polygon_mask(H, W, [
        (205, 445), (235, 465), (218, 565), (165, 575), (144, 520), (168, 468)
    ]) > 0.5
    arm_l_rgb = rgb_face.copy()
    knit_dark = np.array([28.0, 28.0, 31.0], dtype=np.float32)
    need_fill_l = arm_l_backfill & (~arm_l_visible)
    arm_l_rgb[need_fill_l] = knit_dark
    arm_l_a = np.where(arm_l_visible | arm_l_backfill, np.maximum(alpha_face, arm_l_backfill.astype(np.float32)), 0.0)
    # Keep outer left silhouette strictly clipped to alpha_face
    arm_l_a = np.where(xx < 175, arm_l_a * alpha_face, arm_l_a)
    inner_l = dilate_mask((xx > 235) | (yy < 360), 4)
    arm_l_a = np.where(inner_l, blur_mask(arm_l_a, 2.2) * alpha_face, arm_l_a)

    manifest_layers.append(save_layer(
        "13_arm_left_sleeve", arm_l_rgb, arm_l_a,
        pivot=(250, 355), z_index=13, group="arms",
        description="左臂黑色针织衣袖（位于篮球后方）"
    )[0])
    full_layers_for_check.append((arm_l_rgb, arm_l_a))

    # =========================================================================
    # 14. BASKETBALL (complete unobstructed round basketball from aligned_ball!)
    # =========================================================================
    R_b, G_b, B_b = rgb_ball[:, :, 0], rgb_ball[:, :, 1], rgb_ball[:, :, 2]
    # Orange basketball pixels on aligned_ball
    ball_orange = (R_b > 95) & ((R_b - B_b) > 48) & ((R_b - G_b) > 22) & (xx > 165) & (xx < 375) & (yy > 430) & (yy < 645)
    # Fill black seam lines inside the basketball!
    ball_orange_dil = dilate_mask(ball_orange, 5)
    ball_orange_cc = keep_largest_cc(ball_orange_dil)
    # Fit exact circle to outer boundary of ball_orange_cc (excluding the tiny right-side cuff notch!)
    by, bx = np.where(ball_orange_cc)
    # Rough center
    cx0, cy0 = float(bx.mean()), float(by.mean())
    # Find boundary pixels
    er = erode_mask(ball_orange_cc, 1)
    bdy_y, bdy_x = np.where(ball_orange_cc & (~er))
    # Exclude the right-side cuff notch (angle between -25 deg and +25 deg from +x axis)
    ang = np.arctan2(bdy_y - cy0, bdy_x - cx0)
    clean_bdy = np.abs(ang) > 0.52  # exclude +/- 30 deg on far right
    # Algebraic circle fit: x^2 + y^2 = 2*cx*x + 2*cy*y + (r^2 - cx^2 - cy^2)
    bx_c, by_c = bdy_x[clean_bdy].astype(np.float64), bdy_y[clean_bdy].astype(np.float64)
    A_c = np.column_stack([2 * bx_c, 2 * by_c, np.ones_like(bx_c)])
    rhs_c = bx_c ** 2 + by_c ** 2
    sol, _, _, _ = np.linalg.lstsq(A_c, rhs_c, rcond=None)
    bcx, bcy = float(sol[0]), float(sol[1])
    br = math.sqrt(sol[2] + bcx ** 2 + bcy ** 2) - 4.4  # subtract dilation radius (~4.4px)
    print(f"  Basketball fitted circle: center=({bcx:.1f}, {bcy:.1f}), radius={br:.1f}")

    dist_ball = np.sqrt((xx - bcx) ** 2 + (yy - bcy) ** 2)
    ball_circle_a = np.clip((br + 0.6 - dist_ball) / 1.4, 0.0, 1.0)

    # Reconstruct the tiny ~3% right-edge cuff overlap inside the circle!
    ball_rgb = rgb_ball.copy()
    lum_b = (R_b + G_b + B_b) / 3.0
    # Detect cuff notch inside circle: right side (xx > bcx + 0.58 * br) where color is neutral dark grey/black
    # (basketball seam lines are thin ~4px, whereas cuff is a solid dark patch reaching the right rim)
    is_not_orange = ((R_b - B_b) < 28) & (lum_b < 68)
    cuff_notch = (dist_ball <= br + 2.0) & (xx > bcx + 0.62 * br) & (yy > bcy - 0.35 * br) & (yy < bcy + 0.35 * br) & is_not_orange
    # Only keep thick dark patch (erode 3px then dilate 5px so thin black seams are NOT touched!)
    cuff_patch = dilate_mask(erode_mask(cuff_notch, 3), 5) & (dist_ball <= br + 2.0)
    if np.any(cuff_patch):
        print(f"  Inpainting {int(cuff_patch.sum())}px right-cuff notch on basketball...")
        # Build smooth 3D shaded orange sphere model from clean orange basketball pixels!
        valid_orange = ball_orange & (dist_ball < br - 2.0) & (~cuff_patch)
        vy, vx = np.where(valid_orange)
        vnx = (vx - bcx) / br
        vny = (vy - bcy) / br
        vnz = np.sqrt(np.clip(1.0 - vnx ** 2 - vny ** 2, 0.0, 1.0))
        A_sp = np.column_stack([vnx, vny, vnz, vnx * vnx, vny * vny, np.ones_like(vnx)])
        nx_grid = (xx - bcx) / br
        ny_grid = (yy - bcy) / br
        nz_grid = np.sqrt(np.clip(1.0 - nx_grid ** 2 - ny_grid ** 2, 0.0, 1.0))
        synth_ball = np.zeros((H, W, 3), dtype=np.float32)
        for c in range(3):
            coef, _, _, _ = np.linalg.lstsq(A_sp, rgb_ball[vy, vx, c], rcond=None)
            synth_ball[:, :, c] = (coef[0] * nx_grid + coef[1] * ny_grid + coef[2] * nz_grid +
                                   coef[3] * nx_grid ** 2 + coef[4] * ny_grid ** 2 + coef[5])
        # Add tiny matte rubber micro-grain matching real basketball
        rng = np.random.default_rng(42)
        grain = rng.normal(0, 1.8, (H, W, 1)).astype(np.float32)
        synth_ball = np.clip(synth_ball + grain, 0, 255)
        # Continue the horizontal equator black seam across the notch!
        # Sample seam y near xx = bcx + 0.55*br
        seam_probe_x = int(bcx + 0.52 * br)
        probe_ys = np.arange(int(bcy - 25), int(bcy + 25))
        seam_y = probe_ys[np.argmin(lum_b[probe_ys, seam_probe_x])]
        # Slight upward curve of the equator seam to the right
        seam_dist = np.abs(yy - (seam_y - 0.03 * (xx - seam_probe_x)))
        seam_blend = np.exp(-((seam_dist / 2.2) ** 2)) * 0.82
        synth_ball = synth_ball * (1.0 - seam_blend[:, :, None]) + 18.0 * seam_blend[:, :, None]

        patch_blend = blur_mask(cuff_patch.astype(np.float32), 1.8)
        ball_rgb = ball_rgb * (1.0 - patch_blend[:, :, None]) + synth_ball * patch_blend[:, :, None]

    # Also clean outer 1.5px dark sweater rim around the basketball edge so ball edge is pure matte orange
    rim_band = (dist_ball > br - 2.2) & (dist_ball <= br + 1.5) & (lum_b < 55) & ((R_b - B_b) < 25)
    # Only replace rim pixels that are not part of a seam line hitting the rim
    manifest_layers.append(save_layer(
        "14_basketball", ball_rgb, ball_circle_a,
        pivot=(bcx, bcy), z_index=14, group="prop",
        description="完整高清橙色磨砂篮球（已补全手指遮挡区域）",
        meta_extra={"radius": float(br)}
    )[0])
    full_layers_for_check.append((ball_rgb, ball_circle_a))

    # =========================================================================
    # 15. HAND LEFT (olive-green left fingers gripping left edge of basketball)
    # =========================================================================
    # Pure olive-green left hand on img_face (NEVER bleed onto dark basketball seams!)
    # Compare against aligned_ball so we isolate strictly what differs from the bare basketball + sleeve!
    is_ball_seam_on_ball = (dist_ball < br + 1.0) & (lum_b < 52) & ((R_b - B_b) < 28)
    hand_l_core = ((R_f - B_f) > 15) & ((G_f - B_f) > 9) & ((R_f - G_f) < 32) & (xx >= 142) & (xx <= 198) & (yy >= 488) & (yy <= 604) & (alpha_face > 0.05) & (~is_ball_seam_on_ball)
    # Include shadowed olive fingertips (dark warm olive, NOT black seam) strictly inside hand_l_core closing
    hand_l_bool = keep_largest_cc(erode_mask(dilate_mask(hand_l_core, 2), 2))
    # Fill any tiny interior dark crease hole inside the hand without expanding outward!
    inv_hl = ~hand_l_bool
    ext_hl = np.zeros_like(hand_l_bool)
    q = deque([(0, 0)])
    ext_hl[0, 0] = True
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < H and 0 <= nx < W and not ext_hl[ny, nx] and inv_hl[ny, nx]:
                ext_hl[ny, nx] = True
                q.append((ny, nx))
    hand_l_bool = (~ext_hl) & (~is_ball_seam_on_ball)
    hand_l_a = blur_mask(hand_l_bool.astype(np.float32), 0.7) * alpha_face

    manifest_layers.append(save_layer(
        "15_hand_left", rgb_face, hand_l_a,
        pivot=(168, 540), z_index=15, group="arms",
        description="左手橄榄绿手指（握持篮球左侧前景）"
    )[0])
    full_layers_for_check.append((rgb_face, hand_l_a))

    # =========================================================================
    # 16. ARM RIGHT (front right black sleeve + cuff + olive-green right hand & 4 fingers)
    # =========================================================================
    # Part A: Olive-green right hand gripping the front of the basketball (x=[245..385], y=[500..638])
    # Notice: orange basketball has HIGH R-G (> 40) and HIGH R (> 130); olive hand has lower R-G (< 38) OR sits outside/differs from bare basketball!
    # Best test: compute pixel color difference between img_face (with hand) and img_ball (without hand)!!
    diff_hand_r = np.linalg.norm(rgb_face - rgb_ball, axis=2)
    is_not_pure_orange = ~((R_f > 140) & ((R_f - G_f) > 40) & (dist_ball < br))
    hand_r_olive = ((R_f - B_f) > 16) & ((G_f - B_f) > 10) & is_not_pure_orange & (xx >= 242) & (xx <= 385) & (yy >= 500) & (yy <= 638) & (alpha_face > 0.05)
    # Restrict pixels overlapping the basketball to where img_face genuinely differs from bare basketball (drops any stray basketball seam whiskers!)
    on_ball_zone = dist_ball < br + 2.0
    hand_r_core = hand_r_olive & ((~on_ball_zone) | (diff_hand_r > 22.0))
    # Close tiny 1px finger-crease gaps WITHOUT growing outward onto basketball seams
    hand_r_closed = erode_mask(dilate_mask(hand_r_core, 2), 2)
    hand_r_bool = keep_largest_cc(hand_r_closed)
    # Fill any interior hole inside the palm/wrist cleanly!
    inv_hr = ~hand_r_bool
    ext_hr = np.zeros_like(hand_r_bool)
    q = deque([(0, 0)])
    ext_hr[0, 0] = True
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < H and 0 <= nx < W and not ext_hr[ny, nx] and inv_hr[ny, nx]:
                ext_hr[ny, nx] = True
                q.append((ny, nx))
    # Clean 1px opening to strip any stray 2px dark seam speckles on finger edges!
    hand_r_bool = dilate_mask(erode_mask(~ext_hr, 1), 1)
    hand_r_bool = keep_largest_cc(hand_r_bool)

    # Part B: Right black knitted sleeve (from shoulder ~(535, 310) down to elbow ~(555, 480) across to cuff ~(345, 555))
    # Trace exact clean polygon following the sleeve silhouette from grid_hd.png!
    sleeve_r_poly = make_polygon_mask(H, W, [
        (515, 290), (575, 305), (605, 365), (595, 455),
        (545, 535), (465, 582), (382, 598), (350, 588),
        (344, 514), (398, 492), (448, 452), (468, 395),
        (482, 330)
    ])
    # Soften ONLY the upper shoulder attachment edge (y < 365 & x > 475) so black knit blends invisibly into torso!
    sleeve_r_a = blur_mask(sleeve_r_poly, 1.2) * alpha_face
    # Make shoulder transition super silky (feather upward into torso)
    shoulder_zone = np.clip((yy - 285.0) / 75.0, 0.0, 1.0)
    # Keep cuff & forearm edges super crisp (where xx < 470 or yy > 420)
    is_shoulder_blend = (yy < 375) & (xx > 465)
    sleeve_r_a = np.where(is_shoulder_blend, sleeve_r_a * shoulder_zone, sleeve_r_a)
    # Exclude grey suspender pixels that might lie just outside the cuff upper-left edge
    sat_f = rgb_face.max(axis=2) - rgb_face.min(axis=2)
    is_suspender = (lum_f > 95) & (sat_f < 22) & (xx < 420) & (yy < 540)
    sleeve_r_a = np.where(is_suspender, 0.0, sleeve_r_a)
    # Also exclude silver clip below cuff (x=[355..395], y=[595..655])
    is_clip_below = (lum_f > 110) & (sat_f < 22) & (xx > 350) & (xx < 400) & (yy > 590)
    sleeve_r_a = np.where(is_clip_below, 0.0, sleeve_r_a)

    # Combine right sleeve + right hand cleanly!
    hand_r_a = blur_mask(hand_r_bool.astype(np.float32), 0.7) * alpha_face
    arm_r_a = np.clip(np.maximum(sleeve_r_a, hand_r_a), 0.0, 1.0)

    manifest_layers.append(save_layer(
        "16_arm_right", rgb_face, arm_r_a,
        pivot=(535, 355), z_index=16, group="arms",
        description="右臂前景黑色衣袖与橄榄绿右手（含肩部羽化无接缝过渡）"
    )[0])
    full_layers_for_check.append((rgb_face, arm_r_a))

    # =========================================================================
    # Write manifest.json
    # =========================================================================
    manifest = {
        "canvasWidth": W,
        "canvasHeight": H,
        "characterBounds": {"x": 135, "y": 55, "width": 555, "height": 1075},
        "center": {"x": 405, "y": 585},
        "layers": manifest_layers,
    }
    manifest_path = os.path.join(LAYERS_DIR, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(f"Saved {manifest_path} with {len(manifest_layers)} layers.")

    # =========================================================================
    # Verification 1: Reconstruct composite on pure white & compare side-by-side
    # =========================================================================
    comp = np.full((H, W, 3), 255.0, dtype=np.float32)
    for rgb_l, a_l in full_layers_for_check:
        a3 = a_l[:, :, None]
        comp = comp * (1.0 - a3) + rgb_l * a3
    comp_im = Image.fromarray(np.clip(comp, 0, 255).astype(np.uint8))

    # Side-by-side comparison: Original (resized) | HD reference (torso face+pupils) | Reconstructed 16-layer composite
    ref_orig = Image.open(f"{OUT_ROOT}/source_original.jpg").convert("RGB").resize((W, H), Image.LANCZOS)
    side = Image.new("RGB", (W * 2, H), (255, 255, 255))
    side.paste(ref_orig, (0, 0))
    side.paste(comp_im, (W, 0))
    side.save(os.path.join(SCRATCH_DIR, "verify_composite.png"))

    # =========================================================================
    # Verification 2: Contact sheet of all 16 layers on checkerboard
    # =========================================================================
    cols = 4
    rows = math.ceil(len(manifest_layers) / cols)
    cw, ch = 260, 280
    sheet = Image.new("RGB", (cols * cw, rows * ch), (240, 240, 245))
    draw = ImageDraw.Draw(sheet)
    for idx, entry in enumerate(manifest_layers):
        r, c = divmod(idx, cols)
        ox, oy = c * cw, r * ch
        # Draw subtle checkerboard
        tile = 16
        for ty in range(0, ch - 28, tile):
            for tx in range(0, cw, tile):
                col = (232, 234, 238) if ((tx // tile + ty // tile) % 2 == 0) else (248, 249, 251)
                draw.rectangle([ox + tx, oy + ty, ox + tx + tile, oy + ty + tile], fill=col)
        lim = Image.open(os.path.join(OUT_ROOT, entry["file"])).convert("RGBA")
        # Fit inside (cw-16, ch-44)
        scale = min((cw - 16) / max(1, lim.width), (ch - 44) / max(1, lim.height))
        nw, nh = max(1, int(lim.width * scale)), max(1, int(lim.height * scale))
        lim_s = lim.resize((nw, nh), Image.LANCZOS)
        sheet.paste(lim_s, (ox + (cw - nw) // 2, oy + (ch - 28 - nh) // 2), lim_s)
        draw.rectangle([ox, oy + ch - 28, ox + cw, oy + ch], fill=(30, 32, 38))
        draw.text((ox + 8, oy + ch - 21), f"{entry['id']} ({entry['width']}x{entry['height']})", fill=(240, 242, 248))
        draw.rectangle([ox, oy, ox + cw - 1, oy + ch - 1], outline=(180, 185, 195))
    sheet.save(os.path.join(SCRATCH_DIR, "verify_layers_sheet.png"))
    print("Saved verify_composite.png and verify_layers_sheet.png")


if __name__ == "__main__":
    main()

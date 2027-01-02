#!/usr/bin/env python3
"""
Pre-render the Flock startup splash animation for Dark (#060608) and Light (#F8F8FA) themes.

Reproduces the exact Flock brand F Bezier geometry, 64-agent Boids convergence,
bridge threads, luminous F ribbon, and radial ambient bloom from FlockSplash.tsx,
encoding lightweight 512x512 60fps H.264 MP4 videos with faststart enabled.
"""

from __future__ import annotations

import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# ---------------------------------------------------------------------------
# Constants matching FlockSplash.tsx
# ---------------------------------------------------------------------------

WIDTH = 512
HEIGHT = 512
FPS = 60
DURATION_S = 2.20
TOTAL_FRAMES = int(round(DURATION_S * FPS))  # 132 frames
SCALE = 2  # Supersampling factor for crisp anti-aliased rendering (1024 -> 512)
W = WIDTH * SCALE
H = HEIGHT * SCALE

SPECTRUM_HEX = [
    "#22D3EE",  # Cyan
    "#3B82F6",  # Blue
    "#A855F7",  # Purple
    "#EC4899",  # Pink
    "#F43F5E",  # Rose
    "#FB923C",  # Orange
    "#FDE047",  # Yellow
]


def hex_to_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


SPECTRUM_RGB = [hex_to_rgb(c) for c in SPECTRUM_HEX]


def sample_cubic(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    steps: int,
) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (
            mt**3 * p0[0]
            + 3 * mt**2 * t * p1[0]
            + 3 * mt * t**2 * p2[0]
            + t**3 * p3[0]
        )
        y = (
            mt**3 * p0[1]
            + 3 * mt**2 * t * p1[1]
            + 3 * mt * t**2 * p2[1]
            + t**3 * p3[1]
        )
        pts.append((x, y))
    return pts


def sample_line(
    p0: tuple[float, float],
    p1: tuple[float, float],
    steps: int,
) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(1, steps + 1):
        t = i / steps
        pts.append((p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t))
    return pts


STROKE_1 = (
    sample_cubic((58, 184), (68, 202), (98, 202), (108, 172), 24)
    + sample_line((108, 172), (134, 86), 20)
    + sample_cubic((134, 86), (144, 54), (170, 46), (198, 54), 18)
)

STROKE_2 = sample_cubic((78, 126), (112, 124), (148, 116), (184, 102), 28)


def clamp01(v: float) -> float:
    return 0.0 if v < 0.0 else (1.0 if v > 1.0 else v)


def smoothstep(e0: float, e1: float, x: float) -> float:
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def create_rng(seed: int):
    state = seed & 0xFFFFFFFF

    def rng() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((state ^ (state >> 15)) * (1 | state)) & 0xFFFFFFFF
        t = (t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF)) ^ t
        t &= 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return rng


def lerp_rgb(
    c1: tuple[int, int, int], c2: tuple[int, int, int], t: float
) -> tuple[int, int, int]:
    t = clamp01(t)
    return (
        int(round(c1[0] + (c2[0] - c1[0]) * t)),
        int(round(c1[1] + (c2[1] - c1[1]) * t)),
        int(round(c1[2] + (c2[2] - c1[2]) * t)),
    )


def sample_gradient(stops: list[tuple[float, tuple[int, int, int]]], t: float) -> tuple[int, int, int]:
    t = clamp01(t)
    if t <= stops[0][0]:
        return stops[0][1]
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        if t <= t1:
            local = (t - t0) / max(1e-6, t1 - t0)
            return lerp_rgb(c0, c1, local)
    return stops[-1][1]


def build_radial_bloom(
    size: int,
    cx: float,
    cy: float,
    radius: float,
    c0: tuple[int, int, int, float],
    c1: tuple[int, int, int, float],
) -> Image.Image:
    """Precompute a soft radial ambient bloom RGBA image."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / max(1.0, radius)
    arr = np.zeros((size, size, 4), dtype=np.float32)

    # 0.0 -> 0.45: c0 -> c1; 0.45 -> 1.0: c1 -> transparent
    m1 = dist <= 0.45
    t1 = np.clip(dist / 0.45, 0.0, 1.0)
    m2 = (dist > 0.45) & (dist < 1.0)
    t2 = np.clip((dist - 0.45) / 0.55, 0.0, 1.0)

    for ch in range(3):
        arr[:, :, ch] = np.where(
            m1,
            c0[ch] * (1.0 - t1) + c1[ch] * t1,
            np.where(m2, c1[ch], 0.0),
        )
    arr[:, :, 3] = np.where(
        m1,
        (c0[3] * (1.0 - t1) + c1[3] * t1) * 255.0,
        np.where(m2, (c1[3] * (1.0 - t2)) * 255.0, 0.0),
    )
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGBA")


def draw_f_ribbon_layer(
    is_dark: bool,
    logo_size: float,
    ox: float,
    oy: float,
) -> Image.Image:
    """Pre-render the full-opacity luminous F ribbon (with purple halo in dark mode)."""
    scale = logo_size / 256.0
    stroke_w = max(4, int(round(20.0 * scale)))

    if is_dark:
        stops = [
            (0.0, hex_to_rgb("#22D3EE")),
            (0.35, hex_to_rgb("#FFFFFF")),
            (0.70, hex_to_rgb("#F472B6")),
            (1.0, hex_to_rgb("#FB923C")),
        ]
    else:
        stops = [
            (0.0, hex_to_rgb("#2563EB")),
            (0.50, hex_to_rgb("#09090B")),
            (1.0, hex_to_rgb("#EA580C")),
        ]

    # Render stroke geometry into a clean RGBA image using dense gradient segments
    ribbon = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(ribbon, "RGBA")

    def to_xy(pt: tuple[float, float]) -> tuple[float, float]:
        return ox + pt[0] * scale, oy + pt[1] * scale

    def draw_gradient_polyline(pts: list[tuple[float, float]], width: int, alpha: int = 255):
        r = width / 2.0
        for i in range(len(pts) - 1):
            p0 = to_xy(pts[i])
            p1 = to_xy(pts[i + 1])
            # Diagonal gradient coordinate matching (ox + 0.15*logoSize, oy + 0.85*logoSize) -> (ox + 0.85*logoSize, oy + 0.15*logoSize)
            mx = (p0[0] + p1[0]) * 0.5
            my = (p0[1] + p1[1]) * 0.5
            gx = (mx - (ox + 0.15 * logo_size)) / (0.70 * logo_size)
            gy = ((oy + 0.85 * logo_size) - my) / (0.70 * logo_size)
            t = clamp01(0.5 * (gx + gy))
            col = sample_gradient(stops, t) + (alpha,)
            draw.line([p0, p1], fill=col, width=width)
            draw.ellipse((p0[0] - r, p0[1] - r, p0[0] + r, p0[1] + r), fill=col)
        last = to_xy(pts[-1])
        mx, my = last
        gx = (mx - (ox + 0.15 * logo_size)) / (0.70 * logo_size)
        gy = ((oy + 0.85 * logo_size) - my) / (0.70 * logo_size)
        col = sample_gradient(stops, clamp01(0.5 * (gx + gy))) + (alpha,)
        draw.ellipse((last[0] - r, last[1] - r, last[0] + r, last[1] + r), fill=col)

    draw_gradient_polyline(STROKE_1, stroke_w, 255)
    draw_gradient_polyline(STROKE_2, stroke_w, 255)

    # Dark mode purple glow halo behind the ribbon
    if is_dark:
        glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        gdraw = ImageDraw.Draw(glow, "RGBA")
        purple = hex_to_rgb("#A855F7") + (155,)
        r = (stroke_w + 6 * SCALE) / 2.0
        for pts in (STROKE_1, STROKE_2):
            for i in range(len(pts) - 1):
                p0 = to_xy(pts[i])
                p1 = to_xy(pts[i + 1])
                gdraw.line([p0, p1], fill=purple, width=stroke_w + 4 * SCALE)
                gdraw.ellipse((p0[0] - r, p0[1] - r, p0[0] + r, p0[1] + r), fill=purple)
        glow = glow.filter(ImageFilter.GaussianBlur(radius=14 * SCALE))
        out = Image.alpha_composite(glow, ribbon)
        return out

    return ribbon


def render_theme(theme: str, output_path: Path, ffmpeg_bin: str) -> None:
    is_dark = theme == "dark"
    bg_rgb = hex_to_rgb("#060608") if is_dark else hex_to_rgb("#F8F8FA")
    bg_rgba = bg_rgb + (255,)

    cx = W * 0.5
    # Center the F mark slightly above center to mirror FlockSplash.tsx (0.44 ratio)
    cy = H * 0.48
    logo_size = min(W, H) * 0.56
    ox = cx - logo_size * 0.5
    oy = cy - logo_size * 0.5
    logo_scale = logo_size / 256.0

    # Precompute radial bloom & luminous F ribbon
    bloom_base = build_radial_bloom(
        W,
        cx,
        cy,
        logo_size * 0.85,
        (168, 85, 247, 0.24 if is_dark else 0.11),
        (34, 211, 238, 0.132 if is_dark else 0.0605),
    )
    ribbon_base = draw_f_ribbon_layer(is_dark, logo_size, ox, oy)

    # Initialize 64 agents with exact deterministic PRNG from FlockSplash.tsx
    rng = create_rng(20260409)
    total_agents = 64
    s1_count = 42
    s2_count = total_agents - s1_count
    agents: list[dict] = []

    for i in range(total_agents):
        is_s1 = i < s1_count
        arr = STROKE_1 if is_s1 else STROKE_2
        local_idx = i if is_s1 else i - s1_count
        local_total = s1_count if is_s1 else s2_count
        pt_idx = min(
            len(arr) - 1,
            round((local_idx / max(1, local_total - 1)) * (len(arr) - 1)),
        )
        pt = arr[pt_idx]
        tx = ox + pt[0] * logo_scale
        ty = oy + pt[1] * logo_scale

        side = i % 4
        if side == 0:
            x = rng() * W
            y = -24.0 * SCALE
        elif side == 1:
            x = W + 24.0 * SCALE
            y = rng() * H
        elif side == 2:
            x = rng() * W
            y = H + 24.0 * SCALE
        else:
            x = -24.0 * SCALE
            y = rng() * H

        angle_to_center = math.atan2(cy - y, cx - x) + (rng() - 0.5) * 0.9
        speed = (220.0 + rng() * 140.0) * SCALE

        agents.append(
            {
                "x": x,
                "y": y,
                "vx": math.cos(angle_to_center) * speed,
                "vy": math.sin(angle_to_center) * speed,
                "tx": tx,
                "ty": ty,
                "color": SPECTRUM_RGB[i % len(SPECTRUM_RGB)],
                "size": (2.2 + rng() * 1.4) * SCALE,
                "trail": [],
                "wing_phase": rng() * math.pi * 2.0,
                "stroke": 1 if is_s1 else 2,
                "stroke_idx": local_idx,
            }
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-s",
        f"{WIDTH}x{HEIGHT}",
        "-pix_fmt",
        "rgb24",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        str(output_path),
    ]

    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    assert proc.stdin is not None

    dt = 1.0 / FPS
    base_bg = Image.new("RGBA", (W, H), bg_rgba)

    for frame_idx in range(TOTAL_FRAMES):
        t = frame_idx * dt
        gather_t = smoothstep(0.52, 1.24, t)
        lock_t = smoothstep(0.95, 1.38, t)
        ribbon_t = smoothstep(0.86, 1.42, t)
        bird_fade = 1.0 - smoothstep(1.06, 1.54, t) * 0.85

        # 1. Background + radial ambient bloom
        frame = base_bg.copy()
        bloom_alpha = 0.25 + ribbon_t * 0.75
        if bloom_alpha > 0.01:
            bloom = bloom_base.copy()
            r_b, g_b, b_b, a_b = bloom.split()
            a_b = a_b.point(lambda p: int(p * bloom_alpha))
            bloom = Image.merge("RGBA", (r_b, g_b, b_b, a_b))
            frame = Image.alpha_composite(frame, bloom)

        # 2. Physics update (exact Boids + magnetic convergence)
        max_speed = (480.0 - lock_t * 260.0) * SCALE
        neighbor_radius = 78.0 * SCALE
        sep_radius = 22.0 * SCALE

        for i, a in enumerate(agents):
            ax = 0.0
            ay = 0.0
            if gather_t < 0.85:
                sep_x = sep_y = ali_x = ali_y = coh_x = coh_y = 0.0
                n_count = 0
                for j, b in enumerate(agents):
                    if i == j:
                        continue
                    dx = a["x"] - b["x"]
                    dy = a["y"] - b["y"]
                    d2 = dx * dx + dy * dy
                    if 0.001 < d2 < neighbor_radius * neighbor_radius:
                        d = math.sqrt(d2)
                        n_count += 1
                        ali_x += b["vx"]
                        ali_y += b["vy"]
                        coh_x += b["x"]
                        coh_y += b["y"]
                        if d < sep_radius:
                            sep_x += dx / (d * d)
                            sep_y += dy / (d * d)
                swirl_weight = 1.0 - gather_t
                if n_count > 0:
                    ax += (ali_x / n_count - a["vx"]) * 1.4 * swirl_weight
                    ay += (ali_y / n_count - a["vy"]) * 1.4 * swirl_weight
                    ax += (coh_x / n_count - a["x"]) * 1.1 * swirl_weight
                    ay += (coh_y / n_count - a["y"]) * 1.1 * swirl_weight
                ax += sep_x * 680.0 * SCALE * SCALE * swirl_weight
                ay += sep_y * 680.0 * SCALE * SCALE * swirl_weight

                dx_c = cx - a["x"]
                dy_c = cy - a["y"]
                ax += (-dy_c * 1.8 + dx_c * 0.9) * swirl_weight
                ay += (dx_c * 1.8 + dy_c * 0.9) * swirl_weight

            # Target spring force
            dx_t = a["tx"] - a["x"]
            dy_t = a["ty"] - a["y"]
            pull = (1.5 + gather_t * 28.0 + lock_t * 45.0) * gather_t
            damping = 0.94 - gather_t * 0.14 - lock_t * 0.08

            a["vx"] = (a["vx"] + (ax + dx_t * pull) * dt) * damping
            a["vy"] = (a["vy"] + (ay + dy_t * pull) * dt) * damping

            spd = math.hypot(a["vx"], a["vy"])
            if spd > max_speed:
                a["vx"] = (a["vx"] / spd) * max_speed
                a["vy"] = (a["vy"] / spd) * max_speed

            a["x"] += a["vx"] * dt
            a["y"] += a["vy"] * dt

            if lock_t > 0.3:
                snap = lock_t * 0.28
                a["x"] += (a["tx"] - a["x"]) * snap
                a["y"] += (a["ty"] - a["y"]) * snap

            trail = a["trail"]
            trail.append((a["x"], a["y"]))
            if len(trail) > 10:
                trail.pop(0)

        # 3. Draw bridge threads + trails + birds on an overlay
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay, "RGBA")

        if ribbon_t > 0.02 and ribbon_t < 0.98:
            bridge_alpha = math.sin(ribbon_t * math.pi) * (0.55 if is_dark else 0.35)
            for stroke_num in (1, 2):
                s_agents = [ag for ag in agents if ag["stroke"] == stroke_num]
                for k in range(len(s_agents) - 1):
                    p = s_agents[k]
                    q = s_agents[k + 1]
                    col = p["color"] + (int(clamp01(bridge_alpha) * 255),)
                    draw.line(
                        [(p["x"], p["y"]), (q["x"], q["y"])],
                        fill=col,
                        width=max(1, int(round(1.4 * SCALE))),
                    )

        # 4. Composite luminous F ribbon
        if ribbon_t > 0.01:
            rib = ribbon_base.copy()
            r_r, g_r, b_r, a_r = rib.split()
            a_r = a_r.point(lambda p: int(p * ribbon_t))
            rib = Image.merge("RGBA", (r_r, g_r, b_r, a_r))
            frame = Image.alpha_composite(frame, rib)

        # 5. Draw trails & winged agents
        if bird_fade > 0.02:
            for a in agents:
                trail = a["trail"]
                if len(trail) >= 2 and lock_t < 0.85:
                    trail_alpha_base = (1.0 - lock_t) * (0.42 if is_dark else 0.28) * bird_fade
                    for k in range(1, len(trail)):
                        frac = k / len(trail)
                        al = int(clamp01(trail_alpha_base * frac) * 255)
                        if al > 1:
                            draw.line(
                                [trail[k - 1], trail[k]],
                                fill=a["color"] + (al,),
                                width=max(1, int(round(a["size"] * 0.55 * frac))),
                            )

                angle = math.atan2(a["vy"], a["vx"])
                flap = math.sin(t * 16.0 + a["wing_phase"]) * 0.45 * (1.0 - lock_t)
                sz = a["size"] * (1.15 - lock_t * 0.35)
                cos_a = math.cos(angle)
                sin_a = math.sin(angle)

                def rot(lx: float, ly: float) -> tuple[float, float]:
                    return (
                        a["x"] + lx * cos_a - ly * sin_a,
                        a["y"] + lx * sin_a + ly * cos_a,
                    )

                poly = [
                    rot(sz * 1.9, 0.0),
                    rot(-sz * 1.1, -sz * (1.15 + flap)),
                    rot(-sz * 0.45, 0.0),
                    rot(-sz * 1.1, sz * (1.15 + flap)),
                ]
                bird_alpha = int(clamp01(bird_fade * (0.95 if is_dark else 0.88)) * 255)
                draw.polygon(poly, fill=a["color"] + (bird_alpha,))

        frame = Image.alpha_composite(frame, overlay)

        # Downsample 2x -> 512x512 with Lanczos for crisp anti-aliasing
        small = frame.convert("RGB").resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
        proc.stdin.write(small.tobytes())

    proc.stdin.close()
    stderr_out = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
    ret = proc.wait()
    if ret != 0:
        raise RuntimeError(f"ffmpeg failed (exit {ret}): {stderr_out}")

    size_kb = output_path.stat().st_size / 1024.0
    print(f"Rendered {output_path} ({TOTAL_FRAMES} frames, {size_kb:.1f} KB)")


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    out_dir = repo_root / "apps" / "desktop" / "src" / "renderer" / "public"
    ffmpeg_bin = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
    if not os.path.exists(ffmpeg_bin):
        sys.exit("ffmpeg not found. Install ffmpeg or ensure /opt/homebrew/bin/ffmpeg exists.")

    render_theme("dark", out_dir / "splash-dark.mp4", ffmpeg_bin)
    render_theme("light", out_dir / "splash-light.mp4", ffmpeg_bin)


if __name__ == "__main__":
    main()

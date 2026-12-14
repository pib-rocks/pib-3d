#!/usr/bin/env python3
"""Build pib's display eyes GIF asset for the viewer.

The robot's display plays pib-backend's
ros_packages/display/static_images/pib-eyes-animated.gif (1024 x 600, the 7" panel). The
viewer shows the same animation on the twin's face, from a half-size copy (512 x 300, every
frame and every frame time kept) written to packages/robot-view/assets/pib-eyes.gif.

    python3 tools/build_eyes_asset.py /path/to/pib-backend/ros_packages/display/static_images/pib-eyes-animated.gif

Needs Pillow.
"""
import hashlib
import io
import os
import sys

from PIL import Image, ImageSequence

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "packages", "robot-view", "assets", "pib-eyes.gif")
SIZE = (512, 300)


def main(src):
    with open(src, "rb") as fh:
        original = fh.read()
    im = Image.open(io.BytesIO(original))
    rgb_frames, durations = [], []
    for frame in ImageSequence.Iterator(im):
        durations.append(frame.info.get("duration", 100))
        rgb_frames.append(frame.convert("RGB").resize(SIZE, Image.Resampling.LANCZOS))

    # One palette for every frame, so unchanged pixels keep their index and each frame
    # stores only what changed.
    montage = Image.new("RGB", (SIZE[0], SIZE[1] * len(rgb_frames)))
    for i, f in enumerate(rgb_frames):
        montage.paste(f, (0, i * SIZE[1]))
    palette = montage.quantize(colors=128, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    frames = []
    for f in rgb_frames:
        q = f.quantize(palette=palette, dither=Image.Dither.NONE)
        q.info = {}  # the eyes have no transparency; stale palette info breaks the GIF writer
        frames.append(q)

    buf = io.BytesIO()
    frames[0].save(buf, format="GIF", save_all=True, append_images=frames[1:], duration=durations,
                   loop=0, disposal=1, optimize=False)
    data = buf.getvalue()
    check = Image.open(io.BytesIO(data))
    assert check.n_frames == len(frames), (check.n_frames, len(frames))

    source_sha = hashlib.sha256(original).hexdigest()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "wb") as fh:
        fh.write(data)
    print(
        f"{OUT}: {len(frames)} frames, {sum(durations)} ms, {len(data) / 1024:.1f} KB gif "
        f"(source sha256 {source_sha[:12]})"
    )


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])

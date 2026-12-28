"""Reads text from a receipt photo on this machine (the image never leaves it). RapidOCR runs PaddleOCR's own
models through ONNX Runtime, which has ARM builds (the production VM is ARM) and needs far less memory."""

import io
from typing import Protocol

from PIL import Image, ImageOps

Box = list[list[float]]

# Receipts are read fine at 4000 px on the long side (a 12 MP phone photo); bigger ones are scaled down first.
MAX_SIDE = 4000
# A small file can claim a huge image (a decompression bomb); anything this big is refused unread.
MAX_PIXELS = 100_000_000
# The ledger's photo types (ScanEndpoints.PhotoTypes). The upload URL takes any bytes, so Pillow's other decoders are
# never tried. JPEG covers phones' MPO files (a second picture after the photo).
PHOTO_FORMATS = ("JPEG", "PNG", "WEBP")


class ImageTooLarge(Exception):
    """The image claims more pixels than any receipt photo has."""


def prepare_image(image: bytes) -> bytes:
    """Checks the format and size from the header (no pixels decoded), then scales big photos down and turns them
    upright. Small JPEGs and PNGs pass as-is. Anything but a photo raises Pillow's UnidentifiedImageError."""
    try:
        probe = Image.open(io.BytesIO(image), formats=PHOTO_FORMATS)
    except Image.DecompressionBombError as e:  # Pillow's own, stricter-than-ours ceiling
        raise ImageTooLarge(str(e)) from e
    with probe:
        width, height = probe.size
        if width * height > MAX_PIXELS:
            raise ImageTooLarge(f"{width}x{height}")
        out = io.BytesIO()
        if max(width, height) <= MAX_SIDE:
            if probe.format != "WEBP":
                return image
            # RapidOCR opens the bytes again with every decoder, and Pillow tries some of those before WebP (a file can
            # be valid as both). It gets the same pixels as PNG, which is recognised first.
            probe.save(out, format="PNG", compress_level=1, exif=probe.info.get("exif"))
            return out.getvalue()
        probe.thumbnail((MAX_SIDE, MAX_SIDE))
        # The JPEG below carries no EXIF, so the turn it asks for is made here, on the scaled pixels only.
        try:
            ImageOps.exif_transpose(probe, in_place=True)
        except Exception:  # Pillow raises many kinds for damaged EXIF; the photo itself is fine, so read it as stored
            pass
        probe.convert("RGB").save(out, format="JPEG", quality=90)
        return out.getvalue()


class Ocr(Protocol):
    def read(self, image: bytes) -> str: ...


def order_lines(boxes: list[tuple[Box, str]]) -> str:
    """Joins recognised text boxes into lines: top to bottom, and left to right within a line. Two boxes share
    a line when their vertical centres are closer than half the taller box's height (receipt columns)."""
    placed = sorted(
        (
            (sum(p[1] for p in box) / 4, min(p[0] for p in box), max(p[1] for p in box) - min(p[1] for p in box), text)
            for box, text in boxes
            if text.strip()
        ),
    )
    lines: list[list[tuple[float, str]]] = []
    centres: list[float] = []
    for centre, left, height, text in placed:
        if lines and abs(centre - centres[-1]) < max(height, 1) / 2:
            lines[-1].append((left, text))
        else:
            lines.append([(left, text)])
            centres.append(centre)
    return "\n".join(" ".join(t for _, t in sorted(line)) for line in lines)


class RapidOcr:
    def __init__(self):
        from rapidocr import RapidOCR  # loads the models: keep it out of import time

        self._engine = RapidOCR()

    def read(self, image: bytes) -> str:
        result = self._engine(prepare_image(image))
        if result is None or result.boxes is None or result.txts is None:
            return ""
        return order_lines([(box.tolist(), text) for box, text in zip(result.boxes, result.txts, strict=True)])

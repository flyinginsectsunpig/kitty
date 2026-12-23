"""Private stdin/stdout worker. Only fresh pixels leave this process."""
import io
import re
import subprocess
import sys
import warnings

from PIL import Image, ImageOps

LIMIT = 10 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000
warnings.simplefilter("error", Image.DecompressionBombWarning)


def poppler(tool, args, source):
    result = subprocess.run([tool, *args, "-"], input=source, capture_output=True, timeout=5, check=True)
    if result.stderr:
        raise ValueError("parser warning")
    return result.stdout


def pages(source):
    info = poppler("pdfinfo", [], source)
    count = re.search(rb"^Pages:\s+(\d+)\s*$", info, re.M)
    if not count or not 1 <= int(count[1]) <= 6 or not re.search(rb"^Encrypted:\s+no\b", info, re.M):
        raise ValueError("unsupported PDF")
    for page in range(1, int(count[1]) + 1):
        raw = poppler("pdftoppm", ["-singlefile", "-f", str(page), "-l", str(page), "-scale-to", "1800"], source)
        with Image.open(io.BytesIO(raw), formats=["PPM"]) as image:
            if max(image.size) > 1800:
                raise ValueError("page too large")
            yield image.convert("RGB")


def sanitize(source):
    if not 0 < len(source) <= LIMIT:
        raise ValueError("file size")
    output = io.BytesIO()
    if source.startswith(b"%PDF-"):
        first, *rest = pages(source)
        first.save(output, "PDF", save_all=True, append_images=rest, resolution=160, quality=90)
    else:
        with Image.open(io.BytesIO(source), formats=["JPEG", "PNG", "WEBP"]) as image:
            if getattr(image, "n_frames", 1) != 1 or max(image.size) > 8192 or image.width * image.height > Image.MAX_IMAGE_PIXELS:
                raise ValueError("image dimensions")
            image.load()
            rgba = ImageOps.exif_transpose(image).convert("RGBA")
            clean = Image.new("RGB", rgba.size, "white")
            clean.paste(rgba, mask=rgba.getchannel("A"))
            clean.save(output, "JPEG", quality=93, subsampling=0)
    if output.tell() > LIMIT:
        raise ValueError("output size")
    return output.getvalue()


if __name__ == "__main__":
    try:
        sys.stdout.buffer.write(sanitize(sys.stdin.buffer.read(LIMIT + 1)))
    except (FileNotFoundError, subprocess.TimeoutExpired):
        sys.exit(3)
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError,
            Image.DecompressionBombWarning, subprocess.CalledProcessError):
        sys.exit(2)

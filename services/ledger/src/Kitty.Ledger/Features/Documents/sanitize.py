"""Private stdin/stdout worker. Only fresh pixels leave this process."""
import io
import re
import subprocess
import sys
import warnings
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageOps

if sys.platform == "linux":
    import resource

LIMIT = 10 * 1024 * 1024
PAGE_SIDE = 1800
# The most Poppler may print: a page's details, and one page as an RGB PPM (its header is under 64 bytes).
INFO_LIMIT = 64 * 1024
PAGE_LIMIT = PAGE_SIDE * PAGE_SIDE * 3 + 64
TIMEOUT = 5
# Address space, not memory in use. It equals the ledger container's whole memory limit (deploy/charts/kitty-ledger),
# which the ledger and this worker share with Poppler, so a PDF that rendered there before still should.
MEMORY = 512 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000
warnings.simplefilter("error", Image.DecompressionBombWarning)


def confine():
    """Runs in Poppler's process just before it starts, on Linux. Never raises a limit that is already lower."""
    limits = [
        (resource.RLIMIT_CORE, 0),  # a core dump would hold the document
        (resource.RLIMIT_FSIZE, LIMIT),  # not 0: fontconfig may refresh its cache
        (resource.RLIMIT_CPU, TIMEOUT + 1),  # only matters if this worker is gone before its timeout
        (resource.RLIMIT_AS, MEMORY),  # last: it counts this process's own memory until Poppler replaces it
    ]
    for kind, value in limits:
        soft, hard = (value if inherited == resource.RLIM_INFINITY else min(value, inherited)
                      for inherited in resource.getrlimit(kind))
        resource.setrlimit(kind, (soft, hard))


def feed(pipe, source):
    try:
        with pipe:
            pipe.write(source)
    except OSError:
        pass  # the tool stopped reading; its exit code and output decide


def read(process, pipe, limit):
    data = pipe.read(limit + 1)
    if len(data) > limit:
        process.kill()
    return data


def poppler(tool, args, source, limit):
    command = [tool, *args, "-"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          preexec_fn=confine if sys.platform == "linux" else None) as process, ThreadPoolExecutor(3) as pool:
        pool.submit(feed, process.stdin, source)
        output = pool.submit(read, process, process.stdout, limit)
        errors = pool.submit(read, process, process.stderr, 0)
        try:
            process.wait(TIMEOUT)
        finally:
            process.kill()
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, tool)
    if errors.result():
        raise ValueError("parser warning")
    if len(output.result()) > limit:
        raise ValueError("parser output")
    return output.result()


def pages(source):
    info = poppler("pdfinfo", [], source, INFO_LIMIT)
    # Exactly one of each: pdfinfo prints the document's own title and author too, which may contain such lines.
    counts = re.findall(rb"^Pages:\s+(\d+)\s*$", info, re.M)
    encrypted = re.findall(rb"^Encrypted:\s+(\w+)", info, re.M)
    if len(counts) != 1 or not 1 <= int(counts[0]) <= 6 or encrypted != [b"no"]:
        raise ValueError("unsupported PDF")
    for page in range(1, int(counts[0]) + 1):
        raw = poppler("pdftoppm", ["-singlefile", "-f", str(page), "-l", str(page), "-scale-to", str(PAGE_SIDE)],
                      source, PAGE_LIMIT)
        with Image.open(io.BytesIO(raw), formats=["PPM"]) as image:
            if max(image.size) > PAGE_SIDE:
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

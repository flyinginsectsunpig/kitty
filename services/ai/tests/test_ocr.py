import io
import subprocess
import sys

import pytest
from PIL import Image, ImageDraw, ImageFont, UnidentifiedImageError

from kitty_ai.receipts.ocr import RapidOcr, order_lines


def test_order_lines_reads_top_to_bottom_then_left_to_right():
    # (box corners, text): "TOTAL" sits on the same line as "120,00", lower than "Burger".
    boxes = [
        ([[200, 52], [260, 52], [260, 68], [200, 68]], "120,00"),
        ([[10, 10], [80, 10], [80, 26], [10, 26]], "Burger"),
        ([[10, 50], [70, 50], [70, 70], [10, 70]], "TOTAL"),
        ([[200, 12], [260, 12], [260, 24], [200, 24]], "120,00"),
    ]
    assert order_lines(boxes) == "Burger 120,00\nTOTAL 120,00"


def render(text: str) -> bytes:
    image = Image.new("RGB", (640, 220), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=36)
    draw.multiline_text((30, 30), text, fill="black", font=font, spacing=24)
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=95)
    return out.getvalue()


@pytest.mark.slow
def test_rapidocr_reads_rendered_receipt():
    text = RapidOcr().read(render("Burger      120,00\nTOTAL       120,00"))
    assert "Burger" in text
    assert "120" in text
    assert "TOTAL" in text.upper()


@pytest.mark.slow
def test_blank_image_reads_as_empty():
    image = Image.new("RGB", (320, 200), "white")
    out = io.BytesIO()
    image.save(out, format="PNG")
    assert RapidOcr().read(out.getvalue()) == ""


def png_header(width: int, height: int) -> bytes:
    """Just a PNG signature and IHDR: enough for PIL to report a size without any pixels."""
    import struct
    import zlib

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"")) + chunk(b"IEND", b"")


def test_decompression_bombs_are_refused_from_the_header():
    from kitty_ai.receipts.ocr import ImageTooLarge, prepare_image

    with pytest.raises(ImageTooLarge):
        prepare_image(png_header(30_000, 20_000))  # 600 megapixels in a few bytes


def test_big_photos_are_scaled_down_before_ocr():
    from kitty_ai.receipts.ocr import MAX_SIDE, prepare_image

    big = Image.new("RGB", (5000, 3000), "white")
    out = io.BytesIO()
    big.save(out, format="JPEG")
    prepared = Image.open(io.BytesIO(prepare_image(out.getvalue())))
    assert max(prepared.size) == MAX_SIDE


def test_ordinary_photos_pass_through_untouched():
    from kitty_ai.receipts.ocr import prepare_image

    data = render("Burger 120,00")
    assert prepare_image(data) == data


def encode(kind: str, size: tuple[int, int] = (64, 48), mode: str = "RGB", **options) -> bytes:
    out = io.BytesIO()
    Image.new(mode, size, "teal").save(out, format=kind, **options)
    return out.getvalue()


@pytest.mark.parametrize("kind", ["BMP", "GIF", "ICO", "PCX", "PPM", "TGA", "TIFF"])
def test_other_image_formats_are_refused(kind):
    from kitty_ai.receipts.ocr import prepare_image

    data = encode(kind)
    Image.open(io.BytesIO(data)).close()  # Pillow itself would read it
    with pytest.raises(UnidentifiedImageError):
        prepare_image(data)


@pytest.mark.parametrize(
    "data", [b"", b"not a photo", b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"RIFF\x04\x00\x00\x00WEBP"]
)
def test_bytes_that_are_no_photo_are_refused(data):
    from kitty_ai.receipts.ocr import prepare_image

    with pytest.raises(UnidentifiedImageError):
        prepare_image(data)


def test_a_big_photo_cut_short_is_refused():
    from kitty_ai.receipts.ocr import prepare_image

    data = encode("JPEG", (5000, 3000))
    with pytest.raises(OSError):
        prepare_image(data[: len(data) // 2])


@pytest.mark.parametrize("mode", ["RGB", "L"])
@pytest.mark.parametrize("kind", ["JPEG", "PNG"])
def test_jpeg_and_png_pass_through_untouched(kind, mode):
    from kitty_ai.receipts.ocr import prepare_image

    data = encode(kind, mode=mode)
    assert prepare_image(data) == data


def test_phone_jpegs_with_a_second_picture_still_pass():
    # Some phones append a depth or HDR picture: Pillow opens those as JPEG and then calls them MPO.
    from kitty_ai.receipts.ocr import prepare_image

    data = encode("MPO", save_all=True, append_images=[Image.new("RGB", (64, 48), "red")])
    assert Image.open(io.BytesIO(data)).format == "MPO"
    assert prepare_image(data) == data


@pytest.mark.parametrize("mode", ["RGB", "RGBA"])
def test_webp_reaches_the_ocr_engine_as_the_same_pixels_in_png(mode):
    from kitty_ai.receipts.ocr import prepare_image

    data = encode("WEBP", mode=mode, lossless=True)
    with Image.open(io.BytesIO(data)) as sent, Image.open(io.BytesIO(prepare_image(data))) as prepared:
        assert prepared.format == "PNG"
        assert (prepared.mode, prepared.size) == (sent.mode, sent.size)
        assert prepared.tobytes() == sent.tobytes()


@pytest.mark.parametrize("kind", ["PNG", "WEBP"])
def test_big_png_and_webp_are_scaled_down_too(kind):
    from kitty_ai.receipts.ocr import MAX_SIDE, prepare_image

    with Image.open(io.BytesIO(prepare_image(encode(kind, (5000, 3000))))) as prepared:
        assert (prepared.format, max(prepared.size)) == ("JPEG", MAX_SIDE)


ORIENTATION = 0x0112  # the EXIF tag


@pytest.mark.parametrize(
    ("kind", "orientation", "size", "corner"),
    [
        ("JPEG", 1, (4000, 2400), "top left"),
        ("JPEG", 3, (4000, 2400), "bottom right"),
        ("JPEG", 6, (2400, 4000), "top right"),
        ("JPEG", 8, (2400, 4000), "bottom left"),
        ("PNG", 6, (2400, 4000), "top right"),
        ("WEBP", 6, (2400, 4000), "top right"),
    ],
)
def test_big_photos_are_turned_upright(kind, orientation, size, corner):
    from kitty_ai.receipts.ocr import prepare_image

    # Stored with its top left quarter black: where that quarter ends up shows which way the photo was turned.
    photo = Image.new("RGB", (5000, 3000), "white")
    photo.paste("black", (0, 0, 2500, 1500))
    exif = Image.Exif()
    exif[ORIENTATION] = orientation
    out = io.BytesIO()
    photo.save(out, format=kind, exif=exif)

    with Image.open(io.BytesIO(prepare_image(out.getvalue()))) as prepared:
        assert (prepared.format, prepared.size) == ("JPEG", size)
        assert ORIENTATION not in prepared.getexif()  # or the OCR engine would turn it again
        grey = prepared.convert("L")
    width, height = size
    quarters = {
        f"{row} {column}": grey.getpixel((x, y))
        for row, y in (("top", height // 4), ("bottom", height * 3 // 4))
        for column, x in (("left", width // 4), ("right", width * 3 // 4))
    }
    assert [name for name, shade in quarters.items() if shade < 128] == [corner]


@pytest.mark.parametrize("kind", ["PNG", "WEBP"])  # for a JPEG, Pillow drops EXIF it can't read as it opens the file
def test_a_big_photo_with_damaged_exif_is_read_as_stored(kind):
    from kitty_ai.receipts.ocr import prepare_image

    data = encode(kind, (5000, 3000), exif=b"Exif\x00\x00not a TIFF header")
    with Image.open(io.BytesIO(data)) as sent, pytest.raises(SyntaxError):
        sent.getexif()  # Pillow itself can't read it
    with Image.open(io.BytesIO(prepare_image(data))) as prepared:
        assert prepared.size == (4000, 2400)


# Prepares the photo on stdin where Pillow's ImageMath extension can't be imported, as in the image (README.md).
WITHOUT_IMAGEMATH = """
import sys
sys.modules["PIL._imagingmath"] = None
from kitty_ai.receipts.ocr import prepare_image
sys.stdout.buffer.write(prepare_image(sys.stdin.buffer.read()))
"""


@pytest.mark.parametrize("size", [(640, 480), (5000, 3000)])
@pytest.mark.parametrize("kind", ["JPEG", "PNG", "WEBP"])
def test_photos_are_prepared_the_same_without_imagemath(kind, size):
    from kitty_ai.receipts.ocr import prepare_image

    data = encode(kind, size)
    out = subprocess.run([sys.executable, "-c", WITHOUT_IMAGEMATH], input=data, capture_output=True, timeout=60)
    assert out.stdout == prepare_image(data), out.stderr

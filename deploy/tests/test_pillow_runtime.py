"""CVE-2026-137940 (Pillow's ImageMath, no fixed release yet): neither image that ships Pillow ships its ImageMath
extension, and Kitty's photo code does without it. Why, and when to undo it: services/ai/README.md."""

import io
import json
import re
import subprocess
import sys

import pytest

from helpers import REPO

SITE = "lib/python3.13/site-packages/PIL"
EXTENSION = "_imagingmath.*.so"
SANITIZE = REPO / "services/ledger/src/Kitty.Ledger/Features/Documents/sanitize.py"


def instructions(service: str) -> list[str]:
    """The Dockerfile's instructions, each on one line, without comments."""
    text = (REPO / "services" / service / "Dockerfile").read_text(encoding="utf-8")
    text = re.sub(r"^\s*#.*\n", "", text, flags=re.M)
    return [line.strip() for line in re.sub(r"\s*\\\n\s*", " ", text).splitlines() if line.strip()]


def only(lines: list[str], part: str) -> int:
    (found,) = [i for i, line in enumerate(lines) if part in line]
    return found


def python_check(line: str) -> str:
    """The program a RUN gives `python -c`, which has to compile and to find the extension gone. The images that ship have
    no shell, so a RUN in them is a JSON array."""
    code = json.loads(line.removeprefix("RUN "))[-1] if line.startswith("RUN [") else re.search(r'-c "([^"]+)"$', line)[1]
    compile(code, "Dockerfile", "exec")
    assert "assert importlib.util.find_spec('PIL._imagingmath') is None" in code
    return code


def without_imagemath(code: str, *args, source=b"") -> subprocess.CompletedProcess:
    """Runs `code` where the extension can't be imported, as in the images."""
    pytest.importorskip("PIL")
    blocked = f"import sys; sys.modules['PIL._imagingmath'] = None; {code}"
    return subprocess.run([sys.executable, "-B", "-c", blocked, *map(str, args)], input=source, capture_output=True,
                          timeout=60)  # fmt: skip


def test_ai_leaves_the_extension_out_before_the_runtime_stage_copies_the_environment():
    lines = instructions("ai")
    removal = only(lines, EXTENSION)
    # Only that file, and not `rm -f`: a Pillow without it has to stop the build, so this gets looked at.
    assert lines[removal].startswith(f"RUN rm .venv/{SITE}/{EXTENSION} && .venv/bin/python -c ")
    runtime = only(lines, " AS runtime")
    installs = [i for i, line in enumerate(lines) if re.search(r"\buv (sync|pip|add)\b|\bpip install\b", line)]
    assert installs and max(installs) < removal < runtime < only(lines, "COPY --from=build /app/.venv /app/.venv")
    check = python_check(lines[removal])
    for needed in ("prepare_image", "'JPEG', 'PNG', 'WEBP'"):
        assert needed in check
    # And once more in the image that ships, where the OCR engine has to read a receipt.
    shipped = only(lines, "RapidOcr().read(")
    assert shipped > only(lines, "FROM scratch")
    assert "import kitty_ai.main" in python_check(lines[shipped])


def test_ledger_takes_the_extension_out_in_the_step_that_installs_pillow():
    lines = instructions("ledger")
    removal = only(lines, EXTENSION)
    assert removal > only(lines, " AS runtime")
    steps = [step.strip() for step in lines[removal].split("&&")]
    # The same RUN: a later one would leave the file in the layer below.
    install = only(steps, "pip install")
    assert "--require-hashes" in steps[install]
    assert steps[install + 1] == f"rm /usr/local/{SITE}/{EXTENSION}"
    assert not any("pip install" in line for line in lines[removal + 1:])
    smoke = only(lines, "Features/Documents/sanitize.py")
    assert smoke > only(lines, "FROM scratch")  # in the image that ships
    check = python_check(lines[smoke])
    for needed in ("'JPEG', 'PNG', 'WEBP'", "'PDF'", "/BaseFont /Helvetica", "b'not a document'"):
        assert needed in check


def test_no_service_uses_imagemath():
    sources = [p for service in ("ai", "ledger") for p in (REPO / "services" / service / "src").rglob("*.py")]
    assert SANITIZE in sources
    assert [p.name for p in sources if re.search("ImageMath|_imagingmath", p.read_text(encoding="utf-8"))] == []


def test_the_ai_images_own_check_passes_without_it():
    lines = instructions("ai")
    check = python_check(lines[only(lines, EXTENSION)])
    out = without_imagemath(f"sys.path.insert(0, sys.argv[1]); {check}", REPO / "services/ai/src")
    assert out.returncode == 0, out.stderr


@pytest.mark.parametrize("kind", ["JPEG", "PNG", "WEBP"])
def test_the_document_renderer_works_without_it(kind):
    image = pytest.importorskip("PIL.Image")
    photo = io.BytesIO()
    image.new("RGB", (64, 48), "teal").save(photo, kind)
    renderer = "import runpy; runpy.run_path(sys.argv[1], run_name='__main__')"
    out = without_imagemath(renderer, SANITIZE, source=photo.getvalue())
    assert (out.returncode, out.stdout[:3]) == (0, b"\xff\xd8\xff"), out.stderr

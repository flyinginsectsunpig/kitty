"""How the ledger's document renderer (Features/Documents/sanitize.py) runs Poppler: bounded output, time and, on Linux,
memory, CPU, files and core dumps. Python stands in for Poppler and Pillow is stubbed, so only the last test needs them."""

import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import time
import types

import pytest

from helpers import REPO

SCRIPT = REPO / "services/ledger/src/Kitty.Ledger/Features/Documents/sanitize.py"
REFUSED = (ValueError, subprocess.CalledProcessError)  # exit 2, the ledger's 400; a timeout is neither
INFO = b"Title:           Invoice\nPages:           2\nEncrypted:       no\nPage size:       595 x 842 pts (A4)\n"
linux = pytest.mark.skipif(sys.platform != "linux", reason="resource limits are Linux only")


class Page:
    """What Image.open returns for a rendered page."""

    size = (1273, 1800)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def convert(self, mode):
        return mode


@pytest.fixture
def worker(monkeypatch):
    pil = types.ModuleType("PIL")
    pil.Image = types.SimpleNamespace(
        DecompressionBombWarning=type("DecompressionBombWarning", (Warning,), {}),
        DecompressionBombError=type("DecompressionBombError", (Exception,), {}),
        open=lambda *_, **__: Page(),
    )
    pil.ImageOps = None
    monkeypatch.setitem(sys.modules, "PIL", pil)
    spec = importlib.util.spec_from_file_location("sanitize", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run(worker, code, source=b"", limit=1024):
    return worker.poppler(sys.executable, ["-c", f"import sys\n{code}"], source, limit)


def test_input_and_output_arrive_whole_up_to_the_limit(worker):
    source = os.urandom(3 * 1024 * 1024)
    assert run(worker, "sys.stdout.buffer.write(sys.stdin.buffer.read())", source, len(source)) == source


def test_one_byte_over_the_limit_is_refused(worker):
    with pytest.raises(REFUSED):
        run(worker, "sys.stdout.buffer.write(b'x' * 1025)")


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_endless_output_is_stopped(worker, stream):
    # Stopped by its size: a timeout would raise TimeoutExpired, which isn't in REFUSED.
    with pytest.raises(REFUSED):
        run(worker, f"while True: sys.{stream}.buffer.write(b'x' * 65536)")


def test_a_parser_warning_is_refused(worker):
    with pytest.raises(REFUSED):
        run(worker, "sys.stderr.write('Syntax Warning')")


def test_a_failing_tool_is_refused(worker):
    with pytest.raises(subprocess.CalledProcessError):
        run(worker, "sys.exit(3)")


def test_a_tool_that_leaves_its_input_unread_still_answers(worker):
    assert run(worker, "sys.stdout.buffer.write(b'done')", b"x" * worker.LIMIT) == b"done"


def test_a_stuck_tool_times_out(worker, monkeypatch):
    monkeypatch.setattr(worker, "TIMEOUT", 1)
    started = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired):
        run(worker, "import time; time.sleep(60)", b"x" * worker.LIMIT)
    assert time.monotonic() - started < 20


def test_a_missing_tool_is_an_outage_not_a_verdict(worker):
    with pytest.raises(FileNotFoundError):
        worker.poppler("kitty-no-such-tool", [], b"", 1024)


@linux
def test_linux_limits_apply_to_the_tool_only(worker):
    import resource

    kinds = [resource.RLIMIT_CORE, resource.RLIMIT_FSIZE, resource.RLIMIT_CPU, resource.RLIMIT_AS]
    before = [resource.getrlimit(k) for k in kinds]
    wanted = [0, worker.LIMIT, worker.TIMEOUT + 1, worker.MEMORY]
    wanted = [[w if had == resource.RLIM_INFINITY else min(w, had) for had in pair] for w, pair in zip(wanted, before, strict=True)]
    code = f"import json, resource; sys.stdout.write(json.dumps([resource.getrlimit(k) for k in {[int(k) for k in kinds]}]))"
    assert json.loads(run(worker, code)) == wanted
    assert [resource.getrlimit(k) for k in kinds] == before


# The worker in a process of its own that lowers its limits first: pytest couldn't raise a hard one again afterwards.
# Prints the limits the tool ran under, then whether the worker's own stayed as they were.
LOWERED = """
import importlib.util, json, resource, sys, types
pil = types.ModuleType("PIL")
pil.Image = types.SimpleNamespace(DecompressionBombWarning=type("DecompressionBombWarning", (Warning,), {}))
pil.ImageOps = None
sys.modules["PIL"] = pil
spec = importlib.util.spec_from_file_location("sanitize", sys.argv[1])
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
kind = getattr(resource, sys.argv[2])
soft, hard = json.loads(sys.argv[3])
resource.setrlimit(kind, (soft, resource.getrlimit(kind)[1] if hard is None else hard))
before = resource.getrlimit(kind)
show = f"import json, resource; print(json.dumps(resource.getrlimit({int(kind)})))"
tool = json.loads(worker.poppler(sys.executable, ["-c", show], b"", 1024))
print(json.dumps([tool, resource.getrlimit(kind) == before]))
"""
MIB = 1024 * 1024


@linux
@pytest.mark.parametrize(
    ("kind", "inherited", "wanted"),
    [
        ("RLIMIT_FSIZE", [MIB, None], [MIB, 10 * MIB]),  # None: the hard limit stays as the test run has it
        ("RLIMIT_FSIZE", [MIB, 20 * MIB], [MIB, 10 * MIB]),
        ("RLIMIT_FSIZE", [MIB, 2 * MIB], [MIB, 2 * MIB]),
        ("RLIMIT_FSIZE", [15 * MIB, 20 * MIB], [10 * MIB, 10 * MIB]),
        ("RLIMIT_CPU", [4, 60], [4, 6]),
        ("RLIMIT_CPU", [4, 5], [4, 5]),
    ],
)
def test_linux_limits_already_lower_are_kept(kind, inherited, wanted):
    out = subprocess.run([sys.executable, "-B", "-c", LOWERED, str(SCRIPT), kind, json.dumps(inherited)],
                         capture_output=True, timeout=60)
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == [wanted, True]


@linux
def test_linux_tool_cannot_take_more_memory(worker):
    code = "try: bytearray(1 << 30)\nexcept MemoryError: sys.stdout.write('refused')"
    assert run(worker, code) == b"refused"


def test_pages_are_rendered_one_at_a_time_within_their_limits(worker, monkeypatch):
    calls = []

    def poppler(tool, args, source, limit):
        calls.append((tool, args, limit))
        return INFO if tool == "pdfinfo" else b""

    monkeypatch.setattr(worker, "poppler", poppler)
    assert list(worker.pages(b"%PDF-")) == ["RGB", "RGB"]
    assert calls == [
        ("pdfinfo", [], 65536),
        ("pdftoppm", ["-singlefile", "-f", "1", "-l", "1", "-scale-to", "1800"], 1800 * 1800 * 3 + 64),
        ("pdftoppm", ["-singlefile", "-f", "2", "-l", "2", "-scale-to", "1800"], 1800 * 1800 * 3 + 64),
    ]


@pytest.mark.parametrize(
    "info",
    [
        b"",
        INFO.replace(b" 2\n", b" 0\n"),
        INFO.replace(b" 2\n", b" 7\n"),
        INFO.replace(b" no\n", b" yes (print:yes copy:no)\n"),
        # The title is the document's own text: it can't speak for pdfinfo.
        INFO.replace(b"Invoice", b"Invoice\nPages:           1"),
        INFO.replace(b" no\n", b" yes (print:yes copy:no)\n").replace(b"Invoice", b"Invoice\nEncrypted:       no"),
    ],
)
def test_unsupported_or_ambiguous_details_are_refused(worker, monkeypatch, info):
    monkeypatch.setattr(worker, "poppler", lambda *_: info)
    with pytest.raises(ValueError, match="unsupported PDF"):
        next(worker.pages(b"%PDF-"))


def test_details_with_windows_line_ends_are_read(worker, monkeypatch):
    monkeypatch.setattr(worker, "poppler", lambda *_: INFO.replace(b"\n", b"\r\n"))
    assert next(worker.pages(b"%PDF-")) == "RGB"


@pytest.mark.skipif(not (shutil.which("pdfinfo") and shutil.which("pdftoppm")), reason="needs Poppler")
def test_a_real_pdf_comes_back_rebuilt():
    image = pytest.importorskip("PIL.Image")
    pdf = io.BytesIO()
    pages = [image.new("RGB", (595, 842), colour) for colour in ("teal", "white", "red")]
    pages[0].save(pdf, "PDF", save_all=True, append_images=pages[1:])
    # As DocumentInspection.cs starts it.
    environment = {name: os.environ[name] for name in ("PATH", "SystemRoot") if name in os.environ}
    out = subprocess.run([sys.executable, "-I", "-B", str(SCRIPT)], input=pdf.getvalue(), capture_output=True,
                         timeout=60, env=environment)
    assert (out.returncode, out.stdout[:5]) == (0, b"%PDF-"), out.stderr

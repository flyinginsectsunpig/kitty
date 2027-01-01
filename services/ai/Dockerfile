# Build context: repository root.  docker build -f services/ai/Dockerfile .
# Built for amd64 and arm64 (the production VM is ARM); every Python wheel used here ships both.
FROM ghcr.io/astral-sh/uv:0.13.8 AS uv

FROM python:3.13.18-slim-trixie AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY services/ai/pyproject.toml services/ai/uv.lock services/ai/README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY services/ai/src ./src
RUN uv sync --frozen --no-dev --no-editable
# CVE-2026-137940 has no fixed Pillow yet: its ImageMath extension, which Kitty never uses, stays out of the image
# (README.md, "Pillow without ImageMath"). No -f: a Pillow that no longer has the file fails here, to be looked at.
# Then, as the service prepares them, photos of every type it takes come out readable, small and scaled down.
RUN rm .venv/lib/python3.13/site-packages/PIL/_imagingmath.*.so \
 && .venv/bin/python -c "import importlib.util, io; from PIL import Image; from kitty_ai.receipts.ocr import prepare_image; \
assert importlib.util.find_spec('PIL._imagingmath') is None, 'ImageMath'; \
photo = lambda kind, size: (out := io.BytesIO(), Image.new('RGB', size, 'teal').save(out, kind), out.getvalue())[2]; \
sizes = [Image.open(io.BytesIO(prepare_image(photo(kind, size)))).convert('L').size \
    for kind in ('JPEG', 'PNG', 'WEBP') for size in ((640, 480), (5000, 3000))]; \
assert sizes == [(640, 480), (4000, 2400)] * 3, sizes"
# Fetch the OCR models now, so the running service never downloads anything.
RUN .venv/bin/python -c "from rapidocr import RapidOCR; RapidOCR()"

FROM python:3.13.18-slim-trixie AS runtime
# Debian's security fixes published since the base image was built, and no pip at runtime: the service never
# installs anything, and pip's bundled urllib3 and msgpack only add vulnerabilities (phase 5c's Trivy gate).
# images.yml rebuilds this stage without cache (no-cache-filters: runtime), so each build gets that day's fixes.
# ensurepip is pip again, as a bundled wheel.
# Python's SQLite and terminal modules go too, before `assemble` below looks at what Python links to: nothing here uses
# them (drafts are in Postgres), and they alone bring in Debian's SQLite, ncurses and readline. No -f: a Python without
# one of these files fails here, to be looked at.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
 && python -m pip uninstall -y pip && rm -rf /usr/local/lib/python3.13/ensurepip \
 && (cd /usr/local/lib/python3.13/lib-dynload && rm _sqlite3.*.so _curses.*.so _curses_panel.*.so readline.*.so)
RUN useradd --system --uid 10001 --no-create-home kitty
WORKDIR /app
COPY --from=build /app/.venv /app/.venv
COPY contracts/currencies.json /app/contracts/currencies.json
# Only the Debian packages Python and the wheels need, whole and with their dpkg records (deploy/k3s/RUNBOOK.md, "What
# the ai and ledger images ship"). Only the script is mounted: services/ can hold local files and secrets.
RUN --mount=type=bind,source=services/runtime_root.py,target=/mnt/runtime_root.py \
    python -B /mnt/runtime_root.py assemble /runtime-root --programs /usr/local /app

# What ships. There's no shell in here, so every RUN below has to be a JSON array.
FROM scratch AS image
COPY --from=runtime /runtime-root/ /
COPY --from=runtime /usr/local/ /usr/local/
COPY --from=runtime /app/ /app/
ENV PATH=/app/.venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 \
    KITTY_CURRENCIES=/app/contracts/currencies.json PYTHONUNBUFFERED=1
WORKDIR /app
USER kitty
# Smoke, as the service's user: the filesystem itself (TLS, DNS, time zones, /tmp, Python's modules, dpkg's records), then
# the whole app imports and the OCR engine reads a receipt, without ImageMath. Last, the app with its MCP server on: the
# MCP SDK's client, never used here, is the only dependency that imports sqlite3, and the server has to do without it.
RUN --mount=type=bind,source=services/runtime_root.py,target=/mnt/runtime_root.py \
    ["/usr/local/bin/python3", "-I", "-B", "/mnt/runtime_root.py", "check", "--uid", "10001", "--programs", "/usr/local", "/app", \
    "--removed", "_sqlite3", "_curses", "_curses_panel", "readline"]
RUN ["python", "-I", "-B", "-c", "import importlib.util, io; from PIL import Image, ImageDraw, ImageFont; \
import kitty_ai.main; from kitty_ai.receipts.ocr import RapidOcr; \
assert importlib.util.find_spec('PIL._imagingmath') is None, 'ImageMath'; \
photo = Image.new('RGB', (640, 220), 'white'); draw = ImageDraw.Draw(photo); font = ImageFont.load_default(size=36); \
[draw.text((30, y), line, fill='black', font=font) for y, line in ((30, 'Burger      120,00'), (95, 'TOTAL       120,00'))]; \
out = io.BytesIO(); photo.save(out, 'JPEG', quality=95); text = RapidOcr().read(out.getvalue()); \
assert 'Burger' in text and '120' in text and 'TOTAL' in text.upper(), text"]
RUN ["python", "-I", "-B", "-c", "from mcp.server import MCPServer; from kitty_ai.main import create_app; \
from kitty_ai.settings import Settings; \
app = create_app(Settings(auth_issuer='http://keycloak.test/realms/kitty', ledger_url='x', web_url='http://localhost:3000', \
    mcp_public_url='http://localhost:5085/mcp', mcp_client_secret='s')); \
assert '/mcp' in [getattr(route, 'path', None) for route in app.routes], app.routes"]
RUN ["uvicorn", "--version"]
EXPOSE 8000
CMD ["uvicorn", "kitty_ai.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]

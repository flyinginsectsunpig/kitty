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
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
 && python -m pip uninstall -y pip
RUN useradd --system --uid 10001 --no-create-home kitty
WORKDIR /app
COPY --from=build /app/.venv /app/.venv
COPY contracts/currencies.json /app/contracts/currencies.json
ENV PATH="/app/.venv/bin:$PATH" KITTY_CURRENCIES=/app/contracts/currencies.json PYTHONUNBUFFERED=1
USER kitty
EXPOSE 8000
CMD ["uvicorn", "kitty_ai.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]

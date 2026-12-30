# Build context: repository root.  docker build -f services/ledger/Dockerfile .
# The SDK stage runs on the build machine's architecture and cross-compiles for the target (amd64 or arm64).
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0 AS build
ARG TARGETARCH
WORKDIR /src

COPY global.json Directory.Build.props Directory.Packages.props ./
COPY contracts/ contracts/
COPY aspire/Kitty.ServiceDefaults/Kitty.ServiceDefaults.csproj aspire/Kitty.ServiceDefaults/
COPY services/ledger/src/Kitty.Ledger/Kitty.Ledger.csproj services/ledger/src/Kitty.Ledger/
RUN dotnet restore services/ledger/src/Kitty.Ledger/Kitty.Ledger.csproj -a $TARGETARCH

COPY aspire/Kitty.ServiceDefaults/ aspire/Kitty.ServiceDefaults/
COPY services/ledger/src/Kitty.Ledger/ services/ledger/src/Kitty.Ledger/
RUN dotnet publish services/ledger/src/Kitty.Ledger/Kitty.Ledger.csproj -c Release -a $TARGETARCH --no-restore -o /app

# The ASP.NET Core runtime the ledger ran on before (chiseled: no ICU, so globalization stays invariant below).
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled AS dotnet

# One image for the ledger and its document renderer (Features/Documents/sanitize.py): Python with Pillow, and
# Poppler's pdfinfo and pdftoppm. The scanner is not in here: clamd runs beside the ledger (services/ledger/README.md).
FROM python:3.13.18-slim-trixie AS runtime
# Debian's security fixes published since the base image was built; only poppler-utils on top. Pillow is the exact
# wheel services/ai/uv.lock pins (the renderer's development venv), hash-checked, never built from source. No pip at
# runtime: nothing is installed after this. Pillow's ImageMath extension, which the renderer never uses, is taken out:
# CVE-2026-137940 has no fixed Pillow yet (services/ai/README.md, "Pillow without ImageMath").
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends poppler-utils fonts-liberation fontconfig && fc-cache -f \
 && rm -rf /var/lib/apt/lists/* \
 && printf '%s\n' 'pillow==13.0.0 --hash=sha256:19b66ca0a4d25cc0200b381ce824c7ea090db61427315e73cfb05dbf1b35c369 --hash=sha256:5f56499c1a74d2b862beb0c33b8016f99d095858455df9d21583bbbc1c15b582' > /tmp/renderer.txt \
 && pip install --no-cache-dir --only-binary=:all: --require-hashes -r /tmp/renderer.txt \
 && rm /usr/local/lib/python3.13/site-packages/PIL/_imagingmath.*.so \
 && rm /tmp/renderer.txt && python -m pip uninstall -y pip
# The same non-root user as the .NET images (uid 1654), numeric so Kubernetes can check runAsNonRoot.
RUN useradd --uid 1654 --user-group --create-home --shell /usr/sbin/nologin app && chown 1654 /var/cache/fontconfig
COPY --from=dotnet /usr/share/dotnet /usr/share/dotnet
WORKDIR /app
COPY --from=build /app .
ENV ASPNETCORE_HTTP_PORTS=8080 DOTNET_RUNNING_IN_CONTAINER=true DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=true \
    Documents__Python=/usr/local/bin/python3
USER 1654
# Smoke, as the ledger runs it (its user, an environment with only PATH, -I -B): without ImageMath, a JPEG, a PNG, a WebP
# and a PDF come back rebuilt, and anything else is refused (exit 2). A build without a working renderer fails here, not
# on someone's upload.
RUN python3 -I -B -c "import importlib.util, io, os, subprocess; from PIL import Image; \
assert importlib.util.find_spec('PIL._imagingmath') is None, 'ImageMath'; \
img = Image.new('RGB', (64, 48), 'teal'); \
file = lambda kind: (out := io.BytesIO(), img.save(out, kind), out.getvalue())[2]; \
run = lambda data: subprocess.run([os.environ['Documents__Python'], '-I', '-B', 'Features/Documents/sanitize.py'], \
    input=data, capture_output=True, timeout=30, env={'PATH': os.environ['PATH']}); \
photos = [run(file(kind)) for kind in ('JPEG', 'PNG', 'WEBP')]; \
assert all(p.returncode == 0 and p.stdout[:3] == bytes([255, 216, 255]) for p in photos), [p.returncode for p in photos]; \
out = run(file('PDF')); assert out.returncode == 0 and out.stdout[:5] == b'%PDF-', ('pdf', out.returncode); \
assert run(b'not a document').returncode == 2, 'refusal'"
EXPOSE 8080
ENTRYPOINT ["/usr/share/dotnet/dotnet", "Kitty.Ledger.dll"]

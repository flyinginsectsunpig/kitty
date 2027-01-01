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
# CVE-2026-137940 has no fixed Pillow yet (services/ai/README.md, "Pillow without ImageMath"). ensurepip is pip again, as
# a bundled wheel. The font cache is made below, in the image that ships.
# Python's terminal modules go too, before `assemble` below looks at what Python links to: the renderer never uses them,
# and they alone bring in Debian's ncurses and readline. SQLite's stays: Poppler needs that library anyway, through NSS.
# No -f: a Python without one of these files fails here, to be looked at.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends poppler-utils fonts-liberation fontconfig \
 && rm -rf /var/lib/apt/lists/* /var/cache/fontconfig/* \
 && printf '%s\n' 'pillow==13.0.0 --hash=sha256:19b66ca0a4d25cc0200b381ce824c7ea090db61427315e73cfb05dbf1b35c369 --hash=sha256:5f56499c1a74d2b862beb0c33b8016f99d095858455df9d21583bbbc1c15b582' > /tmp/renderer.txt \
 && pip install --no-cache-dir --only-binary=:all: --require-hashes -r /tmp/renderer.txt \
 && rm /usr/local/lib/python3.13/site-packages/PIL/_imagingmath.*.so \
 && rm /tmp/renderer.txt && python -m pip uninstall -y pip && rm -rf /usr/local/lib/python3.13/ensurepip \
 && (cd /usr/local/lib/python3.13/lib-dynload && rm _curses.*.so _curses_panel.*.so readline.*.so)
# The same non-root user as the .NET images (uid 1654), numeric so Kubernetes can check runAsNonRoot. Its home is empty:
# --create-home would put bash's files in it.
RUN useradd --uid 1654 --user-group --no-create-home --shell /usr/sbin/nologin app \
 && install -d -o app -g app -m 700 /home/app && chown 1654 /var/cache/fontconfig
COPY --from=dotnet /usr/share/dotnet /usr/share/dotnet
WORKDIR /app
COPY --from=build /app .
# Only the Debian packages Poppler, Python and .NET need, whole and with their dpkg records (deploy/k3s/RUNBOOK.md, "What
# the ai and ledger images ship"). Only the script is mounted: services/ can hold local files and secrets.
RUN --mount=type=bind,source=services/runtime_root.py,target=/mnt/runtime_root.py \
    python3 -B /mnt/runtime_root.py assemble /runtime-root --programs /usr/local /usr/share/dotnet /app \
    --packages poppler-utils fonts-liberation fontconfig --generated /etc/fonts /var/cache/fontconfig /home/app

# What ships. There's no shell in here, so every RUN below has to be a JSON array.
FROM scratch AS image
COPY --from=runtime /runtime-root/ /
COPY --from=runtime /usr/local/ /usr/local/
COPY --from=runtime /usr/share/dotnet/ /usr/share/dotnet/
COPY --from=runtime /app/ /app/
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 \
    ASPNETCORE_HTTP_PORTS=8080 DOTNET_RUNNING_IN_CONTAINER=true DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=true \
    Documents__Python=/usr/local/bin/python3
WORKDIR /app
USER 1654
RUN ["fc-cache", "-f"]
# Smoke, as the ledger's user: the filesystem itself (TLS, DNS, time zones, /tmp, Python's modules, dpkg's records).
RUN --mount=type=bind,source=services/runtime_root.py,target=/mnt/runtime_root.py \
    ["python3", "-I", "-B", "/mnt/runtime_root.py", "check", "--uid", "1654", "--programs", "/usr/local", "/usr/share/dotnet", "/app", \
    "--removed", "_curses", "_curses_panel", "readline"]
# Then the renderer as the ledger runs it (an environment with only PATH, -I -B): without ImageMath, a JPEG, a PNG, a WebP
# and a PDF come back rebuilt, so does a PDF whose Helvetica has to come from the image's fonts, and anything else is
# refused (exit 2). A build without a working renderer fails here, not on someone's upload. .NET only lists its runtimes:
# that loads its native host, and arm64 is built under emulation, where .NET programs aren't reliable.
RUN ["python3", "-I", "-B", "-c", "import importlib.util, io, itertools, os, subprocess; from PIL import Image; \
assert importlib.util.find_spec('PIL._imagingmath') is None, 'ImageMath'; \
img = Image.new('RGB', (64, 48), 'teal'); \
file = lambda kind: (out := io.BytesIO(), img.save(out, kind), out.getvalue())[2]; \
start = lambda *command, data=b'': subprocess.run(command, input=data, capture_output=True, timeout=30, \
    env={'PATH': os.environ['PATH']}); \
run = lambda data: start(os.environ['Documents__Python'], '-I', '-B', 'Features/Documents/sanitize.py', data=data); \
photos = [run(file(kind)) for kind in ('JPEG', 'PNG', 'WEBP')]; \
assert all(p.returncode == 0 and p.stdout[:3] == bytes([255, 216, 255]) for p in photos), [p.returncode for p in photos]; \
out = run(file('PDF')); assert out.returncode == 0 and out.stdout[:5] == b'%PDF-', ('pdf', out.returncode); \
bodies = [b'<< /Type /Catalog /Pages 2 0 R >>', b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>', \
    b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', \
    b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', \
    b'<< /Length 36 >>\\nstream\\nBT /F1 24 Tf 20 40 Td (Kitty) Tj ET \\nendstream']; \
objects = [b'%d 0 obj\\n%s\\nendobj\\n' % item for item in enumerate(bodies, 1)]; \
places = list(itertools.accumulate(map(len, objects), initial=9)); \
text = b''.join([b'%PDF-1.4\\n', *objects, b'xref\\n0 6\\n0000000000 65535 f \\n', \
    *(b'%010d 00000 n \\n' % place for place in places[:-1]), \
    b'trailer\\n<< /Size 6 /Root 1 0 R >>\\nstartxref\\n%d\\n%%%%EOF\\n' % places[-1]]); \
out = run(text); assert out.returncode == 0 and out.stdout[:5] == b'%PDF-', ('text pdf', out.returncode); \
font = start('fc-match', 'Helvetica'); assert b'Liberation' in font.stdout and not font.stderr, font; \
assert run(b'not a document').returncode == 2, 'refusal'; \
net = start('/usr/share/dotnet/dotnet', '--list-runtimes'); assert b'Microsoft.AspNetCore.App 10.' in net.stdout, net"]
EXPOSE 8080
ENTRYPOINT ["/usr/share/dotnet/dotnet", "Kitty.Ledger.dll"]

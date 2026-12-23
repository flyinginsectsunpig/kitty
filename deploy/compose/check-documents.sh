#!/usr/bin/env bash
# Checks attached-document inspection where it really runs: inside the ledger container, as the ledger's user.
#   - clamd answers on the ledger's 127.0.0.1:3310, listens on no other address, finds the EICAR test file and passes
#     a clean one;
#   - the renderer rebuilds a JPEG and a PDF exactly as the ledger runs it (only PATH, -I -B), and refuses the rest;
#   - the ledger isn't root.
# Synthetic bytes only, made inside the container; nothing is uploaded anywhere.
# Usage, from anywhere:
#   bash deploy/compose/check-documents.sh          the Compose stack (deploy/compose/.env)
#   bash deploy/compose/check-documents.sh --e2e    the E2E stack (e2e-up.sh runs it)
#   bash deploy/compose/check-documents.sh --k8s    the k3s cluster, namespace kitty (KITTY_NAMESPACE to change it)
#   CHECK_DOCUMENTS_WAIT_SECONDS  how long clamd may take to answer (default 600: a first start downloads signatures)
set -euo pipefail
cd "$(dirname "$0")"
wait_seconds="${CHECK_DOCUMENTS_WAIT_SECONDS:-600}"
ns=""

case "${1:-}" in
  "") compose=(docker compose -f docker-compose.yml --env-file .env) ;;
  --e2e) compose=(docker compose -p kitty-e2e -f docker-compose.yml -f e2e.override.yml --env-file e2e.env) ;;
  --k8s) ns="${KITTY_NAMESPACE:-kitty}" ;;
  *) echo "usage: check-documents.sh [--e2e | --k8s]" >&2; exit 2 ;;
esac

if [ -n "$ns" ]; then
  kubectl -n "$ns" rollout status deployment/kitty-ledger --timeout=10m
  run=(kubectl -n "$ns" exec -i deployment/kitty-ledger -c ledger --)
  scanner_up() { true; } # the kubelet restarts a stopped clamav; the wait's limit still applies
  scanner_logs() { kubectl -n "$ns" get pods -l app.kubernetes.io/name=kitty-ledger; kubectl -n "$ns" logs deployment/kitty-ledger -c clamav --tail 40; }
else
  run=("${compose[@]}" exec -T ledger)
  scanner_up() { [ -n "$("${compose[@]}" ps -q --status running clamav)" ]; }
  scanner_logs() { "${compose[@]}" ps; "${compose[@]}" logs --tail 40 clamav; }
fi

# A ledger that isn't running, or an image from before the renderer (no Python), fails here rather than waiting for a
# scanner it can't ask.
if ! "${run[@]}" python3 -I -B -c 'import PIL' 2>/dev/null; then
  echo "FAIL the ledger isn't running, or its image has no renderer (python3 with Pillow)" >&2
  exit 1
fi

# clamd listens once its signatures are loaded. Asked from the ledger's side, so a scanner that isn't in the ledger's
# network namespace never counts as ready. A scanner container that has stopped fails at once.
ping='import socket, sys
with socket.create_connection(("127.0.0.1", 3310), timeout=5) as s:
    s.sendall(b"zPING\0")
    sys.exit(0 if s.recv(16).rstrip(b"\0") == b"PONG" else 1)'
deadline=$((SECONDS + wait_seconds))
until "${run[@]}" python3 -I -B -c "$ping" 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ] || ! scanner_up; then
    echo "FAIL the document scanner never answered on the ledger's 127.0.0.1:3310 (waited up to ${wait_seconds}s)" >&2
    scanner_logs >&2 || true
    exit 1
  fi
  sleep 5
done
echo "ok   clamd answers on the ledger's 127.0.0.1:3310"

"${run[@]}" python3 -I -B - <<'PY'
import io, os, socket, struct, subprocess, sys
from PIL import Image

failures = 0


def check(name, ok, detail):
    global failures
    print(f"ok   {name}" if ok else f"FAIL {name} ({detail})")
    failures += 0 if ok else 1


def scan(data):
    # clamd's INSTREAM, as the ledger sends it. Returns the reply without its NUL.
    with socket.create_connection(("127.0.0.1", 3310), timeout=15) as s:
        s.sendall(b"zINSTREAM\0" + struct.pack(">I", len(data)) + data + struct.pack(">I", 0))
        reply = b""
        while not reply.endswith(b"\0") and len(reply) < 1024:
            chunk = s.recv(1024)
            if not chunk:
                break
            reply += chunk
    return reply.rstrip(b"\0").decode("ascii", "replace")


def listeners(path):
    # Addresses listening on port 3310 in this network namespace (the ledger's, shared with clamd).
    try:
        with open(path) as table:
            rows = [row.split() for row in table.read().splitlines()[1:]]
    except FileNotFoundError:
        return set()
    return {row[1].split(":")[0] for row in rows if row[3] == "0A" and int(row[1].split(":")[1], 16) == 3310}


def render(data):
    # As Features/Documents/DocumentInspection.cs starts it.
    return subprocess.run([os.environ["Documents__Python"], "-I", "-B", "/app/Features/Documents/sanitize.py"],
                          input=data, capture_output=True, timeout=30, env={"PATH": os.environ["PATH"]})


def text_pdf():
    # One page of text in Helvetica, not embedded: the font comes from the system, if it has one.
    text = b"BT /F1 24 Tf 20 40 Td (Kitty) Tj ET"
    bodies = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
              b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> "
              b"/Contents 5 0 R >>", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
              b"<< /Length %d >>\nstream\n%s\nendstream" % (len(text), text)]
    pdf, offsets = bytearray(b"%PDF-1.4\n"), []
    for number, body in enumerate(bodies, 1):
        offsets.append(len(pdf))
        pdf += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    xref = len(pdf)
    pdf += b"xref\n0 %d\n0000000000 65535 f \n" % (len(bodies) + 1)
    pdf += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    pdf += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(bodies) + 1, xref)
    return bytes(pdf)


v4, v6 = listeners("/proc/net/tcp"), listeners("/proc/net/tcp6")
check("clamd listens on 127.0.0.1 only", v4 == {"0100007F"} and not v6, f"IPv4 {sorted(v4)}, IPv6 {sorted(v6)}")

# The industry's harmless test file, put together here so no file on disk carries it.
eicar = ("X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS" + "-TEST-FILE!$H+H*").encode()
for name, data, ok in [("the EICAR test file is found", eicar, lambda r: r.startswith("stream: ") and r.endswith(" FOUND")),
                       ("a clean file passes", b"kitty synthetic clean bytes\n" * 64, lambda r: r == "stream: OK")]:
    try:
        reply = scan(data)
        check(name, ok(reply), "an unexpected reply")
    except OSError as error:
        check(name, False, type(error).__name__)

image = Image.new("RGB", (64, 48), "teal")
jpeg, pdf = io.BytesIO(), io.BytesIO()
image.save(jpeg, "JPEG")
image.save(pdf, "PDF")
out = render(jpeg.getvalue())
check("a JPEG comes back rebuilt", out.returncode == 0 and out.stdout[:3] == b"\xff\xd8\xff", f"exit {out.returncode}")
out = render(pdf.getvalue())
check("a PDF comes back rebuilt (Poppler)", out.returncode == 0 and out.stdout[:5] == b"%PDF-", f"exit {out.returncode}")
out = render(b"not a document")
check("anything else is refused", out.returncode == 2, f"exit {out.returncode}")
check("the ledger isn't root", os.getuid() != 0, f"uid {os.getuid()}")

out = render(text_pdf())
check("a PDF using unembedded Helvetica renders", out.returncode == 0 and out.stdout.startswith(b"%PDF-"), f"exit {out.returncode}")
animated = io.BytesIO()
image.save(animated, "PNG", save_all=True, append_images=[Image.new("RGB", image.size, "red")])
check("animated PNG is refused", render(animated.getvalue()).returncode == 2, "unexpected renderer result")

print("All document checks passed." if failures == 0 else f"{failures} document check(s) failed.")
sys.exit(1 if failures else 0)
PY

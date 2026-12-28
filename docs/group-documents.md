# Group documents and payment acknowledgements

## Try it locally

Use synthetic files and three separate accounts. Record an ordinary payment in Settle up. Open that payment under Paid and choose Proof and acknowledgement. The payer can attach, replace and withdraw a proof. The recipient can download it, confirm receipt or report a problem. A third member can still see the existing payment but has no proof controls. No document command writes expenses, covers, settlements or balances.

The payer previews the intended audience. With an unclaimed recipient the file stays private, even after the placeholder joins. Refresh and replace the document deliberately to share it with the newly linked recipient. A stale audience or concurrent response returns a conflict. Acknowledgements refer to the evidence version at response time and never imply bank verification.

Open an existing expense to see its receipts. The creator and payers can upload a private copy or explicitly share one with the entire group. An ordinary member sees only shared receipts. Withdrawn or expired copies and files attached to deleted records are inaccessible. Removing a file cannot retract previously downloaded copies.

## Local runtime

Use the normal ledger Postgres and blob settings. The additive GroupDocuments EF migration adds folders, document metadata and payment responses. Apply only through the normal approved local migration workflow. No backfill or replacement of receipt scans is needed.

The ledger handles bounded JSON uploads directly. All files are inspected before storage. Windows uses the local AMSI provider. Other systems expect a loopback ClamAV daemon on port 3310. No fallback permits uploads after a scanner failure. The renderer runs as a child process with a limited environment and deadline. It uses the local services/ai/.venv Python with Pillow or an explicit interpreter path in Documents__Python. PDF handling requires pdfinfo and pdftoppm on the process PATH. The content does not go through Kitty AI.

Accepted inputs are single-frame JPEG, PNG and WebP photos and simple unencrypted PDFs of up to six pages. Maximum input and cleaned output are each 10 MiB. Images are redrawn as JPEG. PDF pages become a new image-only PDF. Signatures, searchable text, active content and original metadata are not preserved. Keep original records elsewhere. Check legibility before relying on a copy.

The private group-documents container stores only the cleaned bytes under random object IDs. Reads use the authenticated ledger, check the parent and document audience and compare the stored SHA-256 digest. The 12-month expiry is calculated per uploaded version. Withdrawal immediately denies access. An hourly job removes withdrawn, expired and parent-deleted files in batches and reconciles stray blobs older than a day. Financial records, response history and minimal file metadata remain. Storage limits are eight active documents per parent, 250 per uploader and 1,000 per group.

## Verification and release boundary

The ordinary integration suite substitutes an inspection implementation for portability. Set KITTY_REAL_INSPECTION=1 for the DocumentTests class to exercise the real scanner and renderer with synthetic PNG and two-page PDF files. Tests for inspection refusal, outage and timeout deliberately inject failures in either mode. Integration tests use disposable Postgres, Azurite and Redpanda containers.

Before production rollout, provide and verify the scanner and renderer in the target runtime. The ledger image supplies the renderer (Python, Pillow and Poppler's pdfinfo and pdftoppm) but not the scanner: clamd runs beside the ledger, as services/ledger/README.md describes. Use a restricted execution boundary with memory and CPU limits, no outbound file processing, current scanner definitions and maintained decoders. Verify upload limits at the gateway, backup retention, storage cleanup, document readability and device-level upload/download on a real Android handset and browser. No production rollout is included here.

Advance rent collections and new supplier instalments belong to Phase 2.

# Decision: opted-in invoice extraction

Status: deferred. This release changes no code path, consent setting or AI prompt.

## Question

Can Kitty suggest an amount and due date from an invoice a member attaches to a bill, if they opt in?

## Findings

- Bill invoices already pass the local inspection and redraw pipeline in group-documents.md. The cleaned copy is an image-only JPEG or PDF with no searchable text.
- Sending a document, page image or extracted text to Kitty AI or any hosted model is excluded. The AI service reads only authorised planning summaries, and drafts carry no document fields. `services/ai/tests/test_planning_regressions.py` asserts both.
- A feasible path is local OCR inside the existing restricted renderer boundary, producing a review-only draft visible to the uploader alone. It needs a new runtime dependency, CPU and memory limits, measured accuracy on synthetic South African invoices and a separate consent step.

## Decision

Do not extract now. The document consent model stays unchanged. Revisit only through a separate approved change covering consent copy, an uploader-only audience, retention of extracted fields, failure behaviour and a privacy review. Until then members type bill amounts themselves.

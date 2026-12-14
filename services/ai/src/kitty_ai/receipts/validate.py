"""Turns what the model read into the event the ledger gets, in minor units of the bill's currency, and
rejects it unless items plus charges come to the printed total (within 1%). In South Africa VAT is already
in the prices, so tax is added as a charge only when that is what makes the receipt add up. Discount lines come
off the item above them; a bill has no lines below zero."""

import re
from decimal import Decimal, InvalidOperation

from kitty_ai.contracts.kitty.events.v1 import receipts_pb2 as pb
from kitty_ai.currencies import exponent
from kitty_ai.receipts.schema import ExtractedReceipt

Reason = pb.ScanFailure.Reason


def parse_amount(text: str | None, exp: int) -> int | None:
    """A printed amount ("1 234,50", "R 120,00", "1,234.50") in minor units, or None if it isn't one."""
    if text is None:
        return None
    s = re.sub(r"[^\d.,-]", "", text)
    if not s or s.startswith("-") or not any(c.isdigit() for c in s):
        return None
    last_sep = max(s.rfind(","), s.rfind("."))
    if last_sep >= 0 and 1 <= len(s) - last_sep - 1 <= 2 and exp > 0:
        whole, frac = s[:last_sep], s[last_sep + 1 :]
    else:
        whole, frac = s, ""
    whole = re.sub(r"[.,]", "", whole)
    try:
        value = Decimal(f"{whole or 0}.{frac or 0}")
    except InvalidOperation:
        return None
    return int(value.scaleb(exp).to_integral_value())


def parse_discount(text: str, exp: int) -> int | None:
    """A printed minus amount ("-R15.98", "15.98-", "(15.98)") as a positive number of minor units, or None."""
    s = re.sub(r"[\u2212\u2013]", "-", text)  # a real minus sign or a dash
    s = re.sub(r"[^\d.,()-]", "", s)
    if not (s.startswith("-") or s.endswith("-") or (s.startswith("(") and s.endswith(")"))):
        return None
    return parse_amount(s.strip("-()"), exp)


def _take_off(items: list[pb.ParsedItem], discount: int) -> None:
    """Takes a discount off the last item, and whatever is left of it off the ones before."""
    for item in reversed(items):
        cut = min(item.line_total_minor, discount)
        item.line_total_minor -= cut
        discount -= cut


def _items(receipt: ExtractedReceipt, exp: int, take_off_discounts: bool) -> list[pb.ParsedItem]:
    items: list[pb.ParsedItem] = []
    for line in receipt.items:
        discount = parse_discount(line.line_total, exp)
        if discount is not None:
            if take_off_discounts:
                _take_off(items, discount)
            continue
        amount = parse_amount(line.line_total, exp)
        if amount is None or not line.description.strip():
            continue
        items.append(
            pb.ParsedItem(description=line.description.strip(), quantity=max(1, line.quantity), line_total_minor=amount)
        )
    return items


def _agrees(subtotal: int, total: int) -> bool:
    return abs(subtotal - total) * 100 <= total


def to_parsed(receipt: ExtractedReceipt, currency: str) -> pb.ParsedReceipt | int:
    """The parsed receipt in the bill's currency, or a ScanFailure.Reason."""
    exp = exponent(currency)
    if not _items(receipt, exp, take_off_discounts=False):
        return Reason.NO_ITEMS

    charges = [
        pb.ParsedCharge(kind=kind, amount_minor=amount)
        for kind, raw in (("tip", receipt.tip), ("service", receipt.service_charge), ("delivery", receipt.delivery))
        if (amount := parse_amount(raw, exp))
    ]
    total = parse_amount(receipt.total, exp)
    if total is None:
        return Reason.TOTALS_MISMATCH

    tax = parse_amount(receipt.tax, exp)
    # Some slips print a saving that is already in the prices: those add up best with the discounts left alone.
    fits = []
    for take_off_discounts in (True, False):
        items = _items(receipt, exp, take_off_discounts)
        subtotal = sum(i.line_total_minor for i in items) + sum(c.amount_minor for c in charges)
        if _agrees(subtotal, total):
            fits.append((abs(subtotal - total), 0, items))
        elif tax and _agrees(subtotal + tax, total):
            fits.append((abs(subtotal + tax - total), tax, items))
    if not fits:
        return Reason.TOTALS_MISMATCH
    _, added_tax, items = min(fits, key=lambda fit: fit[:2])  # the closest; level, the one without tax
    if added_tax:
        charges.append(pb.ParsedCharge(kind="other", amount_minor=added_tax))

    return pb.ParsedReceipt(
        merchant=receipt.merchant.strip(),
        receipt_date=receipt.date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", receipt.date or "") else "",
        currency=currency,
        items=items,
        charges=charges,
        total_minor=total,
    )

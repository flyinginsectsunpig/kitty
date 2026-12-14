import pytest

from kitty_ai.contracts.kitty.events.v1 import receipts_pb2 as pb
from kitty_ai.receipts.schema import ExtractedItem, ExtractedReceipt
from kitty_ai.receipts.validate import parse_amount, to_parsed

Reason = pb.ScanFailure.Reason


def receipt(items, total, **charges) -> ExtractedReceipt:
    return ExtractedReceipt(
        merchant="Mzansi Grill",
        date="2026-11-20",
        items=[ExtractedItem(description=d, quantity=q, line_total=t) for d, q, t in items],
        total=total,
        **charges,
    )


def test_totals_within_one_percent_pass():
    result = to_parsed(receipt([("Burger", 1, "120.00"), ("Coke", 2, "50.00")], "187.00", tip="17.00"), "ZAR")
    assert isinstance(result, pb.ParsedReceipt)
    assert [(i.description, i.quantity, i.line_total_minor) for i in result.items] == [
        ("Burger", 1, 12000),
        ("Coke", 2, 5000),
    ]
    assert [(c.kind, c.amount_minor) for c in result.charges] == [("tip", 1700)]
    assert (result.total_minor, result.currency, result.merchant, result.receipt_date) == (
        18700,
        "ZAR",
        "Mzansi Grill",
        "2026-11-20",
    )


def test_rounding_within_one_percent_still_passes():
    assert isinstance(to_parsed(receipt([("Burger", 1, "120.00")], "121.00"), "ZAR"), pb.ParsedReceipt)


def test_off_by_more_than_one_percent_fails():
    assert to_parsed(receipt([("Burger", 1, "120.00")], "150.00"), "ZAR") == Reason.TOTALS_MISMATCH


def test_vat_inclusive_tax_is_not_added():
    result = to_parsed(receipt([("Burger", 1, "100.00")], "100.00", tax="13.04"), "ZAR")
    assert isinstance(result, pb.ParsedReceipt)
    assert list(result.charges) == []


def test_additive_tax_becomes_other_charge():
    result = to_parsed(receipt([("Burger", 1, "100.00")], "108.00", tax="8.00"), "USD")
    assert [(c.kind, c.amount_minor) for c in result.charges] == [("other", 800)]


def test_service_and_delivery_charges():
    result = to_parsed(receipt([("Pizza", 1, "200.00")], "250.00", service_charge="20.00", delivery="30.00"), "ZAR")
    assert [(c.kind, c.amount_minor) for c in result.charges] == [("service", 2000), ("delivery", 3000)]


def test_no_items_fails():
    assert to_parsed(receipt([], "0.00"), "ZAR") == Reason.NO_ITEMS


def test_unreadable_total_fails():
    assert to_parsed(receipt([("Burger", 1, "120.00")], "see slip"), "ZAR") == Reason.TOTALS_MISMATCH


def test_quantity_below_one_counts_as_one():
    result = to_parsed(receipt([("Burger", 0, "120.00")], "120.00"), "ZAR")
    assert result.items[0].quantity == 1


def test_zero_decimal_currency():
    result = to_parsed(receipt([("Ramen", 1, "1,200")], "1,200"), "JPY")
    assert result.items[0].line_total_minor == 1200


def test_comma_decimal_prices():
    assert parse_amount("1 234,50", 2) == 123450
    assert parse_amount("R 120,00", 2) == 12000
    assert parse_amount("1,234.50", 2) == 123450
    assert parse_amount("1.234,50", 2) == 123450
    assert parse_amount("120", 2) == 12000
    assert parse_amount("-5.00", 2) is None
    assert parse_amount("abc", 2) is None


CHECKERS = [
    ("SBRITE ANTBAC 5S", 2, "R65.98"),
    ("XTRASAVE SCOURERS", 1, "-R15.98"),
    ("XTRASAVE SBRITE", 1, "-R10.00"),
    ("STA SFT ULTR 1L", 2, "R179.98"),
    ("XTRASAVE STA SFT1L", 1, "-R79.98"),
    ("CHECKOUT BAG CH", 1, "R1.30"),
]


def lines(result) -> list[tuple[str, int]]:
    assert isinstance(result, pb.ParsedReceipt)
    return [(i.description, i.line_total_minor) for i in result.items]


def test_a_discount_comes_off_the_item_above_it():
    result = to_parsed(receipt(CHECKERS, "R141.30", tax="R18.43"), "ZAR")
    assert lines(result) == [("SBRITE ANTBAC 5S", 4000), ("STA SFT ULTR 1L", 10000), ("CHECKOUT BAG CH", 130)]
    assert list(result.charges) == []


@pytest.mark.parametrize("printed", ["-R5.00", "R-5.00", "- 5,00", "5.00-", "R5.00 -", "(5.00)", "−5.00", "–5.00"])
def test_every_way_a_discount_is_printed(printed):
    assert lines(to_parsed(receipt([("Milk", 1, "30.00"), ("SAVE", 1, printed)], "25.00"), "ZAR")) == [("Milk", 2500)]


def test_a_discount_bigger_than_the_item_above_carries_on_up():
    items = [("Wine", 1, "100.00"), ("Glass", 1, "10.00"), ("COMBO", 1, "-30.00")]
    assert lines(to_parsed(receipt(items, "80.00"), "ZAR")) == [("Wine", 8000), ("Glass", 0)]


def test_savings_already_in_the_prices_are_not_taken_off_again():
    assert lines(to_parsed(receipt([("Milk", 1, "25.00"), ("YOU SAVED", 1, "-5.00")], "25.00"), "ZAR")) == [
        ("Milk", 2500)
    ]


def test_a_discount_with_additive_tax():
    result = to_parsed(receipt([("Shirt", 1, "100.00"), ("SALE", 1, "-10.00")], "98.00", tax="8.00"), "USD")
    assert lines(result) == [("Shirt", 9000)]
    assert [(c.kind, c.amount_minor) for c in result.charges] == [("other", 800)]


def test_a_small_saving_already_in_the_prices_is_left_alone():
    items = [("Steak", 1, "995.00"), ("Wine", 1, "205.00"), ("YOU SAVED", 1, "-10.00")]
    assert lines(to_parsed(receipt(items, "1200.00"), "ZAR")) == [("Steak", 99500), ("Wine", 20500)]


def test_a_saving_about_the_size_of_the_vat_is_left_alone():
    result = to_parsed(receipt([("Steak", 1, "100.00"), ("YOU SAVED", 1, "-13.00")], "100.00", tax="13.04"), "ZAR")
    assert lines(result) == [("Steak", 10000)]
    assert list(result.charges) == []


def test_a_small_discount_that_is_not_in_the_prices_still_comes_off():
    items = [("Steak", 1, "995.00"), ("Wine", 1, "205.00"), ("PROMO", 1, "-10.00")]
    assert lines(to_parsed(receipt(items, "1190.00"), "ZAR")) == [("Steak", 99500), ("Wine", 19500)]


def test_only_discounts_is_no_items():
    assert to_parsed(receipt([("SAVE", 1, "-5.00")], "0.00"), "ZAR") == Reason.NO_ITEMS

import re
from .models import FeePaymentSession, JournalEntry

RECEIPT_NUMBER_REGEX = re.compile(r"^[A-Za-z0-9/_-]+$")
TRAILING_DIGITS_REGEX = re.compile(r"^(.*?)(\d+)$")
MAX_RECEIPT_LENGTH = 30


def validate_receipt_number(raw):
    """
    Validate and normalize a receipt number.
    Returns (cleaned_value, error_message_or_None).
    """
    cleaned = ("" if raw is None else str(raw)).strip()
    if not cleaned:
        return "", "Receipt number is required."
    if len(cleaned) > MAX_RECEIPT_LENGTH:
        return cleaned, f"Receipt number must be at most {MAX_RECEIPT_LENGTH} characters."
    if not RECEIPT_NUMBER_REGEX.match(cleaned):
        return cleaned, "Only letters, digits, hyphen (-), slash (/), and underscore (_) are allowed (no spaces)."
    return cleaned, None


def get_next_receipt_number(last_used):
    """
    Increment trailing digits preserving prefix and zero padding.
    Examples: 101 -> 102, 99 -> 100, i9 -> i10, R-0099 -> R-0100, 2026/045 -> 2026/046.
    Returns "" if empty or has no trailing digits (e.g. "d").
    """
    cleaned = ("" if last_used is None else str(last_used)).strip()
    if not cleaned:
        return ""
    m = TRAILING_DIGITS_REGEX.match(cleaned)
    if not m:
        return ""
    prefix, digits = m.group(1), m.group(2)
    next_num = int(digits) + 1
    padded = str(next_num).zfill(len(digits))
    candidate = f"{prefix}{padded}"
    if len(candidate) > MAX_RECEIPT_LENGTH:
        return ""
    return candidate


def allocate_next_system_receipt_number():
    """
    Atomically allocate the next plain-integer system receipt number (1, 2, 3, ...),
    starting at 1 and skipping any number already used in FeePaymentSession or JournalEntry.
    Must be called inside transaction.atomic().
    """
    from .models import FeeReceiptCounter

    counter, _ = FeeReceiptCounter.objects.select_for_update().get_or_create(
        key="fee_receipt_counter",
        defaults={"last_used_number": ""},
    )
    used_sess = FeePaymentSession.objects.exclude(receipt_number__isnull=True).exclude(receipt_number="").values_list("receipt_number", flat=True)
    used_je = JournalEntry.objects.exclude(receipt_number__isnull=True).exclude(receipt_number="").values_list("receipt_number", flat=True)
    used_lower = {str(x).strip().lower() for x in list(used_sess) + list(used_je)}

    n = 1
    while str(n) in used_lower:
        n += 1
    assigned = str(n)
    counter.last_used_number = assigned
    counter.save(update_fields=["last_used_number", "updated_at"])
    return assigned


def is_receipt_number_used(receipt_number):
    """
    Case-insensitive duplicate check across FeePaymentSession and JournalEntry.
    """
    cleaned = ("" if receipt_number is None else str(receipt_number)).strip()
    if not cleaned:
        return False
    return (
        FeePaymentSession.objects.filter(receipt_number__iexact=cleaned).exists()
        or JournalEntry.objects.filter(receipt_number__iexact=cleaned).exists()
    )


def resolve_next_free_receipt_number(last_used):
    """
    Compute the next receipt number from last_used and skip forward if already taken.
    Returns "" if last_used is empty or has no trailing digits.
    """
    candidate = get_next_receipt_number(last_used)
    if not candidate:
        return ""
    for _ in range(5000):
        if not is_receipt_number_used(candidate):
            return candidate
        nxt = get_next_receipt_number(candidate)
        if not nxt:
            return ""
        candidate = nxt
    return candidate


def allocate_next_system_receipt_number():
    """
    Atomically allocate the next plain-integer system receipt number (1, 2, 3, ...),
    starting at 1 and skipping any number already used in FeePaymentSession or JournalEntry.
    Must be called inside transaction.atomic().
    """
    from .models import FeeReceiptCounter

    counter, _ = FeeReceiptCounter.objects.select_for_update().get_or_create(
        key="fee_receipt_counter",
        defaults={"last_used_number": ""},
    )
    used_sess = FeePaymentSession.objects.exclude(receipt_number__isnull=True).exclude(receipt_number="").values_list("receipt_number", flat=True)
    used_je = JournalEntry.objects.exclude(receipt_number__isnull=True).exclude(receipt_number="").values_list("receipt_number", flat=True)
    used_lower = {str(x).strip().lower() for x in list(used_sess) + list(used_je)}

    n = 1
    while str(n) in used_lower:
        n += 1
    assigned = str(n)
    counter.last_used_number = assigned
    counter.save(update_fields=["last_used_number", "updated_at"])
    return assigned

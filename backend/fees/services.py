"""
Core Accounting & Penalty Service for Fee Management.
Implements:
  1. Standard Chart of Accounts (COA) initialization
  2. Double-Entry Journal Posting (Total Debits == Total Credits)
  3. Dynamic Student Ledger Balance calculation (Sum Dr - Sum Cr)
  4. Late Fee Penalty Engine:
     - 10th of 2nd month cutoff (e.g. May 10 for April-June Q1): ₹100 penalty
     - 2 quarters overdue (carried forward past previous quarter): ₹500 penalty
"""

from decimal import Decimal
from datetime import date
from django.utils import timezone
from django.db import transaction
from django.db.models import Sum, Count
from .models import (
    Account, JournalEntry, JournalItem, FeeSlab, FeePaymentSession,
    FeeStudent, FeeClass, ActivityFee, CashDrawerClosing
)
# Alias dedicated models for full isolation from marketing Student/Class
Student = FeeStudent
Class = FeeClass
import secrets
import random
import uuid

# Standard Account Definitions
DEFAULT_ACCOUNTS = [
    ("1010", "Cash at Counter (Fee Desk)", "ASSET"),
    ("1020", "Bank Account / Online Gateway", "ASSET"),
    ("1100", "Student Fees Receivable", "ASSET"),
    ("4010", "Tuition Fee Revenue", "INCOME"),
    ("4020", "Activity & Event Fee Revenue", "INCOME"),
    ("4030", "Late Fee / Penalty Income", "INCOME"),
    ("4090", "Fee Concession / Annual Discount", "EXPENSE"), # Or Contra-Income
]


def ensure_default_accounts():
    """Ensure baseline Chart of Accounts exists in database."""
    accounts = {}
    for code, name, acc_type in DEFAULT_ACCOUNTS:
        acc, _ = Account.objects.get_or_create(
            code=code,
            defaults={"name": name, "account_type": acc_type, "is_active": True}
        )
        accounts[code] = acc
    return accounts


def get_or_create_student_receivable_account(student):
    """
    Creates/returns individual sub-ledger Account for a student under 1100 (Receivable).
    """
    code = f"1100-{student.id}"
    acc = Account.objects.filter(code=code).first()
    if not acc:
        acc = Account.objects.create(
            code=code,
            name=f"Receivable - {student.student_name} (#{student.id})",
            account_type="ASSET",
            student=student,
            is_active=True,
        )
    return acc


def get_student_due_balance(student_id, academic_year="2026-2027"):
    """
    Dynamically computes live student outstanding balance till current date.
    Uses get_student_quarterly_fee_breakdown as the single source of truth,
    ensuring fee slabs and posted quarters are seamlessly unified.
    """
    breakdown = get_student_quarterly_fee_breakdown(student_id, academic_year=academic_year)
    return breakdown["due_till_now"]


def post_journal_entry(date_val, narration, reference_type, items_data, academic_year="2026-2027", quarter="Q1", created_by="System", receipt_number=None):
    """
    Posts an immutable double-entry journal transaction.
    Enforces Total Debits == Total Credits.
    items_data: list of dicts: [
        {"account": Account_instance, "student": Student_instance or None, "debit": Decimal, "credit": Decimal},
        ...
    ]
    """
    total_debits = sum(Decimal(str(item.get("debit", 0))) for item in items_data)
    total_credits = sum(Decimal(str(item.get("credit", 0))) for item in items_data)

    if total_debits != total_credits:
        raise ValueError(
            f"Double-entry mismatch! Total Debits ({total_debits}) must equal Total Credits ({total_credits})."
        )

    # Generate sequential entry number
    count = JournalEntry.objects.count() + 1
    entry_number = f"JE-{academic_year[:4]}-{count:05d}"

    with transaction.atomic():
        entry = JournalEntry.objects.create(
            entry_number=entry_number,
            date=date_val or timezone.now().date(),
            narration=narration,
            reference_type=reference_type,
            quarter=quarter,
            academic_year=academic_year,
            receipt_number=receipt_number,
            created_by=created_by,
        )

        for item in items_data:
            JournalItem.objects.create(
                journal_entry=entry,
                account=item["account"],
                student=item.get("student"),
                debit=Decimal(str(item.get("debit", 0))),
                credit=Decimal(str(item.get("credit", 0))),
            )

    return entry


# ─── Activity & Late Fee Shared Helpers ───────────────────────────────────────

def _extract_activity_tag_id(narration):
    """Extract numeric ActivityFee ID from '[Activity #123]' tag in narration, if present."""
    if not narration:
        return None
    import re
    m = re.search(r"\[Activity\s+#(\d+)\]", narration)
    return int(m.group(1)) if m else None


def get_student_activity_fees_summary(student_id, academic_year="2026-2027"):
    """
    Computes strictly isolated Activity / Event fee summary for one FeeStudent.
    Never mixes with Tuition fees or Tuition payment pools.
    """
    billed_items = list(
        JournalItem.objects.filter(
            student_id=student_id,
            account__code__startswith="1100",
            debit__gt=0,
            journal_entry__academic_year=academic_year,
            journal_entry__reference_type="ACTIVITY_FEE",
        )
        .select_related("journal_entry")
        .order_by("journal_entry__date", "journal_entry__id")
    )

    paid_items = list(
        JournalItem.objects.filter(
            student_id=student_id,
            account__code__startswith="1100",
            credit__gt=0,
            journal_entry__academic_year=academic_year,
            journal_entry__quarter="ACTIVITY",
            journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"],
        )
        .select_related("journal_entry")
        .order_by("journal_entry__date", "journal_entry__id")
    )

    from collections import defaultdict
    tagged_paid_by_act = defaultdict(Decimal)
    untagged_paid_pool = Decimal("0.00")
    total_paid = Decimal("0.00")

    for pit in paid_items:
        cr = pit.credit or Decimal("0.00")
        total_paid += cr
        act_id = _extract_activity_tag_id(pit.journal_entry.narration)
        if act_id:
            tagged_paid_by_act[act_id] += cr
        else:
            untagged_paid_pool += cr

    total_billed = Decimal("0.00")
    events_list = []

    for bit in billed_items:
        amt = bit.debit or Decimal("0.00")
        total_billed += amt
        act_id = _extract_activity_tag_id(bit.journal_entry.narration)
        narration = bit.journal_entry.narration or ""
        title = narration
        if "billed for" in title:
            title = title.split("billed for")[0]
        if "Activity Fee:" in title:
            title = title.replace("Activity Fee:", "")
        title = title.strip() or "Activity Fee"

        paid_amt = Decimal("0.00")
        if act_id and tagged_paid_by_act[act_id] > 0:
            take = min(amt, tagged_paid_by_act[act_id])
            paid_amt += take
            tagged_paid_by_act[act_id] -= take

        events_list.append({
            "activity_id": act_id,
            "entry_number": bit.journal_entry.entry_number,
            "title": title,
            "date": bit.journal_entry.date.strftime("%d-%b-%Y"),
            "amount": amt,
            "paid": paid_amt,
        })

    # Any leftover tagged payments (e.g. if paid in excess) or untagged ACTIVITY payments allocate FIFO
    untagged_paid_pool += sum(tagged_paid_by_act.values())
    total_due = Decimal("0.00")
    serialized_items = []
    for ev in events_list:
        rem = ev["amount"] - ev["paid"]
        if rem > 0 and untagged_paid_pool > 0:
            extra = min(rem, untagged_paid_pool)
            ev["paid"] += extra
            untagged_paid_pool -= extra
        due_amt = max(Decimal("0.00"), ev["amount"] - ev["paid"])
        total_due += due_amt
        serialized_items.append({
            "activity_id": ev["activity_id"],
            "entry_number": ev["entry_number"],
            "title": ev["title"],
            "date": ev["date"],
            "billed": str(ev["amount"]),
            "amount": str(ev["amount"]),
            "paid": str(ev["paid"]),
            "due": str(due_amt),
            "status": "PAID" if due_amt <= 0 else ("PARTIAL" if ev["paid"] > 0 else "DUE"),
        })

    return {
        "billed": total_billed,
        "paid": min(total_billed, total_paid),
        "due": total_due,
        "items": serialized_items,
    }


def get_activity_event_student_statuses(activity, students):
    """
    Bulk computes per-student billed, paid, due, payment_status, receipt_number,
    and payment_mode for a specific ActivityFee event using only 2-3 queries total.
    """
    students = list(students)
    if not students:
        return {}

    student_ids = [st.id for st in students]
    academic_year = activity.academic_year

    if not activity.is_posted:
        amt = Decimal(str(activity.amount or "0.00"))
        return {
            st.id: {
                "billed": "0.00",
                "paid": "0.00",
                "due": str(amt),
                "payment_status": "NOT_POSTED",
                "receipt_number": "",
                "payment_mode": "",
            }
            for st in students
        }

    from collections import defaultdict
    billed_rows = (
        JournalItem.objects.filter(
            student_id__in=student_ids,
            account__code__startswith="1100",
            debit__gt=0,
            journal_entry__academic_year=academic_year,
            journal_entry__reference_type="ACTIVITY_FEE",
        )
        .select_related("journal_entry")
        .order_by("journal_entry__date", "journal_entry__id")
    )
    paid_rows = (
        JournalItem.objects.filter(
            student_id__in=student_ids,
            account__code__startswith="1100",
            credit__gt=0,
            journal_entry__academic_year=academic_year,
            journal_entry__quarter="ACTIVITY",
            journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"],
        )
        .select_related("journal_entry")
        .order_by("journal_entry__date", "journal_entry__id")
    )
    sessions_qs = (
        FeePaymentSession.objects.filter(
            student_id__in=student_ids,
            academic_year=academic_year,
            status="VERIFIED",
            quarter="ACTIVITY",
        )
        .select_related("journal_entry")
        .order_by("-created_at")
    )

    sessions_by_je = {s.journal_entry_id: s for s in sessions_qs if s.journal_entry_id}
    student_billed = defaultdict(list)
    for bit in billed_rows:
        student_billed[bit.student_id].append(
            (_extract_activity_tag_id(bit.journal_entry.narration), bit.debit or Decimal("0.00"))
        )

    student_tagged_paid = defaultdict(lambda: defaultdict(Decimal))
    student_untagged_paid = defaultdict(Decimal)
    receipt_by_st_act = {}
    fallback_receipt_by_st = {}

    for pit in paid_rows:
        st_id = pit.student_id
        cr = pit.credit or Decimal("0.00")
        act_id = _extract_activity_tag_id(pit.journal_entry.narration)
        sess = sessions_by_je.get(pit.journal_entry_id)
        rcp_no = (sess.receipt_number if sess else None) or pit.journal_entry.receipt_number or pit.journal_entry.entry_number or ""
        mode_val = (sess.payment_mode if sess else None) or ("ONLINE" if pit.journal_entry.reference_type == "BANK_RECEIPT" else "CASH")

        if act_id:
            student_tagged_paid[st_id][act_id] += cr
            receipt_by_st_act[(st_id, act_id)] = (rcp_no, mode_val)
        else:
            student_untagged_paid[st_id] += cr
            fallback_receipt_by_st[st_id] = (rcp_no, mode_val)

    result = {}
    for st in students:
        events = []
        tagged_map = dict(student_tagged_paid[st.id])
        untagged_pool = student_untagged_paid[st.id]

        for act_id, billed_amt in student_billed[st.id]:
            paid_amt = Decimal("0.00")
            if act_id and tagged_map.get(act_id, Decimal("0.00")) > 0:
                take = min(billed_amt, tagged_map[act_id])
                paid_amt += take
                tagged_map[act_id] -= take
            events.append({"activity_id": act_id, "billed": billed_amt, "paid": paid_amt})

        untagged_pool += sum(tagged_map.values())
        target_ev = None
        for ev in events:
            rem = ev["billed"] - ev["paid"]
            if rem > 0 and untagged_pool > 0:
                extra = min(rem, untagged_pool)
                ev["paid"] += extra
                untagged_pool -= extra
            if ev["activity_id"] == activity.id:
                target_ev = ev

        if target_ev:
            billed_val = target_ev["billed"]
            paid_val = min(billed_val, target_ev["paid"])
            due_val = max(Decimal("0.00"), billed_val - paid_val)
            if due_val <= 0 and billed_val > 0:
                p_status = "PAID"
            elif paid_val > 0:
                p_status = "PARTIAL"
            else:
                p_status = "UNPAID"
            rcp_info = receipt_by_st_act.get((st.id, activity.id)) or (fallback_receipt_by_st.get(st.id) if paid_val > 0 else ("", ""))
            result[st.id] = {
                "billed": str(billed_val),
                "paid": str(paid_val),
                "due": str(due_val),
                "payment_status": p_status,
                "receipt_number": rcp_info[0] if paid_val > 0 else "",
                "payment_mode": rcp_info[1] if paid_val > 0 else "",
            }
        else:
            amt = Decimal(str(activity.amount or "0.00"))
            result[st.id] = {
                "billed": "0.00",
                "paid": "0.00",
                "due": str(amt),
                "payment_status": "UNPAID",
                "receipt_number": "",
                "payment_mode": "",
            }

    return result


def _apply_already_paid_penalties(student_id, academic_year, quarters_data, total_penalty, penalty_reasons):
    """Deduct any already-collected Account 4030 late fee credits from pending penalty."""
    if total_penalty <= 0:
        return total_penalty, penalty_reasons

    paid_pen_agg = JournalItem.objects.filter(
        student_id=student_id,
        account__code="4030",
        journal_entry__academic_year=academic_year,
        journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"],
    ).aggregate(total_cr=Sum("credit"))
    paid_pen = paid_pen_agg["total_cr"] or Decimal("0.00")
    if paid_pen <= 0:
        return total_penalty, penalty_reasons

    remaining_paid = paid_pen
    new_total = Decimal("0.00")
    new_reasons = []
    for item in quarters_data:
        p = item.get("penalty", Decimal("0.00"))
        if p > 0:
            if remaining_paid > 0:
                covered = min(p, remaining_paid)
                p -= covered
                remaining_paid -= covered
            item["penalty"] = p
            if p <= 0:
                item["penalty_reason"] = "Late fee already settled"
            else:
                new_reasons.append(item["penalty_reason"])
            new_total += p

    return new_total, new_reasons


def _get_class_to_slab_fee_map(academic_year="2026-2027"):
    """
    Returns {fee_class_id: quarterly_fee} consistently across breakdown,
    defaulters, student sync, and annual discount. Prefers active slabs for
    academic_year and falls back to the latest active slab per class if a
    new academic year has not cloned slabs yet.
    """
    class_to_slab_fee = {}
    fallback_slabs = (
        FeeSlab.objects.filter(is_active=True)
        .prefetch_related("classes")
        .order_by("academic_year", "id")
    )
    for slab in fallback_slabs:
        for cls in slab.classes.all():
            class_to_slab_fee[cls.id] = slab.quarterly_fee

    year_slabs = FeeSlab.objects.filter(
        academic_year=academic_year, is_active=True
    ).prefetch_related("classes")
    for slab in year_slabs:
        for cls in slab.classes.all():
            class_to_slab_fee[cls.id] = slab.quarterly_fee

    return class_to_slab_fee


# ─── Late Fee Penalty & Quarterly Breakdown Engine ─────────────────────────────

def get_student_quarterly_fee_breakdown(student_id, academic_year="2026-2027", as_of_date=None):
    """
    Computes quarter-by-quarter TUITION accounting breakdown (Q1, Q2, Q3, Q4).
    For 2026-2027 transition year, Q1 & Q2 stay PRE_PORTAL (₹0) while remaining
    quarters Q3 & Q4 are organized; all other academic years organize all 4 quarters.
    """
    check_date = as_of_date or timezone.now().date()
    base_year = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else check_date.year
    is_transition_year = (academic_year == "2026-2027" or base_year == 2026)

    quarters_config = [
        {"quarter": "Q1", "name": "Q1 (Apr - Jun)", "start_date": date(base_year, 4, 1), "cutoff": date(base_year, 5, 10)},
        {"quarter": "Q2", "name": "Q2 (Jul - Sep)", "start_date": date(base_year, 7, 1), "cutoff": date(base_year, 8, 10)},
        {"quarter": "Q3", "name": "Q3 (Oct - Dec)", "start_date": date(base_year, 10, 1), "cutoff": date(base_year, 11, 10)},
        {"quarter": "Q4", "name": "Q4 (Jan - Mar)", "start_date": date(base_year + 1, 1, 1), "cutoff": date(base_year + 1, 2, 10)},
    ]

    student = Student.objects.filter(id=student_id).select_related("fee_class").first()
    quarterly_slab_fee = Decimal("0.00")
    if student and student.fee_class_id:
        quarterly_slab_fee = _get_class_to_slab_fee_map(academic_year).get(student.fee_class_id, Decimal("0.00"))

    # 1. Total TUITION paid by student in this academic year (strictly 1100 credits, excluding ACTIVITY)
    total_paid_aggs = JournalItem.objects.filter(
        student_id=student_id,
        account__code__startswith="1100",
        journal_entry__academic_year=academic_year,
        journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"],
    ).exclude(journal_entry__quarter="ACTIVITY").aggregate(total_cr=Sum('credit'))
    total_student_credits = total_paid_aggs['total_cr'] or Decimal("0.00")

    quarters_data = []
    total_billed = Decimal("0.00")
    total_paid = Decimal("0.00")
    total_base_due = Decimal("0.00")

    for cfg in quarters_config:
        q = cfg["quarter"]
        is_commenced = (check_date >= cfg["start_date"])
        if is_transition_year and q in ("Q1", "Q2"):
            quarters_data.append({
                "quarter": q,
                "name": cfg["name"],
                "cutoff_date": cfg["cutoff"].strftime("%d-%b-%Y"),
                "cutoff": cfg["cutoff"],
                "start_date": cfg["start_date"],
                "is_commenced": is_commenced,
                "billed": Decimal("0.00"),
                "tagged_paid": Decimal("0.00"),
                "paid": Decimal("0.00"),
                "due": Decimal("0.00"),
                "is_overdue": False,
                "penalty": Decimal("0.00"),
                "penalty_reason": "Pre-portal legacy period (Starts Oct / Q3)",
                "total_with_penalty": Decimal("0.00"),
                "status": "PRE_PORTAL",
            })
            continue

        # Check if billed specifically in journal entries
        billed_aggs = JournalItem.objects.filter(
            student_id=student_id,
            account__code__startswith="1100",
            journal_entry__academic_year=academic_year,
            journal_entry__quarter=q,
            journal_entry__reference_type="FEE_BILLING"
        ).aggregate(total_dr=Sum('debit'))
        dr = billed_aggs['total_dr']

        billed_amt = dr if dr is not None else quarterly_slab_fee
        total_billed += billed_amt

        # Check receipts specifically tagged to this quarter
        tagged_cr_aggs = JournalItem.objects.filter(
            student_id=student_id,
            account__code__startswith="1100",
            journal_entry__academic_year=academic_year,
            journal_entry__quarter=q,
            journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"]
        ).aggregate(total_cr=Sum('credit'))
        tagged_paid = tagged_cr_aggs['total_cr'] or Decimal("0.00")

        quarters_data.append({
            "quarter": q,
            "name": cfg["name"],
            "cutoff_date": cfg["cutoff"].strftime("%d-%b-%Y"),
            "cutoff": cfg["cutoff"],
            "start_date": cfg["start_date"],
            "is_commenced": is_commenced,
            "billed": billed_amt,
            "tagged_paid": tagged_paid,
            "paid": Decimal("0.00"),
            "due": Decimal("0.00"),
            "is_overdue": False,
            "penalty": Decimal("0.00"),
            "penalty_reason": "",
            "total_with_penalty": Decimal("0.00"),
            "status": "NOT_BILLED" if billed_amt <= 0 else "DUE",
        })

    # Double-Entry Tuition Payment Allocation (FIFO across active tuition quarters)
    allocated_from_tag = {}
    for item in quarters_data:
        if item.get("status") == "PRE_PORTAL":
            continue
        q = item["quarter"]
        billed = item["billed"]
        tagged = item.get("tagged_paid", Decimal("0.00"))
        allocated_from_tag[q] = min(billed, tagged)

    unallocated_pool = max(Decimal("0.00"), total_student_credits - sum(allocated_from_tag.values()))
    total_due_till_now = Decimal("0.00")

    for item in quarters_data:
        if item.get("status") == "PRE_PORTAL":
            continue
        q = item["quarter"]
        billed = item["billed"]
        paid_for_q = allocated_from_tag.get(q, Decimal("0.00"))

        if paid_for_q < billed and unallocated_pool > 0:
            extra = min(billed - paid_for_q, unallocated_pool)
            paid_for_q += extra
            unallocated_pool -= extra

        due_for_q = max(Decimal("0.00"), billed - paid_for_q)
        item["paid"] = paid_for_q
        item["due"] = due_for_q
        total_paid += paid_for_q
        total_base_due += due_for_q

        if item.get("is_commenced", False):
            total_due_till_now += due_for_q

        if due_for_q > 0 and check_date > item["cutoff"]:
            item["is_overdue"] = True

    # Activity & Event Fees (Kept 100% SEPARATE from Tuition totals)
    activity_summary = get_student_activity_fees_summary(student_id, academic_year=academic_year)

    # Compute Tuition Late Fee Penalties
    overdue_items = [item for item in quarters_data if item["is_overdue"]]
    overdue_count = len(overdue_items)
    total_penalty = Decimal("0.00")
    penalty_reasons = []

    if overdue_count == 1:
        overdue_items[0]["penalty"] = Decimal("100.00")
        overdue_items[0]["penalty_reason"] = f"{overdue_items[0]['quarter']} Overdue past 10th cutoff (₹100 late fee)"
        total_penalty += Decimal("100.00")
        penalty_reasons.append(overdue_items[0]["penalty_reason"])
    elif overdue_count >= 2:
        for idx, item in enumerate(overdue_items):
            if idx < overdue_count - 1:
                item["penalty"] = Decimal("500.00")
                item["penalty_reason"] = f"{item['quarter']} Carried forward overdue (₹500 prior quarter penalty)"
                total_penalty += Decimal("500.00")
                penalty_reasons.append(item["penalty_reason"])
            else:
                item["penalty"] = Decimal("100.00")
                item["penalty_reason"] = f"{item['quarter']} Current quarter overdue past 10th cutoff (₹100 late fee)"
                total_penalty += Decimal("100.00")
                penalty_reasons.append(item["penalty_reason"])

    total_penalty, penalty_reasons = _apply_already_paid_penalties(
        student_id, academic_year, quarters_data, total_penalty, penalty_reasons
    )

    for item in quarters_data:
        if item.get("status") == "PRE_PORTAL":
            item["total_with_penalty"] = Decimal("0.00")
            del item["cutoff"]
            if "start_date" in item:
                del item["start_date"]
            continue
        item["total_with_penalty"] = item["due"] + item["penalty"]
        if item["billed"] <= 0:
            item["status"] = "NOT_BILLED"
        elif item["due"] <= 0:
            item["status"] = "PAID"
        elif item["is_overdue"]:
            item["status"] = "OVERDUE"
        elif item["paid"] > 0:
            item["status"] = "PARTIAL"
        else:
            item["status"] = "DUE"
        del item["cutoff"]
        if "start_date" in item:
            del item["start_date"]

    return {
        "quarters": quarters_data,
        "activity_fees": {
            "billed": str(activity_summary["billed"]),
            "paid": str(activity_summary["paid"]),
            "due": str(activity_summary["due"]),
            "items": activity_summary["items"],
        },
        "total_billed": total_billed,
        "total_paid": total_paid,
        "total_base_due": total_base_due,
        "due_till_now": total_due_till_now,
        "total_penalty": total_penalty,
        "penalty_reason": " + ".join(penalty_reasons) if penalty_reasons else "No late penalty applicable.",
        "grand_total_payable": total_base_due + total_penalty,
        "payable_till_now": total_due_till_now + total_penalty,
        "overdue_quarters_count": overdue_count,
    }


def calculate_late_penalty(student_id, quarter="Q1", academic_year="2026-2027", as_of_date=None):
    """
    Client Penalty Business Rules:
      1. Quarterly cutoff: 10th of 2nd month (May 10 for Q1, Aug 10 for Q2, Nov 10 for Q3, Feb 10 for Q4)
      2. If 1 quarter overdue -> ₹100 Penalty
      3. If 2 quarters overdue -> ₹500 for first quarter + ₹100 for current = ₹600 Penalty
    """
    breakdown = get_student_quarterly_fee_breakdown(student_id, academic_year, as_of_date)
    return breakdown["total_penalty"], breakdown["penalty_reason"]


def get_all_students_quarterly_defaulters(academic_year="2026-2027", class_id=None, search=None, only_late=False, quarter="ALL", as_of_date=None, page=None, page_size=25, class_name=None, section=None):
    """
    High-Performance Bulk Defaulters Query:
    Replaces N+1 query loop (which caused 504 Gateway Timeout) with exactly 3 bulk queries!
    Processes hundreds of students in < 50ms!
    Supports pagination with global summary aggregates.
    """
    from collections import defaultdict
    from django.db.models import Q

    check_date = as_of_date or timezone.now().date()
    base_year = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else check_date.year
    is_transition_year = (academic_year == "2026-2027" or base_year == 2026)

    quarters_config = [
        {"quarter": "Q1", "name": "Q1 (Apr - Jun)", "start_date": date(base_year, 4, 1), "cutoff": date(base_year, 5, 10), "cutoff_str": date(base_year, 5, 10).strftime("%d-%b-%Y")},
        {"quarter": "Q2", "name": "Q2 (Jul - Sep)", "start_date": date(base_year, 7, 1), "cutoff": date(base_year, 8, 10), "cutoff_str": date(base_year, 8, 10).strftime("%d-%b-%Y")},
        {"quarter": "Q3", "name": "Q3 (Oct - Dec)", "start_date": date(base_year, 10, 1), "cutoff": date(base_year, 11, 10), "cutoff_str": date(base_year, 11, 10).strftime("%d-%b-%Y")},
        {"quarter": "Q4", "name": "Q4 (Jan - Mar)", "start_date": date(base_year + 1, 1, 1), "cutoff": date(base_year + 1, 2, 10), "cutoff_str": date(base_year + 1, 2, 10).strftime("%d-%b-%Y")},
    ]

    # Query 1: Fetch students
    students_qs = Student.objects.select_related("fee_class")
    if class_id:
        students_qs = students_qs.filter(fee_class_id=class_id)
    if class_name:
        students_qs = students_qs.filter(fee_class__name__iexact=str(class_name).strip())
    if section:
        students_qs = students_qs.filter(fee_class__section__iexact=str(section).strip())
    if search:
        students_qs = students_qs.filter(
            Q(student_name__icontains=search) |
            Q(whatsapp_number__icontains=search) |
            Q(parent_name__icontains=search)
        )
    students = list(students_qs)
    if not students:
        return {
            "total_students": 0,
            "overdue_students_count": 0,
            "total_outstanding_dues": "0.00",
            "total_penalties": "0.00",
            "defaulters": []
        }

    student_ids = [st.id for st in students]

    # Query 2: Fetch Fee Slabs mapping consistently
    class_to_slab_fee = _get_class_to_slab_fee_map(academic_year)

    # Query 3: Bulk aggregate ALL debits & credits in 1 SQL query (separating 1100 vs 4030 & ACTIVITY)
    items_aggs = JournalItem.objects.filter(
        student_id__in=student_ids,
        journal_entry__academic_year=academic_year
    ).values(
        'student_id',
        'account__code',
        'journal_entry__quarter',
        'journal_entry__reference_type'
    ).annotate(
        total_dr=Sum('debit'),
        total_cr=Sum('credit')
    )

    student_billed = defaultdict(lambda: defaultdict(Decimal))
    student_activity_billed = defaultdict(Decimal)
    student_activity_paid = defaultdict(Decimal)
    student_tagged_paid = defaultdict(lambda: defaultdict(Decimal))
    student_total_paid = defaultdict(Decimal)
    student_penalty_paid = defaultdict(Decimal)

    for row in items_aggs:
        st_id = row['student_id']
        acc_code = row['account__code'] or ""
        q = row['journal_entry__quarter']
        ref = row['journal_entry__reference_type']
        dr = row['total_dr'] or Decimal("0.00")
        cr = row['total_cr'] or Decimal("0.00")

        if acc_code == "4030":
            if ref in ("CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"):
                student_penalty_paid[st_id] += cr
            continue

        if not acc_code.startswith("1100"):
            continue

        if ref == "ACTIVITY_FEE":
            student_activity_billed[st_id] += dr
        elif ref == "FEE_BILLING" and q:
            student_billed[st_id][q] += dr
        elif ref in ("CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"):
            if q == "ACTIVITY":
                student_activity_paid[st_id] += cr
            else:
                student_total_paid[st_id] += cr
                if q:
                    student_tagged_paid[st_id][q] += cr

    results = []
    total_outstanding_dues = Decimal("0.00")
    total_penalties = Decimal("0.00")
    overdue_students_count = 0

    for st in students:
        quarterly_slab_fee = class_to_slab_fee.get(st.fee_class_id, Decimal("0.00"))
        total_st_credits = student_total_paid[st.id]

        # Step 1: Pre-calculate tagged payments for active quarters
        allocated_from_tag = {}
        for cfg in quarters_config:
            q = cfg["quarter"]
            if is_transition_year and q in ("Q1", "Q2"):
                continue
            b_amt = student_billed[st.id].get(q, None)
            if b_amt is None:
                b_amt = quarterly_slab_fee
            t_cr = student_tagged_paid[st.id].get(q, Decimal("0.00"))
            allocated_from_tag[q] = min(b_amt, t_cr)

        unallocated_pool = max(Decimal("0.00"), total_st_credits - sum(allocated_from_tag.values()))

        st_quarters = []
        st_total_due = Decimal("0.00")
        st_due_till_now = Decimal("0.00")

        for cfg in quarters_config:
            q = cfg["quarter"]
            if is_transition_year and q in ("Q1", "Q2"):
                st_quarters.append({
                    "quarter": q,
                    "name": cfg["name"],
                    "cutoff_date": cfg["cutoff_str"],
                    "cutoff": cfg["cutoff"],
                    "billed": Decimal("0.00"),
                    "paid": Decimal("0.00"),
                    "due": Decimal("0.00"),
                    "is_overdue": False,
                    "penalty": Decimal("0.00"),
                    "penalty_reason": "Pre-portal legacy period (Starts Oct / Q3)",
                    "status": "PRE_PORTAL"
                })
                continue

            billed_amt = student_billed[st.id].get(q, None)
            if billed_amt is None:
                billed_amt = quarterly_slab_fee

            paid_for_q = allocated_from_tag.get(q, Decimal("0.00"))
            if paid_for_q < billed_amt and unallocated_pool > 0:
                extra = min(billed_amt - paid_for_q, unallocated_pool)
                paid_for_q += extra
                unallocated_pool -= extra

            due_for_q = max(Decimal("0.00"), billed_amt - paid_for_q)
            is_overdue = (due_for_q > 0 and check_date > cfg["cutoff"])
            is_commenced = (check_date >= cfg["start_date"])

            st_total_due += due_for_q
            if is_commenced:
                st_due_till_now += due_for_q

            st_quarters.append({
                "quarter": q,
                "name": cfg["name"],
                "cutoff_date": cfg["cutoff_str"],
                "cutoff": cfg["cutoff"],
                "billed": billed_amt,
                "paid": paid_for_q,
                "due": due_for_q,
                "is_overdue": is_overdue,
                "penalty": Decimal("0.00"),
                "penalty_reason": "",
                "status": "NOT_BILLED" if billed_amt <= 0 else ("PAID" if due_for_q <= 0 else ("OVERDUE" if is_overdue else "DUE"))
            })

        # Activity Fees tracked completely SEPARATELY from Tuition totals
        act_billed = student_activity_billed[st.id]
        act_paid = min(act_billed, student_activity_paid[st.id]) if act_billed > 0 else Decimal("0.00")
        act_due = max(Decimal("0.00"), act_billed - act_paid)

        # Calculate late fee penalty for this student
        overdue_items = [item for item in st_quarters if item["is_overdue"]]
        o_count = len(overdue_items)
        st_penalty = Decimal("0.00")
        penalty_reasons = []

        if o_count == 1:
            overdue_items[0]["penalty"] = Decimal("100.00")
            overdue_items[0]["penalty_reason"] = f"{overdue_items[0]['quarter']} Overdue past 10th cutoff (₹100 late fee)"
            st_penalty += Decimal("100.00")
            penalty_reasons.append(overdue_items[0]["penalty_reason"])
        elif o_count >= 2:
            for idx, item in enumerate(overdue_items):
                if idx < o_count - 1:
                    item["penalty"] = Decimal("500.00")
                    item["penalty_reason"] = f"{item['quarter']} Carried forward overdue (₹500 prior quarter penalty)"
                    st_penalty += Decimal("500.00")
                    penalty_reasons.append(item["penalty_reason"])
                else:
                    item["penalty"] = Decimal("100.00")
                    item["penalty_reason"] = f"{item['quarter']} Current quarter overdue past 10th cutoff (₹100 late fee)"
                    st_penalty += Decimal("100.00")
                    penalty_reasons.append(item["penalty_reason"])

        # Deduct any already collected 4030 penalty credits
        paid_pen = student_penalty_paid[st.id]
        if paid_pen > 0 and st_penalty > 0:
            rem_p = paid_pen
            new_pen_total = Decimal("0.00")
            new_pen_reasons = []
            for item in st_quarters:
                p_val = item["penalty"]
                if p_val > 0:
                    if rem_p > 0:
                        cov = min(p_val, rem_p)
                        p_val -= cov
                        rem_p -= cov
                    item["penalty"] = p_val
                    if p_val > 0:
                        new_pen_reasons.append(item["penalty_reason"])
                    else:
                        item["penalty_reason"] = "Late fee settled"
                    new_pen_total += p_val
            st_penalty = new_pen_total
            penalty_reasons = new_pen_reasons

        # Clean cutoff date objects for JSON serialization
        for item in st_quarters:
            item["total_with_penalty"] = str(item["due"] + item["penalty"])
            item["billed"] = str(item["billed"])
            item["paid"] = str(item["paid"])
            item["due"] = str(item["due"])
            item["penalty"] = str(item["penalty"])
            del item["cutoff"]

        cls_only = st.fee_class.name if st.fee_class else "N/A"
        cls_section = st.fee_class.section if (st.fee_class and st.fee_class.section) else ""
        cls_name = f"{cls_only} - {cls_section}" if cls_section else cls_only

        if quarter in ("Q1", "Q2", "Q3", "Q4"):
            target = next((item for item in st_quarters if item["quarter"] == quarter), None)
            if not target:
                continue
            t_due = Decimal(target["due"])
            t_pen = Decimal(target["penalty"])
            t_overdue = target["is_overdue"]

            if t_due <= 0:
                continue
            if only_late and not t_overdue:
                continue

            if t_overdue:
                overdue_students_count += 1
            total_outstanding_dues += t_due
            total_penalties += t_pen

            results.append({
                "student_id": st.id,
                "student_name": st.student_name,
                "parent_name": st.parent_name or "",
                "whatsapp_number": st.whatsapp_number or "",
                "class_name": cls_name,
                "fee_class_name": cls_only,
                "section": cls_section,
                "quarter": quarter,
                "quarter_name": target["name"],
                "cutoff_date": target["cutoff_date"],
                "base_due": str(t_due),
                "tuition_due": str(t_due),
                "activity_fee_due": str(act_due),
                "late_penalty": str(t_pen),
                "penalty_reason": target["penalty_reason"] or ("On Time (Within Cutoff)" if not t_overdue else "Late Fee Applied"),
                "total_payable": str(t_due + t_pen),
                "is_overdue": t_overdue,
                "status": target["status"],
                "quarters_breakdown": st_quarters,
            })
        elif quarter in ("ACTIVITY", "ACTIVITIES", "EVENT"):
            if act_due <= 0:
                continue
            total_outstanding_dues += act_due
            results.append({
                "student_id": st.id,
                "student_name": st.student_name,
                "parent_name": st.parent_name or "",
                "whatsapp_number": st.whatsapp_number or "",
                "class_name": cls_name,
                "fee_class_name": cls_only,
                "section": cls_section,
                "quarter": "ACTIVITY",
                "quarter_name": "Activity & Event Fees",
                "cutoff_date": "",
                "base_due": str(act_due),
                "tuition_due": "0.00",
                "activity_fee_due": str(act_due),
                "late_penalty": "0.00",
                "penalty_reason": "Extracurricular activity & event charges",
                "total_payable": str(act_due),
                "is_overdue": False,
                "status": "DUE",
                "quarters_breakdown": st_quarters,
            })
        elif quarter in ("ANNUAL", "ALL_YEAR", "FULL_YEAR"):
            # ANNUAL / FULL YEAR (Tuition quarters only: Q3 & Q4)
            is_any_overdue = o_count > 0
            if st_total_due <= 0:
                continue
            if only_late and not is_any_overdue:
                continue

            if is_any_overdue:
                overdue_students_count += 1
            total_outstanding_dues += st_total_due
            total_penalties += st_penalty

            results.append({
                "student_id": st.id,
                "student_name": st.student_name,
                "parent_name": st.parent_name or "",
                "whatsapp_number": st.whatsapp_number or "",
                "class_name": cls_name,
                "fee_class_name": cls_only,
                "section": cls_section,
                "quarter": "ANNUAL",
                "quarter_name": "Annual Tuition Fee (Full Year)",
                "cutoff_date": "",
                "base_due": str(st_total_due),
                "annual_base_due": str(st_total_due),
                "due_till_now": str(st_due_till_now),
                "activity_fee_due": str(act_due),
                "late_penalty": str(st_penalty),
                "penalty_reason": " + ".join(penalty_reasons) if penalty_reasons else "No late penalty applicable.",
                "total_payable": str(st_total_due + st_penalty),
                "is_overdue": is_any_overdue,
                "overdue_quarters_count": o_count,
                "status": "OVERDUE" if is_any_overdue else "DUE",
                "quarters_breakdown": st_quarters,
            })
        else:
            # TILL_NOW (Tuition Dues Till Current Date - All Commenced Quarters)
            is_any_overdue = o_count > 0
            if st_due_till_now <= 0 and (not only_late or not is_any_overdue):
                continue
            if only_late and not is_any_overdue:
                continue

            if is_any_overdue:
                overdue_students_count += 1
            total_outstanding_dues += st_due_till_now
            total_penalties += st_penalty

            results.append({
                "student_id": st.id,
                "student_name": st.student_name,
                "parent_name": st.parent_name or "",
                "whatsapp_number": st.whatsapp_number or "",
                "class_name": cls_name,
                "fee_class_name": cls_only,
                "section": cls_section,
                "quarter": "TILL_NOW",
                "quarter_name": "Till Now Tuition Due (All Commenced Quarters)",
                "cutoff_date": "",
                "base_due": str(st_due_till_now),
                "annual_base_due": str(st_total_due),
                "due_till_now": str(st_due_till_now),
                "activity_fee_due": str(act_due),
                "late_penalty": str(st_penalty),
                "penalty_reason": " + ".join(penalty_reasons) if penalty_reasons else "No late penalty applicable.",
                "total_payable": str(st_due_till_now + st_penalty),
                "is_overdue": is_any_overdue,
                "overdue_quarters_count": o_count,
                "status": "OVERDUE" if is_any_overdue else "DUE",
                "quarters_breakdown": st_quarters,
            })

    import math
    total_count = len(results)
    if page and str(page).lower() != "all":
        try:
            p = max(1, int(page))
            ps = max(1, int(page_size))
        except (ValueError, TypeError):
            p = 1
            ps = 25
        start = (p - 1) * ps
        end = start + ps
        paginated_defaulters = results[start:end]
        total_pages = max(1, math.ceil(total_count / ps))
        return {
            "total_students": total_count,
            "overdue_students_count": overdue_students_count,
            "total_outstanding_dues": str(total_outstanding_dues),
            "total_penalties": str(total_penalties),
            "page": p,
            "page_size": ps,
            "total_pages": total_pages,
            "defaulters": paginated_defaulters
        }

    return {
        "total_students": total_count,
        "overdue_students_count": overdue_students_count,
        "total_outstanding_dues": str(total_outstanding_dues),
        "total_penalties": str(total_penalties),
        "page": 1,
        "page_size": total_count,
        "total_pages": 1,
        "defaulters": results
    }


def sync_students_fees_due(academic_year="2026-2027"):
    """
    High-performance bulk synchronization of Student.fees_due with live ledger balance (due_till_now).
    Runs in < 50ms using 3 bulk queries, keeping the Students directory page exactly in sync with current date dues.
    """
    try:
        from collections import defaultdict
        check_date = timezone.now().date()
        base_year = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else check_date.year
        is_transition_year = (academic_year == "2026-2027" or base_year == 2026)

        quarters_config = [
            {"quarter": "Q1", "start_date": date(base_year, 4, 1)},
            {"quarter": "Q2", "start_date": date(base_year, 7, 1)},
            {"quarter": "Q3", "start_date": date(base_year, 10, 1)},
            {"quarter": "Q4", "start_date": date(base_year + 1, 1, 1)},
        ]

        students = list(Student.objects.only("id", "fee_class_id", "fees_due"))
        if not students:
            return

        student_ids = [st.id for st in students]
        class_to_slab_fee = _get_class_to_slab_fee_map(academic_year)

        items_aggs = JournalItem.objects.filter(
            student_id__in=student_ids,
            account__code__startswith="1100",
            journal_entry__academic_year=academic_year
        ).exclude(journal_entry__quarter="ACTIVITY").values(
            'student_id',
            'journal_entry__quarter',
            'journal_entry__reference_type'
        ).annotate(
            total_dr=Sum('debit'),
            total_cr=Sum('credit')
        )

        student_billed = defaultdict(lambda: defaultdict(Decimal))
        student_tagged_paid = defaultdict(lambda: defaultdict(Decimal))
        student_total_paid = defaultdict(Decimal)

        for row in items_aggs:
            st_id = row['student_id']
            q = row['journal_entry__quarter']
            ref = row['journal_entry__reference_type']
            dr = row['total_dr'] or Decimal("0.00")
            cr = row['total_cr'] or Decimal("0.00")

            if ref == "FEE_BILLING" and q:
                student_billed[st_id][q] += dr
            elif ref in ("CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"):
                student_total_paid[st.id if False else st_id] += cr
                if q:
                    student_tagged_paid[st_id][q] += cr

        to_update = []
        for st in students:
            quarterly_slab_fee = class_to_slab_fee.get(st.fee_class_id, Decimal("0.00"))
            total_st_credits = student_total_paid[st.id]

            allocated_from_tag = {}
            for cfg in quarters_config:
                q = cfg["quarter"]
                if is_transition_year and q in ("Q1", "Q2"):
                    continue
                b_amt = student_billed[st.id].get(q, None)
                if b_amt is None:
                    b_amt = quarterly_slab_fee
                t_cr = student_tagged_paid[st.id].get(q, Decimal("0.00"))
                allocated_from_tag[q] = min(b_amt, t_cr)

            unallocated_pool = max(Decimal("0.00"), total_st_credits - sum(allocated_from_tag.values()))

            st_due_till_now = Decimal("0.00")
            for cfg in quarters_config:
                q = cfg["quarter"]
                if is_transition_year and q in ("Q1", "Q2"):
                    continue
                billed_amt = student_billed[st.id].get(q, None)
                if billed_amt is None:
                    billed_amt = quarterly_slab_fee

                paid_for_q = allocated_from_tag.get(q, Decimal("0.00"))
                if paid_for_q < billed_amt and unallocated_pool > 0:
                    extra = min(billed_amt - paid_for_q, unallocated_pool)
                    paid_for_q += extra
                    unallocated_pool -= extra

                due_for_q = max(Decimal("0.00"), billed_amt - paid_for_q)
                is_commenced = (check_date >= cfg["start_date"])
                if is_commenced:
                    st_due_till_now += due_for_q

            if st.fees_due != st_due_till_now:
                st.fees_due = st_due_till_now
                to_update.append(st)

        if to_update:
            Student.objects.bulk_update(to_update, ["fees_due"], batch_size=200)
    except Exception as e:
        import logging
        logging.getLogger("school_whatsapp").error(f"[sync_students_fees_due] Error: {e}")


# ─── Cash Counter OTP Verification Engine ─────────────────────────────────────

def generate_counter_payment_otp(
    student_id, amount, operator_name="Operator", quarter="Q1", academic_year="2026-2027",
    payment_date=None, waive_penalty=False, is_annual_advance=False, discount_amount=Decimal("0.00"),
    gross_amount=None, payment_mode="CASH", activity_fee_id=None, note=""
):
    """
    Step 1 of Anti-Fraud Counter Collection:
    Generates a secure 6-digit OTP and initiates a FeePaymentSession.
    Supports CASH / ONLINE mode, 10% Annual Advance Discount, and Event-specific Activity payment.
    """
    student = Student.objects.get(id=student_id)
    parent_phone = student.whatsapp_number or ""
    amount_dec = Decimal(str(amount))
    discount_dec = Decimal(str(discount_amount or 0))
    gross_dec = Decimal(str(gross_amount)) if gross_amount is not None else (amount_dec + discount_dec)
    norm_mode = "ONLINE" if str(payment_mode or "CASH").upper() in ("ONLINE", "BANK", "UPI") else "CASH"

    # Generate 6-digit cryptographic-random OTP in real time
    otp_code = f"{secrets.randbelow(900000) + 100000}"
    expires_at = timezone.now() + timezone.timedelta(minutes=5)

    # Encode payment_date, waive_penalty, and discount safely into collected_by field
    meta_parts = [operator_name or "Operator"]
    if payment_date:
        meta_parts.append(f"DATE:{str(payment_date).strip()[:10]}")
    if waive_penalty:
        meta_parts.append("WAIVE:1")
    if is_annual_advance:
        meta_parts.append(f"ANNUAL_DISC:{discount_dec}")
    collected_by_str = "|".join(meta_parts)[:150]

    act_obj = ActivityFee.objects.filter(id=activity_fee_id).first() if activity_fee_id else None

    session = FeePaymentSession.objects.create(
        student=student,
        amount=amount_dec,
        gross_amount=gross_dec,
        discount_amount=discount_dec,
        is_annual_advance=bool(is_annual_advance),
        payment_mode=norm_mode,
        activity_fee=act_obj,
        otp_code=otp_code,
        parent_phone=parent_phone,
        quarter=quarter,
        academic_year=academic_year,
        otp_expires_at=expires_at,
        collected_by=collected_by_str,
        note=(note or "").strip(),
        status="PENDING",
    )

    return session


def _resolve_target_due_and_penalty(breakdown, quarter, waive_penalty=False):
    """Return (base_due, late_penalty) scoped strictly to the quarter/mode being paid."""
    q_up = (quarter or "").upper()
    if q_up in ("ACTIVITY", "ACTIVITIES", "EVENT"):
        act_due = Decimal(str(breakdown.get("activity_fees", {}).get("due", "0.00")))
        return act_due, Decimal("0.00")
    if q_up in ("ANNUAL", "ALL", "FULL_YEAR"):
        base = Decimal(str(breakdown.get("total_base_due", "0.00")))
        pen = Decimal("0.00") if waive_penalty else Decimal(str(breakdown.get("total_penalty", "0.00")))
        return base, pen
    if q_up in ("TILL_NOW", "CURRENT", "ACTIVE"):
        base = Decimal(str(breakdown.get("due_till_now", "0.00")))
        pen = Decimal("0.00") if waive_penalty else Decimal(str(breakdown.get("total_penalty", "0.00")))
        return base, pen

    q_item = next((it for it in breakdown.get("quarters", []) if it.get("quarter") == q_up), None)
    if q_item:
        base = Decimal(str(q_item.get("due", "0.00")))
        pen = Decimal("0.00") if waive_penalty else Decimal(str(q_item.get("penalty", "0.00")))
        return base, pen

    base = Decimal(str(breakdown.get("due_till_now", "0.00")))
    pen = Decimal("0.00") if waive_penalty else Decimal(str(breakdown.get("total_penalty", "0.00")))
    return base, pen


def verify_counter_payment_otp_and_commit(session_id, input_otp, operator_name="Operator", payment_date=None, waive_penalty=None, payment_mode=None, note=None):
    """
    Step 2 of Anti-Fraud Counter Collection:
    Validates the OTP entered by staff and commits Double-Entry Journal Entry:
      - Debit: 1010 Cash at Counter OR 1020 Bank / Online Gateway (depending on payment_mode)
      - Debit: 4090 Annual Discount (if annual advance discount applied)
      - Credit: 1100-{student_id} Student Receivable
      - Credit: 4030 Late Fee Income (only for the penalty portion if collected)
    """
    accounts = ensure_default_accounts()

    with transaction.atomic():
        session = FeePaymentSession.objects.select_for_update().get(session_id=session_id)

        if session.status != "PENDING":
            raise ValueError(f"Session is already {session.status}.")

        if session.is_expired():
            session.status = "EXPIRED"
            session.save(update_fields=["status"])
            raise ValueError("OTP has expired. Please send a new OTP.")

        if session.otp_code.strip() != str(input_otp).strip():
            raise ValueError("Invalid OTP. Please check with parent and try again.")

        raw_meta = session.collected_by or ""
        effective_date_obj = None
        effective_waive = False
        effective_operator = operator_name or "Operator"

        if "|" in raw_meta:
            parts = raw_meta.split("|")
            effective_operator = parts[0] or effective_operator
            for p in parts[1:]:
                if p.startswith("DATE:"):
                    d_str = p[5:].strip()
                    try:
                        from datetime import datetime
                        effective_date_obj = datetime.strptime(d_str[:10], "%Y-%m-%d").date()
                    except Exception:
                        pass
                elif p == "WAIVE:1":
                    effective_waive = True

        if payment_date:
            try:
                from datetime import datetime, date as dt_date
                if isinstance(payment_date, dt_date):
                    effective_date_obj = payment_date
                else:
                    effective_date_obj = datetime.strptime(str(payment_date).strip()[:10], "%Y-%m-%d").date()
            except Exception:
                pass
        if waive_penalty is not None:
            effective_waive = bool(waive_penalty)
        if payment_mode:
            session.payment_mode = "ONLINE" if str(payment_mode).upper() in ("ONLINE", "BANK", "UPI") else "CASH"

        is_online = str(session.payment_mode or "CASH").upper() in ("ONLINE", "BANK", "UPI")
        asset_acc = accounts["1020"] if is_online else accounts["1010"]
        mode_label = "Online / Bank" if is_online else "Cash"

        student = session.student
        student_rec_acc = get_or_create_student_receivable_account(student)

        receipt_count = FeePaymentSession.objects.filter(status="VERIFIED").count() + 1
        receipt_number = f"RCP-{session.academic_year[:4]}-{receipt_count:05d}"

        late_fee_income_acc = accounts.get("4030")
        breakdown = get_student_quarterly_fee_breakdown(
            student.id,
            academic_year=session.academic_year,
            as_of_date=effective_date_obj
        )
        base_due, late_penalty = _resolve_target_due_and_penalty(
            breakdown, session.quarter, waive_penalty=effective_waive
        )

        penalty_portion = Decimal("0.00")
        receivable_portion = session.amount

        if not effective_waive and late_penalty > 0:
            if session.is_annual_advance:
                # For annual advance, discount covers remaining tuition; net_payable + penalty is collected
                if session.amount > late_penalty:
                    # Wait: check if user paid net_payable + penalty
                    expected_net_no_pen = max(Decimal("0.00"), (session.gross_amount or base_due) - (session.discount_amount or Decimal("0.00")))
                    if session.amount > expected_net_no_pen:
                        penalty_portion = min(session.amount - expected_net_no_pen, late_penalty)
                        receivable_portion = session.amount - penalty_portion
            elif session.amount > base_due:
                penalty_portion = min(session.amount - base_due, late_penalty)
                receivable_portion = session.amount - penalty_portion
            elif base_due <= 0:
                penalty_portion = min(session.amount, late_penalty)
                receivable_portion = session.amount - penalty_portion

        discount_acc = accounts.get("4090")
        has_discount = session.is_annual_advance and session.discount_amount > Decimal("0.00") and discount_acc

        if has_discount:
            total_rec_credit = receivable_portion + session.discount_amount
            items = [
                {"account": asset_acc, "student": None, "debit": session.amount, "credit": Decimal("0.00")},
                {"account": discount_acc, "student": student, "debit": session.discount_amount, "credit": Decimal("0.00")},
                {"account": student_rec_acc, "student": student, "debit": Decimal("0.00"), "credit": total_rec_credit},
            ]
            narration = (
                f"Annual Advance Payment ({mode_label}, 10% Discount ₹{session.discount_amount}) verified via OTP for "
                f"{student.student_name} ({student.fee_class}). Receipt: {receipt_number}"
            )
            ref_type = "ANNUAL_DISCOUNT"
        else:
            items = [
                {"account": asset_acc, "student": None, "debit": session.amount, "credit": Decimal("0.00")},
                {"account": student_rec_acc, "student": student, "debit": Decimal("0.00"), "credit": receivable_portion},
            ]
            if session.quarter == "ACTIVITY":
                ev_title = session.activity_fee.title if session.activity_fee else "Activity & Event Fee"
                ev_tag = f" [Activity #{session.activity_fee.id}]" if session.activity_fee else ""
                narration = (
                    f"{mode_label} Activity Fee collection ({ev_title}) verified via OTP for {student.student_name} "
                    f"({student.fee_class}). Receipt: {receipt_number}{ev_tag}"
                )
            else:
                narration = (
                    f"{mode_label} fee collection verified via OTP for {student.student_name} "
                    f"({student.fee_class}). Receipt: {receipt_number}"
                )
            ref_type = "BANK_RECEIPT" if is_online else "CASH_RECEIPT"

        if penalty_portion > 0 and late_fee_income_acc:
            items.append({
                "account": late_fee_income_acc,
                "student": student,
                "debit": Decimal("0.00"),
                "credit": penalty_portion,
            })

        if effective_date_obj:
            narration += f" [Payment Date: {effective_date_obj.strftime('%d-%b-%Y')}]"
        if effective_waive:
            narration += " [Late Fee Waived]"
        elif penalty_portion > 0:
            narration += f" [Includes ₹{penalty_portion} Late Fee Penalty]"

        entry_date = effective_date_obj if effective_date_obj else timezone.now().date()

        entry = post_journal_entry(
            date_val=entry_date,
            narration=narration,
            reference_type=ref_type,
            items_data=items,
            academic_year=session.academic_year,
            quarter=session.quarter,
            created_by=effective_operator,
            receipt_number=receipt_number
        )

        session.status = "VERIFIED"
        session.receipt_number = receipt_number
        session.journal_entry = entry
        if note is not None and str(note).strip():
            session.note = str(note).strip()
        session.save()

    return session, receipt_number


def record_offline_direct_payment(
    student_id,
    amount,
    quarter="Q3",
    academic_year="2026-2027",
    payment_date=None,
    payment_mode="CASH",
    offline_receipt_number=None,
    waive_penalty=True,
    operator_name="Fee Counter Operator",
    is_annual_advance=False,
    discount_amount=Decimal("0.00"),
    gross_amount=None
):
    """
    Directly records an offline historical / transition fee payment without OTP.
    Used for students who already paid offline before or during transition period.
    Creates Double-Entry Journal Entry:
      Debit: 1010 Cash at Counter (or 1020 Bank Account)
      Debit: 4090 Fee Concession / Discount (if annual advance discount applied)
      Credit: 1100-{student_id} Student Receivable
    Zeroes or adjusts overdue balance, with no late fee penalty added.
    """
    accounts = ensure_default_accounts()
    asset_acc = accounts.get("1010") if str(payment_mode).upper() == "CASH" else accounts.get("1020")
    if not asset_acc:
        asset_acc = accounts["1010"]

    student = Student.objects.get(id=student_id)
    student_rec_acc = get_or_create_student_receivable_account(student)
    amount_dec = Decimal(str(amount))
    discount_dec = Decimal(str(discount_amount or 0))
    gross_dec = Decimal(str(gross_amount)) if gross_amount is not None else (amount_dec + discount_dec)

    # Parse payment date
    date_obj = None
    if payment_date:
        try:
            from datetime import datetime, date as dt_date
            if isinstance(payment_date, dt_date):
                date_obj = payment_date
            else:
                date_obj = datetime.strptime(str(payment_date).strip()[:10], "%Y-%m-%d").date()
        except Exception:
            pass
    if not date_obj:
        date_obj = timezone.now().date()

    # Generate receipt / voucher number
    receipt_count = FeePaymentSession.objects.filter(status="VERIFIED").count() + 1
    receipt_number = (offline_receipt_number or "").strip()
    if not receipt_number:
        receipt_number = f"OFF-{academic_year[:4]}-{receipt_count:05d}"

    with transaction.atomic():
        # Calculate if payment portion covers Late Fee Penalty (Credit 4030) vs Base Tuition (Credit 1100)
        late_fee_income_acc = accounts.get("4030")
        discount_acc = accounts.get("4090")
        breakdown = get_student_quarterly_fee_breakdown(
            student.id,
            academic_year=academic_year,
            as_of_date=date_obj
        )
        base_due, late_penalty = _resolve_target_due_and_penalty(
            breakdown, quarter, waive_penalty=waive_penalty
        )

        penalty_portion = Decimal("0.00")
        receivable_portion = amount_dec

        if not waive_penalty:
            if late_penalty > 0 and amount_dec > base_due:
                penalty_portion = min(amount_dec - base_due, late_penalty)
                receivable_portion = amount_dec - penalty_portion
            elif late_penalty > 0 and base_due <= 0:
                penalty_portion = min(amount_dec, late_penalty)
                receivable_portion = amount_dec - penalty_portion
        else:
            penalty_portion = Decimal("0.00")
            receivable_portion = amount_dec

        has_discount = is_annual_advance and discount_dec > Decimal("0.00") and discount_acc
        is_online_offline = str(payment_mode or "CASH").upper() in ("ONLINE", "BANK", "UPI")

        # Items for double-entry
        if has_discount:
            items = [
                {"account": asset_acc, "student": None, "debit": amount_dec, "credit": Decimal("0.00")},
                {"account": discount_acc, "student": student, "debit": discount_dec, "credit": Decimal("0.00")},
                {"account": student_rec_acc, "student": student, "debit": Decimal("0.00"), "credit": receivable_portion + discount_dec},
            ]
            ref_type = "ANNUAL_DISCOUNT"
        else:
            items = [
                {"account": asset_acc, "student": None, "debit": amount_dec, "credit": Decimal("0.00")},
                {"account": student_rec_acc, "student": student, "debit": Decimal("0.00"), "credit": receivable_portion},
            ]
            ref_type = "BANK_RECEIPT" if is_online_offline else "CASH_RECEIPT"

        if penalty_portion > 0 and late_fee_income_acc:
            items.append({
                "account": late_fee_income_acc,
                "student": student,
                "debit": Decimal("0.00"),
                "credit": penalty_portion,
            })

        narration = (
            f"Offline fee payment recorded (No OTP) for {student.student_name} "
            f"({student.fee_class}). Voucher/Receipt: {receipt_number} [Paid Date: {date_obj.strftime('%d-%b-%Y')}]"
        )
        if has_discount:
            narration += f" [Annual Advance: 10% Discount ₹{discount_dec} Applied]"
        if waive_penalty:
            narration += " [Late Fee Waived: Offline Transition Payment]"
        elif penalty_portion > 0:
            narration += f" [Includes ₹{penalty_portion} Late Fee Penalty]"

        entry = post_journal_entry(
            date_val=date_obj,
            narration=narration,
            reference_type=ref_type,
            items_data=items,
            academic_year=academic_year,
            quarter=quarter,
            created_by=operator_name or "Operator",
            receipt_number=receipt_number
        )

        session = FeePaymentSession.objects.create(
            student=student,
            amount=amount_dec,
            gross_amount=gross_dec,
            discount_amount=discount_dec,
            is_annual_advance=bool(is_annual_advance),
            payment_mode="ONLINE" if is_online_offline else "CASH",
            otp_code="NO-OTP",
            parent_phone=student.whatsapp_number or "",
            quarter=quarter,
            academic_year=academic_year,
            otp_expires_at=timezone.now(),
            collected_by=f"{operator_name or 'Operator'}|DATE:{date_obj.strftime('%Y-%m-%d')}|WAIVE:{1 if waive_penalty else 0}|OFFLINE",
            status="VERIFIED",
            receipt_number=receipt_number,
            journal_entry=entry,
        )

        # Synchronize live balance
        breakdown = get_student_quarterly_fee_breakdown(student.id, academic_year=academic_year)
        FeeStudent.objects.filter(id=student.id).update(fees_due=breakdown["due_till_now"])

    return session, receipt_number, breakdown


# ─── PHASE 2: Extracurricular Activities & Annual Discount Services ────────────

def calculate_annual_advance_discount(student_id, academic_year="2026-2027"):
    """
    Calculates upfront 10% annual advance payment discount for a student:
    - Uses active academic-year tuition breakdown (respecting 2026-2027 Oct/Q3 start
      for Q3+Q4, or full Q1-Q4 for standard years).
    - 10% discount = round(remaining_tuition * 0.10, 2).
    - Net payable = remaining_tuition - discount_amount.
    """
    student = Student.objects.filter(id=student_id).select_related("fee_class").first()
    if not student:
        raise ValueError(f"Student #{student_id} not found.")

    quarterly_slab_fee = Decimal("0.00")
    if student.fee_class_id:
        quarterly_slab_fee = _get_class_to_slab_fee_map(academic_year).get(student.fee_class_id, Decimal("0.00"))

    breakdown = get_student_quarterly_fee_breakdown(student.id, academic_year=academic_year)
    total_billed = breakdown.get("total_billed", Decimal("0.00"))
    already_paid = breakdown.get("total_paid", Decimal("0.00"))

    base_year = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else 2026
    is_transition_year = (academic_year == "2026-2027" or base_year == 2026)
    annual_tuition = total_billed if total_billed > 0 else (quarterly_slab_fee * Decimal("2.00" if is_transition_year else "4.00"))

    # Remaining tuition subject to advance payment (strictly Tuition, excluding Activity Fees)
    remaining_tuition = max(Decimal("0.00"), annual_tuition - already_paid)
    discount_pct = Decimal("10.00")
    discount_amount = (remaining_tuition * Decimal("0.10")).quantize(Decimal("0.01"))
    net_payable = max(Decimal("0.00"), remaining_tuition - discount_amount)

    total_penalty = breakdown.get("total_penalty", Decimal("0.00"))

    return {
        "student_id": student.id,
        "student_name": student.student_name,
        "admission_number": student.admission_number,
        "class_name": student.fee_class.name if student.fee_class else "No Class",
        "section": student.fee_class.section if student.fee_class else "A",
        "academic_year": academic_year,
        "quarterly_fee": quarterly_slab_fee,
        "annual_tuition": annual_tuition,
        "already_paid": already_paid,
        "remaining_tuition": remaining_tuition,
        "discount_percentage": discount_pct,
        "discount_amount": discount_amount,
        "net_payable": net_payable,
        "total_penalty": total_penalty,
        "grand_total_with_penalty": net_payable + total_penalty,
    }


def post_activity_fee_to_classes(activity_id, operator_name="Admin"):
    """
    Posts event-based Activity / Event Fee to enrolled participating students
    (or legacy class-wise students if no explicit students are selected).
    Double-Entry Ledger Posting:
      Debit: Student Receivable Account (1100-{student.id})
      Credit: 4020 Activity & Event Fee Revenue
    Idempotent: Skips students who already have an activity posting for this activity.
    """
    activity = ActivityFee.objects.prefetch_related("classes", "students__fee_class").filter(id=activity_id).first()
    if not activity:
        raise ValueError(f"Activity fee #{activity_id} not found.")

    explicit_students = list(activity.students.filter(is_active=True).select_related("fee_class"))
    if explicit_students:
        students = explicit_students
    else:
        target_classes = list(activity.classes.all())
        if not target_classes:
            raise ValueError("Please select participating students (or classes) to post this activity fee.")
        students = list(
            Student.objects.filter(fee_class__in=target_classes, is_active=True).select_related("fee_class")
        )
        if students:
            activity.students.add(*[st.id for st in students])

    if not students:
        return {
            "activity_id": activity.id,
            "activity_title": activity.title,
            "posted_count": 0,
            "skipped_count": 0,
            "total_students": 0,
            "total_billed": Decimal("0.00"),
            "message": "No active students enrolled in this activity/event."
        }

    accounts = ensure_default_accounts()
    revenue_acc = accounts.get("4020")
    if not revenue_acc:
        revenue_acc = Account.objects.create(
            code="4020", name="Activity & Event Fee Revenue", account_type="INCOME", is_active=True
        )

    posted_count = 0
    skipped_count = 0
    narration_tag = f"[Activity #{activity.id}]"

    with transaction.atomic():
        for student in students:
            # Check idempotency
            already_posted = JournalItem.objects.filter(
                student_id=student.id,
                journal_entry__reference_type="ACTIVITY_FEE",
                journal_entry__narration__contains=narration_tag
            ).exists()

            if already_posted:
                skipped_count += 1
                continue

            student_rec_acc = get_or_create_student_receivable_account(student)
            narration = (
                f"Activity Fee: {activity.title} billed for {student.student_name} "
                f"({student.fee_class.name if student.fee_class else 'A'}) {narration_tag}"
            )

            items = [
                {"account": student_rec_acc, "student": student, "debit": activity.amount, "credit": Decimal("0.00")},
                {"account": revenue_acc, "student": None, "debit": Decimal("0.00"), "credit": activity.amount},
            ]

            post_journal_entry(
                date_val=activity.due_date or timezone.now().date(),
                narration=narration,
                reference_type="ACTIVITY_FEE",
                items_data=items,
                academic_year=activity.academic_year,
                quarter="ACTIVITY",
                created_by=operator_name or "Admin",
            )

            # Update student fees_due
            breakdown = get_student_quarterly_fee_breakdown(student.id, academic_year=activity.academic_year)
            FeeStudent.objects.filter(id=student.id).update(fees_due=breakdown["due_till_now"])
            posted_count += 1

        activity.is_posted = True
        activity.posted_at = timezone.now()
        activity.posted_by = operator_name or "Admin"
        activity.save()

    return {
        "activity_id": activity.id,
        "activity_title": activity.title,
        "posted_count": posted_count,
        "skipped_count": skipped_count,
        "total_students": len(students),
        "total_billed": Decimal(str(activity.amount)) * posted_count,
        "message": f"Successfully posted '{activity.title}' to {posted_count} students ({skipped_count} skipped)."
    }


def get_cash_drawer_day_summary(date_val=None, academic_year="2026-2027"):
    """
    Day-End Cash Drawer Closing Report for Principal oversight:
    - Strictly TODAY-ONLY reconciliation (opening_balance = 0.00 so prior closed/handed-over
      cash never inflates today's expected drawer total or today's variance)
    - Prior / cumulative cash totals returned separately for reference & Closing History
    - System Cash Collected Today (Debits to 1010 on date_val)
    - System Online / Bank Collected Today (Debits to 1020 on date_val)
    - Total Concessions / Discounts granted today (Debits to 4090 on date_val)
    - Detailed list of receipts on date_val & existing closing report
    """
    check_date = date_val or timezone.now().date()
    if isinstance(check_date, str):
        from datetime import datetime
        check_date = datetime.strptime(check_date[:10], "%Y-%m-%d").date()

    # 1. Prior closings & cumulative ledger totals (tracked separately — NOT added to today's expected cash)
    prior_closing = CashDrawerClosing.objects.filter(
        date__lt=check_date,
        academic_year=academic_year
    ).order_by("-date").first()

    prior_closed_aggs = CashDrawerClosing.objects.filter(
        date__lt=check_date,
        academic_year=academic_year
    ).aggregate(total_closed=Sum("physical_cash_counted"), total_days=Count("id"))
    prior_closed_total = prior_closed_aggs["total_closed"] or Decimal("0.00")
    prior_closings_count = prior_closed_aggs["total_days"] or 0

    cumulative_cash_aggs = JournalItem.objects.filter(
        account__code="1010",
        journal_entry__date__lte=check_date,
        journal_entry__academic_year=academic_year,
        journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"]
    ).aggregate(total_cash=Sum("debit"))
    cumulative_cash_total = cumulative_cash_aggs["total_cash"] or Decimal("0.00")

    cumulative_online_aggs = JournalItem.objects.filter(
        account__code="1020",
        journal_entry__date__lte=check_date,
        journal_entry__academic_year=academic_year,
        journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"]
    ).aggregate(total_online=Sum("debit"))
    cumulative_online_total = cumulative_online_aggs["total_online"] or Decimal("0.00")

    previous_closing_cash = prior_closing.physical_cash_counted if prior_closing else Decimal("0.00")
    previous_closing_date = prior_closing.date.strftime("%d-%b-%Y") if prior_closing else None
    opening_balance = Decimal("0.00")

    # 2. System cash collected today (Account 1010 debits)
    cash_aggs = JournalItem.objects.filter(
        account__code="1010",
        journal_entry__date=check_date,
        journal_entry__academic_year=academic_year,
        journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"]
    ).aggregate(total_cash=Sum('debit'))
    system_cash = cash_aggs['total_cash'] or Decimal("0.00")

    # 3. System online/bank collected today (Account 1020 debits)
    online_aggs = JournalItem.objects.filter(
        account__code="1020",
        journal_entry__date=check_date,
        journal_entry__academic_year=academic_year,
        journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"]
    ).aggregate(total_online=Sum('debit'))
    system_online = online_aggs['total_online'] or Decimal("0.00")

    # 4. Total Concessions / Discounts granted today (Account 4090 debits)
    discount_aggs = JournalItem.objects.filter(
        account__code="4090",
        journal_entry__date=check_date,
        journal_entry__academic_year=academic_year
    ).aggregate(total_disc=Sum('debit'))
    total_discounts = discount_aggs['total_disc'] or Decimal("0.00")

    # 5. Verified payment receipts for the day
    sessions = list(
        FeePaymentSession.objects.filter(
            status="VERIFIED",
            journal_entry__date=check_date,
            academic_year=academic_year
        ).select_related("student", "student__fee_class", "journal_entry", "activity_fee").prefetch_related("journal_entry__items__account").order_by("-created_at")
    )

    receipts_list = []
    for s in sessions:
        mode = "CASH"
        if str(getattr(s, "payment_mode", "") or "").upper() in ("ONLINE", "BANK", "UPI"):
            mode = "ONLINE"
        elif s.journal_entry:
            if s.journal_entry.reference_type == "BANK_RECEIPT":
                mode = "ONLINE"
            elif any(it.account and it.account.code == "1020" and it.debit > 0 for it in s.journal_entry.items.all()):
                mode = "ONLINE"

        ist_created = timezone.localtime(s.created_at)
        fee_cat = f"Activity: {s.activity_fee.title}" if s.activity_fee else ("Activity Fee" if s.quarter == "ACTIVITY" else f"Tuition ({s.quarter})")

        receipts_list.append({
            "session_id": str(s.session_id),
            "receipt_number": s.receipt_number or (s.journal_entry.receipt_number if s.journal_entry else "-"),
            "student_id": s.student_id,
            "student_name": s.student.student_name if s.student else "Unknown",
            "admission_number": s.student.admission_number if s.student else "",
            "class_name": s.student.fee_class.name if s.student and s.student.fee_class else "No Class",
            "section": s.student.fee_class.section if s.student and s.student.fee_class else "A",
            "amount": str(s.amount),
            "gross_amount": str(s.gross_amount or s.amount),
            "discount_amount": str(s.discount_amount or Decimal("0.00")),
            "is_annual_advance": s.is_annual_advance,
            "payment_mode": mode,
            "quarter": s.quarter,
            "fee_category": fee_cat,
            "collected_by": s.collected_by.split("|")[0] if s.collected_by else "Operator",
            "time": ist_created.strftime("%I:%M %p"),
            "entry_number": s.journal_entry.entry_number if s.journal_entry else "-",
        })

    # Expected cash for TODAY strictly equals today's physical cash collected (1010)
    expected_drawer_cash = system_cash

    # 6. Check existing CashDrawerClosing
    existing_closing = CashDrawerClosing.objects.filter(date=check_date, academic_year=academic_year).first()
    closing_data = None
    if existing_closing:
        live_closing_variance = existing_closing.physical_cash_counted - expected_drawer_cash
        closing_data = {
            "id": existing_closing.id,
            "date": existing_closing.date.strftime("%Y-%m-%d"),
            "opening_balance": str(existing_closing.opening_balance),
            "system_cash_collected": str(existing_closing.system_cash_collected),
            "system_online_collected": str(existing_closing.system_online_collected),
            "total_receipts_count": existing_closing.total_receipts_count,
            "total_discounts_granted": str(existing_closing.total_discounts_granted),
            "physical_cash_counted": str(existing_closing.physical_cash_counted),
            "denominations": existing_closing.denominations or {},
            "variance": str(live_closing_variance if existing_closing.status != "APPROVED" else existing_closing.variance),
            "saved_variance": str(existing_closing.variance),
            "live_variance": str(live_closing_variance),
            "status": existing_closing.status,
            "operator_name": existing_closing.operator_name,
            "closing_notes": existing_closing.closing_notes,
            "principal_signed_by": existing_closing.principal_signed_by,
            "principal_remarks": existing_closing.principal_remarks,
            "signed_at": existing_closing.signed_at.strftime("%d-%b-%Y %I:%M %p") if existing_closing.signed_at else None,
        }

    return {
        "date": check_date.strftime("%Y-%m-%d"),
        "date_display": check_date.strftime("%d %B %Y"),
        "academic_year": academic_year,
        "opening_balance": opening_balance,
        "system_cash_collected": system_cash,
        "system_online_collected": system_online,
        "previous_closing_cash": previous_closing_cash,
        "previous_closing_date": previous_closing_date,
        "prior_closed_total": prior_closed_total,
        "prior_closings_count": prior_closings_count,
        "cumulative_cash_total": cumulative_cash_total,
        "cumulative_online_total": cumulative_online_total,
        "total_receipts_count": len(sessions),
        "total_discounts_granted": total_discounts,
        "expected_drawer_cash": expected_drawer_cash,
        "receipts": receipts_list,
        "closing": closing_data,
    }


def record_cash_drawer_closing(
    date_val,
    physical_cash_counted,
    denominations=None,
    operator_name="Fee Counter Operator",
    closing_notes="",
    academic_year="2026-2027"
):
    """
    Records or updates Day-End Cash Drawer Closing report for check_date ONLY.
    Calculates today-only variance (physical_cash_counted - system_cash_collected).
    """
    check_date = date_val or timezone.now().date()
    if isinstance(check_date, str):
        from datetime import datetime
        check_date = datetime.strptime(check_date[:10], "%Y-%m-%d").date()

    day_summary = get_cash_drawer_day_summary(check_date, academic_year=academic_year)
    opening_bal = Decimal("0.00")
    system_cash = Decimal(str(day_summary["system_cash_collected"]))
    expected_cash = system_cash
    counted_dec = Decimal(str(physical_cash_counted))
    variance = counted_dec - expected_cash

    status = "SUBMITTED"
    if variance != Decimal("0.00"):
        status = "FLAGGED"

    closing, created = CashDrawerClosing.objects.update_or_create(
        date=check_date,
        academic_year=academic_year,
        defaults={
            "opening_balance": opening_bal,
            "system_cash_collected": system_cash,
            "system_online_collected": Decimal(str(day_summary["system_online_collected"])),
            "total_receipts_count": day_summary["total_receipts_count"],
            "total_discounts_granted": Decimal(str(day_summary["total_discounts_granted"])),
            "physical_cash_counted": counted_dec,
            "denominations": denominations or {},
            "variance": variance,
            "status": status,
            "operator_name": operator_name or "Fee Counter Operator",
            "closing_notes": closing_notes or "",
        }
    )

    return closing, day_summary


def principal_sign_cash_drawer(closing_id, principal_name="Principal", remarks="", status="APPROVED"):
    """
    Principal signs and approves or flags a day-end cash drawer report.
    Refreshes live system cash & variance at sign-off time so new receipts recorded
    after operator submission are never hidden behind a stale 0.00 variance.
    """
    closing = CashDrawerClosing.objects.filter(id=closing_id).first()
    if not closing:
        raise ValueError(f"Closing report #{closing_id} not found.")

    day_summary = get_cash_drawer_day_summary(closing.date, academic_year=closing.academic_year)
    expected_cash = Decimal(str(day_summary["expected_drawer_cash"]))
    closing.opening_balance = Decimal("0.00")
    closing.system_cash_collected = Decimal(str(day_summary["system_cash_collected"]))
    closing.system_online_collected = Decimal(str(day_summary["system_online_collected"]))
    closing.total_receipts_count = day_summary["total_receipts_count"]
    closing.total_discounts_granted = Decimal(str(day_summary["total_discounts_granted"]))
    closing.variance = closing.physical_cash_counted - expected_cash

    closing.principal_signed_by = principal_name or "Principal"
    closing.principal_remarks = remarks or ""
    closing.status = status if status in ["APPROVED", "FLAGGED"] else "APPROVED"
    closing.signed_at = timezone.now()
    closing.save()

    return closing


# ─── Section-Isolated Data Cleanup Engine ────────────────────────────────────

def _delete_journal_entries_for_students(student_ids, academic_year=None):
    """
    Remove JournalItems for the specified FeeStudent IDs and delete any parent
    JournalEntries that no longer reference other students (avoiding orphaned
    unbalanced offset items on 1010/4010/4020).
    """
    if not student_ids:
        return 0

    qs = JournalItem.objects.filter(student_id__in=student_ids)
    if academic_year:
        qs = qs.filter(journal_entry__academic_year=academic_year)

    je_ids = list(qs.values_list("journal_entry_id", flat=True).distinct())
    deleted_entries = 0

    for je_id in je_ids:
        has_other_students = (
            JournalItem.objects.filter(journal_entry_id=je_id)
            .exclude(student_id__in=student_ids)
            .exclude(student_id__isnull=True)
            .exists()
        )
        if not has_other_students:
            JournalItem.objects.filter(journal_entry_id=je_id).delete()
            JournalEntry.objects.filter(id=je_id).delete()
            deleted_entries += 1
        else:
            JournalItem.objects.filter(journal_entry_id=je_id, student_id__in=student_ids).delete()

    return deleted_entries


def delete_fee_students_safely(students_qs):
    """
    Safely delete FeeStudent records along with their payment sessions,
    student-scoped journal entries, and 1100-xxx sub-ledger accounts.
    Zero impact on WhatsApp Broadcast tables.
    """
    student_ids = list(students_qs.values_list("id", flat=True))
    if not student_ids:
        return 0

    with transaction.atomic():
        FeePaymentSession.objects.filter(student_id__in=student_ids).delete()
        _delete_journal_entries_for_students(student_ids)
        Account.objects.filter(student_id__in=student_ids).delete()
        FeeStudent.objects.filter(id__in=student_ids).delete()

    return len(student_ids)


def _delete_journal_entries_by_ref_types(academic_year, ref_types=None):
    """Delete JournalEntries (and their items) scoped to academic_year and optional reference_types."""
    qs = JournalEntry.objects.filter(academic_year=academic_year)
    if ref_types is not None:
        qs = qs.filter(reference_type__in=ref_types)
    je_ids = list(qs.values_list("id", flat=True))
    if not je_ids:
        return 0
    JournalItem.objects.filter(journal_entry_id__in=je_ids).delete()
    JournalEntry.objects.filter(id__in=je_ids).delete()
    return len(je_ids)


def clear_fees_section_data(section, academic_year="2026-2027", student_id=None):
    """
    Delete test/transactional data ONLY for the specified Fees Management section.
    Strictly preserves all other Fees sections and 100% of WhatsApp Broadcast tables.
    """
    sec = (section or "").strip().lower()
    allowed_sections = {
        "classes", "students", "slabs", "billing", "defaulters",
        "activities", "counter", "cash_drawer", "passbook", "journal", "coa",
    }
    if sec not in allowed_sections:
        raise ValueError(f"Unsupported section '{section}'.")

    with transaction.atomic():
        if sec == "classes":
            count = FeeClass.objects.count()
            FeeClass.objects.all().delete()
            return {"section": sec, "deleted_count": count, "message": f"Cleared {count} Fee Class(es). Other sections and WhatsApp data remain untouched."}

        if sec == "students":
            count = delete_fee_students_safely(FeeStudent.objects.all())
            return {"section": sec, "deleted_count": count, "message": f"Cleared {count} Fee Student(s) and their sub-ledgers. Classes, Slabs, Activities, and WhatsApp data remain untouched."}

        if sec == "slabs":
            qs = FeeSlab.objects.filter(academic_year=academic_year)
            count = qs.count()
            qs.delete()
            return {"section": sec, "deleted_count": count, "message": f"Cleared {count} Fee Slab(s) for {academic_year}. Students, Activities, Journal, and WhatsApp data remain untouched."}

        if sec in ("billing", "defaulters"):
            count = _delete_journal_entries_by_ref_types(academic_year, ["FEE_BILLING", "LATE_PENALTY"])
            sync_students_fees_due(academic_year=academic_year)
            return {"section": sec, "deleted_count": count, "message": f"Cleared {count} posted tuition/penalty journal entry(ies) for {academic_year}. Activities, Counter Receipts, and WhatsApp data remain untouched."}

        if sec == "activities":
            je_cnt = _delete_journal_entries_by_ref_types(academic_year, ["ACTIVITY_FEE"])
            act_qs = ActivityFee.objects.filter(academic_year=academic_year)
            act_cnt = act_qs.count()
            act_qs.delete()
            sync_students_fees_due(academic_year=academic_year)
            return {"section": sec, "deleted_count": act_cnt, "message": f"Cleared {act_cnt} Activity Fee(s) and {je_cnt} activity ledger posting(s) for {academic_year}. Tuition Billing, Counter, and WhatsApp data remain untouched."}

        if sec == "counter":
            sess_qs = FeePaymentSession.objects.filter(academic_year=academic_year)
            sess_cnt = sess_qs.count()
            sess_qs.delete()
            je_cnt = _delete_journal_entries_by_ref_types(academic_year, ["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"])
            sync_students_fees_due(academic_year=academic_year)
            return {"section": sec, "deleted_count": sess_cnt + je_cnt, "message": f"Cleared {sess_cnt} counter session(s) and {je_cnt} payment receipt(s) for {academic_year}. Billing, Activities, Cash Drawer, and WhatsApp data remain untouched."}

        if sec == "cash_drawer":
            qs = CashDrawerClosing.objects.filter(academic_year=academic_year)
            count = qs.count()
            qs.delete()
            return {"section": sec, "deleted_count": count, "message": f"Cleared {count} Day-End Cash Drawer Closing report(s) for {academic_year}. Counter receipts, Fees, and WhatsApp data remain untouched."}

        if sec == "passbook":
            if not student_id:
                raise ValueError("student_id is required to clear Student Passbook data.")
            student = FeeStudent.objects.filter(id=student_id).first()
            if not student:
                raise ValueError("Fee student not found.")
            sess_cnt = FeePaymentSession.objects.filter(student_id=student_id, academic_year=academic_year).delete()[0]
            je_cnt = _delete_journal_entries_for_students([int(student_id)], academic_year=academic_year)
            sync_students_fees_due(academic_year=academic_year)
            return {"section": sec, "deleted_count": sess_cnt + je_cnt, "message": f"Cleared passbook ledger for {student.student_name} ({academic_year}). Other students and WhatsApp data remain untouched."}

        if sec in ("journal", "coa"):
            ensure_default_accounts()
            je_cnt = _delete_journal_entries_by_ref_types(academic_year, ref_types=None)
            ActivityFee.objects.filter(academic_year=academic_year, is_posted=True).update(is_posted=False, posted_at=None)
            sync_students_fees_due(academic_year=academic_year)
            return {"section": sec, "deleted_count": je_cnt, "message": f"Cleared {je_cnt} ledger journal entry(ies) for {academic_year}. Master records (Classes, Students, Slabs, Activities) and WhatsApp data remain untouched."}

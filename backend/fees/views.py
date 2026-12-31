import io
import re
import csv
import uuid
import openpyxl
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.db.models import Sum, Count, Q, Prefetch
from django.db import transaction
from decimal import Decimal

from .models import (
    FeeClass, FeeStudent, FeeSlab, Account, JournalEntry, JournalItem,
    FeePaymentSession, ActivityFee, CashDrawerClosing, CashHandover, FeeStudentImportAudit,
    FeeReceiptCounter, CoaState
)
from .receipt_counter import (
    validate_receipt_number,
    is_receipt_number_used,
    resolve_next_free_receipt_number,
)
from .serializers import (
    FeeClassSerializer, FeeStudentSerializer, FeeSlabSerializer, AccountSerializer,
    JournalEntrySerializer, JournalItemSerializer, FeePaymentSessionSerializer,
    ActivityFeeSerializer, CashDrawerClosingSerializer, CashHandoverSerializer
)
from .services import (
    ensure_default_accounts,
    get_student_due_balance,
    get_student_quarterly_fee_breakdown,
    get_all_students_quarterly_defaulters,
    calculate_late_penalty,
    generate_counter_payment_otp,
    verify_counter_payment_otp_and_commit,
    record_offline_direct_payment,
    post_journal_entry,
    get_or_create_student_receivable_account,
    calculate_annual_advance_discount,
    is_annual_discount_open,
    get_annual_quarters_summary,
    post_activity_fee_to_classes,
    get_cash_drawer_day_summary,
    record_cash_drawer_closing,
    principal_sign_cash_drawer,
    get_cash_handovers_for_date,
    save_cash_handover,
    delete_cash_handover,
    sync_students_fees_due,
    delete_fee_students_safely,
    get_coa_summary_metrics,
    clear_fees_section_data,
    compute_excel_quarterly_plan,
    bulk_apply_excel_ledger_accounting,
    ensure_slabs_for_imported_classes,
    _get_class_to_slab_fee_map,
    _extract_per_quarter_paid_penalties,
    _extract_per_quarter_tagged_fees,
    _calculate_quarter_late_penalties,
    _get_late_paid_quarters_by_student,
)
from api.services.whatsapp_service import whatsapp_service
from api.utils.logger import logger

# Alias dedicated models for full isolation from marketing Student/Class
Student = FeeStudent
Class = FeeClass


# ═══════════════════════════════════════════════════════════════════════════════
# 1. MANAGEMENT SECTION (School Admin / Principal / Accountant)
# ═══════════════════════════════════════════════════════════════════════════════

class ManagementFeeClassesView(APIView):
    """
    Management API: List and create Fee Classes.
    Completely isolated from marketing classes.
    """
    def get(self, request):
        classes = list(FeeClass.objects.annotate(student_count_annotated=Count("students")).all())

        import re
        def class_sort_key(c):
            raw = (c.name or "").strip().upper()
            sec = (c.section or "").strip().upper()
            pre_primary = {
                "PLAY": 1, "PLAYWAY": 1, "PRE-NURSERY": 1, "NURSERY": 2, "NURSURY": 2,
                "KG": 3, "LKG": 3, "UKG": 4
            }
            for k, rank in pre_primary.items():
                if k in raw:
                    return (0, rank, sec, raw)
            m = re.search(r'\b(\d+)\b', raw) or re.search(r'(\d+)', raw)
            if m:
                return (1, int(m.group(1)), sec, raw)
            return (2, 999, sec, raw)

        classes.sort(key=class_sort_key)
        serializer = FeeClassSerializer(classes, many=True)
        return Response(serializer.data)

    def post(self, request):
        import re
        from django.db import IntegrityError

        raw_name = request.data.get("name") or ""
        raw_section = request.data.get("section") or ""
        raw_desc = request.data.get("description") or ""

        name = " ".join(str(raw_name).strip().split())
        section = " ".join(str(raw_section).strip().split()).upper()
        desc = str(raw_desc).strip()

        if not name:
            return Response({"error": "Class is required."}, status=status.HTTP_400_BAD_REQUEST)
        if len(name) > 30:
            return Response({"error": "Class must be at most 30 characters."}, status=status.HTTP_400_BAD_REQUEST)
        if not re.match(r"^[A-Za-z0-9\s\-\(\)\.]+$", name):
            return Response(
                {"error": "Class can only contain letters, digits, spaces, hyphens, brackets, and dots."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not section:
            return Response({"error": "Section is required."}, status=status.HTTP_400_BAD_REQUEST)
        if len(section) > 10:
            return Response({"error": "Section must be at most 10 characters."}, status=status.HTTP_400_BAD_REQUEST)
        if not re.match(r"^[A-Za-z0-9]+$", section):
            return Response(
                {"error": "Section can only contain letters and digits."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not desc:
            if name.isdigit():
                n = int(name)
                suffix = "th" if 11 <= (n % 100) <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
                desc = f"Fee Class {n}{suffix}"
            else:
                desc = f"Fee Class {name}"

        try:
            with transaction.atomic():
                # Case-insensitive & whitespace-normalized duplicate check
                norm_target = name.lower()
                for existing in FeeClass.objects.select_for_update().filter(section__iexact=section):
                    if " ".join((existing.name or "").strip().split()).lower() == norm_target:
                        return Response(
                            {"error": f"Class {name} section {section} already exists"},
                            status=status.HTTP_400_BAD_REQUEST,
                        )

                fc = FeeClass.objects.create(
                    name=name,
                    section=section,
                    description=desc,
                    is_active=True,
                )
        except IntegrityError:
            return Response(
                {"error": f"Class {name} section {section} already exists"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(FeeClassSerializer(fc).data, status=status.HTTP_201_CREATED)


class ManagementFeeClassesSyncView(APIView):
    """
    Management API: Explicitly copy/sync school classes into isolated FeeClass table.
    Read-only on marketing Class table; does not modify WhatsApp Broadcast data.
    """
    def post(self, request):
        from api.models import Class as MarketingClass
        created_count = 0
        for mc in MarketingClass.objects.all():
            _, created = FeeClass.objects.get_or_create(
                name=mc.name,
                section=mc.section or "A",
                defaults={"description": f"Fee Class {mc.name}"}
            )
            if created:
                created_count += 1
        return Response({
            "success": True,
            "created_count": created_count,
            "message": f"Synced {created_count} school class(es) into Fee Classes."
        }, status=status.HTTP_200_OK)


class ManagementFeeClassDetailView(APIView):
    """
    Management API: Delete an individual FeeClass.
    """
    def delete(self, request, pk):
        fee_cls = get_object_or_404(FeeClass, pk=pk)
        cls_label = str(fee_cls)
        fee_cls.delete()
        return Response({
            "success": True,
            "message": f"Deleted Fee Class '{cls_label}'."
        }, status=status.HTTP_200_OK)


class ManagementFeeStudentsView(APIView):
    """
    Management API: List or create FeeStudents (Isolated from marketing students).
    """
    def get(self, request):
        class_id = request.query_params.get("class_id")
        search = request.query_params.get("search")
        academic_year = request.query_params.get("academic_year", "2026-2027")
        page_param = request.query_params.get("page")
        page_size_param = request.query_params.get("page_size")

        qs = FeeStudent.objects.select_related("fee_class").order_by("student_name", "id")
        if class_id:
            qs = qs.filter(fee_class_id=class_id)
        if search:
            s_term = search.strip()
            q_filter = (
                Q(student_name__icontains=s_term) |
                Q(parent_name__icontains=s_term) |
                Q(whatsapp_number__icontains=s_term) |
                Q(admission_number__icontains=s_term) |
                Q(fee_class__name__icontains=s_term)
            )
            cleaned_id = s_term.replace("1100-", "").strip()
            if cleaned_id.isdigit():
                q_filter = q_filter | Q(id=int(cleaned_id))
            qs = qs.filter(q_filter)

        if page_param and str(page_param).lower() != "all":
            import math
            total_count = qs.count()
            p = max(1, int(page_param))
            ps = max(1, min(200, int(page_size_param or 25)))
            total_pages = max(1, math.ceil(total_count / ps))
            if p > total_pages:
                p = total_pages
            students = list(qs[(p - 1) * ps : p * ps])
        else:
            students = list(qs)
            total_count = len(students)
            p = None
            ps = None
            total_pages = None
        slabs = FeeSlab.objects.filter(academic_year=academic_year, is_active=True).prefetch_related("classes")
        class_to_slab = {}
        for s in slabs:
            for c in s.classes.all():
                class_to_slab[c.id] = s.name

        # Compute separate activity due + real-time quarterly tuition due & penalty per student in bulk
        student_ids = [st.id for st in students]
        baseline_by_st = {
            st.id: st.import_baseline_at
            for st in students
            if getattr(st, "import_baseline_at", None) is not None
        }
        act_billed_map = {}
        act_paid_map = {}
        tuition_billed_map = {}
        tuition_paid_total_map = {}
        tuition_tagged_paid_map = {}
        penalty_paid_map = {}
        if student_ids:
            bulk_aggs = (
                JournalItem.objects.filter(
                    student_id__in=student_ids,
                    journal_entry__academic_year=academic_year,
                )
                .filter(Q(account__code__startswith="1100") | Q(account__code="4030"))
                .values("student_id", "account__code", "journal_entry__quarter", "journal_entry__reference_type", "journal_entry__created_at")
                .annotate(total_dr=Sum("debit"), total_cr=Sum("credit"))
            )
            for r in bulk_aggs:
                sid = r["student_id"]
                acc_code = r["account__code"] or ""
                q_code = r["journal_entry__quarter"]
                ref = r["journal_entry__reference_type"]
                je_created = r.get("journal_entry__created_at")
                dr = r["total_dr"] or Decimal("0.00")
                cr = r["total_cr"] or Decimal("0.00")

                if acc_code == "4030":
                    if ref in ("CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"):
                        if sid in baseline_by_st and je_created and je_created < baseline_by_st[sid]:
                            continue
                        penalty_paid_map[sid] = penalty_paid_map.get(sid, Decimal("0.00")) + cr
                    continue

                if ref == "ACTIVITY_FEE":
                    act_billed_map[sid] = act_billed_map.get(sid, Decimal("0.00")) + dr
                elif ref == "FEE_BILLING" and q_code:
                    tuition_billed_map.setdefault(sid, {})[q_code] = tuition_billed_map.get(sid, {}).get(q_code, Decimal("0.00")) + dr
                elif ref in ("CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"):
                    if q_code == "ACTIVITY":
                        act_paid_map[sid] = act_paid_map.get(sid, Decimal("0.00")) + cr
                    else:
                        if sid in baseline_by_st and je_created and je_created < baseline_by_st[sid]:
                            continue
                        tuition_paid_total_map[sid] = tuition_paid_total_map.get(sid, Decimal("0.00")) + cr
                        if q_code in ("Q1", "Q2", "Q3", "Q4"):
                            tuition_tagged_paid_map.setdefault(sid, {})[q_code] = tuition_tagged_paid_map.get(sid, {}).get(q_code, Decimal("0.00")) + cr

        extra_tagged_fees_map = _extract_per_quarter_tagged_fees(student_ids, academic_year, baseline_by_st=baseline_by_st)
        for sid, q_map in extra_tagged_fees_map.items():
            for q_code, amt in q_map.items():
                if amt > 0:
                    tuition_tagged_paid_map.setdefault(sid, {})[q_code] = tuition_tagged_paid_map.get(sid, {}).get(q_code, Decimal("0.00")) + amt

        from datetime import date as dt_date
        check_date = timezone.now().date()
        base_year = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else check_date.year
        is_transition_year = (academic_year == "2026-2027" or base_year == 2026)
        quarters_cfg = [
            {"quarter": "Q1", "start_date": dt_date(base_year, 4, 1), "cutoff": dt_date(base_year, 5, 10)},
            {"quarter": "Q2", "start_date": dt_date(base_year, 7, 1), "cutoff": dt_date(base_year, 8, 10)},
            {"quarter": "Q3", "start_date": dt_date(base_year, 10, 1), "cutoff": dt_date(base_year, 11, 10)},
            {"quarter": "Q4", "start_date": dt_date(base_year + 1, 1, 1), "cutoff": dt_date(base_year + 1, 2, 10)},
        ]
        class_to_slab_fee = _get_class_to_slab_fee_map(academic_year)
        pen_paid_by_student = _extract_per_quarter_paid_penalties(student_ids, academic_year, baseline_by_st=baseline_by_st)
        late_paid_quarters_by_student = _get_late_paid_quarters_by_student(
            student_ids,
            academic_year,
            {cfg["quarter"]: cfg["cutoff"] for cfg in quarters_cfg},
            check_date,
            paid_penalties_by_student=pen_paid_by_student,
            baseline_by_st=baseline_by_st,
        )

        results = []
        for st in students:
            slab_name = class_to_slab_fee.get(st.fee_class_id)
            slab_label = class_to_slab.get(st.fee_class_id, "No Slab Assigned")
            q_slab = slab_name if slab_name is not None else Decimal("0.00")
            cls_name = f"{st.fee_class.name} ({st.fee_class.section})" if (st.fee_class and st.fee_class.section) else (st.fee_class.name if st.fee_class else "General Class")
            act_due_val = max(Decimal("0.00"), act_billed_map.get(st.id, Decimal("0.00")) - act_paid_map.get(st.id, Decimal("0.00")))

            st_q_map = {"Q1": st.q1_fee, "Q2": st.q2_fee, "Q3": st.q3_fee, "Q4": st.q4_fee}
            q_billed = {}
            q_default_billed = {}
            for cfg in quarters_cfg:
                q_code = cfg["quarter"]
                is_commenced = True
                exp_q = st_q_map.get(q_code)
                dr_q = tuition_billed_map.get(st.id, {}).get(q_code)
                if is_transition_year and q_code in ("Q1", "Q2"):
                    q_default_billed[q_code] = Decimal("0.00")
                else:
                    q_default_billed[q_code] = dr_q if dr_q is not None else q_slab
                if exp_q is not None:
                    q_billed[q_code] = exp_q
                else:
                    q_billed[q_code] = q_default_billed[q_code]

            # FIFO Double-Entry Tuition Payment Allocation
            alloc_tag = {}
            for cfg in quarters_cfg:
                q_code = cfg["quarter"]
                b_amt = q_billed[q_code]
                t_cr = tuition_tagged_paid_map.get(st.id, {}).get(q_code, Decimal("0.00"))
                alloc_tag[q_code] = min(b_amt, t_cr)
            total_credits = tuition_paid_total_map.get(st.id, Decimal("0.00"))
            unalloc = max(Decimal("0.00"), total_credits - sum(alloc_tag.values()))

            due_till_now = Decimal("0.00")
            total_base_due = Decimal("0.00")
            q_due = {}
            q_due_display = {}
            q_paid = {}
            overdue_q_codes = []
            for cfg in quarters_cfg:
                q_code = cfg["quarter"]
                b_amt = q_billed[q_code]
                paid_q = alloc_tag[q_code]
                if paid_q < b_amt and unalloc > 0:
                    extra = min(b_amt - paid_q, unalloc)
                    paid_q += extra
                    unalloc -= extra
                due_q = max(Decimal("0.00"), b_amt - paid_q)
                q_due[q_code] = due_q
                q_paid[q_code] = paid_q
                q_due_display[q_code] = due_q
                total_base_due += due_q
                due_till_now += due_q
                if due_q > 0 and check_date > cfg["cutoff"]:
                    overdue_q_codes.append(q_code)

            # Keep carry-forward penalties after a later overdue quarter has
            # been paid; otherwise settling Q3 incorrectly lowers Q2's penalty.
            penalty_quarters = [
                {
                    "quarter": cfg["quarter"],
                    "cutoff": cfg["cutoff"],
                    "is_overdue": cfg["quarter"] in overdue_q_codes,
                }
                for cfg in quarters_cfg
            ]
            raw_pen_by_q, _ = _calculate_quarter_late_penalties(
                st.id,
                academic_year,
                penalty_quarters,
                check_date,
                late_paid_quarters=late_paid_quarters_by_student.get(st.id, set()),
            )

            pen_info = pen_paid_by_student.get(st.id, {})
            by_q_pen_paid = pen_info.get("by_q", {})
            rem_untagged_pen = pen_info.get("untagged", Decimal("0.00"))
            live_pen = Decimal("0.00")
            for q_code in overdue_q_codes:
                p_val = raw_pen_by_q.get(q_code, Decimal("0.00"))
                qp = by_q_pen_paid.get(q_code, Decimal("0.00"))
                if qp > 0:
                    p_val -= min(p_val, qp)
                if p_val > 0 and rem_untagged_pen > 0:
                    cov = min(p_val, rem_untagged_pen)
                    p_val -= cov
                    rem_untagged_pen -= cov
                live_pen += p_val

            total_fee_val = st.total_fee if st.total_fee is not None else (q_billed["Q1"] + q_billed["Q2"] + q_billed["Q3"] + q_billed["Q4"])

            results.append({
                "id": st.id,
                "student_name": st.student_name,
                "parent_name": st.parent_name or "",
                "whatsapp_number": st.whatsapp_number,
                "class_id": st.fee_class_id,
                "class_name": cls_name,
                "section": st.fee_class.section if st.fee_class else "",
                "admission_number": st.admission_number or "",
                "slab_name": slab_label,
                "q1_fee": str(q_due_display["Q1"]),
                "q2_fee": str(q_due_display["Q2"]),
                "q3_fee": str(q_due_display["Q3"]),
                "q4_fee": str(q_due_display["Q4"]),
                "q1_paid": str(q_paid["Q1"]),
                "q2_paid": str(q_paid["Q2"]),
                "q3_paid": str(q_paid["Q3"]),
                "q4_paid": str(q_paid["Q4"]),
                "q1_started": check_date >= quarters_cfg[0]["start_date"],
                "q2_started": check_date >= quarters_cfg[1]["start_date"],
                "q3_started": check_date >= quarters_cfg[2]["start_date"],
                "q4_started": check_date >= quarters_cfg[3]["start_date"],
                "q1_default_billed": str(q_default_billed["Q1"]),
                "q2_default_billed": str(q_default_billed["Q2"]),
                "q3_default_billed": str(q_default_billed["Q3"]),
                "q4_default_billed": str(q_default_billed["Q4"]),
                # Keep student-specific overrides separate from the displayed
                # remaining due. A blank override means use the class slab.
                "q1_fee_override": str(st.q1_fee) if st.q1_fee is not None else None,
                "q2_fee_override": str(st.q2_fee) if st.q2_fee is not None else None,
                "q3_fee_override": str(st.q3_fee) if st.q3_fee is not None else None,
                "q4_fee_override": str(st.q4_fee) if st.q4_fee is not None else None,
                "quarterly_slab_fee": str(q_slab),
                "q1_billed": str(q_billed["Q1"]),
                "q2_billed": str(q_billed["Q2"]),
                "q3_billed": str(q_billed["Q3"]),
                "q4_billed": str(q_billed["Q4"]),
                "total_fee": str(total_fee_val),
                "late_penalty": str(live_pen),
                "fees_due": str(due_till_now),
                "tuition_with_penalty_due": str(due_till_now + live_pen),
                "activity_due": str(act_due_val),
                "is_active": st.is_active,
                "created_at": st.created_at.strftime("%d-%b-%Y"),
            })

        payload = {
            "total_count": total_count,
            "students": results,
        }
        if p is not None:
            payload["page"] = p
            payload["page_size"] = ps
            payload["total_pages"] = total_pages
        return Response(payload)

    def post(self, request):
        name = request.data.get("student_name", "").strip()
        parent = request.data.get("parent_name", "").strip()
        phone = _normalize_phone(request.data.get("whatsapp_number", ""))
        class_id = request.data.get("class_id")
        admission_number = request.data.get("admission_number", "").strip()

        if not name or not phone:
            return Response({"error": "student_name and whatsapp_number are required."}, status=status.HTTP_400_BAD_REQUEST)

        fee_cls = FeeClass.objects.filter(id=class_id).first() if class_id else None
        st = FeeStudent.objects.create(
            student_name=name,
            parent_name=parent,
            whatsapp_number=phone,
            fee_class=fee_cls,
            admission_number=admission_number,
        )
        get_or_create_student_receivable_account(st)
        return Response(FeeStudentSerializer(st).data, status=status.HTTP_201_CREATED)

    def delete(self, request):
        student_id = request.query_params.get("id") or request.data.get("id")
        student_ids = request.data.get("student_ids") or ([student_id] if student_id else [])
        if not student_ids:
            return Response({"error": "student_id or student_ids required."}, status=status.HTTP_400_BAD_REQUEST)
        
        students = FeeStudent.objects.filter(id__in=student_ids)
        deleted_count = delete_fee_students_safely(students)
        
        return Response({
            "success": True,
            "deleted_count": deleted_count,
            "message": f"Successfully deleted {deleted_count} fee student(s)."
        })


def _normalize_phone(phone_val):
    if not phone_val:
        return ""
    s = str(phone_val).strip()
    if s.endswith(".0"):
        s = s[:-2]
    clean_phone = "".join(ch for ch in s if ch.isdigit())
    if len(clean_phone) == 10 and not clean_phone.startswith("91"):
        clean_phone = "91" + clean_phone
    return clean_phone


def _normalize_header_key(col):
    if col is None:
        return ""
    s = str(col).lstrip("\ufeff").strip().lower()
    s = re.sub(r"[\s\-]+", "_", s)
    s = re.sub(r"_+", "_", s).strip("_")
    return s


QUARTER_FEE_KEY_ALIASES = {
    "q1_fee": [
        "q1_due", "q1_fee", "q1_amount", "q1",
        "quarter_1_due", "quarter_1_fee", "quarter_1_amount", "quarter_1",
        "quarter1_due", "quarter1_fee", "quarter1_amount", "quarter1",
        "quater_1_due", "quater_1_fee", "quater1_fee", "quater1_due",
    ],
    "q2_fee": [
        "q2_due", "q2_fee", "q2_amount", "q2",
        "quarter_2_due", "quarter_2_fee", "quarter_2_amount", "quarter_2",
        "quarter2_due", "quarter2_fee", "quarter2_amount", "quarter2",
        "quater_2_due", "quater_2_fee", "quater2_fee", "quater2_due",
    ],
    "q3_fee": [
        "q3_due", "q3_fee", "q3_amount", "q3",
        "quarter_3_due", "quarter_3_fee", "quarter_3_amount", "quarter_3",
        "quarter3_due", "quarter3_fee", "quarter3_amount", "quarter3",
        "quater_3_due", "quater_3_fee", "quater3_fee", "quater3_due",
    ],
    "q4_fee": [
        "q4_due", "q4_fee", "q4_amount", "q4",
        "quarter_4_due", "quarter_4_fee", "quarter_4_amount", "quarter_4",
        "quarter4_due", "quarter4_fee", "quarter4_amount", "quarter4",
        "quater_4_due", "quater_4_fee", "quater4_fee", "quater4_due",
    ],
    "total_fee": ["total_fee", "total_fees", "total"],
    "applied_fee": ["applied", "applied_fee", "applied_fees"],
    "received_fee": ["received", "received_fee", "received_fees", "recieved"],
    "discount_fee": ["discounts", "discount", "discount_amount", "concession"],
    "balance_fee": ["balance", "bal"],
}


def _parse_fee_decimal(val):
    if val is None or val == "":
        return None
    s = str(val).strip().strip('"').strip("'")
    s = re.sub(r"(?i)rs\.?", "", s).replace("₹", "").replace(",", "").replace(" ", "").strip()
    if not s or s.lower() in ("none", "nan", "-"):
        return None
    try:
        return Decimal(s)
    except Exception:
        return None


def _parse_class_and_section(cls_val, sec_val=""):
    cls_val = (cls_val or "").strip()
    sec_val = (sec_val or "").strip()
    if cls_val and cls_val.endswith(".0"):
        cls_val = cls_val[:-2]

    if cls_val and not sec_val:
        # 1) e.g. "B-UKG (OPAL) (C)" or "3rd (GLIMPSE) (A)"
        paren_sec = re.match(r"^(.*?)\s*\(([A-Za-z]{1,2})\)$", cls_val)
        if paren_sec:
            cls_val = paren_sec.group(1).strip()
            sec_val = paren_sec.group(2).strip()
        else:
            # 2) e.g. "3rd A (GLIMPSE)" or "B-1st B (RUBY)" -> name="3rd (GLIMPSE)", sec="A"
            mid_sec = re.match(r"^(.+?)\s+([A-Za-z]{1,2})\s+(\([^()]+\))$", cls_val)
            if mid_sec:
                cls_val = f"{mid_sec.group(1).strip()} {mid_sec.group(3).strip()}"
                sec_val = mid_sec.group(2).strip()
            else:
                # 3) Trailing section token after space/hyphen/slash e.g. "10TH A", "B PLAYWAY A", "1-A"
                tail_sec = re.match(r"^(.+?)[-\s/]+([A-Za-z]{1,2})$", cls_val)
                if tail_sec:
                    cls_val = tail_sec.group(1).strip()
                    sec_val = tail_sec.group(2).strip()
                else:
                    for sep in ["-", " ", "/"]:
                        if sep in cls_val:
                            parts = cls_val.split(sep, 1)
                            if len(parts) == 2 and len(parts[1].strip()) <= 2:
                                cls_val = parts[0].strip()
                                sec_val = parts[1].strip()
                                break

    if not sec_val:
        sec_val = "A"
    return (cls_val or "General"), sec_val.upper()


def _normalize_raw_student_record(raw):
    norm_raw = {_normalize_header_key(k): v for k, v in raw.items() if k is not None}

    def get_val(keys):
        for k in keys:
            if k in norm_raw and norm_raw[k] is not None:
                v = str(norm_raw[k]).strip()
                if v and v.lower() != "none" and v.lower() != "nan":
                    return v
        return ""

    student_name = get_val(["student_name", "student", "name", "studentname", "full_name"])
    parent_name = get_val(["parent_name", "parent", "father_name", "father", "guardian_name", "guardian"])
    cls_val = get_val(["class", "class_name", "grade", "standard", "class_sec", "class_&_section", "class_and_section", "class_section"])
    sec_val = get_val(["section", "sec"])
    phone_val = get_val(["phone", "whatsapp_number", "whatsapp", "whatsapp_contact", "phone_number", "mobile", "contact"])
    admission_number = get_val([
        "admission_number", "adm_no", "admission_no", "adm", "admission",
        "reg_i.d", "reg_i_d", "reg_id", "reg_no", "reg_no.", "registration_no", "sr_no", "sr_no.",
    ])
    sub_ledger_code = get_val(["sub_ledger_code", "subledger_code", "sub_ledger", "ledger_code", "code", "student_id"])

    q1_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["q1_fee"]))
    q2_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["q2_fee"]))
    q3_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["q3_fee"]))
    q4_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["q4_fee"]))
    total_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["total_fee"]))
    applied_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["applied_fee"]))
    received_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["received_fee"]))
    discount_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["discount_fee"]))
    balance_fee = _parse_fee_decimal(get_val(QUARTER_FEE_KEY_ALIASES["balance_fee"]))

    has_applied_accounting = ("applied_fee" in norm_raw or any(ak in norm_raw for ak in QUARTER_FEE_KEY_ALIASES["applied_fee"]))

    if not has_applied_accounting:
        if any(v is not None for v in (q1_fee, q2_fee, q3_fee, q4_fee)):
            if total_fee is None:
                total_fee = sum((v or Decimal("0.00")) for v in (q1_fee, q2_fee, q3_fee, q4_fee))
        elif total_fee is not None and total_fee > 0:
            each = (total_fee / Decimal("4")).quantize(Decimal("0.01"))
            q1_fee = each
            q2_fee = each
            q3_fee = each
            q4_fee = total_fee - (each * 3)

    cls_clean, sec_clean = _parse_class_and_section(cls_val, sec_val)
    clean_phone = _normalize_phone(phone_val)

    return {
        "student_name": student_name,
        "parent_name": parent_name,
        "class_name": cls_clean,
        "section": sec_clean,
        "phone": clean_phone,
        "admission_number": admission_number,
        "sub_ledger_code": sub_ledger_code,
        "q1_fee": q1_fee,
        "q2_fee": q2_fee,
        "q3_fee": q3_fee,
        "q4_fee": q4_fee,
        "total_fee": total_fee,
        "applied_fee": applied_fee,
        "received_fee": received_fee,
        "discount_fee": discount_fee,
        "balance_fee": balance_fee,
        "has_applied_accounting": has_applied_accounting,
    }


class ManagementFeeStudentImportView(APIView):
    """
    Management API: Bulk import FeeStudents from Excel (.xlsx, .xls) or CSV.
    Supports both standard Q1-Q4 rosters and full school summary sheets (Applied/Received/Discounts/Q1-Q4)
    with fast batched upserts and double-entry billing/payment/discount posting.
    """
    def post(self, request):
        user = getattr(request, "user", None)
        if user and getattr(user, "is_authenticated", False):
            if not (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
                return Response(
                    {"error": "Only administrators are allowed to import fee students."},
                    status=status.HTTP_403_FORBIDDEN,
                )
        req_role = (request.data.get("user_role") or "").strip().upper()
        if req_role and req_role not in ("ADMIN", "SUPERADMIN", "PRINCIPAL", "SCHOOL ADMINISTRATOR"):
            return Response(
                {"error": "Only administrators are allowed to import fee students."},
                status=status.HTTP_403_FORBIDDEN,
            )

        records = []
        file_headers = set()
        uploaded_file = request.FILES.get("file")

        name_header_keys = {"student_name", "student", "name", "studentname", "full_name"}

        def _find_header_row_idx(raw_rows):
            for r_i, row_vals in enumerate(raw_rows[:15]):
                normed = [_normalize_header_key(c) for c in row_vals]
                if any(h in name_header_keys for h in normed if h):
                    return r_i, normed
            return 0, [_normalize_header_key(c) for c in raw_rows[0]]

        if uploaded_file:
            filename = uploaded_file.name.lower()
            if filename.endswith(".xlsx") or filename.endswith(".xls"):
                try:
                    wb = openpyxl.load_workbook(uploaded_file, data_only=True)
                    sheet = wb.active
                    rows = list(sheet.iter_rows(values_only=True))
                    if rows:
                        hdr_idx, headers = _find_header_row_idx(rows)
                        file_headers = {h for h in headers if h}
                        for row in rows[hdr_idx + 1:]:
                            if not any(row):
                                continue
                            row_dict = {}
                            for idx, val in enumerate(row):
                                if idx < len(headers) and headers[idx]:
                                    row_dict[headers[idx]] = val
                            records.append(row_dict)
                except Exception as e:
                    return Response({"error": f"Failed to parse Excel file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
            else:
                try:
                    content = uploaded_file.read()
                    for enc in ["utf-8-sig", "utf-8", "latin-1", "cp1252"]:
                        try:
                            text = content.decode(enc)
                            break
                        except UnicodeDecodeError:
                            continue
                    else:
                        text = content.decode("utf-8", errors="ignore")

                    raw_csv_rows = list(csv.reader(io.StringIO(text.lstrip("\ufeff"))))
                    if raw_csv_rows:
                        hdr_idx, headers = _find_header_row_idx(raw_csv_rows)
                        file_headers = {h for h in headers if h}
                        for row in raw_csv_rows[hdr_idx + 1:]:
                            if not any(str(c or "").strip() for c in row):
                                continue
                            row_dict = {}
                            for idx, val in enumerate(row):
                                if idx < len(headers) and headers[idx]:
                                    row_dict[headers[idx]] = val
                            records.append(row_dict)
                except Exception as e:
                    return Response({"error": f"Failed to parse CSV file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
        elif "students" in request.data:
            records = request.data.get("students", [])
            for r in records:
                if isinstance(r, dict):
                    file_headers.update(_normalize_header_key(k) for k in r.keys())
        else:
            return Response({"error": "No file or student records provided."}, status=status.HTTP_400_BAD_REQUEST)

        if not records:
            return Response({"error": "No student rows found in the uploaded data."}, status=status.HTTP_400_BAD_REQUEST)

        has_sheet_accounting = any(ak in file_headers for ak in QUARTER_FEE_KEY_ALIASES["applied_fee"])

        validation_errors = []
        issues = []
        missing_quarter_columns = []
        if file_headers and not has_sheet_accounting and not any(ak in file_headers for ak in QUARTER_FEE_KEY_ALIASES["total_fee"]):
            for q_label, fk in [("Q1", "q1_fee"), ("Q2", "q2_fee"), ("Q3", "q3_fee"), ("Q4", "q4_fee")]:
                if not any(ak in file_headers for ak in QUARTER_FEE_KEY_ALIASES[fk]):
                    missing_quarter_columns.append(q_label)
            if missing_quarter_columns and len(missing_quarter_columns) < 4:
                issues.append({
                    "row": 0,
                    "student_name": "",
                    "category": "Warning",
                    "reason": f"Missing quarter column(s): {', '.join(missing_quarter_columns)}. Existing values for those quarters were not changed.",
                })

        validated_rows = []
        fee_keys_map = QUARTER_FEE_KEY_ALIASES
        for row_idx, raw in enumerate(records, start=1):
            if not isinstance(raw, dict):
                validation_errors.append(f"Row {row_idx}: Invalid row format.")
                issues.append({"row": row_idx, "student_name": "", "category": "Invalid", "reason": "Invalid row format."})
                continue
            norm_raw = {_normalize_header_key(k): v for k, v in raw.items() if k is not None}
            # Skip summary footer rows like "Totals"
            reg_raw_txt = str(norm_raw.get("reg_i.d") or norm_raw.get("reg_i_d") or norm_raw.get("reg_id") or "").strip().lower()
            name_raw_txt = str(norm_raw.get("student_name") or norm_raw.get("name") or "").strip().lower()
            if reg_raw_txt in ("totals", "total", "grand total") or (not name_raw_txt and reg_raw_txt == "totals"):
                continue

            parsed = _normalize_raw_student_record(norm_raw)
            if not parsed["student_name"]:
                validation_errors.append(f"Row {row_idx}: Missing required student_name.")
                issues.append({"row": row_idx, "student_name": "", "category": "Invalid", "reason": "Missing required student name."})
                continue
            row_fee_err = None
            for fk, aliases in fee_keys_map.items():
                raw_fee_val = None
                for ak in aliases:
                    if ak in norm_raw and norm_raw[ak] is not None and str(norm_raw[ak]).strip() not in ("", "none", "nan", "None", "NaN", "-"):
                        raw_fee_val = norm_raw[ak]
                        break
                if raw_fee_val is not None:
                    dec_val = _parse_fee_decimal(raw_fee_val)
                    if dec_val is None or dec_val < 0:
                        row_fee_err = f"Invalid {fk} '{raw_fee_val}'."
                        break
            if row_fee_err:
                validation_errors.append(f"Row {row_idx} ({parsed['student_name']}): {row_fee_err}")
                issues.append({"row": row_idx, "student_name": parsed["student_name"], "category": "Invalid", "reason": row_fee_err})
                continue
            validated_rows.append((row_idx, parsed, norm_raw))

        if not validated_rows:
            return Response({
                "error": "Import validation failed. No valid student rows found.",
                "validation_errors": validation_errors[:25],
                "issues": issues[:50],
            }, status=status.HTTP_400_BAD_REQUEST)

        def _norm_txt(val):
            return re.sub(r"\s+", " ", (val or "").strip().lower())

        def _snapshot_student(student_obj):
            return {
                "student_name": student_obj.student_name,
                "parent_name": student_obj.parent_name or "",
                "whatsapp_number": student_obj.whatsapp_number or "",
                "class_name": student_obj.fee_class.name if student_obj.fee_class else "",
                "section": student_obj.fee_class.section if student_obj.fee_class else "",
                "admission_number": student_obj.admission_number or "",
                "applied_fee": str(student_obj.applied_fee) if student_obj.applied_fee is not None else None,
                "discount_amount": str(student_obj.discount_amount or Decimal("0.00")),
                "q1_fee": str(student_obj.q1_fee) if student_obj.q1_fee is not None else None,
                "q2_fee": str(student_obj.q2_fee) if student_obj.q2_fee is not None else None,
                "q3_fee": str(student_obj.q3_fee) if student_obj.q3_fee is not None else None,
                "q4_fee": str(student_obj.q4_fee) if student_obj.q4_fee is not None else None,
                "total_fee": str(student_obj.total_fee) if student_obj.total_fee is not None else None,
                "fees_due": str(student_obj.fees_due),
            }

        import_batch_id = str(uuid.uuid4())
        source_filename = uploaded_file.name if uploaded_file else "json_payload"
        academic_year = request.data.get("academic_year") or request.query_params.get("academic_year") or "2026-2027"
        created_count = 0
        updated_count = 0
        unchanged_count = 0
        skipped_count = sum(1 for it in issues if it.get("category") != "Warning")
        duplicate_rows_merged = 0
        classes_created = 0
        seen_student_ids = set()

        with transaction.atomic():
            batch_baseline_at = timezone.now()

            # Preload existing FeeClasses and FeeStudents for O(1) in-memory lookup
            class_map = {
                (_norm_txt(fc.name), (fc.section or "").strip().upper()): fc
                for fc in FeeClass.objects.all()
            }
            existing_students = list(FeeStudent.objects.select_related("fee_class").all())
            by_id = {st.id: st for st in existing_students}
            by_adm = {}
            by_name = {}
            for st in existing_students:
                if st.admission_number:
                    by_adm.setdefault(st.admission_number.strip().upper(), []).append(st)
                by_name.setdefault(_norm_txt(st.student_name), []).append(st)

            def _get_or_create_class(c_name, sec, create_if_missing):
                nonlocal classes_created
                key = (_norm_txt(c_name), sec.upper())
                fc = class_map.get(key)
                if not fc and create_if_missing:
                    fc = FeeClass.objects.create(name=c_name, section=sec.upper(), is_active=True)
                    class_map[key] = fc
                    classes_created += 1
                return fc

            pending_new = []
            pending_new_map = {}
            pending_updates = []
            accounting_plan_queue = []
            audit_queue = []
            legacy_sync_students = []
            class_rate_pairs = []
            seen_pending_new_obj_ids = set()

            for row_idx, parsed, raw in validated_rows:
                s_name = parsed["student_name"]
                c_name = parsed["class_name"]
                sec = parsed["section"]
                phone = parsed["phone"]
                p_name = parsed["parent_name"]
                adm_no = parsed["admission_number"]
                sub_code = parsed.get("sub_ledger_code", "")

                has_class_cell = any(
                    k in raw and raw[k] is not None and str(raw[k]).strip() not in ("", "none", "nan", "None", "NaN")
                    for k in ("class", "class_name", "grade", "standard", "class_sec", "class_&_section", "class_and_section", "class_section")
                )

                fee_cls = _get_or_create_class(c_name, sec, has_class_cell)

                st = None
                ambiguous_reason = None

                if sub_code:
                    sc_norm = sub_code.strip().upper()
                    m_code = re.match(r"^1100-(\d+)$", sc_norm)
                    if m_code:
                        st = by_id.get(int(m_code.group(1)))
                    elif sc_norm.isdigit():
                        st = by_id.get(int(sc_norm))
                    if not st:
                        adm_hits = by_adm.get(sc_norm, [])
                        if len(adm_hits) > 1:
                            ambiguous_reason = f"Multiple students matched code '{sub_code}'."
                        elif len(adm_hits) == 1:
                            st = adm_hits[0]

                if not st and not ambiguous_reason and adm_no:
                    adm_hits = by_adm.get(adm_no.strip().upper(), [])
                    if len(adm_hits) > 1:
                        ambiguous_reason = f"Multiple students matched admission number '{adm_no}'."
                    elif len(adm_hits) == 1:
                        st = adm_hits[0]

                if not st and not ambiguous_reason:
                    target_name_norm = _norm_txt(s_name)
                    target_parent_norm = _norm_txt(p_name)
                    matches = []
                    adm_upper = adm_no.strip().upper() if adm_no else ""
                    for cand in by_name.get(target_name_norm, []):
                        if adm_upper and cand.admission_number and cand.admission_number.strip().upper() != adm_upper:
                            continue
                        if has_class_cell and fee_cls and cand.fee_class_id != fee_cls.id:
                            continue
                        if target_parent_norm and _norm_txt(cand.parent_name) != target_parent_norm:
                            continue
                        matches.append(cand)
                    if len(matches) > 1:
                        ambiguous_reason = "Ambiguous match: multiple students share the same name/class/parent."
                    elif len(matches) == 1:
                        st = matches[0]

                if ambiguous_reason:
                    skipped_count += 1
                    issues.append({"row": row_idx, "student_name": s_name, "category": "Ambiguous match", "reason": ambiguous_reason})
                    continue

                row_has_accounting = bool(parsed.get("has_applied_accounting") and parsed.get("applied_fee") is not None)
                plan = None
                if row_has_accounting:
                    plan = compute_excel_quarterly_plan(
                        parsed.get("applied_fee") or Decimal("0.00"),
                        parsed.get("received_fee") or Decimal("0.00"),
                        parsed.get("discount_fee") or Decimal("0.00"),
                        parsed.get("q1_fee") or Decimal("0.00"),
                        parsed.get("q2_fee") or Decimal("0.00"),
                        parsed.get("q3_fee") or Decimal("0.00"),
                        parsed.get("q4_fee") or Decimal("0.00"),
                    )
                    q_div4 = (plan["applied_fee"] / Decimal("4")).quantize(Decimal("0.01")) if plan["applied_fee"] > 0 else Decimal("0.00")

                if st:
                    is_pending_new = id(st) in seen_pending_new_obj_ids
                    is_dup_in_batch = is_pending_new or (st.id in seen_student_ids)
                    if is_dup_in_batch:
                        duplicate_rows_merged += 1
                        issues.append({"row": row_idx, "student_name": s_name, "category": "Duplicate", "reason": "Duplicate row in file; applied latest values to same student."})

                    new_s_name = s_name
                    new_p_name = p_name if p_name else (st.parent_name or "")
                    new_phone = phone if phone else (st.whatsapp_number or "")
                    new_cls_id = fee_cls.id if (has_class_cell and fee_cls) else st.fee_class_id
                    new_adm_no = adm_no if adm_no else (st.admission_number or "")

                    if row_has_accounting:
                        new_q1 = plan["billed"]["Q1"]
                        new_q2 = plan["billed"]["Q2"]
                        new_q3 = plan["billed"]["Q3"]
                        new_q4 = plan["billed"]["Q4"]
                        new_total = sum(plan["billed"].values())
                        new_applied = plan["applied_fee"]
                        new_disc = plan["discount_amount"]
                        new_baseline = None
                        if new_cls_id and q_div4 > 0:
                            class_rate_pairs.append((new_cls_id, q_div4))
                    else:
                        new_q1 = parsed["q1_fee"] if parsed["q1_fee"] is not None else st.q1_fee
                        new_q2 = parsed["q2_fee"] if parsed["q2_fee"] is not None else st.q2_fee
                        new_q3 = parsed["q3_fee"] if parsed["q3_fee"] is not None else st.q3_fee
                        new_q4 = parsed["q4_fee"] if parsed["q4_fee"] is not None else st.q4_fee
                        if parsed["total_fee"] is not None:
                            new_total = parsed["total_fee"]
                        elif any(parsed[k] is not None for k in ("q1_fee", "q2_fee", "q3_fee", "q4_fee")):
                            q_vals = [new_q1, new_q2, new_q3, new_q4]
                            new_total = sum((v or Decimal("0.00")) for v in q_vals) if any(v is not None for v in q_vals) else st.total_fee
                        else:
                            new_total = st.total_fee
                        new_applied = st.applied_fee
                        new_disc = st.discount_amount
                        has_any_fee_in_row = any(parsed[k] is not None for k in ("q1_fee", "q2_fee", "q3_fee", "q4_fee", "total_fee"))
                        new_baseline = batch_baseline_at if has_any_fee_in_row else st.import_baseline_at

                    changed = (
                        (st.student_name or "") != new_s_name
                        or (st.parent_name or "") != new_p_name
                        or (st.whatsapp_number or "") != new_phone
                        or st.fee_class_id != new_cls_id
                        or (st.admission_number or "") != new_adm_no
                        or st.q1_fee != new_q1
                        or st.q2_fee != new_q2
                        or st.q3_fee != new_q3
                        or st.q4_fee != new_q4
                        or st.total_fee != new_total
                        or st.applied_fee != new_applied
                        or (st.discount_amount or Decimal("0.00")) != (new_disc or Decimal("0.00"))
                        or (not row_has_accounting and st.import_baseline_at is None and new_baseline is not None)
                    )

                    if not changed and not row_has_accounting:
                        if not is_dup_in_batch:
                            unchanged_count += 1
                        if not is_pending_new:
                            seen_student_ids.add(st.id)
                        continue

                    prev_snapshot = _snapshot_student(st)
                    st.student_name = new_s_name
                    st.parent_name = new_p_name
                    st.whatsapp_number = new_phone
                    st.fee_class_id = new_cls_id
                    st.admission_number = new_adm_no
                    st.q1_fee = new_q1
                    st.q2_fee = new_q2
                    st.q3_fee = new_q3
                    st.q4_fee = new_q4
                    st.total_fee = new_total
                    st.applied_fee = new_applied
                    st.discount_amount = new_disc
                    st.import_baseline_at = new_baseline
                    if is_pending_new:
                        pending_new_map[id(st)] = (st, row_has_accounting, plan if row_has_accounting else None)
                    else:
                        pending_updates.append(st)
                        if row_has_accounting:
                            accounting_plan_queue.append({"student": st, "plan": plan})
                        else:
                            legacy_sync_students.append(st)
                        audit_queue.append((st, "UPDATED", prev_snapshot))
                        if changed and not is_dup_in_batch:
                            updated_count += 1
                        elif not changed and not is_dup_in_batch:
                            unchanged_count += 1
                        seen_student_ids.add(st.id)
                else:
                    if not fee_cls:
                        fee_cls = _get_or_create_class(c_name, sec, True)
                    if row_has_accounting:
                        st = FeeStudent(
                            student_name=s_name,
                            parent_name=p_name,
                            whatsapp_number=phone,
                            fee_class=fee_cls,
                            admission_number=adm_no,
                            applied_fee=plan["applied_fee"],
                            discount_amount=plan["discount_amount"],
                            q1_fee=plan["billed"]["Q1"],
                            q2_fee=plan["billed"]["Q2"],
                            q3_fee=plan["billed"]["Q3"],
                            q4_fee=plan["billed"]["Q4"],
                            total_fee=sum(plan["billed"].values()),
                            import_baseline_at=None,
                        )
                        if fee_cls and q_div4 > 0:
                            class_rate_pairs.append((fee_cls.id, q_div4))
                    else:
                        st = FeeStudent(
                            student_name=s_name,
                            parent_name=p_name,
                            whatsapp_number=phone,
                            fee_class=fee_cls,
                            admission_number=adm_no,
                            q1_fee=parsed["q1_fee"],
                            q2_fee=parsed["q2_fee"],
                            q3_fee=parsed["q3_fee"],
                            q4_fee=parsed["q4_fee"],
                            total_fee=parsed["total_fee"],
                            import_baseline_at=batch_baseline_at if any(
                                parsed[k] is not None for k in ("q1_fee", "q2_fee", "q3_fee", "q4_fee", "total_fee")
                            ) else None,
                        )
                    entry_tuple = (st, row_has_accounting, plan if row_has_accounting else None)
                    pending_new.append(entry_tuple)
                    pending_new_map[id(st)] = entry_tuple
                    seen_pending_new_obj_ids.add(id(st))
                    if adm_no:
                        by_adm.setdefault(adm_no.strip().upper(), []).append(st)
                    by_name.setdefault(_norm_txt(s_name), []).append(st)
                    created_count += 1

            # Execute bulk DB writes
            if pending_new:
                resolved_new = [pending_new_map[id(t[0])] for t in pending_new]
                new_objs = [t[0] for t in resolved_new]
                FeeStudent.objects.bulk_create(new_objs, batch_size=500)
                for st_obj, is_acc, pl in resolved_new:
                    seen_student_ids.add(st_obj.id)
                    if is_acc:
                        accounting_plan_queue.append({"student": st_obj, "plan": pl})
                    else:
                        legacy_sync_students.append(st_obj)
                    audit_queue.append((st_obj, "CREATED", {}))

            if pending_updates:
                FeeStudent.objects.bulk_update(
                    pending_updates,
                    [
                        "student_name", "parent_name", "whatsapp_number", "fee_class_id",
                        "admission_number", "q1_fee", "q2_fee", "q3_fee", "q4_fee",
                        "total_fee", "applied_fee", "discount_amount", "import_baseline_at",
                    ],
                    batch_size=500,
                )

            # Ensure 1100-{id} sub-ledger accounts in bulk for all touched students
            touched_ids = list(seen_student_ids)
            if touched_ids:
                ensure_default_accounts()
                exp_codes = {f"1100-{sid}": sid for sid in touched_ids}
                exist_codes = set(Account.objects.filter(code__in=list(exp_codes.keys())).values_list("code", flat=True))
                st_name_map = dict(FeeStudent.objects.filter(id__in=touched_ids).values_list("id", "student_name"))
                new_accs = [
                    Account(
                        code=f"1100-{sid}",
                        name=f"Receivable - {st_name_map.get(sid, 'Student')}",
                        account_type="ASSET",
                        student_id=sid,
                    )
                    for sid in touched_ids
                    if f"1100-{sid}" not in exist_codes
                ]
                if new_accs:
                    Account.objects.bulk_create(new_accs, batch_size=500, ignore_conflicts=True)

            if accounting_plan_queue:
                bulk_apply_excel_ledger_accounting(accounting_plan_queue, academic_year=academic_year)
                if class_rate_pairs:
                    ensure_slabs_for_imported_classes(class_rate_pairs, academic_year=academic_year)

            # Sync cached fees_due cleanly in bulk
            sync_students_fees_due(academic_year=academic_year)

            # Bulk create import audits (refresh updated fees_due map cleanly)
            if audit_queue:
                due_map = dict(FeeStudent.objects.filter(id__in=touched_ids).values_list("id", "fees_due"))
                audits_bulk = []
                for st_obj, action_lbl, prev_snap in audit_queue:
                    st_obj.fees_due = due_map.get(st_obj.id, st_obj.fees_due)
                    audits_bulk.append(FeeStudentImportAudit(
                        student=st_obj,
                        import_batch_id=import_batch_id,
                        source_filename=source_filename,
                        action=action_lbl,
                        previous_data=prev_snap,
                        new_data=_snapshot_student(st_obj),
                    ))
                FeeStudentImportAudit.objects.bulk_create(audits_bulk, batch_size=500)

            CoaState.objects.update_or_create(
                academic_year=academic_year,
                defaults={"is_cleared": False, "activated_at": timezone.now()},
            )

        return Response({
            "success": True,
            "import_batch_id": import_batch_id,
            "created_count": created_count,
            "updated_count": updated_count,
            "unchanged_count": unchanged_count,
            "skipped_count": skipped_count,
            "duplicate_rows_merged": duplicate_rows_merged,
            "total_processed": created_count + updated_count + unchanged_count,
            "classes_created": classes_created,
            "issues": issues[:100],
            "message": f"Created {created_count} • Updated {updated_count} • Unchanged {unchanged_count} • Skipped {skipped_count}"
        }, status=status.HTTP_200_OK)


class ManagementFeeStudentDetailView(APIView):
    """
    Management API: Retrieve, update, or delete an individual FeeStudent.
    Cascades safely to related fee accounts and payments, with zero impact on marketing students.
    """
    def _update_student(self, request, pk):
        try:
            student = FeeStudent.objects.get(pk=pk)
        except FeeStudent.DoesNotExist:
            return Response({"error": "Student not found."}, status=status.HTTP_404_NOT_FOUND)

        data = request.data
        academic_year = data.get("academic_year") or request.query_params.get("academic_year") or "2026-2027"
        due_fields = {
            "q1_fee_due": ("Q1", "q1_fee"),
            "q2_fee_due": ("Q2", "q2_fee"),
            "q3_fee_due": ("Q3", "q3_fee"),
            "q4_fee_due": ("Q4", "q4_fee"),
        }
        current_breakdown = None
        if any(field in data for field in due_fields):
            current_breakdown = get_student_quarterly_fee_breakdown(
                student.id, academic_year=academic_year
            )

        if "student_name" in data and str(data.get("student_name") or "").strip():
            student.student_name = str(data.get("student_name")).strip()
        if "parent_name" in data:
            student.parent_name = str(data.get("parent_name") or "").strip()
        if "whatsapp_number" in data:
            raw_phone = str(data.get("whatsapp_number") or "").strip()
            student.whatsapp_number = (_normalize_phone(raw_phone) or raw_phone) if raw_phone else ""
        if "admission_number" in data:
            student.admission_number = str(data.get("admission_number") or "").strip()
        if "class_id" in data:
            cid = data.get("class_id")
            student.fee_class = FeeClass.objects.filter(id=cid).first() if cid else None

        # Pin any legacy untagged multi-quarter payments (OTHER/TILL_NOW/ANNUAL without [FEE:...])
        # to their current quarter paid amounts before editing so editing Q1 never steals Q2's payment.
        if current_breakdown:
            untagged_entries = list(
                JournalEntry.objects.filter(
                    academic_year=academic_year,
                    reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"],
                    items__student_id=student.id,
                    items__account__code__startswith="1100",
                    items__credit__gt=0,
                )
                .exclude(quarter__in=["Q1", "Q2", "Q3", "Q4", "ACTIVITY"])
                .exclude(narration__contains="[FEE:")
                .distinct()
            )
            if untagged_entries:
                paid_tags = ",".join(
                    f"{q_it['quarter']}={q_it.get('paid', '0.00')}"
                    for q_it in current_breakdown.get("quarters", [])
                    if Decimal(str(q_it.get("paid", "0.00"))) > 0
                )
                if paid_tags and len(untagged_entries) == 1:
                    je = untagged_entries[0]
                    je.narration = f"{je.narration or ''} [FEE:{paid_tags}]".strip()
                    je.save(update_fields=["narration"])

        q_updated = False
        due_updated = False
        for field in ("q1_fee", "q2_fee", "q3_fee", "q4_fee"):
            due_field = f"{field}_due"
            if due_field in data:
                due_value = _parse_fee_decimal(data.get(due_field))
                if due_value is None:
                    # Blank means remove the student override and use the
                    # configured billing source (slab or existing bill).
                    setattr(student, field, None)
                else:
                    quarter = due_fields[due_field][0]
                    current_item = next(
                        (item for item in current_breakdown["quarters"] if item["quarter"] == quarter),
                        None,
                    )
                    is_commenced = bool(current_item and current_item.get("is_commenced", False))
                    if is_commenced:
                        paid_amount = Decimal(str(current_item.get("paid", "0.00"))) if current_item else Decimal("0.00")
                    else:
                        ann_b = Decimal(str(current_item.get("annual_billed", "0.00"))) if current_item else Decimal("0.00")
                        ann_d = Decimal(str(current_item.get("annual_due", "0.00"))) if current_item else Decimal("0.00")
                        paid_amount = max(Decimal("0.00"), ann_b - ann_d)
                    # The form edits remaining due. Convert it back to a billed
                    # amount so existing receipts are not deducted a second time.
                    setattr(student, field, due_value + paid_amount)
                q_updated = True
                due_updated = True
            elif field in data:
                setattr(student, field, _parse_fee_decimal(data.get(field)))
                q_updated = True

        if not due_updated and "total_fee" in data and data.get("total_fee") not in (None, ""):
            student.total_fee = _parse_fee_decimal(data.get("total_fee"))
        elif q_updated:
            q_vals = [student.q1_fee, student.q2_fee, student.q3_fee, student.q4_fee]
            if any(v is not None for v in q_vals):
                student.total_fee = sum((v or Decimal("0.00")) for v in q_vals)
                if student.applied_fee is not None:
                    student.applied_fee = student.total_fee
            else:
                student.total_fee = None

        student.save()
        if q_updated:
            base_yr = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else timezone.now().year
            for q_code, attr in (("Q1", "q1_fee"), ("Q2", "q2_fee"), ("Q3", "q3_fee"), ("Q4", "q4_fee")):
                new_val = getattr(student, attr)
                if new_val is not None:
                    eno = f"IMP-BILL-{base_yr}-{student.id}-{q_code}"
                    je_bill = JournalEntry.objects.filter(entry_number=eno).first()
                    if je_bill:
                        je_bill.items.filter(account__code__startswith="1100").update(debit=new_val)
                        je_bill.items.filter(account__code="4010").update(credit=new_val)
        bd = get_student_quarterly_fee_breakdown(student.id, academic_year=academic_year)
        FeeStudent.objects.filter(id=student.id).update(fees_due=bd["due_till_now"])

        return Response({
            "success": True,
            "id": student.id,
            "student_name": student.student_name,
            "parent_name": student.parent_name or "",
            "whatsapp_number": student.whatsapp_number,
            "class_id": student.fee_class_id,
            "q1_fee": str(student.q1_fee) if student.q1_fee is not None else None,
            "q2_fee": str(student.q2_fee) if student.q2_fee is not None else None,
            "q3_fee": str(student.q3_fee) if student.q3_fee is not None else None,
            "q4_fee": str(student.q4_fee) if student.q4_fee is not None else None,
            "total_fee": str(student.total_fee) if student.total_fee is not None else None,
            "fees_due": str(bd["due_till_now"]),
            "late_penalty": str(bd["total_penalty"]),
        }, status=status.HTTP_200_OK)

    def patch(self, request, pk):
        return self._update_student(request, pk)

    def put(self, request, pk):
        return self._update_student(request, pk)

    def delete(self, request, pk):
        try:
            student = FeeStudent.objects.get(pk=pk)
        except FeeStudent.DoesNotExist:
            return Response({"error": "Student not found."}, status=status.HTTP_404_NOT_FOUND)

        delete_fee_students_safely(FeeStudent.objects.filter(pk=pk))

        return Response({"success": True, "message": "Fee student deleted successfully."})


class ManagementFeeStudentBulkDeleteView(APIView):
    """
    Management API: Bulk delete FeeStudents.
    Cleans up associated COA sub-ledger accounts without touching WhatsApp broadcasting.
    """
    def post(self, request):
        student_ids = request.data.get("student_ids", [])
        if not student_ids or not isinstance(student_ids, list):
            return Response({"error": "student_ids list is required."}, status=status.HTTP_400_BAD_REQUEST)

        students = FeeStudent.objects.filter(id__in=student_ids)
        count = students.count()
        if count == 0:
            return Response({"success": True, "deleted_count": 0, "message": "No matching students found."})

        deleted_count = delete_fee_students_safely(students)

        return Response({
            "success": True,
            "deleted_count": deleted_count,
            "message": f"Successfully deleted {deleted_count} student(s) and removed their COA sub-ledgers."
        })


class ManagementAccountsListView(APIView):
    """
    Management API: Chart of Accounts (COA) list with live debits, credits, and net balances.
    """
    COA_METADATA = {
        "1010": {"type": "Asset", "purpose": "Cash held by fee desk operators"},
        "1020": {"type": "Asset", "purpose": "Direct bank transfers or UPI payments"},
        "1100": {"type": "Asset", "purpose": "What parents owe the school (Sub-ledger per student)"},
        "4010": {"type": "Income", "purpose": "Earned quarterly tuition income"},
        "4020": {"type": "Income", "purpose": "Cultural, sports, event fees"},
        "4030": {"type": "Income", "purpose": "₹100 / ₹500 penalties"},
        "4090": {"type": "Contra-Income", "purpose": "10% discount on annual upfront pay"},
    }

    def get(self, request):
        ensure_default_accounts()
        academic_year = request.query_params.get("academic_year", "2026-2027")
        standard_only = request.query_params.get("standard_only", "false").lower() in ("true", "1", "yes")
        page = request.query_params.get("page")
        page_size = int(request.query_params.get("page_size", 25))
        search = request.query_params.get("search", "").strip()

        accounts_qs = Account.objects.select_related("student").order_by("code")
        if standard_only:
            accounts_qs = accounts_qs.filter(~Q(code__contains="-"))
        if search:
            accounts_qs = accounts_qs.filter(Q(name__icontains=search) | Q(code__icontains=search) | Q(student__student_name__icontains=search))

        accounts = list(accounts_qs)
        # Shared single source of truth for 1010, 1020, 1100, 4020, and 4030
        coa_metrics = get_coa_summary_metrics(academic_year=academic_year)
        cleared_at = coa_metrics.get("cleared_at")

        ji_qs = JournalItem.objects.filter(journal_entry__academic_year=academic_year)
        if cleared_at:
            ji_qs = ji_qs.filter(journal_entry__created_at__gte=cleared_at)

        aggs = ji_qs.values("account_id").annotate(
            total_dr=Sum("debit"),
            total_cr=Sum("credit"),
            txn_count=Count("id")
        )
        agg_map = {row["account_id"]: row for row in aggs}

        # Direct database roll-up for control accounts across all sub-ledgers
        ctrl_4010_qs = ji_qs.filter(account__code__startswith="4010")
        ctrl_aggs = {
            "4010": ctrl_4010_qs.aggregate(dr=Sum("debit"), cr=Sum("credit"), cnt=Count("id")),
        }

        results = []
        for acc in accounts:
            if coa_metrics["coa_cleared"]:
                dr = Decimal("0.00")
                cr = Decimal("0.00")
                tx_count = 0
                net = Decimal("0.00")
                collected_amt = Decimal("0.00") if acc.code in ("4020", "4030") else None
                pending_amt = Decimal("0.00") if acc.code in ("4020", "4030") else None
            else:
                row = agg_map.get(acc.id, {})
                dr = row.get("total_dr") or Decimal("0.00")
                cr = row.get("total_cr") or Decimal("0.00")
                tx_count = row.get("txn_count") or 0

                # Master Control Account Roll-up (4010)
                if acc.code in ctrl_aggs:
                    c_item = ctrl_aggs[acc.code]
                    c_dr = c_item["dr"] or Decimal("0.00")
                    c_cr = c_item["cr"] or Decimal("0.00")
                    c_tx = c_item["cnt"] or 0
                    if c_tx > 0:
                        dr = c_dr
                        cr = c_cr
                        tx_count = c_tx

                # Normal balance: ASSET/EXPENSE = Dr - Cr; LIABILITY/EQUITY/INCOME = Cr - Dr
                if acc.account_type in ("ASSET", "EXPENSE"):
                    net = dr - cr
                else:
                    net = cr - dr

                collected_amt = None
                pending_amt = None

                if acc.code == "1010":
                    net = coa_metrics["cash_1010"]
                    tx_count = coa_metrics["cash_1010_count"]
                    dr = max(Decimal("0.00"), net)
                    cr = Decimal("0.00")
                elif acc.code == "1020":
                    net = coa_metrics["online_1020"]
                    tx_count = coa_metrics["online_1020_count"]
                    dr = max(Decimal("0.00"), net)
                    cr = Decimal("0.00")
                elif acc.code == "1100":
                    net = coa_metrics["receivable_1100"]
                    tx_count = coa_metrics["receivable_count"]
                    dr = max(Decimal("0.00"), net)
                    cr = Decimal("0.00")
                elif acc.code == "4020":
                    net = coa_metrics["activity_due_4020"]
                    tx_count = coa_metrics["activity_due_count"]
                    collected_amt = coa_metrics["activity_collected_4020"]
                    pending_amt = coa_metrics["activity_due_4020"]
                    dr = Decimal("0.00")
                    cr = pending_amt
                elif acc.code == "4030":
                    net = coa_metrics["pending_penalty_4030"]
                    tx_count = coa_metrics["penalty_count"]
                    collected_amt = coa_metrics["collected_penalty_4030"]
                    pending_amt = coa_metrics["pending_penalty_4030"]
                    dr = Decimal("0.00")
                    cr = pending_amt

            meta = self.COA_METADATA.get(acc.code)
            if not meta:
                if acc.code.startswith("1100-"):
                    st_name = acc.student.student_name if acc.student else "Student"
                    meta = {
                        "type": "Asset",
                        "purpose": f"Sub-ledger receivable for {st_name} (#{acc.student_id})"
                    }
                else:
                    type_str = "Contra-Income" if (acc.account_type == "EXPENSE" and "Concession" in acc.name) else acc.account_type.capitalize()
                    meta = {"type": type_str, "purpose": f"{acc.name} Ledger Account"}

            results.append({
                "id": acc.id,
                "code": acc.code,
                "name": acc.name,
                "account_type": acc.account_type,
                "type_label": meta["type"],
                "purpose": meta["purpose"],
                "student_id": acc.student_id,
                "student_name": acc.student.student_name if acc.student else None,
                "total_debit": str(dr),
                "total_credit": str(cr),
                "net_balance": str(net),
                "transaction_count": tx_count,
                "is_active": acc.is_active,
                "created_at": acc.created_at.strftime("%d-%b-%Y"),
                **({"collected_amount": str(collected_amt), "pending_amount": str(pending_amt)} if acc.code in ("4020", "4030") else {}),
            })

        import math
        total_accounts = len(results)
        if page and str(page).lower() != "all":
            p = max(1, int(page))
            ps = max(1, int(page_size))
            start = (p - 1) * ps
            end = start + ps
            return Response({
                "count": total_accounts,
                "page": p,
                "page_size": ps,
                "total_pages": max(1, math.ceil(total_accounts / ps)),
                "results": results[start:end]
            })

        return Response(results)


class ManagementAccountDetailsView(APIView):
    """
    Management API: Returns an account's detail with all its journal entries/items and running balance.
    Fast database aggregation + server-side pagination for optimal performance.
    """
    COA_METADATA = {
        "1010": {"type": "Asset", "purpose": "Cash held by fee desk operators"},
        "1020": {"type": "Asset", "purpose": "Direct bank transfers or UPI payments"},
        "1100": {"type": "Asset", "purpose": "What parents owe the school (Sub-ledger per student)"},
        "4010": {"type": "Income", "purpose": "Earned quarterly tuition income"},
        "4020": {"type": "Income", "purpose": "Cultural, sports, event fees"},
        "4030": {"type": "Income", "purpose": "₹100 / ₹500 penalties"},
        "4090": {"type": "Contra-Income", "purpose": "10% discount on annual upfront pay"},
    }

    def get(self, request, pk):
        account = get_object_or_404(Account.objects.select_related("student"), pk=pk)
        academic_year = request.query_params.get("academic_year", "2026-2027")
        page = request.query_params.get("page")
        page_size = int(request.query_params.get("page_size", 25))
        coa_metrics = get_coa_summary_metrics(academic_year=academic_year)

        if coa_metrics["coa_cleared"]:
            items_qs = JournalItem.objects.none()
        elif account.code == "1100":
            items_qs = JournalItem.objects.filter(
                Q(account=account) | Q(account__code__startswith="1100-"),
                journal_entry__academic_year=academic_year
            ).exclude(
                Q(journal_entry__reference_type="ACTIVITY_FEE")
                | Q(journal_entry__quarter="ACTIVITY")
                | Q(journal_entry__narration__icontains="Activity Fee")
                | Q(journal_entry__narration__icontains="[Activity #")
            ).select_related("journal_entry", "student", "student__fee_class").prefetch_related("journal_entry__payment_session__student__fee_class").order_by("journal_entry__date", "id")
        else:
            items_qs = JournalItem.objects.filter(
                account=account,
                journal_entry__academic_year=academic_year
            ).select_related("journal_entry", "student", "student__fee_class").prefetch_related("journal_entry__payment_session__student__fee_class").order_by("journal_entry__date", "id")

        if not coa_metrics["coa_cleared"] and coa_metrics.get("cleared_at"):
            items_qs = items_qs.filter(journal_entry__created_at__gte=coa_metrics["cleared_at"])

        # Fast DB aggregate
        db_aggs = items_qs.aggregate(
            total_dr=Sum("debit"),
            total_cr=Sum("credit"),
            cnt=Count("id")
        )
        total_dr = db_aggs["total_dr"] or Decimal("0.00")
        total_cr = db_aggs["total_cr"] or Decimal("0.00")
        total_count = db_aggs["cnt"] or 0

        if account.account_type in ("ASSET", "EXPENSE"):
            net_balance = total_dr - total_cr
        else:
            net_balance = total_cr - total_dr

        # Compute running balances
        items = list(items_qs)
        pen_by_je = {}
        if account.code == "1100" and items:
            je_ids = [it.journal_entry_id for it in items if it.journal_entry_id]
            if je_ids:
                pen_rows = (
                    JournalItem.objects.filter(
                        journal_entry_id__in=je_ids,
                        account__code__startswith="4030",
                    )
                    .values("journal_entry_id")
                    .annotate(pen_cr=Sum("credit"))
                )
                pen_by_je = {
                    row["journal_entry_id"]: (row["pen_cr"] or Decimal("0.00"))
                    for row in pen_rows
                }

        running_bal = Decimal("0.00")
        entries = []
        if not coa_metrics["coa_cleared"] and account.code == "1100":
            opening_dues = max(
                Decimal("0.00"),
                coa_metrics["receivable_1100"] + total_cr - total_dr,
            ).quantize(Decimal("0.01"))
            running_bal = opening_dues
            total_dr = total_dr + opening_dues
            net_balance = total_dr - total_cr
            total_count = total_count + 1
            entries.append({
                "id": "opening-1100",
                "journal_entry_id": None,
                "entry_number": "OPENING-1100",
                "date": timezone.localdate().strftime("%d-%b-%Y"),
                "time": "12:00 AM",
                "narration": "Opening dues (imported)",
                "reference_type": "OPENING_DUES",
                "receipt_number": "",
                "student_id": None,
                "student_name": "",
                "class_name": "",
                "note": "",
                "debit": str(opening_dues),
                "credit": "0.00",
                "tuition_amount": "0.00",
                "penalty_amount": "0.00",
                "running_balance": str(running_bal),
            })

        for it in items:
            dr = it.debit or Decimal("0.00")
            cr = it.credit or Decimal("0.00")
            if account.account_type in ("ASSET", "EXPENSE"):
                running_bal += (dr - cr)
            else:
                running_bal += (cr - dr)

            ist_time = timezone.localtime(it.journal_entry.created_at)
            ps_list = list(it.journal_entry.payment_session.all()) if it.journal_entry_id else []
            sess = ps_list[0] if ps_list else None
            st_obj = it.student or (sess.student if sess else None)
            st_name = st_obj.student_name if st_obj else ""
            cls_name = (
                f"{st_obj.fee_class.name} ({st_obj.fee_class.section})"
                if (st_obj and st_obj.fee_class and st_obj.fee_class.section)
                else (st_obj.fee_class.name if (st_obj and st_obj.fee_class) else "")
            )
            narration_text = it.journal_entry.narration or ""
            if st_name and st_name.lower() not in narration_text.lower():
                narration_text = f"{narration_text} ({st_name})" if narration_text else st_name
            note_text = (getattr(sess, "note", "") or "").strip() if sess else ""
            pen_amt = pen_by_je.get(it.journal_entry_id, Decimal("0.00")) if account.code == "1100" else Decimal("0.00")

            entries.append({
                "id": it.id,
                "journal_entry_id": it.journal_entry_id,
                "entry_number": it.journal_entry.entry_number,
                "date": it.journal_entry.date.strftime("%d-%b-%Y"),
                "time": ist_time.strftime("%I:%M %p"),
                "narration": narration_text,
                "reference_type": it.journal_entry.reference_type,
                "receipt_number": it.journal_entry.receipt_number or "",
                "student_id": st_obj.id if st_obj else it.student_id,
                "student_name": st_name,
                "class_name": cls_name,
                "note": note_text,
                "debit": str(dr),
                "credit": str(cr),
                "tuition_amount": str(cr),
                "penalty_amount": str(pen_amt),
                "running_balance": str(running_bal),
            })

        receivable_summary = None
        receivable_students_list = None
        if account.code == "1100":
            if coa_metrics["coa_cleared"]:
                receivable_summary = {
                    "total_billed": "0.00",
                    "total_received": "0.00",
                    "net_balance": "0.00",
                    "coa_receivable_1100": "0.00",
                    "students_with_due_count": 0,
                    "total_students_count": 0,
                }
                receivable_students_list = []
            else:
                defaulters_data = get_all_students_quarterly_defaulters(
                    academic_year=academic_year, only_late=False, include_paid=True
                )
                raw_students = defaulters_data.get("defaulters") or []
                total_billed_all = Decimal("0.00")
                total_received_all = Decimal("0.00")
                total_due_all = Decimal("0.00")
                due_count = 0
                receivable_students_list = []

                for r in raw_students:
                    qb = r.get("quarters_breakdown") or []
                    q_map = {q.get("quarter"): q for q in qb}
                    q1_due = max(Decimal("0.00"), Decimal(str((q_map.get("Q1") or {}).get("due") or "0.00")))
                    q2_due = max(Decimal("0.00"), Decimal(str((q_map.get("Q2") or {}).get("due") or "0.00")))
                    q3_due = max(Decimal("0.00"), Decimal(str((q_map.get("Q3") or {}).get("due") or "0.00")))
                    q4_due = max(Decimal("0.00"), Decimal(str((q_map.get("Q4") or {}).get("due") or "0.00")))
                    st_due = (q1_due + q2_due + q3_due + q4_due).quantize(Decimal("0.01"))
                    st_billed = sum(
                        max(Decimal("0.00"), Decimal(str(q.get("billed") or "0.00")))
                        for q in qb
                    ).quantize(Decimal("0.01"))
                    st_paid_raw = sum(
                        max(Decimal("0.00"), Decimal(str(q.get("paid") or "0.00")))
                        for q in qb
                    ).quantize(Decimal("0.01"))
                    st_received = min(st_billed, st_paid_raw).quantize(Decimal("0.01"))
                    st_penalty = max(
                        Decimal("0.00"),
                        Decimal(str(r.get("late_penalty") or "0.00")),
                    ).quantize(Decimal("0.01"))

                    total_billed_all += st_billed
                    total_received_all += st_received
                    total_due_all += st_due
                    if st_due > Decimal("0.00"):
                        due_count += 1

                    receivable_students_list.append({
                        "student_id": r["student_id"],
                        "sub_ledger_code": f"1100-{r['student_id']}",
                        "student_name": r.get("student_name") or "",
                        "class_name": r.get("fee_class_name") or r.get("class_name") or "",
                        "section": r.get("section") or "",
                        "parent_name": r.get("parent_name") or "",
                        "whatsapp_number": r.get("whatsapp_number") or "",
                        "q1_due": str(q1_due.quantize(Decimal("0.01"))),
                        "q2_due": str(q2_due.quantize(Decimal("0.01"))),
                        "q3_due": str(q3_due.quantize(Decimal("0.01"))),
                        "q4_due": str(q4_due.quantize(Decimal("0.01"))),
                        "billed": str(st_billed),
                        "received": str(st_received),
                        "balance_due": str(st_due),
                        "late_penalty": str(st_penalty),
                        "is_paid": st_due <= Decimal("0.00"),
                    })

                receivable_students_list.sort(
                    key=lambda row: (-Decimal(row["balance_due"]), row["student_name"].lower())
                )
                receivable_summary = {
                    "total_billed": str(total_billed_all.quantize(Decimal("0.01"))),
                    "total_received": str(total_received_all.quantize(Decimal("0.01"))),
                    "net_balance": str(total_due_all.quantize(Decimal("0.01"))),
                    "coa_receivable_1100": str(coa_metrics["receivable_1100"]),
                    "students_with_due_count": due_count,
                    "total_students_count": len(receivable_students_list),
                }

        if not coa_metrics["coa_cleared"] and account.code == "4020":
            coa_metrics = get_coa_summary_metrics(academic_year=academic_year)
            act_items = coa_metrics["activity_items"]
            act_due = coa_metrics["activity_due_4020"]
            total_cr = act_due
            total_dr = Decimal("0.00")
            net_balance = act_due
            total_count = len(act_items)
            running_bal = Decimal("0.00")
            entries = []
            yr_tag = academic_year[:4] if academic_year else str(timezone.localdate().year)
            for idx, ai in enumerate(act_items, start=1):
                due_amt = ai["due"]
                running_bal += due_amt
                cls_str = f"{ai['class_name']} ({ai['section']})" if ai.get("section") else ai.get("class_name", "")
                entries.append({
                    "id": f"act-{ai['student_id']}-{idx}",
                    "journal_entry_id": None,
                    "entry_number": ai.get("entry_number") or f"ACT-{yr_tag}-{ai['student_id']:04d}",
                    "date": ai.get("date") or timezone.localdate().strftime("%d-%b-%Y"),
                    "time": "12:00 PM",
                    "narration": f"{ai['title']} (Billed ₹{ai['billed']}, Paid ₹{ai['paid']}, Due ₹{due_amt})",
                    "reference_type": "ACTIVITY_FEE",
                    "receipt_number": "",
                    "student_id": ai["student_id"],
                    "student_name": ai["student_name"],
                    "class_name": cls_str,
                    "debit": "0.00",
                    "credit": str(due_amt),
                    "running_balance": str(running_bal),
                })

        if not coa_metrics["coa_cleared"] and account.code == "4030":
            coa_metrics = get_coa_summary_metrics(academic_year=academic_year)
            pen_students = coa_metrics["penalty_students"]
            pending_pen = coa_metrics["pending_penalty_4030"]
            total_cr = pending_pen
            total_dr = Decimal("0.00")
            net_balance = pending_pen
            total_count = len(pen_students)
            running_bal = Decimal("0.00")
            entries = []
            yr_tag = academic_year[:4] if academic_year else str(timezone.localdate().year)
            for ps in pen_students:
                p_amt = ps["penalty"]
                running_bal += p_amt
                cls_str = f"{ps['class_name']} ({ps['section']})" if ps.get("section") else ps.get("class_name", "")
                entries.append({
                    "id": f"penalty-{ps['student_id']}",
                    "journal_entry_id": None,
                    "entry_number": f"PEN-{yr_tag}-{ps['student_id']:04d}",
                    "date": timezone.localdate().strftime("%d-%b-%Y"),
                    "time": "11:59 PM",
                    "narration": f"Pending Late Fee Penalty ({ps['reason']})",
                    "reference_type": "LATE_FEE_PENALTY",
                    "receipt_number": "",
                    "student_id": ps["student_id"],
                    "student_name": ps["student_name"],
                    "class_name": cls_str,
                    "debit": "0.00",
                    "credit": str(p_amt),
                    "running_balance": str(running_bal),
                })

        meta = self.COA_METADATA.get(account.code)
        if not meta:
            if account.code.startswith("1100-"):
                st_name = account.student.student_name if account.student else "Student"
                meta = {
                    "type": "Asset",
                    "purpose": f"Sub-ledger receivable for {st_name} (#{account.student_id})"
                }
            else:
                type_str = "Contra-Income" if (account.account_type == "EXPENSE" and "Concession" in account.name) else account.account_type.capitalize()
                meta = {"type": type_str, "purpose": f"{account.name} Ledger Account"}

        account_info = {
            "id": account.id,
            "code": account.code,
            "name": account.name,
            "account_type": account.account_type,
            "type_label": meta["type"],
            "purpose": meta["purpose"],
            "student_name": account.student.student_name if account.student else None,
            "total_debit": str(total_dr),
            "total_credit": str(total_cr),
            "net_balance": str(net_balance),
            "transaction_count": total_count,
        }

        import math
        if page and str(page).lower() != "all":
            p = max(1, int(page))
            ps = max(1, int(page_size))
            start = (p - 1) * ps
            end = start + ps
            paginated_entries = entries[start:end]
            payload = {
                "account": account_info,
                "coa_cleared": bool(coa_metrics["coa_cleared"]),
                "pagination": {
                    "page": p,
                    "page_size": ps,
                    "total_pages": max(1, math.ceil(total_count / ps)),
                    "total_count": total_count,
                },
                "entries": paginated_entries,
            }
            if account.code == "1100":
                payload["receivable_summary"] = receivable_summary
                payload["receivable_students"] = receivable_students_list
            return Response(payload)

        payload = {
            "account": account_info,
            "coa_cleared": bool(coa_metrics["coa_cleared"]),
            "pagination": {
                "page": 1,
                "page_size": total_count,
                "total_pages": 1,
                "total_count": total_count,
            },
            "entries": entries,
        }
        if account.code == "1100":
            payload["receivable_summary"] = receivable_summary
            payload["receivable_students"] = receivable_students_list
        return Response(payload)


class ManagementFeeSlabListCreateView(APIView):
    """
    Management API: List all fee slabs or create a new class slab.
    Enables setting and revising yearly fees (increase/decrease).
    """
    def get(self, request):
        academic_year = request.query_params.get("academic_year", "2026-2027")
        slabs = FeeSlab.objects.filter(academic_year=academic_year).prefetch_related(
            Prefetch("classes", queryset=FeeClass.objects.annotate(student_count_annotated=Count("students")))
        )
        serializer = FeeSlabSerializer(slabs, many=True)
        return Response(serializer.data)

    def post(self, request):
        serializer = FeeSlabSerializer(data=request.data)
        if serializer.is_valid():
            slab = serializer.save()
            return Response(FeeSlabSerializer(slab).data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class ManagementFeeSlabDetailView(APIView):
    """
    Management API: Update fees for a slab (yearly increase/decrease).
    """
    def get(self, request, pk):
        slab = get_object_or_404(FeeSlab, pk=pk)
        return Response(FeeSlabSerializer(slab).data)

    def patch(self, request, pk):
        slab = get_object_or_404(FeeSlab, pk=pk)
        serializer = FeeSlabSerializer(slab, data=request.data, partial=True)
        if serializer.is_valid():
            updated = serializer.save()
            return Response(FeeSlabSerializer(updated).data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, pk):
        slab = get_object_or_404(FeeSlab, pk=pk)
        slab.delete()
        return Response({"message": "Fee slab deleted successfully."}, status=status.HTTP_204_NO_CONTENT)


class ManagementPostQuarterlyFeesView(APIView):
    """
    Management API: Post quarterly tuition fees to student ledger for all classes in a slab.
    Creates Double-Entry Journal Entries:
      Debit: 1100-{student_id} Student Receivable
      Credit: 4010 Tuition Fee Revenue
    """
    def post(self, request):
        quarter_input = request.data.get("quarter", "Q1")
        academic_year = request.data.get("academic_year", "2026-2027")
        slab_id = request.data.get("slab_id")

        accounts = ensure_default_accounts()
        tuition_revenue = accounts["4010"]

        is_transition = (academic_year == "2026-2027" or academic_year.startswith("2026"))
        q_clean = quarter_input.upper()

        if q_clean in ("ALL", "ALL_ACTIVE", "ACTIVE", "ALL_QUARTERS"):
            quarters_to_post = ["Q3", "Q4"] if is_transition else ["Q1", "Q2", "Q3", "Q4"]
        elif q_clean in ("ALL_YEAR", "FULL_YEAR", "ALL_4_QUARTERS"):
            quarters_to_post = ["Q1", "Q2", "Q3", "Q4"]
        else:
            quarters_to_post = [quarter_input]

        slabs = FeeSlab.objects.filter(academic_year=academic_year, is_active=True).prefetch_related("classes")
        if slab_id:
            slabs = slabs.filter(id=slab_id)
        elif not slabs.exists():
            slabs = FeeSlab.objects.filter(is_active=True).prefetch_related("classes").order_by("-academic_year", "-id")

        total_posted = 0
        total_amount = Decimal("0.00")
        impacted_student_ids = set()

        try:
            with transaction.atomic():
                for slab in slabs:
                    classes = slab.classes.all()
                    if not classes.exists():
                        continue

                    students = list(FeeStudent.objects.filter(fee_class__in=classes))
                    q_fee = slab.quarterly_fee
                    if not students or q_fee <= 0:
                        continue

                    for q in quarters_to_post:
                        for st in students:
                            impacted_student_ids.add(st.id)
                            st_rec_acc = get_or_create_student_receivable_account(st)

                            existing_entry = JournalEntry.objects.filter(
                                reference_type="FEE_BILLING",
                                quarter=q,
                                academic_year=academic_year,
                                items__student=st
                            ).first()

                            if existing_entry:
                                existing_entry.items.filter(account__code__startswith="1100").update(debit=q_fee)
                                existing_entry.items.filter(account__code="4010").update(credit=q_fee)
                            else:
                                items = [
                                    {"account": st_rec_acc, "student": st, "debit": q_fee, "credit": Decimal("0.00")},
                                    {"account": tuition_revenue, "student": None, "debit": Decimal("0.00"), "credit": q_fee},
                                ]
                                cls_display = f"{st.fee_class.name} ({st.fee_class.section})" if (st.fee_class and st.fee_class.section) else (st.fee_class.name if st.fee_class else "")
                                narration = f"{q} Tuition Fee billed for {st.student_name} ({cls_display})"
                                post_journal_entry(
                                    date_val=timezone.now().date(),
                                    narration=narration,
                                    reference_type="FEE_BILLING",
                                    items_data=items,
                                    academic_year=academic_year,
                                    quarter=q,
                                    created_by="Admin"
                                )

                            total_posted += 1
                            total_amount += q_fee

                # Synchronize live FeeStudent.fees_due column from dynamic ledger balance
                for st_id in impacted_student_ids:
                    live_due = get_student_due_balance(st_id, academic_year=academic_year)
                    FeeStudent.objects.filter(id=st_id).update(fees_due=live_due)

            return Response({
                "message": f"Successfully posted {', '.join(quarters_to_post)} fees ({total_posted} entries).",
                "total_entries_billed": total_posted,
                "total_students_impacted": len(impacted_student_ids),
                "total_amount_billed": str(total_amount),
                "quarter": quarter_input
            })
        except Exception as e:
            logger.error(f"[Post Quarterly Fees Error] {e}", exc_info=True)
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class ManagementJournalEntriesListView(APIView):
    """
    Management API: Complete Double-Entry General Ledger audit history.
    """
    def get(self, request):
        academic_year = request.query_params.get("academic_year", "2026-2027")
        ref_type = request.query_params.get("reference_type")
        student_id = request.query_params.get("student_id")
        search = request.query_params.get("search", "").strip()
        page_param = request.query_params.get("page")
        page_size_param = request.query_params.get("page_size")

        coa_state = CoaState.objects.filter(academic_year=academic_year).first()
        if coa_state and coa_state.is_cleared:
            if page_param and str(page_param).lower() != "all":
                return Response({"count": 0, "page": 1, "page_size": int(page_size_param or 25), "total_pages": 1, "results": []})
            return Response([])

        qs = JournalEntry.objects.filter(academic_year=academic_year).prefetch_related("items", "items__account", "items__student")
        if coa_state and coa_state.cleared_at:
            qs = qs.filter(created_at__gte=coa_state.cleared_at)
        if ref_type:
            qs = qs.filter(reference_type=ref_type)
        if student_id:
            qs = qs.filter(items__student_id=student_id).distinct()
        if search:
            qs = qs.filter(
                Q(entry_number__icontains=search) |
                Q(narration__icontains=search) |
                Q(receipt_number__icontains=search) |
                Q(items__student__student_name__icontains=search)
            ).distinct()

        if page_param and str(page_param).lower() != "all":
            import math
            total_count = qs.count()
            p = max(1, int(page_param))
            ps = max(1, min(200, int(page_size_param or 25)))
            total_pages = max(1, math.ceil(total_count / ps))
            if p > total_pages:
                p = total_pages
            entries = list(qs[(p - 1) * ps : p * ps])
            serializer = JournalEntrySerializer(entries, many=True)
            return Response({
                "count": total_count,
                "page": p,
                "page_size": ps,
                "total_pages": total_pages,
                "results": serializer.data,
            })

        serializer = JournalEntrySerializer(qs[:150], many=True)
        return Response(serializer.data)


class ManagementJournalEntryDetailView(APIView):
    """
    Management API: Return or delete single Journal Entry with all balanced legs.
    """
    def get(self, request, pk):
        je = get_object_or_404(JournalEntry.objects.prefetch_related("items", "items__account", "items__student"), pk=pk)
        serializer = JournalEntrySerializer(je)
        return Response(serializer.data)

    def delete(self, request, pk):
        je = get_object_or_404(JournalEntry, pk=pk)
        ay = je.academic_year
        entry_no = je.entry_number
        with transaction.atomic():
            JournalItem.objects.filter(journal_entry=je).delete()
            je.delete()
            sync_students_fees_due(academic_year=ay)
        return Response({
            "success": True,
            "message": f"Deleted Journal Entry {entry_no}."
        }, status=status.HTTP_200_OK)


# ═══════════════════════════════════════════════════════════════════════════════
# 2. OPERATOR SECTION (Counter Receptionist / Cashier)
# ═══════════════════════════════════════════════════════════════════════════════

class OperatorStudentFeeSummaryView(APIView):
    """
    Operator API: Check live due fees, penalty status, and parent details for a FeeStudent.
    Uses dynamic double-entry calculation (Debit - Credit).
    Supports optional as_of_date / payment_date and waive_penalty for transition offline payments.
    """
    def get(self, request, student_id):
        student = get_object_or_404(FeeStudent.objects.select_related("fee_class"), id=student_id)
        quarter = request.query_params.get("quarter", "Q3")
        academic_year = request.query_params.get("academic_year", "2026-2027")
        payment_date_str = request.query_params.get("payment_date") or request.query_params.get("as_of_date")
        waive_penalty = request.query_params.get("waive_penalty", "false").lower() in ("true", "1", "yes")

        as_of_date_obj = None
        if payment_date_str:
            try:
                from datetime import datetime
                as_of_date_obj = datetime.strptime(str(payment_date_str).strip()[:10], "%Y-%m-%d").date()
            except Exception:
                pass

        slab = None
        if student.fee_class:
            slab_obj = FeeSlab.objects.filter(classes=student.fee_class, is_active=True).first()
            if slab_obj:
                slab = {
                    "id": slab_obj.id,
                    "name": slab_obj.name,
                    "quarterly_fee": str(slab_obj.quarterly_fee)
                }

        breakdown = get_student_quarterly_fee_breakdown(student.id, academic_year=academic_year, as_of_date=as_of_date_obj)

        if waive_penalty:
            breakdown["total_penalty"] = Decimal("0.00")
            breakdown["penalty_reason"] = "Late fee waived (On-time offline / pre-portal payment)"
            breakdown["grand_total_payable"] = breakdown["total_base_due"]
            for q_it in breakdown["quarters"]:
                q_it["penalty"] = Decimal("0.00")
                q_it["penalty_reason"] = "Late fee waived (On-time offline / pre-portal payment)"
                q_it["total_with_penalty"] = q_it["due"]

        # Activity Fee Due for this student (Strictly SEPARATE from Tuition Total)
        act_info = breakdown.get("activity_fees", {})
        act_billed = Decimal(str(act_info.get("billed", "0.00")))
        act_paid = Decimal(str(act_info.get("paid", "0.00")))
        act_due = Decimal(str(act_info.get("due", "0.00")))
        activity_items_list = act_info.get("items", [])

        activity_fee_id_param = request.query_params.get("activity_fee_id")
        selected_activity_due = act_due
        selected_activity_title = "All Pending Activity / Event Fees"
        if activity_fee_id_param:
            match_ev = next(
                (it for it in activity_items_list if str(it.get("activity_id")) == str(activity_fee_id_param)),
                None
            )
            if match_ev:
                selected_activity_due = Decimal(str(match_ev.get("due", "0.00")))
                selected_activity_title = match_ev.get("title") or selected_activity_title

        # Quarter-specific calculations (NEVER mix Activity Fees into Tuition Total)
        annual_fee_error = None
        annual_quarters_data = []
        target_q = (quarter or "").upper()
        if target_q in ("ANNUAL", "ALL", "ALL_YEAR", "FULL_YEAR"):
            try:
                annual_qs = get_annual_quarters_summary(
                    student.id,
                    academic_year=academic_year,
                    as_of_date=as_of_date_obj,
                    breakdown=breakdown,
                    strict=True,
                )
                annual_quarters_data = [
                    {
                        "quarter": r["quarter"],
                        "fee": str(r["fee"]),
                        "paid": str(r["paid"]),
                        "due": str(r["due"]),
                        "penalty": str(r["penalty"]),
                        "is_commenced": r["is_commenced"],
                    }
                    for r in annual_qs
                ]
                tuition_due = sum((r["due"] for r in annual_qs), Decimal("0.00"))
                quarter_penalty = sum((r["penalty"] for r in annual_qs), Decimal("0.00"))
            except ValueError as err:
                annual_fee_error = str(err)
                tuition_due = Decimal("0.00")
                quarter_penalty = Decimal("0.00")
            quarter_base_due = tuition_due
            quarter_payable = tuition_due + quarter_penalty
            quarter_name = "Annual Tuition (Q3 & Q4)"
            penalty_reason = breakdown["penalty_reason"]
        elif target_q in ("TILL_NOW", "CURRENT", "ACTIVE", "OTHER"):
            tuition_due = breakdown["due_till_now"]
            quarter_base_due = tuition_due
            quarter_penalty = breakdown["total_penalty"]
            quarter_payable = tuition_due + quarter_penalty
            quarter_name = (
                "Other (Custom Amount — Q1→Q4 Sequential)"
                if target_q == "OTHER"
                else "Till Now Tuition Due (All Commenced Quarters)"
            )
            penalty_reason = breakdown["penalty_reason"]
        elif target_q in ("ACTIVITY", "ACTIVITIES", "EVENT"):
            tuition_due = Decimal("0.00")
            quarter_base_due = selected_activity_due
            quarter_penalty = Decimal("0.00")
            quarter_payable = selected_activity_due
            quarter_name = selected_activity_title
            penalty_reason = "Activity & Event fee (no tuition late penalty)"
        else:
            q_item = next((item for item in breakdown["quarters"] if item["quarter"] == target_q), None)
            tuition_due = q_item["due"] if q_item else Decimal("0.00")
            quarter_penalty = q_item["penalty"] if q_item else Decimal("0.00")
            if waive_penalty:
                quarter_penalty = Decimal("0.00")
            quarter_base_due = tuition_due
            quarter_payable = tuition_due + quarter_penalty
            quarter_name = q_item["name"] if q_item else target_q
            penalty_reason = q_item["penalty_reason"] if (q_item and q_item["penalty_reason"]) else breakdown["penalty_reason"]

        if waive_penalty:
            quarter_penalty = Decimal("0.00")
            penalty_reason = "Late fee waived"
            if target_q in ("ACTIVITY", "ACTIVITIES", "EVENT"):
                quarter_payable = selected_activity_due
            else:
                quarter_payable = tuition_due

        # Keep FeeStudent table's fees_due column synced with Tuition Due
        if student.fees_due != breakdown["due_till_now"]:
            FeeStudent.objects.filter(id=student.id).update(fees_due=breakdown["due_till_now"])

        cls_display = f"{student.fee_class.name} - {student.fee_class.section}" if (student.fee_class and student.fee_class.section) else (student.fee_class.name if student.fee_class else "N/A")

        return Response({
            "student_id": student.id,
            "student_name": student.student_name,
            "parent_name": student.parent_name,
            "whatsapp_number": student.whatsapp_number,
            "class_name": cls_display,
            "current_due": str(quarter_base_due),
            "tuition_due": str(tuition_due),
            "tuition_due_till_now": str(breakdown["due_till_now"]),
            "tuition_payable_now": str(breakdown["due_till_now"] + (Decimal("0.00") if waive_penalty else breakdown["total_penalty"])),
            "activity_fee_due": str(act_due),
            "activity_fees": {
                "billed": str(act_billed),
                "paid": str(act_paid),
                "due": str(act_due),
                "items": activity_items_list,
            },
            "total_ledger_due": str(breakdown["due_till_now"]),
            "annual_ledger_due": str(breakdown["total_base_due"]),
            "quarter_base_due": str(quarter_base_due),
            "quarter_name": quarter_name,
            "selected_quarter": target_q,
            "as_of_date": as_of_date_obj.strftime("%Y-%m-%d") if as_of_date_obj else None,
            "waive_penalty": waive_penalty,
            "fee_slab": slab,
            "penalty": {
                "amount": str(quarter_penalty),
                "reason": penalty_reason,
            },
            "total_late_penalty": str(Decimal("0.00") if waive_penalty else breakdown["total_penalty"]),
            "total_penalty_reason": "Late fee waived" if waive_penalty else breakdown["penalty_reason"],
            "total_payable_now": str(quarter_payable),
            "quarter_payable_now": str(quarter_payable),
            "grand_annual_payable": str(breakdown["grand_total_payable"]),
            "due_till_now_payable": str(breakdown["due_till_now"] + breakdown["total_penalty"]),
            "quarterly_breakdown": breakdown["quarters"],
            "annual_quarters": annual_quarters_data,
            "annual_fee_error": annual_fee_error,
            "annual_discount_open": is_annual_discount_open(academic_year, as_of_date=as_of_date_obj),
            "total_billed": str(breakdown["total_billed"]),
            "total_paid": str(breakdown["total_paid"]),
            "overdue_quarters_count": breakdown["overdue_quarters_count"],
        })


def _extract_additional_mobile(collected_by_str):
    if not collected_by_str or "|" not in collected_by_str:
        return ""
    for part in collected_by_str.split("|")[1:]:
        if part.startswith("ADD_MOB:"):
            return part[8:].strip()
    return ""


def _validate_and_normalize_payer_name(raw_value):
    """
    Validate and normalize optional Payer name:
    - Trim and collapse repeated whitespace
    - Maximum 60 characters
    - Unicode letters + combining marks (English/Hindi), spaces, '.', '-', "'", '’' only
    Returns (normalized_str, error_str_or_None).
    """
    import re
    import unicodedata

    if raw_value is None:
        return "", None
    collapsed = re.sub(r"\s+", " ", str(raw_value).strip())
    if not collapsed:
        return "", None
    if len(collapsed) > 60:
        return "", "Payer name must be 60 characters or fewer."
    allowed_punct = {" ", ".", "-", "'", "\u2019"}
    for ch in collapsed:
        if ch in allowed_punct:
            continue
        cat = unicodedata.category(ch)
        if not cat or cat[0] not in ("L", "M"):
            return "", "Payer name may contain only letters, spaces, dots, hyphens, and apostrophes."
    return collapsed, None


def _validate_counter_payment_date(raw_value, academic_year="2026-2027"):
    """
    Validate optional payment_date (YYYY-MM-DD):
    - Must be a valid calendar date
    - Must not be in the future (IST)
    - Must fall inside the selected academic_year (1 Apr YYYY to 31 Mar YYYY+1)
    Returns (date_obj_or_None, error_str_or_None).
    """
    import re
    from datetime import datetime, date as dt_date

    if raw_value is None or str(raw_value).strip() == "":
        return None, None
    s = str(raw_value).strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return None, "Invalid payment date format. Use YYYY-MM-DD."
    try:
        parsed_date = datetime.strptime(s, "%Y-%m-%d").date()
    except ValueError:
        return None, "Invalid calendar date."

    today_ist = timezone.localtime(timezone.now()).date()
    if parsed_date > today_ist:
        return None, "Payment date cannot be in the future."

    try:
        start_yr = int(str(academic_year or "2026-2027").split("-")[0])
    except (ValueError, IndexError):
        start_yr = today_ist.year if today_ist.month >= 4 else today_ist.year - 1
    fy_start = dt_date(start_yr, 4, 1)
    fy_end = dt_date(start_yr + 1, 3, 31)
    if parsed_date < fy_start or parsed_date > fy_end:
        return None, f"Payment date must be within session {start_yr}-{start_yr + 1} (1 Apr {start_yr} to 31 Mar {start_yr + 1})."

    return parsed_date, None


def _extract_payment_date_from_collected_by(collected_by):
    """Extract optional DATE:YYYY-MM-DD stored in FeePaymentSession.collected_by."""
    if not collected_by or "|" not in collected_by:
        return None
    from datetime import datetime
    for part in str(collected_by).split("|")[1:]:
        if part.startswith("DATE:"):
            try:
                return datetime.strptime(part[5:].strip()[:10], "%Y-%m-%d").date()
            except ValueError:
                return None
    return None


RECEIPT_SCHOOL_DEFAULT = "WONDER WORLD SCHOOL, FIROZABAD"
RECEIPT_SCHOOL_ACADEMY = "WONDER WORLD SCHOOL ACADEMY, FIROZABAD"


def get_receipt_school_name(class_name):
    """
    Resolve receipt header school name from the student's real class name:
    - Grade 9, 10, 11, 12 -> WONDER WORLD SCHOOL ACADEMY, FIROZABAD
    - Playway / Nursery / LKG / UKG / Prep / Grades 1-8 / unrecognized / >12 -> WONDER WORLD SCHOOL, FIROZABAD
    """
    import re
    raw = str(class_name or "").strip()
    if not raw:
        return RECEIPT_SCHOOL_DEFAULT
    upper = raw.upper()
    if upper == "GENERAL" or any(k in upper for k in ("PLAY", "NURSERY", "NURSURY", "LKG", "UKG", "KG", "PREP")):
        return RECEIPT_SCHOOL_DEFAULT

    m_num = re.search(r"\b([1-9]\d*)(?:ST|ND|RD|TH)?\b", upper)
    if m_num:
        grade = int(m_num.group(1))
        return RECEIPT_SCHOOL_ACADEMY if grade in (9, 10, 11, 12) else RECEIPT_SCHOOL_DEFAULT

    roman_map = {"IX": 9, "X": 10, "XI": 11, "XII": 12}
    m_rom = re.search(r"\b(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\b", upper)
    if m_rom and m_rom.group(1) in roman_map:
        return RECEIPT_SCHOOL_ACADEMY

    return RECEIPT_SCHOOL_DEFAULT


class OperatorSendCashPaymentOTPView(APIView):
    """
    Operator API: Step 1 of Cash Collection.
    Initiates cash transaction -> Generates 6-digit OTP -> Dispatches via WhatsApp Template.
    Supports actual offline payment_date and waive_penalty for transition period flexibility.
    """
    def post(self, request):
        from api.utils.phone import sanitize_phone_number, validate_phone_number

        student_id = request.data.get("student_id")
        amount = request.data.get("amount")
        quarter = request.data.get("quarter", "Q1")
        academic_year = request.data.get("academic_year", "2026-2027")
        operator_name = request.data.get("operator_name", "Counter Operator")
        payment_date = request.data.get("payment_date")
        waive_penalty = bool(request.data.get("waive_penalty", False))
        is_annual_advance = bool(request.data.get("is_annual_advance", False))
        discount_amount = request.data.get("discount_amount", 0)
        gross_amount = request.data.get("gross_amount", None)
        payment_mode = request.data.get("payment_mode", "CASH")
        activity_fee_id = request.data.get("activity_fee_id")
        note = request.data.get("note", "")
        cash_denominations = request.data.get("cash_denominations")
        additional_mobile_raw = (request.data.get("additional_mobile") or "").strip()
        payer_name_norm, payer_err = _validate_and_normalize_payer_name(request.data.get("payer_name"))
        if payer_err:
            return Response({"error": payer_err}, status=status.HTTP_400_BAD_REQUEST)
        payment_date_obj, payment_date_err = _validate_counter_payment_date(payment_date, academic_year=academic_year)
        if payment_date_err:
            return Response({"error": payment_date_err}, status=status.HTTP_400_BAD_REQUEST)
        payment_date = payment_date_obj.strftime("%Y-%m-%d") if payment_date_obj else None

        if additional_mobile_raw:
            if not validate_phone_number(additional_mobile_raw):
                return Response(
                    {"error": "Invalid mobile number. Please enter a valid 10 to 15 digit mobile number."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            norm_additional = sanitize_phone_number(additional_mobile_raw)
        else:
            norm_additional = ""

        if not student_id or not amount:
            return Response({"error": "student_id and amount are required."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            amount_dec = Decimal(str(amount))
            if amount_dec <= 0:
                return Response({"error": "Payment amount must be greater than zero."}, status=status.HTTP_400_BAD_REQUEST)

            student = get_object_or_404(FeeStudent, id=student_id)

            session = generate_counter_payment_otp(
                student_id=student.id,
                amount=amount_dec,
                operator_name=operator_name,
                quarter=quarter,
                academic_year=academic_year,
                payment_date=payment_date,
                waive_penalty=waive_penalty,
                is_annual_advance=is_annual_advance,
                discount_amount=Decimal(str(discount_amount or 0)),
                gross_amount=Decimal(str(gross_amount)) if gross_amount is not None else None,
                payment_mode=payment_mode,
                activity_fee_id=activity_fee_id,
                note=note,
                cash_denominations=cash_denominations,
                additional_mobile=norm_additional,
                payer_name=payer_name_norm,
            )

            # Local Indian Standard Time (IST) formatting
            ist_now = timezone.localtime(timezone.now())
            ist_date_str = ist_now.strftime("%d-%b-%Y %I:%M %p")

            norm_registered = sanitize_phone_number(student.whatsapp_number or "")
            otp_recipients = []
            if student.whatsapp_number:
                otp_recipients.append(student.whatsapp_number)
            if norm_additional and norm_additional != norm_registered:
                otp_recipients.append(norm_additional)

            whatsapp_err = None
            try:
                from asgiref.sync import async_to_sync
                from api.models import MessageLog
                amt_str = str(int(amount_dec) if amount_dec % 1 == 0 else amount_dec)
                # Official approved Meta utility template for cash payment processing OTP
                # {{1}} = Amount, {{2}} = Student Name, {{3}} = OTP / Transaction Ref
                target_otp_template = "fee_payment_update_v1"
                for recipient in otp_recipients:
                    res = async_to_sync(whatsapp_service.send_template_message)(
                        recipient_number=recipient,
                        template_name=target_otp_template,
                        language_code="en_US",
                        parameters=[amt_str, student.student_name, str(session.otp_code)]
                    )
                    succ = res.get("success", False)
                    wamid = res.get("message_id")
                    if not succ:
                        whatsapp_err = res.get("error", "Failed to dispatch WhatsApp template.")
                        logger.warning(f"[Fee OTP] Template {target_otp_template} dispatch failed for {recipient}: {whatsapp_err}")
                    else:
                        logger.info(f"[Fee OTP] Successfully sent OTP template {target_otp_template} to {recipient} (wamid: {wamid})")

                    # Record in MessageLog
                    try:
                        MessageLog.objects.create(
                            recipient_number=recipient,
                            student_name=student.student_name,
                            class_name=student.fee_class.name if student.fee_class else None,
                            section=student.fee_class.section if student.fee_class else None,
                            template_name=target_otp_template,
                            status="SENT" if succ else "FAILED",
                            whatsapp_message_id=wamid,
                            error_message=res.get("error") if not succ else None,
                            sent_at=timezone.now() if succ else None,
                            failed_at=timezone.now() if not succ else None,
                        )
                    except Exception as ml_err:
                        logger.warning(f"[Fee OTP] Failed to write MessageLog: {ml_err}")

            except Exception as wa_err:
                whatsapp_err = str(wa_err)
                logger.warning(f"[Fee OTP] WhatsApp dispatch notice: {wa_err}")

            return Response({
                "message": "OTP generated and dispatched to parent's WhatsApp.",
                "session_id": str(session.session_id),
                "parent_phone_masked": f"******{student.whatsapp_number[-4:]}" if len(student.whatsapp_number) >= 4 else student.whatsapp_number,
                "additional_mobile": norm_additional,
                "amount": str(amount_dec),
                "payment_mode": session.payment_mode,
                "activity_fee_id": session.activity_fee_id,
                "payment_date": payment_date,
                "waive_penalty": waive_penalty,
                "expires_in_seconds": 300,
                "whatsapp_warning": whatsapp_err
            }, status=status.HTTP_201_CREATED)

        except ValueError as val_err:
            return Response({"error": str(val_err)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            logger.error(f"[Fee OTP Error] {e}", exc_info=True)
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class OperatorVerifyPaymentOTPView(APIView):
    """
    Operator API: Step 2 of Cash Collection.
    Validates OTP -> Commits to Double-Entry Ledger -> Issues Official Receipt.
    Respects actual payment_date and waive_penalty for historical offline payments.
    """
    def post(self, request):
        session_id = request.data.get("session_id")
        input_otp = request.data.get("otp_code")
        operator_name = request.data.get("operator_name", "Counter Operator")
        payment_date = request.data.get("payment_date")
        waive_penalty = request.data.get("waive_penalty")
        payment_mode = request.data.get("payment_mode")
        note = request.data.get("note")
        validate_only = bool(request.data.get("validate_only", False))
        receipt_number = (request.data.get("receipt_number") or "").strip()
        cash_denominations = request.data.get("cash_denominations")

        if not session_id or not input_otp:
            return Response({"error": "session_id and otp_code are required."}, status=status.HTTP_400_BAD_REQUEST)

        if "additional_mobile" in request.data:
            from api.utils.phone import sanitize_phone_number
            req_add_raw = (request.data.get("additional_mobile") or "").strip()
            req_add_norm = sanitize_phone_number(req_add_raw) if req_add_raw else ""
            try:
                sess_obj = FeePaymentSession.objects.get(session_id=session_id)
                sess_add = _extract_additional_mobile(sess_obj.collected_by)
                if req_add_norm != sess_add:
                    sess_obj.status = "CANCELLED"
                    sess_obj.save(update_fields=["status"])
                    return Response(
                        {"error": "Mobile number changed after OTP was sent. Please request a new OTP."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            except FeePaymentSession.DoesNotExist:
                return Response({"error": "Invalid OTP session."}, status=status.HTTP_404_NOT_FOUND)

        if not validate_only and "payer_name" in request.data:
            req_payer_norm, req_payer_err = _validate_and_normalize_payer_name(request.data.get("payer_name"))
            if req_payer_err:
                return Response({"error": req_payer_err}, status=status.HTTP_400_BAD_REQUEST)

        if not validate_only and payment_date:
            try:
                sess_for_fy = FeePaymentSession.objects.only("academic_year").get(session_id=session_id)
                _, req_date_err = _validate_counter_payment_date(payment_date, academic_year=sess_for_fy.academic_year)
                if req_date_err:
                    return Response({"error": req_date_err}, status=status.HTTP_400_BAD_REQUEST)
            except FeePaymentSession.DoesNotExist:
                return Response({"error": "Invalid OTP session."}, status=status.HTTP_404_NOT_FOUND)

        if validate_only:
            try:
                session = FeePaymentSession.objects.get(session_id=session_id)
                if session.status != "PENDING":
                    return Response({"error": f"Session is already {session.status}."}, status=status.HTTP_400_BAD_REQUEST)
                if session.is_expired():
                    session.status = "EXPIRED"
                    session.save(update_fields=["status"])
                    return Response({"error": "OTP has expired. Please send a new OTP."}, status=status.HTTP_400_BAD_REQUEST)
                if session.otp_code.strip() != str(input_otp).strip():
                    return Response({"error": "Invalid OTP. Please check with parent and try again."}, status=status.HTTP_400_BAD_REQUEST)
                return Response({"otp_valid": True, "message": "OTP verified. Please enter Receipt Number."}, status=status.HTTP_200_OK)
            except FeePaymentSession.DoesNotExist:
                return Response({"error": "Invalid OTP session."}, status=status.HTTP_404_NOT_FOUND)

        try:
            session, receipt_number = verify_counter_payment_otp_and_commit(
                session_id=session_id,
                input_otp=input_otp,
                operator_name=operator_name,
                payment_date=payment_date,
                waive_penalty=waive_penalty,
                payment_mode=payment_mode,
                note=note,
                receipt_number=None,
                cash_denominations=cash_denominations,
            )

            student = session.student
            entered_date_obj = _extract_payment_date_from_collected_by(session.collected_by)
            if not entered_date_obj and payment_date:
                try:
                    from datetime import datetime
                    entered_date_obj = datetime.strptime(str(payment_date).strip()[:10], "%Y-%m-%d").date()
                except Exception:
                    pass

            breakdown = get_student_quarterly_fee_breakdown(
                student.id,
                academic_year=session.academic_year,
                as_of_date=None
            )
            q_item = next((item for item in breakdown["quarters"] if item["quarter"] == session.quarter), None)
            quarter_due = q_item["due"] if q_item else Decimal("0.00")
            quarter_penalty = q_item["penalty"] if q_item else Decimal("0.00")

            is_waived = bool(waive_penalty) if waive_penalty is not None else ("WAIVE:1" in (session.collected_by or ""))
            act_info = breakdown.get("activity_fees", {})
            act_due = Decimal(str(act_info.get("due", "0.00")))

            tuition_with_penalty_balance = breakdown["due_till_now"] + (Decimal("0.00") if is_waived else breakdown["total_penalty"])
            if session.quarter == "ACTIVITY":
                remaining_bal = act_due
                late_penalty = Decimal("0.00")
                total_due_with_late_fees = act_due
            else:
                remaining_bal = breakdown["due_till_now"]
                late_penalty = Decimal("0.00") if is_waived else breakdown["total_penalty"]
                total_due_with_late_fees = tuition_with_penalty_balance

            # Synchronize FeeStudent.fees_due column strictly with Tuition Due
            FeeStudent.objects.filter(id=student.id).update(fees_due=breakdown["due_till_now"])

            ist_now = timezone.localtime(timezone.now())
            if entered_date_obj:
                receipt_date_str = entered_date_obj.strftime("%d-%b-%Y")
            elif session.journal_entry and session.journal_entry.date:
                receipt_date_str = session.journal_entry.date.strftime("%d-%b-%Y")
            else:
                receipt_date_str = ist_now.strftime("%d-%b-%Y %I:%M %p")

            session_additional_mobile = _extract_additional_mobile(session.collected_by)
            try:
                from asgiref.sync import async_to_sync
                from api.models import MessageLog
                from api.utils.phone import sanitize_phone_number
                paid_str = str(int(session.amount) if session.amount % 1 == 0 else session.amount)
                rem_str = str(int(total_due_with_late_fees) if total_due_with_late_fees % 1 == 0 else total_due_with_late_fees)

                norm_registered = sanitize_phone_number(student.whatsapp_number or "")
                receipt_recipients = []
                if student.whatsapp_number:
                    receipt_recipients.append(student.whatsapp_number)
                if session_additional_mobile and sanitize_phone_number(session_additional_mobile) != norm_registered:
                    receipt_recipients.append(session_additional_mobile)

                # Approved Meta utility template for official cash receipt confirmation
                # {{1}} = Amount, {{2}} = Student Name, {{3}} = Receipt No, {{4}} = Updated Balance
                target_receipt_template = "fee_receipt_confirmation_v1"
                for recipient in receipt_recipients:
                    res = async_to_sync(whatsapp_service.send_template_message)(
                        recipient_number=recipient,
                        template_name=target_receipt_template,
                        language_code="en_US",
                        parameters=[
                            paid_str,
                            student.student_name,
                            str(receipt_number),
                            rem_str
                        ]
                    )
                    succ = res.get("success", False)
                    wamid = res.get("message_id")
                    if not succ:
                        logger.warning(f"[Fee Receipt] Template {target_receipt_template} dispatch failed for {recipient} ({res.get('error')})")
                    else:
                        logger.info(f"[Fee Receipt] Successfully sent receipt via template {target_receipt_template} to {recipient} (wamid: {wamid})")

                    # Record in MessageLog
                    try:
                        MessageLog.objects.create(
                            recipient_number=recipient,
                            student_name=student.student_name,
                            class_name=student.fee_class.name if student.fee_class else None,
                            section=student.fee_class.section if student.fee_class else None,
                            template_name=target_receipt_template,
                            status="SENT" if succ else "FAILED",
                            whatsapp_message_id=wamid,
                            error_message=res.get("error") if not succ else None,
                            sent_at=timezone.now() if succ else None,
                            failed_at=timezone.now() if not succ else None,
                        )
                    except Exception as ml_err:
                        logger.warning(f"[Fee Receipt] Failed to write MessageLog: {ml_err}")

            except Exception as rc_err:
                logger.warning(f"[Fee Receipt] Receipt WhatsApp confirmation note: {rc_err}")

            # Extract per-quarter Payment Allocation from the saved journal narration
            payment_allocation = []
            if session.journal_entry and session.journal_entry.narration:
                import re
                narr_txt = session.journal_entry.narration
                fee_alloc_map = {}
                pen_alloc_map = {}
                fm = re.search(r"\[FEE:([^\]]+)\]", narr_txt)
                if fm:
                    for part in fm.group(1).split(","):
                        if "=" in part:
                            qk, qv = part.split("=", 1)
                            try:
                                fee_alloc_map[qk.strip().upper()] = Decimal(qv.strip())
                            except Exception:
                                pass
                pm = re.search(r"\[PEN:([^\]]+)\]", narr_txt)
                if pm:
                    for part in pm.group(1).split(","):
                        if "=" in part:
                            qk, qv = part.split("=", 1)
                            try:
                                pen_alloc_map[qk.strip().upper()] = Decimal(qv.strip())
                            except Exception:
                                pass
                for qk in ("Q1", "Q2", "Q3", "Q4"):
                    fv = fee_alloc_map.get(qk, Decimal("0.00"))
                    pv = pen_alloc_map.get(qk, Decimal("0.00"))
                    if fv > 0:
                        payment_allocation.append({"quarter": qk, "label": f"{qk} Tuition", "amount": str(fv)})
                    if pv > 0:
                        payment_allocation.append({"quarter": qk, "label": f"{qk} Late Penalty", "amount": str(pv)})

            cls_str = f"{student.fee_class.name} ({student.fee_class.section})" if (student.fee_class and student.fee_class.section) else (student.fee_class.name if student.fee_class else "General")
            resolved_school_name = get_receipt_school_name(student.fee_class.name if student.fee_class else "")
            receipt_payload = {
                "receipt_number": receipt_number,
                "student_id": student.id,
                "student_name": student.student_name,
                "admission_number": student.admission_number or "",
                "parent_name": student.parent_name or "",
                "class_name": cls_str,
                "class_only": student.fee_class.name if student.fee_class else "",
                "class_section": student.fee_class.section if student.fee_class else "",
                "school_name": resolved_school_name,
                "whatsapp_number": session_additional_mobile if session_additional_mobile else (student.whatsapp_number or ""),
                "quarter": session.quarter,
                "fee_category": (f"Activity: {session.activity_fee.title}" if session.activity_fee else ("Activity Fee" if session.quarter == "ACTIVITY" else f"Tuition Fee ({session.quarter})")),
                "payment_mode": session.payment_mode or "CASH",
                "amount_paid": str(session.amount),
                "discount_amount": str(session.discount_amount or Decimal("0.00")),
                "base_due": str(remaining_bal),
                "late_penalty": str(late_penalty),
                "remaining_penalty_balance": str(late_penalty),
                "payment_allocation": payment_allocation,
                "activity_due": str(act_due),
                "tuition_balance": str(tuition_with_penalty_balance),
                "new_due_balance": str(total_due_with_late_fees),
                "total_due_with_late_fees": str(total_due_with_late_fees),
                "collected_by": (session.collected_by or "Fee Counter Operator").split("|")[0],
                "payer_name": session.payer_name or "",
                "note": session.note or "",
                "cash_denominations": session.cash_denominations if (session.payment_mode or "CASH") == "CASH" else None,
                "date": receipt_date_str,
                "status": "VERIFIED",
            }
            try:
                session.receipt_snapshot = {
                    **receipt_payload,
                    "school_name": resolved_school_name,
                }
                session.save(update_fields=["receipt_snapshot"])
            except Exception as snap_err:
                logger.warning(f"[Fee Receipt] Could not save receipt_snapshot for {receipt_number}: {snap_err}")

            return Response({
                "message": "Payment verified and recorded in Double-Entry Ledger successfully!",
                **receipt_payload,
            })

        except ValueError as val_err:
            msg = str(val_err)
            payload = {"error": msg}
            if "already used" in msg.lower():
                counter = FeeReceiptCounter.objects.filter(key="fee_receipt_counter").first()
                last_used = counter.last_used_number if counter else ""
                payload["code"] = "RECEIPT_ALREADY_USED"
                payload["next_receipt_number"] = resolve_next_free_receipt_number(last_used)
            return Response(payload, status=status.HTTP_400_BAD_REQUEST)
        except Exception as ex:
            logger.error(f"[Fee Verify Error] {ex}", exc_info=True)
            return Response({"error": str(ex)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class OperatorRecordOfflinePaymentView(APIView):
    """
    Operator API: Direct record of an offline / pre-portal fee payment without OTP.
    Used for students who already paid offline before or during transition period.
    """
    def post(self, request):
        student_id = request.data.get("student_id")
        amount = request.data.get("amount")
        quarter = request.data.get("quarter", "Q3")
        academic_year = request.data.get("academic_year", "2026-2027")
        payment_date = request.data.get("payment_date")
        payment_mode = request.data.get("payment_mode", "CASH")
        receipt_number = request.data.get("receipt_number", "")
        waive_raw = request.data.get("waive_penalty")
        waive_penalty = True if waive_raw is None else (str(waive_raw).lower() in ("true", "1", "yes"))
        operator_name = request.data.get("operator_name", "Fee Counter Operator")
        is_annual_advance = bool(request.data.get("is_annual_advance", False))
        discount_amount = request.data.get("discount_amount", 0)
        gross_amount = request.data.get("gross_amount", None)

        if not student_id or not amount:
            return Response({"error": "student_id and amount are required."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            session, receipt_no, breakdown = record_offline_direct_payment(
                student_id=student_id,
                amount=amount,
                quarter=quarter,
                academic_year=academic_year,
                payment_date=payment_date,
                payment_mode=payment_mode,
                offline_receipt_number=receipt_number,
                waive_penalty=waive_penalty,
                operator_name=operator_name,
                is_annual_advance=is_annual_advance,
                discount_amount=Decimal(str(discount_amount or 0)),
                gross_amount=Decimal(str(gross_amount)) if gross_amount is not None else None
            )

            student = session.student
            date_str = session.journal_entry.date.strftime("%d-%b-%Y") if session.journal_entry else str(payment_date)
            return Response({
                "message": f"Offline payment of ₹{session.amount} recorded successfully for {student.student_name}.",
                "receipt_number": receipt_no,
                "student_id": student.id,
                "student_name": student.student_name,
                "amount_paid": str(session.amount),
                "remaining_due": str(breakdown["due_till_now"]),
                "payment_date": date_str,
                "status": "VERIFIED"
            }, status=status.HTTP_201_CREATED)

        except Exception as e:
            logger.error(f"[Record Offline Payment Error] {e}", exc_info=True)
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class OperatorDefaultersListView(APIView):
    """
    Operator API: Live Due Fees & Overdue Defaulters List.
    High performance bulk aggregation - resolves in < 50ms with zero timeouts!
    """
    def get(self, request):
        quarter = request.query_params.get("quarter", "TILL_NOW").upper()
        academic_year = request.query_params.get("academic_year", "2026-2027")
        only_late = request.query_params.get("only_late", "false").lower() in ("true", "1", "yes")
        class_id = request.query_params.get("class_id")
        class_name = request.query_params.get("class_name")
        section = request.query_params.get("section")
        search = request.query_params.get("search")
        page = request.query_params.get("page")
        page_size = request.query_params.get("page_size", 25)

        defaulters_data = get_all_students_quarterly_defaulters(
            academic_year=academic_year,
            class_id=class_id,
            class_name=class_name,
            section=section,
            search=search,
            only_late=only_late,
            quarter=quarter,
            page=page,
            page_size=page_size,
        )

        return Response(defaulters_data)


class OperatorStudentPassbookView(APIView):
    """
    Operator API: Chronological Bank-style Passbook of all financial events for a FeeStudent.
    Shows exact date, time, particulars, reference/receipt number, Debit (Billed), Credit (Paid),
    and the live Running Balance after every entry.
    """
    def get(self, request, student_id):
        try:
            academic_year = request.query_params.get("academic_year", "2026-2027")
            student = get_object_or_404(FeeStudent.objects.select_related("fee_class"), id=student_id)

            breakdown = get_student_quarterly_fee_breakdown(student.id, academic_year=academic_year)
            base_year = int(academic_year[:4]) if academic_year and academic_year[:4].isdigit() else timezone.now().year

            quarter_dates = {
                "Q1": timezone.datetime(base_year, 4, 1, 9, 0, tzinfo=timezone.get_current_timezone()),
                "Q2": timezone.datetime(base_year, 7, 1, 9, 0, tzinfo=timezone.get_current_timezone()),
                "Q3": timezone.datetime(base_year, 10, 1, 9, 0, tzinfo=timezone.get_current_timezone()),
                "Q4": timezone.datetime(base_year + 1, 1, 1, 9, 0, tzinfo=timezone.get_current_timezone()),
            }

            events = []

            # 1. Billing entries for commenced quarters (or advance-paid future quarters)
            commenced_billed_sum = Decimal("0.00")
            for q in breakdown["quarters"]:
                q_billed = Decimal(str(q.get("billed", "0.00")))
                q_paid = Decimal(str(q.get("paid", "0.00")))
                q_ann_billed = Decimal(str(q.get("annual_billed", "0.00")))
                q_ann_due = Decimal(str(q.get("annual_due", "0.00")))
                q_code = q["quarter"]
                is_commenced = q.get("is_commenced", False)
                has_explicit_q = getattr(student, f"{q_code.lower()}_fee", None) is not None

                # For Q4 before 1 Jan: if Q4 still has pending due (annual_due > 0), only bill in Passbook on 1 Jan;
                # if Q4 is already fully settled (annual_due == 0 & annual_billed > 0, e.g. discount or paid 0-quarter), include its billing cleanly.
                eff_billed = q_billed
                should_emit_billing = q_billed > 0 and (is_commenced or q_paid > 0)
                if not is_commenced and q_ann_billed > 0 and q_ann_due <= Decimal("0.00"):
                    eff_billed = q_ann_billed
                    should_emit_billing = True

                if should_emit_billing:
                    commenced_billed_sum += eff_billed
                    b_date = quarter_dates.get(q_code, timezone.now())

                    je = JournalEntry.objects.filter(
                        academic_year=academic_year,
                        quarter=q_code,
                        reference_type="FEE_BILLING",
                        items__student_id=student.id
                    ).first()

                    ref_no = je.entry_number if je else f"BILL-{base_year}-{q_code}"
                    events.append({
                        "sort_key": b_date,
                        "date": b_date.strftime("%d-%b-%Y"),
                        "time": "09:00 AM",
                        "quarter": q_code,
                        "particulars": f"Tuition Fee Billed ({q['name']})",
                        "reference_no": ref_no,
                        "type": "BILLING",
                        "debit": eff_billed,
                        "credit": Decimal("0.00"),
                        "payment_mode": "Student Fee Override" if has_explicit_q else "Scheduled Fee Slab",
                        "handled_by": "System",
                        "status": "BILLED"
                    })

            # 1b. Activity & Event Fee debits
            activity_entries = JournalEntry.objects.filter(
                academic_year=academic_year,
                reference_type="ACTIVITY_FEE",
                items__student_id=student.id
            ).distinct().order_by("date", "id")

            for act_je in activity_entries:
                item = act_je.items.filter(student_id=student.id, debit__gt=0).first()
                if item:
                    je_date = act_je.date
                    event_dt = timezone.datetime.combine(
                        je_date, 
                        timezone.datetime.min.time(), 
                        tzinfo=timezone.get_current_timezone()
                    ).replace(hour=10, minute=0)
                    
                    particulars = act_je.narration
                    if "[Activity" in particulars:
                        particulars = particulars.split("[Activity")[0].strip()

                    events.append({
                        "sort_key": event_dt,
                        "date": je_date.strftime("%d-%b-%Y"),
                        "time": "10:00 AM",
                        "quarter": act_je.quarter or "EVENT",
                        "particulars": particulars,
                        "reference_no": act_je.entry_number,
                        "type": "ACTIVITY_FEE",
                        "debit": item.debit,
                        "credit": Decimal("0.00"),
                        "payment_mode": "Event Charge",
                        "handled_by": act_je.created_by or "Admin",
                        "status": "BILLED"
                    })

            # 2. Payment entries from verified FeePaymentSession (+ settled 4030 penalties & 4090 discounts)
            sessions = FeePaymentSession.objects.filter(
                student_id=student.id,
                academic_year=academic_year,
                status="VERIFIED"
            ).select_related("activity_fee", "journal_entry").prefetch_related("journal_entry__items__account").order_by("created_at")

            settled_penalty_sum = Decimal("0.00")
            for sess in sessions:
                ist_time = timezone.localtime(sess.created_at)
                entered_date = _extract_payment_date_from_collected_by(sess.collected_by)
                display_dt = (
                    ist_time.replace(year=entered_date.year, month=entered_date.month, day=entered_date.day)
                    if entered_date
                    else ist_time
                )
                is_online_sess = (
                    str(getattr(sess, "payment_mode", "") or "").upper() in ("ONLINE", "BANK", "UPI")
                    or (sess.journal_entry and sess.journal_entry.reference_type == "BANK_RECEIPT")
                )
                mode_text = "Online / Bank (1020)" if is_online_sess else "Cash at Counter (1010)"
                mode_prefix = "Online" if is_online_sess else "Cash"
                if sess.quarter == "ACTIVITY":
                    act_label = sess.activity_fee.title if sess.activity_fee else "Activity & Event Fee"
                    part_str = f"{mode_prefix} Activity Fee Payment ({act_label})"
                else:
                    part_str = f"{mode_prefix} Fee Payment ({sess.quarter})"

                # If this receipt settled Late Fee Income (4030), emit the charged penalty debit just before payment so running balance nets cleanly
                pen_credit = Decimal("0.00")
                if sess.journal_entry:
                    for j_it in sess.journal_entry.items.all():
                        if j_it.account and j_it.account.code == "4030" and j_it.credit > 0:
                            pen_credit += j_it.credit
                if pen_credit > 0:
                    settled_penalty_sum += pen_credit
                    events.append({
                        "sort_key": display_dt - timezone.timedelta(seconds=2),
                        "date": display_dt.strftime("%d-%b-%Y"),
                        "time": ist_time.strftime("%I:%M %p"),
                        "quarter": sess.quarter,
                        "particulars": f"Late Fee Penalty Settled ({sess.quarter})",
                        "reference_no": f"PEN-{sess.receipt_number or sess.id}",
                        "type": "PENALTY",
                        "debit": pen_credit,
                        "credit": Decimal("0.00"),
                        "payment_mode": "Penalty Engine",
                        "handled_by": "System",
                        "status": "PAID"
                    })

                if sess.amount and sess.amount > Decimal("0.00"):
                    events.append({
                        "sort_key": display_dt,
                        "date": display_dt.strftime("%d-%b-%Y"),
                        "time": ist_time.strftime("%I:%M %p"),
                        "quarter": sess.quarter,
                        "particulars": part_str,
                        "reference_no": sess.receipt_number or f"RCP-{sess.id:05d}",
                        "type": "PAYMENT",
                        "debit": Decimal("0.00"),
                        "credit": sess.amount,
                        "payment_mode": mode_text,
                        "handled_by": (sess.collected_by or "Fee Counter Operator").split("|")[0],
                        "note": getattr(sess, "note", "") or "",
                        "is_online": is_online_sess,
                        "status": "VERIFIED (WhatsApp OTP)" if not (sess.receipt_number or "").startswith("IMP-") else "SETTLED (ERP Import)"
                    })

                if sess.discount_amount and sess.discount_amount > 0:
                    disc_label = (
                        "10% Upfront Annual Advance Discount (4090)"
                        if (sess.is_annual_advance and sess.gross_amount and abs((sess.discount_amount / sess.gross_amount) - Decimal("0.10")) < Decimal("0.02"))
                        else "Fee Concession / Annual Discount (4090)"
                    )
                    events.append({
                        "sort_key": ist_time + timezone.timedelta(seconds=1),
                        "date": ist_time.strftime("%d-%b-%Y"),
                        "time": ist_time.strftime("%I:%M %p"),
                        "quarter": sess.quarter,
                        "particulars": disc_label,
                        "reference_no": sess.receipt_number or f"DISC-{sess.id:05d}",
                        "type": "DISCOUNT",
                        "debit": Decimal("0.00"),
                        "credit": sess.discount_amount,
                        "payment_mode": "Annual Concession",
                        "handled_by": "System",
                        "status": "APPLIED"
                    })

            # 3. Overdue late fee penalties for commenced quarters
            penalty_cutoffs = {
                "Q1": timezone.datetime(base_year, 5, 10, 23, 59, tzinfo=timezone.get_current_timezone()),
                "Q2": timezone.datetime(base_year, 8, 10, 23, 59, tzinfo=timezone.get_current_timezone()),
                "Q3": timezone.datetime(base_year, 11, 10, 23, 59, tzinfo=timezone.get_current_timezone()),
                "Q4": timezone.datetime(base_year + 1, 2, 10, 23, 59, tzinfo=timezone.get_current_timezone()),
            }

            for q in breakdown["quarters"]:
                q_pen = Decimal(str(q.get("penalty", "0.00")))
                is_commenced = q.get("is_commenced", False)
                if q_pen > 0 and is_commenced:
                    q_code = q["quarter"]
                    cutoff_dt = penalty_cutoffs.get(q_code, timezone.now())
                    events.append({
                        "sort_key": cutoff_dt,
                        "date": q.get("cutoff_date") or cutoff_dt.strftime("%d-%b-%Y"),
                        "time": "11:59 PM",
                        "quarter": q_code,
                        "particulars": f"Late Fee Penalty ({q.get('penalty_reason') or q.get('name')})",
                        "reference_no": f"PEN-{base_year}-{q_code}",
                        "type": "PENALTY",
                        "debit": q_pen,
                        "credit": Decimal("0.00"),
                        "payment_mode": "Penalty Engine",
                        "handled_by": "System",
                        "status": "CHARGED"
                    })

            events.sort(key=lambda x: x["sort_key"])

            running_bal = Decimal("0.00")
            passbook_entries = []
            for ev in events:
                running_bal += (ev["debit"] - ev["credit"])
                passbook_entries.append({
                    "date": ev["date"],
                    "time": ev["time"],
                    "quarter": ev["quarter"],
                    "particulars": ev["particulars"],
                    "description": ev["particulars"],
                    "reference_no": ev["reference_no"],
                    "receipt_number": ev["reference_no"],
                    "entry_number": ev["reference_no"],
                    "voucher_number": ev["reference_no"],
                    "type": ev["type"],
                    "debit": str(ev["debit"]),
                    "credit": str(ev["credit"]),
                    "running_balance": str(running_bal),
                    "balance": str(running_bal),
                    "payment_mode": ev["payment_mode"],
                    "handled_by": ev["handled_by"],
                    "note": ev.get("note", ""),
                    "is_online": ev.get("is_online", False),
                    "status": ev["status"],
                })

            cls_display = "N/A"
            if student.fee_class:
                cls_display = f"{student.fee_class.name} ({student.fee_class.section})" if student.fee_class.section else student.fee_class.name

            net_till_now_due = breakdown["due_till_now"] + breakdown["total_penalty"]

            return Response({
                "student": {
                    "id": student.id,
                    "student_name": student.student_name,
                    "class_name": cls_display,
                    "parent_name": student.parent_name or "N/A",
                    "whatsapp_number": student.whatsapp_number or "N/A",
                },
                "summary": {
                    "academic_year": academic_year,
                    "total_billed": str(commenced_billed_sum),
                    "annual_total_billed": str(breakdown["total_billed"]),
                    "total_paid": str(breakdown["total_paid"]),
                    "total_penalty": str(breakdown["total_penalty"]),
                    "net_outstanding_due": str(net_till_now_due),
                    "active_due": str(breakdown["due_till_now"]),
                    "annual_outstanding_due": str(breakdown["grand_total_payable"]),
                    "annual_active_due": str(breakdown["total_base_due"]),
                    "overdue_quarters_count": breakdown["overdue_quarters_count"],
                    "activity_fees": breakdown["activity_fees"],
                },
                "quarterly_status": breakdown["quarters"],
                "passbook_entries": passbook_entries,
            })
        except Exception as e:
            logger.error(f"[Passbook Error] {e}", exc_info=True)
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


# ═══════════════════════════════════════════════════════════════════════════════
# 4. PHASE 2: EXTRACURRICULAR ACTIVITIES, 10% ADVANCE DISCOUNT, CASH DRAWER
# ═══════════════════════════════════════════════════════════════════════════════

class AnnualAdvanceDiscountCalculationView(APIView):
    """
    Operator API: Calculates 10% upfront annual advance payment discount for a student.
    Returns: annual_tuition, already_paid, remaining_tuition, discount_amount, net_payable.
    """
    def get(self, request, student_id):
        academic_year = request.query_params.get("academic_year", "2026-2027")
        as_of_str = request.query_params.get("as_of_date")
        as_of_obj = None
        if as_of_str:
            try:
                from datetime import datetime
                as_of_obj = datetime.strptime(str(as_of_str).strip()[:10], "%Y-%m-%d").date()
            except Exception:
                pass
        try:
            data = calculate_annual_advance_discount(student_id, academic_year=academic_year, as_of_date=as_of_obj)
            return Response(data, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class ActivityFeeListCreateView(APIView):
    """
    Management API: List and create event-based Activity / Event Fees.
    """
    def get(self, request):
        academic_year = request.query_params.get("academic_year", "2026-2027")
        qs = ActivityFee.objects.prefetch_related("classes", "students__fee_class").filter(academic_year=academic_year)
        serializer = ActivityFeeSerializer(qs, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def post(self, request):
        serializer = ActivityFeeSerializer(data=request.data)
        if serializer.is_valid():
            activity = serializer.save()
            return Response(ActivityFeeSerializer(activity).data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class ActivityFeeDetailView(APIView):
    """
    Management API: Retrieve, update, or delete an Activity / Event Fee.
    """
    def get(self, request, pk):
        activity = get_object_or_404(ActivityFee.objects.prefetch_related("classes", "students__fee_class"), pk=pk)
        return Response(ActivityFeeSerializer(activity).data, status=status.HTTP_200_OK)

    def patch(self, request, pk):
        activity = get_object_or_404(ActivityFee, pk=pk)
        if activity.is_posted:
            return Response(
                {"error": "Cannot edit an activity fee that has already been posted to student ledgers."},
                status=status.HTTP_400_BAD_REQUEST
            )
        serializer = ActivityFeeSerializer(activity, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(ActivityFeeSerializer(activity).data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, pk):
        activity = get_object_or_404(ActivityFee, pk=pk)
        if activity.is_posted:
            return Response(
                {"error": "Cannot delete an activity fee that has already been posted. Please reverse postings first."},
                status=status.HTTP_400_BAD_REQUEST
            )
        activity.delete()
        return Response({"message": "Activity fee deleted successfully."}, status=status.HTTP_200_OK)


class ActivityFeePostView(APIView):
    """
    Management API: Post class-wise activity fee to all active students in assigned classes.
    Double-Entry: Debit Student Receivables (1100-xxx) / Credit 4020 Activity Revenue.
    """
    def post(self, request, pk):
        operator_name = request.data.get("operator_name", "School Administrator")
        try:
            result = post_activity_fee_to_classes(pk, operator_name=operator_name)
            return Response(result, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class CashDrawerSummaryView(APIView):
    """
    Principal / Operator API: Day-End Cash Drawer summary & reconciliation for a specific date.
    Calculates: opening balance, system physical cash collected, online/bank collections,
    receipts list, discounts granted, and expected cash in drawer.
    """
    def get(self, request):
        date_str = request.query_params.get("date")
        academic_year = request.query_params.get("academic_year", "2026-2027")
        try:
            summary = get_cash_drawer_day_summary(date_val=date_str, academic_year=academic_year)
            return Response(summary, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class CashDrawerBankDepositConfigView(APIView):
    """
    Authenticated API returning fixed Bank Cash Deposit Slip details from backend environment config.
    Never logs or caches sensitive account numbers; preserves leading zeros as strings.
    """
    def get(self, request):
        from django.conf import settings as django_settings
        from api.views import _verify_admin_auth_token

        auth_header = request.headers.get("Authorization", "")
        token = auth_header.replace("Bearer ", "").strip() if "Bearer " in auth_header else auth_header.strip()
        if not _verify_admin_auth_token(token):
            msg = "Authentication required to load bank deposit slip configuration."
            return Response(
                {"error": msg, "detail": msg},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        acct_no = str(getattr(django_settings, "BANK_ACCOUNT_NUMBER", "") or "").strip()
        holder_name = str(getattr(django_settings, "BANK_ACCOUNT_HOLDER_NAME", "") or "").strip()
        contact_no = str(getattr(django_settings, "BANK_CONTACT_NUMBER", "") or "").strip()

        missing = []
        if not acct_no:
            missing.append("BANK_ACCOUNT_NUMBER")
        if not holder_name:
            missing.append("BANK_ACCOUNT_HOLDER_NAME")
        if not contact_no:
            missing.append("BANK_CONTACT_NUMBER")

        if missing:
            msg = f"Missing required bank configuration in .env: {', '.join(missing)}"
            return Response(
                {
                    "error": msg,
                    "detail": msg,
                    "missing": missing,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {
                "account_number": acct_no,
                "account_holder_name": holder_name,
                "contact_number": contact_no,
            },
            status=status.HTTP_200_OK,
        )


class CashDrawerCloseView(APIView):
    """
    Operator API: Submits or updates the day-end cash drawer closing report.
    Reconciles physical cash counted against system cash.
    """
    def post(self, request):
        date_val = request.data.get("date")
        physical_cash = request.data.get("physical_cash_counted")
        denominations = request.data.get("denominations", {})
        operator_name = request.data.get("operator_name", "Fee Counter Operator")
        closing_notes = request.data.get("closing_notes", "")
        academic_year = request.data.get("academic_year", "2026-2027")

        if physical_cash is None:
            return Response({"error": "physical_cash_counted is required."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            closing, summary = record_cash_drawer_closing(
                date_val=date_val,
                physical_cash_counted=physical_cash,
                denominations=denominations,
                operator_name=operator_name,
                closing_notes=closing_notes,
                academic_year=academic_year
            )
            return Response({
                "message": f"Cash drawer for {closing.date.strftime('%d-%b-%Y')} submitted successfully.",
                "closing": CashDrawerClosingSerializer(closing).data,
                "summary": summary
            }, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class CashDrawerSignView(APIView):
    """
    Principal API: Principal signs, approves, or flags a day-end cash drawer closing report.
    """
    def post(self, request, pk):
        principal_name = request.data.get("principal_name", "Principal")
        principal_remarks = request.data.get("principal_remarks", "")
        report_status = request.data.get("status", "APPROVED")

        try:
            closing = principal_sign_cash_drawer(
                closing_id=pk,
                principal_name=principal_name,
                remarks=principal_remarks,
                status=report_status
            )
            return Response({
                "message": f"Cash drawer closing #{closing.id} {closing.status.lower()} successfully by {closing.principal_signed_by}.",
                "closing": CashDrawerClosingSerializer(closing).data
            }, status=status.HTTP_200_OK)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class CashDrawerHistoryView(APIView):
    """
    Principal / Audit API: History of Day-End Cash Drawer Closings.
    """
    def get(self, request):
        academic_year = request.query_params.get("academic_year", "2026-2027")
        closings = CashDrawerClosing.objects.filter(academic_year=academic_year).order_by("-date", "-id")
        serializer = CashDrawerClosingSerializer(closings, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class CashDrawerDetailView(APIView):
    """
    Management / Audit API: Delete an individual CashDrawerClosing record.
    """
    def delete(self, request, pk):
        closing = get_object_or_404(CashDrawerClosing, pk=pk)
        dt_str = closing.date.strftime("%Y-%m-%d")
        closing.delete()
        return Response({
            "success": True,
            "message": f"Deleted Cash Drawer Closing report for {dt_str}."
        }, status=status.HTTP_200_OK)


class CashHandoverView(APIView):
    """
    Admin-only API for per-destination (HOME / BANK) physical cash handover records.
    """
    def _authenticate(self, request):
        from api.views import _verify_admin_auth_token
        auth_header = request.headers.get("Authorization", "")
        token = auth_header.replace("Bearer ", "").strip() if "Bearer " in auth_header else auth_header.strip()
        payload = _verify_admin_auth_token(token)
        if not payload:
            return None, None
        user = getattr(request, "user", None)
        if user and getattr(user, "is_authenticated", False):
            actor = (
                (user.get_full_name() or "").strip()
                or getattr(user, "username", "")
                or getattr(user, "email", "")
            )
        else:
            actor = ""
        if not actor:
            actor = (payload.get("name") or payload.get("email") or "").strip() or "Admin"
        return payload, actor

    def get(self, request):
        payload, _ = self._authenticate(request)
        if not payload:
            return Response({"error": "Authentication required."}, status=status.HTTP_401_UNAUTHORIZED)
        date_val = request.query_params.get("date")
        academic_year = request.query_params.get("academic_year")
        try:
            rows = get_cash_handovers_for_date(date_val, academic_year=academic_year)
            return Response({"handovers": CashHandoverSerializer(rows, many=True).data}, status=status.HTTP_200_OK)
        except ValueError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    def post(self, request):
        payload, actor = self._authenticate(request)
        if not payload:
            return Response({"error": "Authentication required."}, status=status.HTTP_401_UNAUTHORIZED)
        date_val = request.data.get("closing_date") or request.data.get("date")
        academic_year = request.data.get("academic_year")
        destination = request.data.get("destination")
        denominations = request.data.get("denominations")
        try:
            handover = save_cash_handover(
                date_val=date_val,
                destination=destination,
                denominations=denominations,
                academic_year=academic_year,
                created_by=actor,
            )
            all_rows = get_cash_handovers_for_date(date_val, academic_year=handover.academic_year)
            return Response({
                "handover": CashHandoverSerializer(handover).data,
                "handovers": CashHandoverSerializer(all_rows, many=True).data,
            }, status=status.HTTP_200_OK)
        except ValueError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request):
        payload, _ = self._authenticate(request)
        if not payload:
            return Response({"error": "Authentication required."}, status=status.HTTP_401_UNAUTHORIZED)
        date_val = request.query_params.get("date") or request.data.get("closing_date") or request.data.get("date")
        academic_year = request.query_params.get("academic_year") or request.data.get("academic_year")
        destination = request.query_params.get("destination") or request.data.get("destination")
        try:
            removed = delete_cash_handover(date_val, destination, academic_year=academic_year)
            all_rows = get_cash_handovers_for_date(date_val, academic_year=academic_year)
            return Response({
                "removed": removed,
                "handovers": CashHandoverSerializer(all_rows, many=True).data,
            }, status=status.HTTP_200_OK)
        except ValueError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class ManagementClearSectionView(APIView):
    """
    Management API: Section-isolated cleanup endpoint for Fees Management test data.
    Deletes data strictly for the requested section without affecting other sections
    or any WhatsApp Broadcast tables.
    """
    def post(self, request):
        section = request.data.get("section")
        academic_year = request.data.get("academic_year", "2026-2027")
        student_id = request.data.get("student_id")
        sec_norm = (section or "").strip().lower()

        if sec_norm in ("coa", "journal"):
            user = getattr(request, "user", None)
            if user and getattr(user, "is_authenticated", False):
                if not (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
                    return Response(
                        {"error": "Only administrators are allowed to clear the COA ledger."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
            req_role = (request.data.get("user_role") or "").strip().upper()
            if req_role and req_role not in ("ADMIN", "SUPERADMIN", "PRINCIPAL", "SCHOOL ADMINISTRATOR"):
                return Response(
                    {"error": "Only administrators are allowed to clear the COA ledger."},
                    status=status.HTTP_403_FORBIDDEN,
                )

        try:
            result = clear_fees_section_data(
                section=section,
                academic_year=academic_year,
                student_id=student_id,
            )
            if sec_norm in ("coa", "journal"):
                actor = request.data.get("cleared_by") or (getattr(getattr(request, "user", None), "username", None)) or "Administrator"
                logger.info(f"[COA Clear] section={sec_norm} fy={academic_year} cleared_by={actor} deleted={result.get('deleted_count', 0)}")
            return Response({"success": True, **result}, status=status.HTTP_200_OK)
        except ValueError as ve:
            return Response({"error": str(ve)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


_PRE_PRIMARY_RANKS = {
    "PLAY": 1,
    "PLAYWAY": 1,
    "PLAY-WAY": 1,
    "PRE-NURSERY": 1,
    "PRE NURSERY": 1,
    "NURSERY": 2,
    "NURSURY": 2,
    "KG": 3,
    "LKG": 3,
    "L.K.G": 3,
    "L.K.G.": 3,
    "JR. KG": 3,
    "JR KG": 3,
    "UKG": 4,
    "U.K.G": 4,
    "U.K.G.": 4,
    "SR. KG": 4,
    "SR KG": 4,
    "PREP": 4,
}


def _natural_class_sort_key(class_name, section, student_name):
    import re
    raw = str(class_name or "").strip().upper()
    sec = str(section or "").strip().upper()
    name = str(student_name or "").strip().upper()

    group = 2
    rank = 999
    matched_pre = False
    for key, r in _PRE_PRIMARY_RANKS.items():
        if key in raw:
            group = 0
            rank = r
            matched_pre = True
            break
    if not matched_pre:
        m = re.search(r"\b(\d+)\b", raw) or re.search(r"(\d+)", raw)
        if m:
            group = 1
            rank = int(m.group(1))

    return (group, rank, raw, sec, name)


def _build_styled_excel_response(sheet_title, headers, rows, filename, text_col_indices=None):
    import io
    import openpyxl
    from django.http import HttpResponse
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    text_cols = set(text_col_indices or [])
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = str(sheet_title or "Export")[:31]

    ws.append(headers)
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    header_fill = PatternFill(start_color="059669", end_color="059669", fill_type="solid")
    header_align = Alignment(horizontal="center", vertical="center", wrap_text=True)

    for col_num in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_num)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = header_align
    ws.row_dimensions[1].height = 28

    thin_side = Side(border_style="thin", color="E2E8F0")
    thin_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
    row_align = Alignment(vertical="center")

    for r_idx, row_vals in enumerate(rows, start=2):
        for c_idx, val in enumerate(row_vals, start=1):
            cell = ws.cell(row=r_idx, column=c_idx)
            if c_idx in text_cols:
                cell.value = "" if val is None else str(val)
                cell.number_format = "@"
            else:
                cell.value = val
            cell.border = thin_border
            cell.alignment = row_align

    for col_idx in range(1, len(headers) + 1):
        col_letter = get_column_letter(col_idx)
        max_len = len(str(headers[col_idx - 1]))
        for r_idx in range(2, len(rows) + 2):
            v = ws.cell(row=r_idx, column=col_idx).value
            if v is not None:
                max_len = max(max_len, len(str(v)))
        ws.column_dimensions[col_letter].width = min(max(max_len + 4, 14), 45)

    buffer = io.BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    response = HttpResponse(
        buffer.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


class OperatorDefaultersExcelExportView(APIView):
    """
    Exports Quarter Due List as a styled Excel (.xlsx) workbook,
    sorted by Class -> Section -> Student Name, respecting active filters.
    """
    def get(self, request):
        import re
        quarter = request.query_params.get("quarter", "TILL_NOW").upper()
        academic_year = request.query_params.get("academic_year", "2026-2027")
        only_late = request.query_params.get("only_late", "false").lower() in ("true", "1", "yes")
        class_id = request.query_params.get("class_id")
        class_name = request.query_params.get("class_name")
        section = request.query_params.get("section")
        search = request.query_params.get("search")

        defaulters_data = get_all_students_quarterly_defaulters(
            academic_year=academic_year,
            class_id=class_id,
            class_name=class_name,
            section=section,
            search=search,
            only_late=only_late,
            quarter=quarter,
            page="all",
        )
        items = list(defaulters_data.get("defaulters") or [])
        items.sort(
            key=lambda d: _natural_class_sort_key(
                d.get("fee_class_name") or d.get("class_name"),
                d.get("section", ""),
                d.get("student_name", ""),
            )
        )

        headers = [
            "Student Name",
            "Class",
            "Section",
            "Parent Name",
            "Parent Contact Number",
            "Remarks",
            "Base Due",
            "Late Penalty",
            "Quarter Pending",
            "Total Payable",
            "Status",
        ]
        rows = []
        for d in items:
            pen_val = float(d.get("late_penalty") or 0)
            reason = str(d.get("penalty_reason") or "")
            if pen_val > 0 and reason:
                seen = []
                for q_code in re.findall(r"\bQ[1-4]\b", reason):
                    if q_code not in seen:
                        seen.append(q_code)
                pending_quarters = ", ".join(seen)
            else:
                pending_quarters = ""

            rows.append([
                d.get("student_name") or "",
                d.get("fee_class_name") or d.get("class_name") or "",
                d.get("section") or "",
                d.get("parent_name") or "",
                str(d.get("whatsapp_number") or ""),
                d.get("quarter_name") or d.get("quarter") or "",
                float(d.get("base_due") or 0),
                pen_val,
                pending_quarters,
                float(d.get("total_payable") or 0),
                "OVERDUE" if d.get("is_overdue") else "DUE",
            ])

        safe_year = re.sub(r"[^a-zA-Z0-9-]+", "_", str(academic_year or "year"))
        safe_q = str(quarter or "all").lower()
        filename = f"quarter_due_list_{safe_year}_{safe_q}.xlsx"
        # Column 5 is Parent Contact Number (1-based)
        return _build_styled_excel_response("Quarter Due List", headers, rows, filename, text_col_indices=[5])


class ActivityParticipantsExcelExportView(APIView):
    """
    Exports Activity & Event eligible students as a styled Excel (.xlsx) workbook,
    sorted by Class -> Section -> Student Name.
    """
    def get(self, request, pk):
        import re
        activity = get_object_or_404(ActivityFee, pk=pk)
        status_filter = request.query_params.get("status", "ALL").upper()
        search = (request.query_params.get("search") or "").strip().lower()

        serializer = ActivityFeeSerializer(activity)
        participants = list(serializer.data.get("students_summary") or [])

        filtered = []
        for st in participants:
            p_status = st.get("payment_status") or ("UNPAID" if activity.is_posted else "NOT_POSTED")
            if status_filter == "PAID" and p_status != "PAID":
                continue
            if status_filter == "UNPAID" and p_status == "PAID":
                continue
            if search:
                hay = " ".join([
                    str(st.get("student_name") or ""),
                    str(st.get("class_name") or ""),
                    str(st.get("whatsapp_number") or ""),
                ]).lower()
                if search not in hay:
                    continue
            filtered.append(st)

        filtered.sort(
            key=lambda st: _natural_class_sort_key(
                st.get("fee_class_name") or st.get("class_name"),
                st.get("section", ""),
                st.get("student_name", ""),
            )
        )

        headers = ["Student Name", "Phone", "Class", "Section", "Activity", "Due", "Status"]
        rows = []
        for st in filtered:
            p_status = st.get("payment_status") or ("UNPAID" if activity.is_posted else "NOT_POSTED")
            due_num = float(st.get("due") if st.get("due") is not None else (activity.amount or 0))
            if p_status == "PAID":
                due_val = 0
                status_label = "Paid"
            elif p_status == "PARTIAL":
                due_val = due_num
                status_label = "Partial"
            else:
                due_val = due_num
                status_label = "Unpaid"

            rows.append([
                st.get("student_name") or "",
                str(st.get("whatsapp_number") or ""),
                st.get("fee_class_name") or st.get("class_name") or "",
                st.get("section") or "",
                activity.title or "",
                due_val,
                status_label,
            ])

        safe_title = re.sub(r"[^a-zA-Z0-9]+", "_", activity.title or "activity").strip("_").lower() or "activity"
        filename = f"{safe_title}_students.xlsx"
        # Column 2 is Phone (1-based)
        return _build_styled_excel_response("Eligible Students", headers, rows, filename, text_col_indices=[2])


class OperatorReceiptCounterView(APIView):
    """
    GET /api/fees/operator/receipt-counter/
    Returns the global last used receipt number and computed next free receipt number.
    """
    def get(self, request):
        counter = FeeReceiptCounter.objects.filter(key="fee_receipt_counter").first()
        last_used = counter.last_used_number if counter else ""
        next_number = resolve_next_free_receipt_number(last_used)
        return Response({
            "last_used_number": last_used,
            "next_number": next_number,
            "is_auto": bool(next_number),
        })


class OperatorReceiptNumberCheckView(APIView):
    """
    GET /api/fees/operator/receipt-counter/check/?receipt_number=...
    Validates format and checks case-insensitive uniqueness across existing receipts.
    """
    def get(self, request):
        raw = request.query_params.get("receipt_number") or ""
        cleaned, err = validate_receipt_number(raw)
        if err:
            return Response({"valid": False, "used": False, "error": err, "cleaned": cleaned})
        used = is_receipt_number_used(cleaned)
        return Response({
            "valid": not used,
            "used": used,
            "error": "Receipt number already used." if used else None,
            "cleaned": cleaned,
        })


def _parse_allocation_from_narration(narration):
    """Extract per-quarter FEE and PEN allocation lines from a saved JournalEntry narration."""
    if not narration:
        return []
    import re
    fee_alloc_map = {}
    pen_alloc_map = {}
    fm = re.search(r"\[FEE:([^\]]+)\]", narration)
    if fm:
        for part in fm.group(1).split(","):
            if "=" in part:
                qk, qv = part.split("=", 1)
                try:
                    fee_alloc_map[qk.strip().upper()] = Decimal(qv.strip())
                except Exception:
                    pass
    pm = re.search(r"\[PEN:([^\]]+)\]", narration)
    if pm:
        for part in pm.group(1).split(","):
            if "=" in part:
                qk, qv = part.split("=", 1)
                try:
                    pen_alloc_map[qk.strip().upper()] = Decimal(qv.strip())
                except Exception:
                    pass
    rows = []
    for qk in ("Q1", "Q2", "Q3", "Q4"):
        fv = fee_alloc_map.get(qk, Decimal("0.00"))
        pv = pen_alloc_map.get(qk, Decimal("0.00"))
        if fv > 0:
            rows.append({"quarter": qk, "label": f"{qk} Tuition", "amount": str(fv)})
        if pv > 0:
            rows.append({"quarter": qk, "label": f"{qk} Late Penalty", "amount": str(pv)})
    return rows


def _serialize_session_receipt(session, include_detail=False):
    """
    Build a receipt payload strictly from saved FeePaymentSession / receipt_snapshot data.
    Never recalculates dues or mutates stored amounts.
    """
    snap = session.receipt_snapshot if isinstance(session.receipt_snapshot, dict) else None
    if snap:
        student = session.student
        snap_school = snap.get("school_name")
        if snap_school not in (RECEIPT_SCHOOL_DEFAULT, RECEIPT_SCHOOL_ACADEMY):
            snap_class = snap.get("class_only") or snap.get("class_name") or ""
            snap_school = get_receipt_school_name(snap_class) if snap_class else RECEIPT_SCHOOL_DEFAULT
        base = {
            **snap,
            "school_name": snap_school,
            "class_only": snap.get("class_only") or (student.fee_class.name if (student and student.fee_class) else ""),
            "class_section": snap.get("class_section") or (student.fee_class.section if (student and student.fee_class) else ""),
            "session_id": str(session.session_id),
            "created_at": timezone.localtime(session.created_at).isoformat() if session.created_at else None,
            "has_snapshot": True,
            "is_archived_fallback": False,
        }
        return base

    student = session.student
    cls_str = (
        f"{student.fee_class.name} ({student.fee_class.section})"
        if (student and student.fee_class and student.fee_class.section)
        else (student.fee_class.name if (student and student.fee_class) else "General")
    )
    add_mob = _extract_additional_mobile(session.collected_by)
    ist_created = timezone.localtime(session.created_at) if session.created_at else None
    receipt_date_str = (
        session.journal_entry.date.strftime("%d-%b-%Y")
        if (session.journal_entry and session.journal_entry.date)
        else (ist_created.strftime("%d-%b-%Y %I:%M %p") if ist_created else "—")
    )
    fee_category = (
        f"Activity: {session.activity_fee.title}"
        if session.activity_fee
        else ("Activity Fee" if session.quarter == "ACTIVITY" else f"Tuition Fee ({session.quarter})")
    )
    mode = session.payment_mode or "CASH"

    payload = {
        "session_id": str(session.session_id),
        "receipt_number": session.receipt_number or "",
        "student_id": student.id if student else None,
        "student_name": student.student_name if student else "—",
        "admission_number": (student.admission_number or "") if student else "",
        "parent_name": (student.parent_name or "") if student else "",
        "class_name": cls_str,
        "class_only": student.fee_class.name if (student and student.fee_class) else "",
        "class_section": student.fee_class.section if (student and student.fee_class) else "",
        "whatsapp_number": add_mob or (student.whatsapp_number if student else "") or "",
        "quarter": session.quarter,
        "fee_category": fee_category,
        "payment_mode": mode,
        "amount_paid": str(session.amount),
        "discount_amount": str(session.discount_amount or Decimal("0.00")),
        "collected_by": (session.collected_by or "Fee Counter Operator").split("|")[0],
        "payer_name": getattr(session, "payer_name", None) or "",
        "note": session.note or "",
        "date": receipt_date_str,
        "created_at": ist_created.isoformat() if ist_created else None,
        "status": session.status,
        "has_snapshot": False,
        "is_archived_fallback": True,
    }
    if include_detail:
        narr = session.journal_entry.narration if session.journal_entry else ""
        payload.update({
            "school_name": RECEIPT_SCHOOL_DEFAULT,
            "base_due": None,
            "late_penalty": None,
            "remaining_penalty_balance": None,
            "tuition_balance": None,
            "new_due_balance": None,
            "total_due_with_late_fees": None,
            "activity_due": None,
            "payment_allocation": _parse_allocation_from_narration(narr),
            "cash_denominations": session.cash_denominations if mode == "CASH" else None,
        })
    return payload


class OperatorFeeReceiptsListView(APIView):
    """
    GET /api/fees/operator/receipts
    Read-only searchable/filterable archive of verified student fee receipts.
    """
    def get(self, request):
        from datetime import datetime, time as dt_time
        from zoneinfo import ZoneInfo

        academic_year = request.query_params.get("academic_year") or "2026-2027"
        search = (request.query_params.get("search") or "").strip()
        payment_mode = (request.query_params.get("payment_mode") or "ALL").strip().upper()
        date_from = (request.query_params.get("date_from") or "").strip()
        date_to = (request.query_params.get("date_to") or "").strip()

        try:
            page = max(1, int(request.query_params.get("page") or 1))
        except (TypeError, ValueError):
            page = 1
        try:
            page_size = min(200, max(1, int(request.query_params.get("page_size") or 50)))
        except (TypeError, ValueError):
            page_size = 50

        qs = (
            FeePaymentSession.objects.select_related(
                "student", "student__fee_class", "activity_fee", "journal_entry"
            )
            .filter(status="VERIFIED", academic_year=academic_year)
            .order_by("-created_at")
        )

        if payment_mode in ("CASH", "ONLINE"):
            qs = qs.filter(payment_mode=payment_mode)

        ist = ZoneInfo("Asia/Kolkata")
        min_start_ist = datetime(2026, 12, 1, 0, 0, 0, tzinfo=ist)
        today_end_ist = datetime.combine(timezone.localtime(timezone.now()).date(), dt_time.max, tzinfo=ist)
        qs = qs.filter(created_at__gte=min_start_ist, created_at__lte=today_end_ist)
        if date_from:
            try:
                d_from = datetime.strptime(date_from[:10], "%Y-%m-%d").date()
                qs = qs.filter(created_at__gte=datetime.combine(d_from, dt_time.min, tzinfo=ist))
            except ValueError:
                pass
        if date_to:
            try:
                d_to = datetime.strptime(date_to[:10], "%Y-%m-%d").date()
                qs = qs.filter(created_at__lte=datetime.combine(d_to, dt_time.max, tzinfo=ist))
            except ValueError:
                pass

        if search:
            qs = qs.filter(
                Q(receipt_number__icontains=search)
                | Q(student__student_name__icontains=search)
                | Q(student__admission_number__icontains=search)
                | Q(student__parent_name__icontains=search)
                | Q(student__whatsapp_number__icontains=search)
                | Q(parent_phone__icontains=search)
                | Q(collected_by__icontains=search)
            )

        agg = qs.aggregate(total_amount=Sum("amount"), total_count=Count("session_id"))
        total_count = agg.get("total_count") or 0
        total_amount = agg.get("total_amount") or Decimal("0.00")
        total_pages = max(1, (total_count + page_size - 1) // page_size)
        offset = (page - 1) * page_size
        rows = list(qs[offset:offset + page_size])

        return Response({
            "results": [_serialize_session_receipt(s, include_detail=False) for s in rows],
            "total_count": total_count,
            "total_amount": str(total_amount),
            "page": page,
            "page_size": page_size,
            "total_pages": total_pages,
            "academic_year": academic_year,
        })


class OperatorFeeReceiptDetailView(APIView):
    """
    GET /api/fees/operator/receipts/<uuid:session_id>
    Returns the frozen receipt_snapshot (or reconstructed archived copy without live due recalculation).
    """
    def get(self, request, session_id):
        session = (
            FeePaymentSession.objects.select_related(
                "student", "student__fee_class", "activity_fee", "journal_entry"
            )
            .filter(session_id=session_id, status="VERIFIED")
            .first()
        )
        if not session:
            return Response({"error": "Receipt not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(_serialize_session_receipt(session, include_detail=True))

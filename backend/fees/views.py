import io
import csv
import logging
import time
import uuid
from collections import defaultdict
from datetime import date as dt_date
import openpyxl
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.db.models import Sum, Count, Q
from django.db import transaction
from decimal import Decimal

from .models import (
    FeeClass, FeeStudent, FeeSlab, Account, JournalEntry, JournalItem,
    FeePaymentSession, ActivityFee, CashDrawerClosing, FeeStudentImportAudit
)
from .serializers import (
    FeeClassSerializer, FeeStudentSerializer, FeeSlabSerializer, AccountSerializer,
    JournalEntrySerializer, JournalItemSerializer, FeePaymentSessionSerializer,
    ActivityFeeSerializer, CashDrawerClosingSerializer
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
    sync_students_fees_due,
    delete_fee_students_safely,
    clear_fees_section_data,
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
        name = request.data.get("name", "").strip()
        section = request.data.get("section", "A").strip()
        desc = request.data.get("description", "").strip()

        if not name:
            return Response({"error": "Class name is required."}, status=status.HTTP_400_BAD_REQUEST)

        fc, created = FeeClass.objects.get_or_create(
            name=name,
            section=section,
            defaults={"description": desc}
        )
        return Response(FeeClassSerializer(fc).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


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

        qs = FeeStudent.objects.select_related("fee_class").order_by("student_name")
        if class_id:
            qs = qs.filter(fee_class_id=class_id)
        if search:
            s_term = search.strip()
            qs = qs.filter(
                Q(student_name__icontains=s_term) |
                Q(parent_name__icontains=s_term) |
                Q(whatsapp_number__icontains=s_term)
            )

        students = list(qs)
        slabs = FeeSlab.objects.filter(academic_year=academic_year, is_active=True).prefetch_related("classes")
        class_to_slab = {}
        for s in slabs:
            for c in s.classes.all():
                class_to_slab[c.id] = s.name

        # Compute separate activity due + real-time quarterly tuition due & penalty per student in bulk
        student_ids = [st.id for st in students]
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
                .values("student_id", "account__code", "journal_entry__quarter", "journal_entry__reference_type")
                .annotate(total_dr=Sum("debit"), total_cr=Sum("credit"))
            )
            for r in bulk_aggs:
                sid = r["student_id"]
                acc_code = r["account__code"] or ""
                q_code = r["journal_entry__quarter"]
                ref = r["journal_entry__reference_type"]
                dr = r["total_dr"] or Decimal("0.00")
                cr = r["total_cr"] or Decimal("0.00")

                if acc_code == "4030":
                    if ref in ("CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"):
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
                        tuition_paid_total_map[sid] = tuition_paid_total_map.get(sid, Decimal("0.00")) + cr
                        if q_code in ("Q1", "Q2", "Q3", "Q4"):
                            tuition_tagged_paid_map.setdefault(sid, {})[q_code] = tuition_tagged_paid_map.get(sid, {}).get(q_code, Decimal("0.00")) + cr

        extra_tagged_fees_map = _extract_per_quarter_tagged_fees(student_ids, academic_year)
        for sid, q_map in extra_tagged_fees_map.items():
            for q_code, amt in q_map.items():
                if amt > 0:
                    tuition_tagged_paid_map.setdefault(sid, {})[q_code] = tuition_tagged_paid_map.get(sid, {}).get(q_code, Decimal("0.00")) + amt

        applied_fee_by_student = {}
        open_bal_by_student = {}
        if student_ids:
            for arow in (
                FeeStudentImportAudit.objects.filter(student_id__in=student_ids)
                .order_by("student_id", "-id")
                .values("student_id", "new_data")
            ):
                sid = arow["student_id"]
                if sid in applied_fee_by_student:
                    continue
                nd = arow["new_data"] or {}
                if nd.get("applied_fee") is not None:
                    applied_fee_by_student[sid] = nd["applied_fee"]
                if nd.get("open_bal") is not None:
                    open_bal_by_student[sid] = nd["open_bal"]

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
        pen_paid_by_student = _extract_per_quarter_paid_penalties(student_ids, academic_year)
        late_paid_quarters_by_student = _get_late_paid_quarters_by_student(
            student_ids,
            academic_year,
            {cfg["quarter"]: cfg["cutoff"] for cfg in quarters_cfg},
            check_date,
            paid_penalties_by_student=pen_paid_by_student,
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
                is_commenced = (check_date >= cfg["start_date"])
                exp_q = st_q_map.get(q_code)
                dr_q = tuition_billed_map.get(st.id, {}).get(q_code)
                if is_transition_year and q_code in ("Q1", "Q2"):
                    q_default_billed[q_code] = Decimal("0.00")
                else:
                    q_default_billed[q_code] = dr_q if dr_q is not None else q_slab
                if exp_q is not None:
                    q_billed[q_code] = exp_q
                elif not is_commenced:
                    q_billed[q_code] = Decimal("0.00")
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
                is_commenced = (check_date >= cfg["start_date"])
                b_amt = q_billed[q_code]
                paid_q = alloc_tag[q_code]
                if paid_q < b_amt and unalloc > 0:
                    extra = min(b_amt - paid_q, unalloc)
                    paid_q += extra
                    unalloc -= extra
                due_q = max(Decimal("0.00"), b_amt - paid_q)
                q_due[q_code] = due_q
                q_paid[q_code] = paid_q
                q_due_display[q_code] = due_q if is_commenced else Decimal("0.00")
                total_base_due += due_q
                if is_commenced:
                    due_till_now += due_q
                if due_q > 0 and is_commenced and check_date > cfg["cutoff"]:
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
            applied_fee_val = applied_fee_by_student.get(st.id) or str(total_fee_val)
            open_bal_val = open_bal_by_student.get(st.id) or "0.00"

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
                "applied_fee": str(applied_fee_val),
                "received_fee": str(total_credits),
                "balance_due": str(due_till_now),
                "open_bal": str(open_bal_val),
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
                "total_paid": str(total_credits),
                "late_penalty": str(live_pen),
                "fees_due": str(due_till_now),
                "tuition_with_penalty_due": str(due_till_now + live_pen),
                "activity_due": str(act_due_val),
                "is_active": st.is_active,
                "created_at": st.created_at.strftime("%d-%b-%Y"),
            })

        return Response({
            "total_count": len(results),
            "students": results
        })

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


def _parse_fee_decimal(val):
    if val is None or val == "":
        return None
    s = str(val).strip().replace(",", "").replace("₹", "").replace("Rs.", "").replace("rs.", "").strip()
    if not s or s.lower() in ("none", "nan", "-"):
        return None
    try:
        return Decimal(s)
    except Exception:
        return None


def _normalize_header_key(col_val):
    import re
    if col_val is None:
        return ""
    return re.sub(r"[^a-z0-9]+", "_", str(col_val).strip().lower()).strip("_")


def _detect_header_and_rows(table_rows):
    """
    Supports both standard Row-1 headers AND school ERP exports like:
      Row 1: OutStandings
      Row 2: (blank)
      Row 3: Reg I.d | Student Name | Class | Father Name | Applied | Received | Balance | Open.Bal | Mobile
    """
    known_markers = {
        "student_name", "student", "name", "studentname", "full_name",
        "reg_i_d", "reg_id", "reg_no", "admission_number", "adm_no",
        "class", "class_name", "applied", "received", "balance", "open_bal",
        "mobile", "phone", "whatsapp_number", "quarter_1_fee", "q1_fee", "q1",
    }
    student_markers = {"student_name", "student", "name", "studentname", "full_name"}
    header_idx = 0
    for idx, row in enumerate(table_rows[:15]):
        norm_cells = [_normalize_header_key(c) for c in row]
        hits = {c for c in norm_cells if c in known_markers}
        if (hits & student_markers) and len(hits) >= 2:
            header_idx = idx
            break
    headers = [_normalize_header_key(c) for c in table_rows[header_idx][:60]]
    while headers and not headers[-1]:
        headers.pop()
    col_limit = len(headers)
    parsed_records = []
    for row in table_rows[header_idx + 1:]:
        trimmed = row[:col_limit]
        if not trimmed or not any(c is not None and (not isinstance(c, str) or c.strip() != "") for c in trimmed):
            continue
        row_dict = {}
        for col_idx, val in enumerate(trimmed):
            if headers[col_idx]:
                row_dict[headers[col_idx]] = val
        name_candidate = ""
        for nk in ("student_name", "student", "name", "studentname", "full_name"):
            if nk in row_dict and row_dict[nk] is not None:
                name_candidate = str(row_dict[nk]).strip().lower()
                break
        if name_candidate in ("total", "grand total", "totals", "summary"):
            continue
        parsed_records.append(row_dict)
    return parsed_records


def _normalize_raw_student_record(raw):
    norm_raw = {}
    for k, v in raw.items():
        if k is None:
            continue
        norm_raw[_normalize_header_key(k)] = v
        if isinstance(k, str):
            norm_raw.setdefault(k.strip().lower().replace(" ", "_"), v)

    def get_val(keys):
        for k in keys:
            if k in norm_raw and norm_raw[k] is not None:
                v = str(norm_raw[k]).strip()
                if v and v.lower() not in ("none", "nan"):
                    return v
        return ""

    student_name = get_val(["student_name", "student", "name", "studentname", "full_name"])
    parent_name = get_val(["parent_name", "parent", "father_name", "father", "guardian_name", "guardian"])
    cls_val = get_val(["class", "class_name", "grade", "standard", "class_sec"])
    sec_val = get_val(["section", "sec"])
    phone_val = get_val(["phone", "whatsapp_number", "whatsapp", "phone_number", "mobile", "mob", "contact"])
    admission_number = get_val(["admission_number", "adm_no", "admission_no", "adm", "admission", "reg_i_d", "reg_id", "reg_no", "registration_no", "sr_no"])

    q1_fee = _parse_fee_decimal(get_val(["quarter_1_fee", "quater_1_fee", "q1_fee", "q1", "quarter1_fee", "quater1_fee"]))
    q2_fee = _parse_fee_decimal(get_val(["quarter_2_fee", "quater_2_fee", "q2_fee", "q2", "quarter2_fee", "quater2_fee"]))
    q3_fee = _parse_fee_decimal(get_val(["quarter_3_fee", "quater_3_fee", "q3_fee", "q3", "quarter3_fee", "quater3_fee"]))
    q4_fee = _parse_fee_decimal(get_val(["quarter_4_fee", "quater_4_fee", "q4_fee", "q4", "quarter4_fee", "quater4_fee"]))
    total_fee = _parse_fee_decimal(get_val(["total_fee", "total_fees", "total"]))

    applied_fee = _parse_fee_decimal(get_val(["applied", "applied_fee", "applied_fees", "gross_fee", "billed"]))
    received_fee = _parse_fee_decimal(get_val(["received", "received_fee", "received_amount", "paid", "paid_amount"]))
    balance_fee = _parse_fee_decimal(get_val(["balance", "balance_fee", "balance_amount", "due", "pending", "outstanding"]))
    open_bal = _parse_fee_decimal(get_val(["open_bal", "openbal", "opening_balance", "opening_bal", "prev_balance", "arrears"]))

    has_explicit_quarters = any(v is not None for v in (q1_fee, q2_fee, q3_fee, q4_fee))
    if has_explicit_quarters:
        if total_fee is None:
            total_fee = sum((v or Decimal("0.00")) for v in (q1_fee, q2_fee, q3_fee, q4_fee))
    elif total_fee is not None and total_fee > 0:
        each = (total_fee / Decimal("4")).quantize(Decimal("0.01"))
        q1_fee = each
        q2_fee = each
        q3_fee = each
        q4_fee = total_fee - (each * 3)
    elif any(v is not None for v in (applied_fee, received_fee, balance_fee, open_bal)):
        open_v = open_bal or Decimal("0.00")
        rec_v = received_fee or Decimal("0.00")
        if balance_fee is not None:
            pending_v = max(Decimal("0.00"), balance_fee + open_v)
            effective_total = rec_v + pending_v
        else:
            effective_total = max(Decimal("0.00"), (applied_fee or Decimal("0.00")) + open_v)
        each = (effective_total / Decimal("4")).quantize(Decimal("0.01"))
        # Map active 2026-27 transition session balance into Q1..Q3 (with Q4=0.00) so current
        # OutStandings Balance displays immediately as Ledger Outstanding instead of being hidden in future Q4.
        q1_fee = each
        q2_fee = each
        q3_fee = max(Decimal("0.00"), effective_total - (each * 2))
        q4_fee = Decimal("0.00")
        total_fee = effective_total

    if cls_val and cls_val.endswith(".0"):
        cls_val = cls_val[:-2]

    if cls_val and not sec_val:
        import re as _re
        # Handle "B-LKG A (PEARL)", "3rd A (GLIMPSE)", "9TH A (INCREDIBLE)" cleanly without duplicating section
        m_tag = _re.match(r"^(.+?)\s+([A-Za-z])\s*\(([^)]+)\)$", cls_val)
        if m_tag:
            cls_val = f"{m_tag.group(1).strip()} ({m_tag.group(3).strip()})"
            sec_val = m_tag.group(2).strip()
        elif "-" in cls_val or "/" in cls_val:
            for sep in ("-", "/"):
                if sep in cls_val:
                    parts = cls_val.rsplit(sep, 1)
                    if len(parts) == 2 and len(parts[1].strip()) <= 2:
                        cls_val = parts[0].strip()
                        sec_val = parts[1].strip()
                        break
        elif " " in cls_val:
            parts = cls_val.rsplit(" ", 1)
            if len(parts) == 2 and len(parts[1].strip()) <= 2 and parts[0].strip():
                cls_val = parts[0].strip()
                sec_val = parts[1].strip()

    if not sec_val:
        sec_val = "A"
    sec_val = sec_val.upper()

    clean_phone = _normalize_phone(phone_val)

    return {
        "student_name": student_name,
        "parent_name": parent_name,
        "class_name": cls_val or "General",
        "section": sec_val,
        "phone": clean_phone,
        "admission_number": admission_number,
        "q1_fee": q1_fee,
        "q2_fee": q2_fee,
        "q3_fee": q3_fee,
        "q4_fee": q4_fee,
        "total_fee": total_fee,
        "applied_fee": applied_fee,
        "received_fee": received_fee,
        "balance_fee": balance_fee,
        "open_bal": open_bal,
        "_norm_raw": norm_raw,
    }


def _decode_text_bytes(raw_bytes):
    for enc in ["utf-8-sig", "utf-8", "utf-16", "latin-1", "cp1252"]:
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="ignore")


def _parse_delimited_rows(text):
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if not lines:
        return []
    sample = "\n".join(lines[:15])
    delimiter = "\t" if "\t" in sample else ","
    if delimiter == "," and ";" in sample and "," not in sample:
        delimiter = ";"
    return list(csv.reader(io.StringIO(text), delimiter=delimiter))


def _parse_html_table_rows(html_text):
    from html.parser import HTMLParser

    class _TableParser(HTMLParser):
        def __init__(self):
            super().__init__()
            self.rows = []
            self._cur_row = None
            self._in_cell = False
            self._cell_parts = []

        def handle_starttag(self, tag, attrs):
            t = tag.lower()
            if t == "tr":
                self._cur_row = []
            elif t in ("td", "th") and self._cur_row is not None:
                self._in_cell = True
                self._cell_parts = []

        def handle_data(self, data):
            if self._in_cell:
                self._cell_parts.append(data)

        def handle_endtag(self, tag):
            t = tag.lower()
            if t in ("td", "th") and self._in_cell:
                self._in_cell = False
                self._cur_row.append("".join(self._cell_parts).strip())
            elif t == "tr" and self._cur_row is not None:
                self.rows.append(self._cur_row)
                self._cur_row = None

    parser = _TableParser()
    parser.feed(html_text)
    return parser.rows


class ManagementFeeStudentImportView(APIView):
    """
    Management API: Bulk import FeeStudents from Excel (.xlsx, .xls, HTML .xls), CSV/TSV, or pasted Excel rows.
    100% isolated from marketing students.
    Auto-creates/links FeeClass and individual sub-ledger Account (1100-{id}) in COA.
    """
    def post(self, request):
        logger = logging.getLogger("school_whatsapp")
        t_start = time.monotonic()
        records = []
        uploaded_file = request.FILES.get("file")
        raw_text_input = request.data.get("raw_text") or request.data.get("pasted_text")

        if uploaded_file:
            filename = uploaded_file.name.lower()
            logger.info(f"[Fee Import] Starting bulk import for '{uploaded_file.name}' ({uploaded_file.size} bytes)")
            raw_bytes = uploaded_file.read()
            is_zip_xlsx = raw_bytes[:2] == b"PK"
            is_ole_xls = raw_bytes[:4] == b"\xd0\xcf\x11\xe0"
            head_lower = raw_bytes[:512].lstrip().lower()
            is_html = (b"<html" in head_lower or b"<table" in head_lower or b"<!doctype" in head_lower)

            if is_zip_xlsx or (filename.endswith(".xlsx") and not is_html and not is_ole_xls):
                try:
                    wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), data_only=True, read_only=True)
                    try:
                        sheet = wb.active
                        rows = []
                        empty_streak = 0
                        seen_data = False
                        for r in sheet.iter_rows(values_only=True, max_col=60):
                            if not r or not any(c is not None and (not isinstance(c, str) or c.strip() != "") for c in r):
                                if seen_data:
                                    empty_streak += 1
                                    if empty_streak >= 200:
                                        break
                                rows.append(())
                                continue
                            seen_data = True
                            empty_streak = 0
                            rows.append(r)
                    finally:
                        wb.close()
                    if rows:
                        records = _detect_header_and_rows(rows)
                except Exception as e:
                    return Response({"error": f"Failed to parse Excel (.xlsx) file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
            elif is_html:
                try:
                    html_rows = _parse_html_table_rows(_decode_text_bytes(raw_bytes))
                    if html_rows:
                        records = _detect_header_and_rows(html_rows)
                except Exception as e:
                    return Response({"error": f"Failed to parse HTML Excel file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
            elif is_ole_xls:
                try:
                    import pandas as pd
                    df = pd.read_excel(io.BytesIO(raw_bytes), header=None, dtype=object)
                    xls_rows = [tuple(None if pd.isna(v) else v for v in r) for r in df.itertuples(index=False, name=None)]
                    if xls_rows:
                        records = _detect_header_and_rows(xls_rows)
                except ImportError:
                    return Response(
                        {
                            "error": "This file is an older binary .xls (Excel 97-2003) format. "
                            "Please either save it as .xlsx/.csv in Excel OR copy the rows and use the Paste from Excel option."
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                except Exception as e:
                    return Response({"error": f"Failed to parse .xls file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
            else:
                try:
                    text = _decode_text_bytes(raw_bytes)
                    raw_delimited = _parse_delimited_rows(text)
                    if raw_delimited:
                        records = _detect_header_and_rows(raw_delimited)
                except Exception as e:
                    return Response({"error": f"Failed to parse CSV/TSV file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
        elif raw_text_input and str(raw_text_input).strip():
            logger.info("[Fee Import] Starting bulk import from pasted Excel/TSV text")
            raw_delimited = _parse_delimited_rows(str(raw_text_input))
            if raw_delimited:
                records = _detect_header_and_rows(raw_delimited)
        elif "students" in request.data:
            records = request.data.get("students", [])
        else:
            return Response({"error": "No file, pasted Excel rows, or student records provided."}, status=status.HTTP_400_BAD_REQUEST)

        if not records:
            return Response({"error": "No student rows found in the uploaded data."}, status=status.HTTP_400_BAD_REQUEST)

        logger.info(f"[Fee Import] Parsed {len(records)} rows in {time.monotonic() - t_start:.2f}s")

        # Validate all rows before saving any changes
        validation_errors = []
        validated_rows = []
        fee_keys_map = {
            "q1_fee": ["quarter_1_fee", "quater_1_fee", "q1_fee", "q1", "quarter1_fee", "quater1_fee"],
            "q2_fee": ["quarter_2_fee", "quater_2_fee", "q2_fee", "q2", "quarter2_fee", "quater2_fee"],
            "q3_fee": ["quarter_3_fee", "quater_3_fee", "q3_fee", "q3", "quarter3_fee", "quater3_fee"],
            "q4_fee": ["quarter_4_fee", "quater_4_fee", "q4_fee", "q4", "quarter4_fee", "quater4_fee"],
            "total_fee": ["total_fee", "total_fees", "total"],
            "applied_fee": ["applied", "applied_fee", "applied_fees", "gross_fee", "billed"],
            "received_fee": ["received", "received_fee", "received_amount", "paid", "paid_amount"],
            "balance_fee": ["balance", "balance_fee", "balance_amount", "due", "pending", "outstanding"],
            "open_bal": ["open_bal", "openbal", "opening_balance", "opening_bal", "prev_balance", "arrears"],
        }
        for row_idx, raw in enumerate(records, start=1):
            if not isinstance(raw, dict):
                validation_errors.append(f"Row {row_idx}: Invalid row format.")
                continue
            parsed = _normalize_raw_student_record(raw)
            if not parsed["student_name"]:
                validation_errors.append(f"Row {row_idx}: Missing required student_name.")
                continue
            norm_r = parsed.get("_norm_raw", {})
            for fk, aliases in fee_keys_map.items():
                raw_fee_val = None
                for ak in aliases:
                    if ak in norm_r and norm_r[ak] is not None and str(norm_r[ak]).strip() not in ("", "none", "nan", "None", "NaN", "-"):
                        raw_fee_val = norm_r[ak]
                        break
                if raw_fee_val is not None:
                    dec_val = _parse_fee_decimal(raw_fee_val)
                    if dec_val is None or dec_val < 0:
                        validation_errors.append(f"Row {row_idx} ({parsed['student_name']}): Invalid {fk} '{raw_fee_val}'.")
            validated_rows.append((parsed, raw))

        if validation_errors:
            return Response({
                "error": "Import validation failed. Fix the reported rows and try again.",
                "validation_errors": validation_errors[:25],
            }, status=status.HTTP_400_BAD_REQUEST)

        def _snapshot_student(student_obj, extra=None):
            snap = {
                "student_name": student_obj.student_name,
                "parent_name": student_obj.parent_name or "",
                "whatsapp_number": student_obj.whatsapp_number or "",
                "class_name": student_obj.fee_class.name if student_obj.fee_class else "",
                "section": student_obj.fee_class.section if student_obj.fee_class else "",
                "admission_number": student_obj.admission_number or "",
                "q1_fee": str(student_obj.q1_fee) if student_obj.q1_fee is not None else None,
                "q2_fee": str(student_obj.q2_fee) if student_obj.q2_fee is not None else None,
                "q3_fee": str(student_obj.q3_fee) if student_obj.q3_fee is not None else None,
                "q4_fee": str(student_obj.q4_fee) if student_obj.q4_fee is not None else None,
                "total_fee": str(student_obj.total_fee) if student_obj.total_fee is not None else None,
                "fees_due": str(student_obj.fees_due),
            }
            if extra:
                snap.update(extra)
            return snap

        import_batch_id = str(uuid.uuid4())
        source_filename = uploaded_file.name if uploaded_file else "json_payload"
        academic_year = request.data.get("academic_year") or request.query_params.get("academic_year") or "2026-2027"
        created_count = 0
        updated_count = 0
        duplicate_rows_merged = 0
        classes_created = 0

        with transaction.atomic():
            import_accounts = ensure_default_accounts()
            try:
                base_yr_int = int(str(academic_year)[:4])
            except (ValueError, TypeError):
                base_yr_int = 2026
            opening_credit_date = dt_date(base_yr_int, 4, 1)

            # 1. Preload FeeClasses once & bulk-create any missing classes from explicit Class cells
            class_map = {
                ((fc.name or "").strip().lower(), (fc.section or "").strip().lower()): fc
                for fc in FeeClass.objects.all()
            }
            missing_class_specs = {}
            for parsed, _raw in validated_rows:
                norm_r = parsed.get("_norm_raw", {})
                has_class_cell = any(
                    k in norm_r and norm_r[k] is not None and str(norm_r[k]).strip() not in ("", "none", "nan", "None", "NaN")
                    for k in ("class", "class_name", "grade", "standard", "class_sec")
                )
                parsed["_has_class_cell"] = has_class_cell
                cls_key = (parsed["class_name"].strip().lower(), parsed["section"].strip().lower())
                if has_class_cell and cls_key not in class_map and cls_key not in missing_class_specs:
                    missing_class_specs[cls_key] = FeeClass(
                        name=parsed["class_name"],
                        section=parsed["section"],
                        is_active=True,
                    )
            if missing_class_specs:
                created_classes = FeeClass.objects.bulk_create(list(missing_class_specs.values()), batch_size=200)
                classes_created += len(created_classes)
                for fc in FeeClass.objects.filter(name__in=[c.name for c in missing_class_specs.values()]):
                    class_map[((fc.name or "").strip().lower(), (fc.section or "").strip().lower())] = fc

            # 2. Preload all FeeStudents once into in-memory matching indices (eliminates N+1 lookups)
            by_adm = {}
            by_phone = defaultdict(list)
            by_name_cls = defaultdict(list)
            by_name_parent = defaultdict(list)

            def _index_student(st_obj):
                if st_obj.admission_number:
                    by_adm[st_obj.admission_number.strip().lower()] = st_obj
                if st_obj.whatsapp_number:
                    p = st_obj.whatsapp_number.strip()
                    for p_key in ({p, p[-10:]} if len(p) >= 10 else {p}):
                        if st_obj not in by_phone[p_key]:
                            by_phone[p_key].append(st_obj)
                if st_obj.student_name:
                    sname_k = st_obj.student_name.strip().lower()
                    if st_obj.fee_class_id and st_obj not in by_name_cls[(sname_k, st_obj.fee_class_id)]:
                        by_name_cls[(sname_k, st_obj.fee_class_id)].append(st_obj)
                    if st_obj.parent_name and st_obj not in by_name_parent[(sname_k, st_obj.parent_name.strip().lower())]:
                        by_name_parent[(sname_k, st_obj.parent_name.strip().lower())].append(st_obj)

            for existing_st in FeeStudent.objects.select_related("fee_class").all():
                _index_student(existing_st)

            seen_obj_ptrs = set()
            pending_creates = []
            pending_updates = {}
            # (st_obj, action, prev_snapshot)
            row_events = []
            target_received_by_ptr = {}

            for parsed, _raw in validated_rows:
                s_name = parsed["student_name"]
                c_name = parsed["class_name"]
                sec = parsed["section"]
                phone = parsed["phone"]
                p_name = parsed["parent_name"]
                adm_no = parsed["admission_number"]
                has_class_cell = parsed["_has_class_cell"]

                cls_key = (c_name.strip().lower(), sec.strip().lower())
                fee_cls = class_map.get(cls_key)

                def _adm_conflicts(cand):
                    return bool(
                        adm_no
                        and cand.admission_number
                        and cand.admission_number.strip().lower() != adm_no.strip().lower()
                    )

                # Match existing student: 1) admission_number, 2) whatsapp_number, 3) careful name fallback
                st = by_adm.get(adm_no.strip().lower()) if adm_no else None
                if not st and phone:
                    phone_candidates = {phone, phone[-10:]} if len(phone) >= 10 else {phone}
                    phone_matches = []
                    seen_pm_ptrs = set()
                    for pk in phone_candidates:
                        for m in by_phone.get(pk, []):
                            if id(m) not in seen_pm_ptrs and not _adm_conflicts(m):
                                seen_pm_ptrs.add(id(m))
                                phone_matches.append(m)
                    if len(phone_matches) == 1:
                        only_st = phone_matches[0]
                        if not s_name or only_st.student_name.strip().lower() == s_name.strip().lower():
                            st = only_st
                    elif len(phone_matches) > 1:
                        st = next(
                            (m for m in phone_matches if m.student_name.strip().lower() == s_name.strip().lower()),
                            None,
                        )
                if not st:
                    sname_k = s_name.strip().lower()
                    if fee_cls and fee_cls.id:
                        cls_cands = [m for m in by_name_cls.get((sname_k, fee_cls.id), []) if not _adm_conflicts(m)]
                        if len(cls_cands) == 1:
                            st = cls_cands[0]
                        elif len(cls_cands) > 1 and p_name:
                            st = next((m for m in cls_cands if (m.parent_name or "").strip().lower() == p_name.strip().lower()), None)
                    if not st and p_name:
                        par_cands = [m for m in by_name_parent.get((sname_k, p_name.strip().lower()), []) if not _adm_conflicts(m)]
                        if par_cands:
                            st = par_cands[0]

                if st is not None:
                    prev_snapshot = _snapshot_student(st)
                    is_dup_in_batch = id(st) in seen_obj_ptrs
                    st.student_name = s_name
                    if p_name:
                        st.parent_name = p_name
                    if phone:
                        st.whatsapp_number = phone
                    if has_class_cell and fee_cls:
                        st.fee_class = fee_cls
                    if adm_no:
                        st.admission_number = adm_no
                    # Do not overwrite existing quarter/total fees with blank cells
                    if parsed["q1_fee"] is not None:
                        st.q1_fee = parsed["q1_fee"]
                    if parsed["q2_fee"] is not None:
                        st.q2_fee = parsed["q2_fee"]
                    if parsed["q3_fee"] is not None:
                        st.q3_fee = parsed["q3_fee"]
                    if parsed["q4_fee"] is not None:
                        st.q4_fee = parsed["q4_fee"]
                    if parsed["total_fee"] is not None:
                        st.total_fee = parsed["total_fee"]
                    elif any(parsed[k] is not None for k in ("q1_fee", "q2_fee", "q3_fee", "q4_fee")):
                        q_vals = [st.q1_fee, st.q2_fee, st.q3_fee, st.q4_fee]
                        if any(v is not None for v in q_vals):
                            st.total_fee = sum((v or Decimal("0.00")) for v in q_vals)
                    _index_student(st)
                    if st.id is not None:
                        pending_updates[st.id] = st
                    if is_dup_in_batch:
                        duplicate_rows_merged += 1
                    else:
                        updated_count += 1
                    seen_obj_ptrs.add(id(st))
                    row_extra = {}
                    if parsed.get("applied_fee") is not None:
                        row_extra["applied_fee"] = str(parsed["applied_fee"])
                    if parsed.get("open_bal") is not None:
                        row_extra["open_bal"] = str(parsed["open_bal"])
                    row_events.append((st, "UPDATED", prev_snapshot, row_extra))
                else:
                    if not fee_cls:
                        fee_cls = FeeClass.objects.create(name=c_name, section=sec, is_active=True)
                        class_map[cls_key] = fee_cls
                        classes_created += 1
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
                    )
                    pending_creates.append(st)
                    _index_student(st)
                    created_count += 1
                    seen_obj_ptrs.add(id(st))
                    row_extra = {}
                    if parsed.get("applied_fee") is not None:
                        row_extra["applied_fee"] = str(parsed["applied_fee"])
                    if parsed.get("open_bal") is not None:
                        row_extra["open_bal"] = str(parsed["open_bal"])
                    row_events.append((st, "CREATED", {}, row_extra))

                if parsed.get("received_fee") is not None:
                    target_received_by_ptr[id(st)] = (st, parsed["received_fee"])

            # 3. Flush student creates & updates in bulk batches
            if pending_creates:
                FeeStudent.objects.bulk_create(pending_creates, batch_size=500)
            if pending_updates:
                FeeStudent.objects.bulk_update(
                    list(pending_updates.values()),
                    [
                        "student_name",
                        "parent_name",
                        "whatsapp_number",
                        "fee_class",
                        "admission_number",
                        "q1_fee",
                        "q2_fee",
                        "q3_fee",
                        "q4_fee",
                        "total_fee",
                    ],
                    batch_size=500,
                )

            # Unique touched FeeStudent instances (all now have .id populated)
            touched_by_id = {}
            for st_obj, _act, _prev, _extra in row_events:
                touched_by_id[st_obj.id] = st_obj
            touched_students = list(touched_by_id.values())

            # 4. Bulk ensure COA sub-ledger Accounts (1100-{id})
            code_to_st = {f"1100-{st.id}": st for st in touched_students}
            acc_by_code = {
                acc.code: acc
                for acc in Account.objects.filter(code__in=list(code_to_st.keys()))
            }
            missing_accounts = [
                Account(
                    code=code,
                    name=f"Receivable - {st.student_name} (#{st.id})",
                    account_type="ASSET",
                    student=st,
                    is_active=True,
                )
                for code, st in code_to_st.items()
                if code not in acc_by_code
            ]
            if missing_accounts:
                Account.objects.bulk_create(missing_accounts, batch_size=500)
                for acc in Account.objects.filter(code__in=[a.code for a in missing_accounts]):
                    acc_by_code[acc.code] = acc

            # 5. Bulk sync imported Received amounts (idempotent IMP-{yr}-{st.id} bank entries)
            if target_received_by_ptr:
                sync_targets = {st.id: (st, rec) for st, rec in target_received_by_ptr.values()}
                sync_sids = list(sync_targets.keys())
                imp_receipt_by_sid = {sid: f"IMP-{str(academic_year)[:4]}-{sid}" for sid in sync_sids}
                all_imp_receipts = list(imp_receipt_by_sid.values())

                existing_jes_by_rcpt = {
                    je.receipt_number: je
                    for je in JournalEntry.objects.filter(
                        academic_year=academic_year,
                        receipt_number__in=all_imp_receipts,
                    )
                }
                existing_je_ids = [je.id for je in existing_jes_by_rcpt.values()]
                items_by_je_id = defaultdict(list)
                if existing_je_ids:
                    for itm in JournalItem.objects.filter(journal_entry_id__in=existing_je_ids):
                        items_by_je_id[itm.journal_entry_id].append(itm)

                non_import_paid_by_sid = {
                    row["student_id"]: (row["total_cr"] or Decimal("0.00"))
                    for row in (
                        JournalItem.objects.filter(
                            student_id__in=sync_sids,
                            account__code__startswith="1100",
                            credit__gt=0,
                            journal_entry__academic_year=academic_year,
                            journal_entry__reference_type__in=["CASH_RECEIPT", "BANK_RECEIPT", "ANNUAL_DISCOUNT"],
                        )
                        .exclude(journal_entry__quarter="ACTIVITY")
                        .exclude(journal_entry__receipt_number__in=all_imp_receipts)
                        .values("student_id")
                        .annotate(total_cr=Sum("credit"))
                    )
                }

                bank_acc = import_accounts.get("1020") or import_accounts["1010"]
                prefix = f"JE-{str(academic_year)[:4]}-"
                last_entry = (
                    JournalEntry.objects.filter(entry_number__startswith=prefix)
                    .order_by("-entry_number")
                    .values_list("entry_number", flat=True)
                    .first()
                )
                if last_entry:
                    try:
                        next_je_num = int(last_entry.split("-")[-1]) + 1
                    except (ValueError, IndexError):
                        next_je_num = JournalEntry.objects.count() + 1
                else:
                    next_je_num = JournalEntry.objects.count() + 1

                jes_to_update = []
                items_to_update = []
                new_je_specs = []
                delete_je_ids = []
                delete_receipts = []
                needed_sessions_data = {}

                for sid, (st_obj, target_rec) in sync_targets.items():
                    imp_receipt = imp_receipt_by_sid[sid]
                    imp_je = existing_jes_by_rcpt.get(imp_receipt)
                    non_imp_paid = non_import_paid_by_sid.get(sid, Decimal("0.00"))
                    needed_imp = max(Decimal("0.00"), target_rec - non_imp_paid)
                    st_rec = acc_by_code[f"1100-{sid}"]

                    if needed_imp > 0:
                        narration_txt = (
                            f"Opening Received imported from sheet ({source_filename}) "
                            f"for {st_obj.student_name}"
                        )
                        if imp_je:
                            if imp_je.narration != narration_txt:
                                imp_je.narration = narration_txt
                                jes_to_update.append(imp_je)
                            for itm in items_by_je_id.get(imp_je.id, []):
                                if itm.account_id == bank_acc.id and itm.debit != needed_imp:
                                    itm.debit = needed_imp
                                    items_to_update.append(itm)
                                elif itm.account_id == st_rec.id and itm.credit != needed_imp:
                                    itm.credit = needed_imp
                                    items_to_update.append(itm)
                            needed_sessions_data[imp_receipt] = (st_obj, needed_imp, imp_je)
                        else:
                            entry_no = f"{prefix}{next_je_num:05d}"
                            next_je_num += 1
                            new_je = JournalEntry(
                                entry_number=entry_no,
                                date=opening_credit_date,
                                narration=narration_txt,
                                reference_type="BANK_RECEIPT",
                                academic_year=academic_year,
                                quarter="OTHER",
                                created_by="Excel Import",
                                receipt_number=imp_receipt,
                            )
                            new_je_specs.append((new_je, st_obj, st_rec, needed_imp, imp_receipt))
                    elif imp_je:
                        delete_receipts.append(imp_receipt)
                        delete_je_ids.append(imp_je.id)

                if delete_receipts:
                    FeePaymentSession.objects.filter(
                        academic_year=academic_year,
                        receipt_number__in=delete_receipts,
                    ).delete()
                if delete_je_ids:
                    JournalItem.objects.filter(journal_entry_id__in=delete_je_ids).delete()
                    JournalEntry.objects.filter(id__in=delete_je_ids).delete()

                if jes_to_update:
                    JournalEntry.objects.bulk_update(jes_to_update, ["narration"], batch_size=500)
                if items_to_update:
                    JournalItem.objects.bulk_update(items_to_update, ["debit", "credit"], batch_size=500)

                if new_je_specs:
                    JournalEntry.objects.bulk_create([x[0] for x in new_je_specs], batch_size=500)
                    created_je_by_entry_no = {
                        je.entry_number: je
                        for je in JournalEntry.objects.filter(
                            entry_number__in=[x[0].entry_number for x in new_je_specs]
                        )
                    }
                    new_items = []
                    for new_je_stub, st_obj, st_rec, needed_imp, imp_receipt in new_je_specs:
                        persisted_je = created_je_by_entry_no[new_je_stub.entry_number]
                        new_items.append(
                            JournalItem(
                                journal_entry=persisted_je,
                                account=bank_acc,
                                student=None,
                                debit=needed_imp,
                                credit=Decimal("0.00"),
                            )
                        )
                        new_items.append(
                            JournalItem(
                                journal_entry=persisted_je,
                                account=st_rec,
                                student=st_obj,
                                debit=Decimal("0.00"),
                                credit=needed_imp,
                            )
                        )
                        needed_sessions_data[imp_receipt] = (st_obj, needed_imp, persisted_je)
                    if new_items:
                        JournalItem.objects.bulk_create(new_items, batch_size=500)

                if needed_sessions_data:
                    existing_sessions = {
                        s.receipt_number: s
                        for s in FeePaymentSession.objects.filter(
                            academic_year=academic_year,
                            receipt_number__in=list(needed_sessions_data.keys()),
                        )
                    }
                    now_ts = timezone.now()
                    sessions_to_update = []
                    sessions_to_create = []
                    collected_tag = f"Excel Import|DATE:{opening_credit_date.strftime('%Y-%m-%d')}|WAIVE:1|OFFLINE"

                    for rcpt, (st_obj, needed_imp, persisted_je) in needed_sessions_data.items():
                        sess = existing_sessions.get(rcpt)
                        if sess:
                            sess.student = st_obj
                            sess.amount = needed_imp
                            sess.gross_amount = needed_imp
                            sess.discount_amount = Decimal("0.00")
                            sess.payment_mode = "ONLINE"
                            sess.otp_code = "IMPORT"
                            sess.parent_phone = st_obj.whatsapp_number or ""
                            sess.quarter = "OTHER"
                            sess.otp_expires_at = now_ts
                            sess.collected_by = collected_tag
                            sess.status = "VERIFIED"
                            sess.journal_entry = persisted_je
                            sessions_to_update.append(sess)
                        else:
                            sessions_to_create.append(
                                FeePaymentSession(
                                    receipt_number=rcpt,
                                    academic_year=academic_year,
                                    student=st_obj,
                                    amount=needed_imp,
                                    gross_amount=needed_imp,
                                    discount_amount=Decimal("0.00"),
                                    payment_mode="ONLINE",
                                    otp_code="IMPORT",
                                    parent_phone=st_obj.whatsapp_number or "",
                                    quarter="OTHER",
                                    otp_expires_at=now_ts,
                                    collected_by=collected_tag,
                                    status="VERIFIED",
                                    journal_entry=persisted_je,
                                )
                            )
                    if sessions_to_update:
                        FeePaymentSession.objects.bulk_update(
                            sessions_to_update,
                            [
                                "student",
                                "amount",
                                "gross_amount",
                                "discount_amount",
                                "payment_mode",
                                "otp_code",
                                "parent_phone",
                                "quarter",
                                "otp_expires_at",
                                "collected_by",
                                "status",
                                "journal_entry",
                            ],
                            batch_size=500,
                        )
                    if sessions_to_create:
                        FeePaymentSession.objects.bulk_create(sessions_to_create, batch_size=500)

            # 6. Bulk sync fees_due across all students (3 queries total) & bulk save import audit trail
            sync_students_fees_due(academic_year=academic_year)
            due_map = {
                row["id"]: row["fees_due"]
                for row in FeeStudent.objects.filter(id__in=list(touched_by_id.keys())).values("id", "fees_due")
            }
            for st_id, st_obj in touched_by_id.items():
                if st_id in due_map:
                    st_obj.fees_due = due_map[st_id]

            audit_rows = [
                FeeStudentImportAudit(
                    student=st_obj,
                    import_batch_id=import_batch_id,
                    source_filename=source_filename,
                    action=action,
                    previous_data=prev_snapshot,
                    new_data=_snapshot_student(st_obj, extra=row_extra),
                )
                for st_obj, action, prev_snapshot, row_extra in row_events
            ]
            if audit_rows:
                FeeStudentImportAudit.objects.bulk_create(audit_rows, batch_size=500)

        logger.info(
            f"[Fee Import] Completed '{source_filename}': {created_count} created, {updated_count} updated "
            f"in {time.monotonic() - t_start:.2f}s"
        )

        return Response({
            "success": True,
            "import_batch_id": import_batch_id,
            "created_count": created_count,
            "updated_count": updated_count,
            "duplicate_rows_merged": duplicate_rows_merged,
            "total_processed": created_count + updated_count,
            "classes_created": classes_created,
            "message": f"Successfully processed {created_count + updated_count} student(s) ({created_count} added, {updated_count} updated)."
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
        if "whatsapp_number" in data and str(data.get("whatsapp_number") or "").strip():
            student.whatsapp_number = _normalize_phone(data.get("whatsapp_number")) or str(data.get("whatsapp_number")).strip()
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
                    paid_amount = Decimal(str(current_item.get("paid", "0.00"))) if current_item else Decimal("0.00")
                    is_commenced = bool(current_item and current_item.get("is_commenced", False))
                    # The form edits remaining due. Convert it back to a billed
                    # amount so existing receipts are not deducted a second time.
                    setattr(student, field, due_value + paid_amount if is_commenced else due_value)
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
            else:
                student.total_fee = None

        student.save()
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
        aggs = JournalItem.objects.filter(
            journal_entry__academic_year=academic_year
        ).values("account_id").annotate(
            total_dr=Sum("debit"),
            total_cr=Sum("credit"),
            txn_count=Count("id")
        )
        agg_map = {row["account_id"]: row for row in aggs}

        # Check active late fee penalties from defaulters engine
        defaulters_data = get_all_students_quarterly_defaulters(academic_year=academic_year, only_late=True)
        active_late_penalties = Decimal(str(defaulters_data.get("total_penalties") or defaulters_data.get("total_late_penalties") or "0.00"))
        overdue_cnt = defaulters_data.get("overdue_students_count", 0)

        student_penalty_map = {}
        for s_row in (defaulters_data.get("defaulters") or defaulters_data.get("students") or []):
            p_val = Decimal(str(s_row.get("late_penalty", "0.00")))
            if p_val > 0:
                student_penalty_map[s_row["student_id"]] = p_val

        # Direct database roll-up for control accounts across all sub-ledgers
        ctrl_aggs = {
            "1010": JournalItem.objects.filter(journal_entry__academic_year=academic_year, account__code__startswith="1010").aggregate(dr=Sum("debit"), cr=Sum("credit"), cnt=Count("id")),
            "1020": JournalItem.objects.filter(journal_entry__academic_year=academic_year, account__code__startswith="1020").aggregate(dr=Sum("debit"), cr=Sum("credit"), cnt=Count("id")),
            "1100": JournalItem.objects.filter(journal_entry__academic_year=academic_year, account__code__startswith="1100").aggregate(dr=Sum("debit"), cr=Sum("credit"), cnt=Count("id")),
            "4010": JournalItem.objects.filter(journal_entry__academic_year=academic_year, account__code__startswith="4010").aggregate(dr=Sum("debit"), cr=Sum("credit"), cnt=Count("id")),
            "4030": JournalItem.objects.filter(journal_entry__academic_year=academic_year, account__code__startswith="4030").aggregate(dr=Sum("debit"), cr=Sum("credit"), cnt=Count("id")),
        }

        results = []
        for acc in accounts:
            row = agg_map.get(acc.id, {})
            dr = row.get("total_dr") or Decimal("0.00")
            cr = row.get("total_cr") or Decimal("0.00")
            tx_count = row.get("txn_count") or 0

            # Master Control Account Roll-up
            if acc.code in ctrl_aggs:
                c_item = ctrl_aggs[acc.code]
                c_dr = c_item["dr"] or Decimal("0.00")
                c_cr = c_item["cr"] or Decimal("0.00")
                c_tx = c_item["cnt"] or 0
                if c_tx > 0:
                    dr = c_dr
                    cr = c_cr
                    tx_count = c_tx

            # Roll up active late fee penalties into 4030 if no explicit journal entries exist
            if acc.code == "4030" and tx_count == 0 and active_late_penalties > 0:
                dr = Decimal("0.00")
                cr = active_late_penalties
                tx_count = overdue_cnt

            # Normal balance: ASSET/EXPENSE = Dr - Cr; LIABILITY/EQUITY/INCOME = Cr - Dr
            if acc.account_type in ("ASSET", "EXPENSE"):
                net = dr - cr
            else:
                net = cr - dr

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
                "created_at": acc.created_at.strftime("%d-%b-%Y")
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

        if account.code == "1100":
            items_qs = JournalItem.objects.filter(
                Q(account=account) | Q(account__code__startswith="1100-"),
                journal_entry__academic_year=academic_year
            ).select_related("journal_entry", "student", "student__fee_class").prefetch_related("journal_entry__payment_session__student__fee_class").order_by("journal_entry__date", "id")
        else:
            items_qs = JournalItem.objects.filter(
                account=account,
                journal_entry__academic_year=academic_year
            ).select_related("journal_entry", "student", "student__fee_class").prefetch_related("journal_entry__payment_session__student__fee_class").order_by("journal_entry__date", "id")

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
        running_bal = Decimal("0.00")
        entries = []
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
                "running_balance": str(running_bal),
            })

        # Roll up active late fee penalties for 4030 detail view
        if account.code == "4030" and total_count == 0:
            defaulters_data = get_all_students_quarterly_defaulters(academic_year=academic_year, only_late=True)
            active_late_penalties = Decimal(str(defaulters_data.get("total_penalties") or defaulters_data.get("total_late_penalties") or "0.00"))
            if active_late_penalties > 0:
                total_cr = active_late_penalties
                net_balance = active_late_penalties
                total_count = defaulters_data.get("overdue_students_count", 0)
                running_bal = Decimal("0.00")
                entries = []
                for s_item in (defaulters_data.get("defaulters") or defaulters_data.get("students") or []):
                    p_amt = Decimal(str(s_item.get("late_penalty", "0.00")))
                    if p_amt <= 0:
                        continue
                    running_bal += p_amt
                    yr_tag = academic_year[:4] if academic_year else str(timezone.localdate().year)
                    q_label = s_item.get("quarter_name") or s_item.get("quarter") or "Overdue"
                    entries.append({
                        "id": f"penalty-{s_item['student_id']}",
                        "journal_entry_id": None,
                        "entry_number": f"PEN-{yr_tag}-{s_item['student_id']:04d}",
                        "date": s_item.get("cutoff_date") or timezone.localdate().strftime("%d-%b-%Y"),
                        "time": "11:59 PM",
                        "narration": f"{q_label} Late Fee Penalty ({s_item.get('penalty_reason', 'Past 10th cutoff')})",
                        "reference_type": "LATE_FEE_PENALTY",
                        "receipt_number": "",
                        "student_id": s_item["student_id"],
                        "student_name": s_item["student_name"],
                        "class_name": s_item.get("class_name", ""),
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
            return Response({
                "account": account_info,
                "pagination": {
                    "page": p,
                    "page_size": ps,
                    "total_pages": max(1, math.ceil(total_count / ps)),
                    "total_count": total_count,
                },
                "entries": paginated_entries
            })

        return Response({
            "account": account_info,
            "pagination": {
                "page": 1,
                "page_size": total_count,
                "total_pages": 1,
                "total_count": total_count,
            },
            "entries": entries
        })


class ManagementFeeSlabListCreateView(APIView):
    """
    Management API: List all fee slabs or create a new class slab.
    Enables setting and revising yearly fees (increase/decrease).
    """
    def get(self, request):
        academic_year = request.query_params.get("academic_year", "2026-2027")
        slabs = FeeSlab.objects.filter(academic_year=academic_year).prefetch_related("classes")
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

        qs = JournalEntry.objects.filter(academic_year=academic_year).prefetch_related("items", "items__account", "items__student")
        if ref_type:
            qs = qs.filter(reference_type=ref_type)
        if student_id:
            qs = qs.filter(items__student_id=student_id).distinct()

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


class OperatorSendCashPaymentOTPView(APIView):
    """
    Operator API: Step 1 of Cash Collection.
    Initiates cash transaction -> Generates 6-digit OTP -> Dispatches via WhatsApp Template.
    Supports actual offline payment_date and waive_penalty for transition period flexibility.
    """
    def post(self, request):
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
            )

            # Local Indian Standard Time (IST) formatting
            ist_now = timezone.localtime(timezone.now())
            ist_date_str = ist_now.strftime("%d-%b-%Y %I:%M %p")

            whatsapp_err = None
            try:
                from asgiref.sync import async_to_sync
                from api.models import MessageLog
                amt_str = str(int(amount_dec) if amount_dec % 1 == 0 else amount_dec)
                # Official approved Meta utility template for cash payment processing OTP
                # {{1}} = Amount, {{2}} = Student Name, {{3}} = OTP / Transaction Ref
                target_otp_template = "fee_payment_update_v1"
                res = async_to_sync(whatsapp_service.send_template_message)(
                    recipient_number=student.whatsapp_number,
                    template_name=target_otp_template,
                    language_code="en_US",
                    parameters=[amt_str, student.student_name, str(session.otp_code)]
                )
                succ = res.get("success", False)
                wamid = res.get("message_id")
                if not succ:
                    whatsapp_err = res.get("error", "Failed to dispatch WhatsApp template.")
                    logger.warning(f"[Fee OTP] Template {target_otp_template} dispatch failed: {whatsapp_err}")
                else:
                    logger.info(f"[Fee OTP] Successfully sent OTP template {target_otp_template} to {student.whatsapp_number} (wamid: {wamid})")

                # Record in MessageLog
                try:
                    MessageLog.objects.create(
                        recipient_number=student.whatsapp_number,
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

        if not receipt_number:
            return Response({"error": "receipt_number is required."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            session, receipt_number = verify_counter_payment_otp_and_commit(
                session_id=session_id,
                input_otp=input_otp,
                operator_name=operator_name,
                payment_date=payment_date,
                waive_penalty=waive_penalty,
                payment_mode=payment_mode,
                note=note,
                receipt_number=receipt_number,
                cash_denominations=cash_denominations,
            )

            student = session.student
            date_obj = None
            if payment_date:
                try:
                    from datetime import datetime
                    date_obj = datetime.strptime(str(payment_date).strip()[:10], "%Y-%m-%d").date()
                except Exception:
                    pass
            elif session.journal_entry and session.journal_entry.date:
                date_obj = session.journal_entry.date

            breakdown = get_student_quarterly_fee_breakdown(
                student.id,
                academic_year=session.academic_year,
                as_of_date=date_obj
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
            receipt_date_str = session.journal_entry.date.strftime("%d-%b-%Y") if (session.journal_entry and session.journal_entry.date) else ist_now.strftime("%d-%b-%Y %I:%M %p")

            try:
                from asgiref.sync import async_to_sync
                from api.models import MessageLog
                paid_str = str(int(session.amount) if session.amount % 1 == 0 else session.amount)
                rem_str = str(int(total_due_with_late_fees) if total_due_with_late_fees % 1 == 0 else total_due_with_late_fees)

                # Approved Meta utility template for official cash receipt confirmation
                # {{1}} = Amount, {{2}} = Student Name, {{3}} = Receipt No, {{4}} = Updated Balance
                target_receipt_template = "fee_receipt_confirmation_v1"
                res = async_to_sync(whatsapp_service.send_template_message)(
                    recipient_number=student.whatsapp_number,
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
                    logger.warning(f"[Fee Receipt] Template {target_receipt_template} dispatch failed ({res.get('error')})")
                else:
                    logger.info(f"[Fee Receipt] Successfully sent receipt via template {target_receipt_template} to {student.whatsapp_number} (wamid: {wamid})")

                # Record in MessageLog
                try:
                    MessageLog.objects.create(
                        recipient_number=student.whatsapp_number,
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
            return Response({
                "message": "Payment verified and recorded in Double-Entry Ledger successfully!",
                "receipt_number": receipt_number,
                "student_id": student.id,
                "student_name": student.student_name,
                "parent_name": student.parent_name or "",
                "class_name": cls_str,
                "whatsapp_number": student.whatsapp_number or "",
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
                "note": session.note or "",
                "cash_denominations": session.cash_denominations if (session.payment_mode or "CASH") == "CASH" else None,
                "date": receipt_date_str,
                "status": "VERIFIED"
            })

        except ValueError as val_err:
            return Response({"error": str(val_err)}, status=status.HTTP_400_BAD_REQUEST)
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
                q_code = q["quarter"]
                is_commenced = q.get("is_commenced", False)
                has_explicit_q = getattr(student, f"{q_code.lower()}_fee", None) is not None
                if q_billed > 0 and (is_commenced or q_paid > 0):
                    commenced_billed_sum += q_billed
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
                        "debit": q_billed,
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
                        "sort_key": ist_time - timezone.timedelta(seconds=2),
                        "date": ist_time.strftime("%d-%b-%Y"),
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

                events.append({
                    "sort_key": ist_time,
                    "date": ist_time.strftime("%d-%b-%Y"),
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
                    "status": "VERIFIED (WhatsApp OTP)"
                })

                if sess.discount_amount and sess.discount_amount > 0:
                    events.append({
                        "sort_key": ist_time + timezone.timedelta(seconds=1),
                        "date": ist_time.strftime("%d-%b-%Y"),
                        "time": ist_time.strftime("%I:%M %p"),
                        "quarter": sess.quarter,
                        "particulars": "10% Upfront Annual Advance Discount (4090)",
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
        try:
            result = clear_fees_section_data(
                section=section,
                academic_year=academic_year,
                student_id=student_id,
            )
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

from datetime import datetime
from decimal import Decimal, InvalidOperation
import math

from django.db import transaction
from django.db.models import Sum, Q
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import MentorPayment

VALID_DENOMINATIONS = (500, 200, 100, 50, 20, 10, 5, 2, 1)


def _compute_denom_sum(counts_dict):
    if not isinstance(counts_dict, dict):
        return Decimal("0.00")
    total = Decimal("0.00")
    for d in VALID_DENOMINATIONS:
        raw = counts_dict.get(str(d), counts_dict.get(d, 0))
        try:
            qty = int(raw or 0)
        except (ValueError, TypeError):
            raise ValueError(f"Invalid count for ₹{d} denomination.")
        if qty < 0:
            raise ValueError(f"Negative count not allowed for ₹{d} denomination.")
        total += Decimal(d) * qty
    return total


def _serialize_mentor_payment(p):
    return {
        "id": p.id,
        "receipt_number": p.receipt_number,
        "mentor_name": p.mentor_name,
        "mobile_number": p.mobile_number,
        "amount": str(p.amount),
        "payment_mode": p.payment_mode,
        "note": p.note or "",
        "reference_number": p.reference_number or "",
        "payment_date": p.payment_date.strftime("%Y-%m-%d"),
        "date": p.payment_date.strftime("%d-%b-%Y"),
        "cash_denominations": p.cash_denominations if p.payment_mode == "CASH" else None,
        "created_at": timezone.localtime(p.created_at).strftime("%d-%b-%Y %I:%M %p"),
    }


class MentorPaymentListCreateView(APIView):
    """
    GET /api/mentor/payments/ — List mentor payments with search, mode, date & mentor filters + totals.
    POST /api/mentor/payments/ — Validate & save a mentor payment with sequential MR-YYYY-NNNNN receipt.
    """

    def get(self, request):
        search = (request.query_params.get("search") or "").strip()
        mentor_name = (request.query_params.get("mentor_name") or "").strip()
        mode = (request.query_params.get("payment_mode") or "ALL").strip().upper()
        date_from = (request.query_params.get("date_from") or "").strip()
        date_to = (request.query_params.get("date_to") or "").strip()
        page = request.query_params.get("page", 1)
        page_size = request.query_params.get("page_size", 25)

        qs = MentorPayment.objects.all().order_by("-payment_date", "-id")
        if search:
            qs = qs.filter(
                Q(mentor_name__icontains=search)
                | Q(mobile_number__icontains=search)
                | Q(receipt_number__icontains=search)
                | Q(note__icontains=search)
                | Q(reference_number__icontains=search)
            )
        if mentor_name:
            qs = qs.filter(mentor_name__iexact=mentor_name)
        if mode in ("CASH", "ONLINE"):
            qs = qs.filter(payment_mode=mode)
        if date_from:
            try:
                df = datetime.strptime(date_from[:10], "%Y-%m-%d").date()
                qs = qs.filter(payment_date__gte=df)
            except ValueError:
                pass
        if date_to:
            try:
                dt = datetime.strptime(date_to[:10], "%Y-%m-%d").date()
                qs = qs.filter(payment_date__lte=dt)
            except ValueError:
                pass

        total_received = qs.aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
        cash_total = qs.filter(payment_mode="CASH").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
        online_total = qs.filter(payment_mode="ONLINE").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
        total_count = qs.count()

        try:
            p = max(1, int(page))
            ps = max(1, min(100, int(page_size)))
        except (ValueError, TypeError):
            p, ps = 1, 25

        total_pages = max(1, math.ceil(total_count / ps))
        start = (p - 1) * ps
        items = [_serialize_mentor_payment(obj) for obj in qs[start : start + ps]]

        return Response({
            "payments": items,
            "summary": {
                "total_received": str(total_received),
                "cash_total": str(cash_total),
                "online_total": str(online_total),
                "count": total_count,
            },
            "pagination": {
                "page": p,
                "page_size": ps,
                "total_pages": total_pages,
                "total_count": total_count,
            },
        })

    def post(self, request):
        mentor_name = (request.data.get("mentor_name") or "").strip()
        if not mentor_name:
            return Response({"error": "Mentor name is required."}, status=status.HTTP_400_BAD_REQUEST)

        raw_amount = request.data.get("amount")
        try:
            amount = Decimal(str(raw_amount))
        except (InvalidOperation, TypeError, ValueError):
            return Response({"error": "Valid payment amount is required."}, status=status.HTTP_400_BAD_REQUEST)
        if amount <= 0:
            return Response({"error": "Amount must be greater than zero."}, status=status.HTTP_400_BAD_REQUEST)

        mode = (request.data.get("payment_mode") or "CASH").strip().upper()
        if mode not in ("CASH", "ONLINE"):
            return Response({"error": "Payment mode must be CASH or ONLINE."}, status=status.HTTP_400_BAD_REQUEST)

        note = (request.data.get("note") or "").strip()
        mobile_number = (request.data.get("mobile_number")).strip()
        reference_number = (request.data.get("reference_number") or "").strip() if mode == "ONLINE" else ""

        payment_date_str = (request.data.get("payment_date") or "").strip()
        if payment_date_str:
            try:
                payment_date = datetime.strptime(payment_date_str[:10], "%Y-%m-%d").date()
            except ValueError:
                return Response({"error": "Invalid payment_date format (expected YYYY-MM-DD)."}, status=status.HTTP_400_BAD_REQUEST)
        else:
            payment_date = timezone.localdate()

        cash_denominations = None
        if mode == "CASH":
            denoms = request.data.get("cash_denominations")
            if not isinstance(denoms, dict):
                return Response({"error": "Cash denomination details are required for Cash payments."}, status=status.HTTP_400_BAD_REQUEST)
            try:
                rec_total = _compute_denom_sum(denoms.get("received"))
                ret_total = _compute_denom_sum(denoms.get("returned") or {})
            except ValueError as err:
                return Response({"error": str(err)}, status=status.HTTP_400_BAD_REQUEST)

            if rec_total < amount:
                return Response(
                    {"error": f"Cash received (₹{rec_total}) cannot be less than amount (₹{amount})."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            expected_return = (rec_total - amount).quantize(Decimal("0.01"))
            if abs(ret_total - expected_return) > Decimal("0.01"):
                return Response(
                    {"error": f"Cash returned (₹{ret_total}) must equal ₹{expected_return}."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            cash_denominations = {
                "received": denoms.get("received") or {},
                "total_received": float(rec_total),
                "returned": (denoms.get("returned") or {}) if ret_total > 0 else {},
                "total_returned": float(ret_total),
                "amount_paid": float(amount),
            }

        with transaction.atomic():
            yr = payment_date.year
            prefix = f"MR-{yr}-"
            last = (
                MentorPayment.objects.select_for_update()
                .filter(receipt_number__startswith=prefix)
                .order_by("-id")
                .first()
            )
            next_seq = 1
            if last:
                try:
                    next_seq = int(last.receipt_number.split("-")[-1]) + 1
                except (ValueError, IndexError):
                    next_seq = MentorPayment.objects.count() + 1
            receipt_number = f"{prefix}{next_seq:05d}"

            payment = MentorPayment.objects.create(
                receipt_number=receipt_number,
                mentor_name=mentor_name,
                mobile_number=mobile_number,
                amount=amount,
                payment_mode=mode,
                note=note,
                reference_number=reference_number,
                payment_date=payment_date,
                cash_denominations=cash_denominations,
            )

        return Response(_serialize_mentor_payment(payment), status=status.HTTP_201_CREATED)


class MentorNamesListView(APIView):
    """GET /api/mentor/names/ — Distinct previously used mentor names for suggestions."""

    def get(self, request):
        names = list(
            MentorPayment.objects.values_list("mentor_name", flat=True)
            .distinct()
            .order_by("mentor_name")
        )
        return Response({"names": names})

from datetime import datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import Sum

from .models import MentorPayment

IST = ZoneInfo("Asia/Kolkata")


def get_mentor_day_totals(check_date, closing_updated_at=None):
    """
    Read-only helper for Day-End Cash Drawer Closing.
    Counts MentorPayment records strictly by the IST (Asia/Kolkata) calendar
    day of `created_at` (when the payment was saved), NOT `payment_date`.
    Never writes or modifies any mentor data.
    """
    if isinstance(check_date, str):
        check_date = datetime.strptime(check_date[:10], "%Y-%m-%d").date()

    day_start_ist = datetime.combine(check_date, time.min, tzinfo=IST)
    day_end_ist = day_start_ist + timedelta(days=1)

    day_qs = MentorPayment.objects.filter(
        created_at__gte=day_start_ist,
        created_at__lt=day_end_ist,
    )

    cash_today = day_qs.filter(payment_mode="CASH").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
    online_today = day_qs.filter(payment_mode="ONLINE").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")

    cumulative_cash = (
        MentorPayment.objects.filter(
            created_at__lt=day_end_ist,
            payment_mode="CASH",
        ).aggregate(s=Sum("amount"))["s"]
        or Decimal("0.00")
    )

    post_closing_total = Decimal("0.00")
    post_closing_cash = Decimal("0.00")
    post_closing_online = Decimal("0.00")
    if closing_updated_at is not None:
        post_qs = day_qs.filter(created_at__gt=closing_updated_at)
        post_closing_total = post_qs.aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
        post_closing_cash = post_qs.filter(payment_mode="CASH").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")
        post_closing_online = post_qs.filter(payment_mode="ONLINE").aggregate(s=Sum("amount"))["s"] or Decimal("0.00")

    return {
        "cash_today": cash_today,
        "online_today": online_today,
        "cumulative_cash": cumulative_cash,
        "post_closing_total": post_closing_total,
        "post_closing_cash": post_closing_cash,
        "post_closing_online": post_closing_online,
    }

from django.db import models


class MentorPayment(models.Model):
    """
    Isolated Mentor Payment record.
    Never posts to Student Fee Ledger, Fees Receivable, or Day-End Drawer Closing.
    """
    MODE_CHOICES = [
        ("CASH", "Cash"),
        ("ONLINE", "Online / UPI / Bank"),
    ]

    receipt_number = models.CharField(max_length=40, unique=True, db_index=True)
    mentor_name = models.CharField(max_length=150, db_index=True)
    mobile_number = models.CharField(max_length=20, db_index=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    payment_mode = models.CharField(max_length=20, choices=MODE_CHOICES, default="CASH")
    note = models.TextField(blank=True, default="")
    reference_number = models.CharField(max_length=120, blank=True, default="")
    payment_date = models.DateField(db_index=True)
    cash_denominations = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "mentor_payments"
        ordering = ["-payment_date", "-id"]

    def __str__(self):
        return f"{self.receipt_number} - {self.mentor_name} (₹{self.amount})"

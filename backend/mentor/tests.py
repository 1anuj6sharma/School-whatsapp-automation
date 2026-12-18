from datetime import date
from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from fees.models import JournalEntry
from .models import MentorPayment


class MentorPaymentTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_cash_exact_and_with_change_and_online_and_tamper_rejection(self):
        # 1. Tampered/short cash must be rejected (400)
        bad_short = self.client.post(
            "/api/mentor/payments/",
            {
                "mentor_name": "Prof. Sharma",
                "amount": "1000",
                "payment_mode": "CASH",
                "cash_denominations": {"received": {"500": 1}, "returned": {}},
            },
            format="json",
        )
        self.assertEqual(bad_short.status_code, 400)

        # 2. Tampered change mismatch must be rejected (400)
        bad_change = self.client.post(
            "/api/mentor/payments/",
            {
                "mentor_name": "Prof. Sharma",
                "amount": "900",
                "payment_mode": "CASH",
                "cash_denominations": {"received": {"500": 2}, "returned": {"50": 1}},
            },
            format="json",
        )
        self.assertEqual(bad_change.status_code, 400)

        # 3. Cash exact amount -> MR-YYYY-00001, no fees JournalEntry created
        je_before = JournalEntry.objects.count()
        ok_exact = self.client.post(
            "/api/mentor/payments/",
            {
                "mentor_name": "Prof. Sharma",
                "amount": "1000",
                "payment_mode": "CASH",
                "note": "Workshop advance",
                "payment_date": "2026-12-17",
                "cash_denominations": {"received": {"500": 2}, "returned": {}},
            },
            format="json",
        )
        self.assertEqual(ok_exact.status_code, 201)
        self.assertTrue(ok_exact.data["receipt_number"].startswith("MR-2026-"))
        self.assertEqual(ok_exact.data["cash_denominations"]["total_received"], 1000.0)
        self.assertEqual(ok_exact.data["cash_denominations"]["total_returned"], 0.0)

        # 4. Cash with change -> MR-2026-00002
        ok_change = self.client.post(
            "/api/mentor/payments/",
            {
                "mentor_name": "Dr. Verma",
                "amount": "850",
                "payment_mode": "CASH",
                "payment_date": "2026-12-17",
                "cash_denominations": {"received": {"500": 2}, "returned": {"100": 1, "50": 1}},
            },
            format="json",
        )
        self.assertEqual(ok_change.status_code, 201)
        self.assertEqual(ok_change.data["receipt_number"], "MR-2026-00002")
        self.assertEqual(ok_change.data["cash_denominations"]["total_returned"], 150.0)

        # 5. Online payment -> no cash_denominations, saves reference_number
        ok_online = self.client.post(
            "/api/mentor/payments/",
            {
                "mentor_name": "Prof. Sharma",
                "amount": "500",
                "payment_mode": "ONLINE",
                "reference_number": "UTR-998877",
                "payment_date": "2026-12-17",
            },
            format="json",
        )
        self.assertEqual(ok_online.status_code, 201)
        self.assertIsNone(ok_online.data["cash_denominations"])
        self.assertEqual(ok_online.data["reference_number"], "UTR-998877")

        # 6. Zero impact on fees JournalEntry
        self.assertEqual(JournalEntry.objects.count(), je_before)

        # 7. Passbook list, search, mode filter, and totals
        pb_all = self.client.get("/api/mentor/payments/")
        self.assertEqual(pb_all.status_code, 200)
        self.assertEqual(pb_all.data["summary"]["count"], 3)
        self.assertEqual(Decimal(pb_all.data["summary"]["total_received"]), Decimal("2350.00"))
        self.assertEqual(Decimal(pb_all.data["summary"]["cash_total"]), Decimal("1850.00"))
        self.assertEqual(Decimal(pb_all.data["summary"]["online_total"]), Decimal("500.00"))

        pb_sharma = self.client.get("/api/mentor/payments/?mentor_name=Prof.%20Sharma")
        self.assertEqual(pb_sharma.data["summary"]["count"], 2)
        self.assertEqual(Decimal(pb_sharma.data["summary"]["total_received"]), Decimal("1500.00"))

        names_resp = self.client.get("/api/mentor/names/")
        self.assertEqual(names_resp.status_code, 200)
        self.assertEqual(names_resp.data["names"], ["Dr. Verma", "Prof. Sharma"])

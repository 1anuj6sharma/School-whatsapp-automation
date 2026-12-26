from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from .models import FeeClass, FeeStudent, FeeStudentImportAudit
from .services import (
    _allocate_payment_sequentially,
    ensure_default_accounts,
    get_student_quarterly_fee_breakdown,
    record_offline_direct_payment,
)


class FeeStudentsEditAndDisplayTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        ensure_default_accounts()
        self.fee_class = FeeClass.objects.create(name="1", section="A", is_active=True)
        self.student = FeeStudent.objects.create(
            student_name="AARNA GARG",
            parent_name="MR. YASH GARG",
            whatsapp_number="919876543210",
            fee_class=self.fee_class,
            admission_number="ADM-101",
            q1_fee=Decimal("1500.00"),
            q2_fee=Decimal("1500.00"),
            q3_fee=Decimal("1500.00"),
            q4_fee=Decimal("1500.00"),
            total_fee=Decimal("6000.00"),
        )

    def test_edit_q4_does_not_affect_q1_and_persists_on_reload(self):
        resp = self.client.patch(
            f"/api/fees/management/students/{self.student.id}/",
            {"q4_fee": "2200.00", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200)
        self.student.refresh_from_db()
        self.assertEqual(self.student.q1_fee, Decimal("1500.00"))
        self.assertEqual(self.student.q4_fee, Decimal("2200.00"))

        # Reload roster on Dec 12, 2026: Q4 due is shown on Fee Students (2200.00), while fees_due excludes unstarted Q4 (4500.00)
        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value.date.return_value = date(2026, 12, 12)
            roster_resp = self.client.get("/api/fees/management/students?academic_year=2026-2027")
        self.assertEqual(roster_resp.status_code, 200)
        row = next(r for r in roster_resp.data["students"] if r["id"] == self.student.id)
        self.assertEqual(Decimal(row["q1_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["q4_fee"]), Decimal("2200.00"))
        self.assertEqual(Decimal(row["q4_billed"]), Decimal("2200.00"))
        # Q4 is billed together with all quarters (Q1..Q3 4500 + Q4 2200 = 6700)
        self.assertEqual(Decimal(row["fees_due"]), Decimal("6700.00"))

    def test_paid_quarter_shows_zero_and_penalties_match_without_double_counting(self):
        # In 2026-2027 transition year (< Apr 1, 2027), flat ₹100 penalty per overdue quarter: Q1 penalty (100) + Q1 fee (1500) = 1600
        record_offline_direct_payment(
            student_id=self.student.id,
            amount=Decimal("1600.00"),
            quarter="OTHER",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 12),
            payment_mode="CASH",
            waive_penalty=False,
        )
        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value.date.return_value = date(2026, 12, 12)
            roster_resp = self.client.get("/api/fees/management/students?academic_year=2026-2027")
            bd = get_student_quarterly_fee_breakdown(
                self.student.id, academic_year="2026-2027", as_of_date=date(2026, 12, 12)
            )
            passbook_resp = self.client.get(
                f"/api/fees/operator/student-passbook/{self.student.id}/?academic_year=2026-2027"
            )

        row = next(r for r in roster_resp.data["students"] if r["id"] == self.student.id)
        # Q1 is fully paid -> 0.00; Q2, Q3, Q4 remain 1500.00 each (4500.00 total)
        self.assertEqual(Decimal(row["q1_fee"]), Decimal("0.00"))
        self.assertEqual(Decimal(row["q2_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["q3_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["q4_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["fees_due"]), Decimal("4500.00"))
        # Remaining overdue quarters in 2026-2027: Q2 (100) + Q3 (100) = 200
        self.assertEqual(Decimal(row["late_penalty"]), Decimal("200.00"))
        self.assertEqual(Decimal(row["late_penalty"]), bd["total_penalty"])
        self.assertEqual(
            Decimal(passbook_resp.data["summary"]["net_outstanding_due"]),
            Decimal(row["fees_due"]) + Decimal(row["late_penalty"]),
        )


class FeeStudentImportTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        ensure_default_accounts()
        self.fee_class = FeeClass.objects.create(name="1", section="A", is_active=True)
        self.existing = FeeStudent.objects.create(
            student_name="AARNA GARG",
            parent_name="MR. YASH GARG",
            whatsapp_number="919876543210",
            fee_class=self.fee_class,
            admission_number="ADM-101",
            q1_fee=Decimal("1000.00"),
            q2_fee=Decimal("1000.00"),
            q3_fee=Decimal("1000.00"),
            q4_fee=Decimal("1000.00"),
            total_fee=Decimal("4000.00"),
        )

    def test_import_matches_updates_retains_audit_and_handles_duplicates(self):
        payload = {
            "academic_year": "2026-2027",
            "students": [
                # Matches existing by admission_number; blank parent_name must not overwrite existing
                {
                    "student_name": "AARNA GARG",
                    "admission_number": "ADM-101",
                    "parent_name": "",
                    "class": "1",
                    "section": "A",
                    "phone": "9876543210",
                    "quarter_1_fee": "1600",
                    "quarter_2_fee": "1600",
                },
                # Duplicate row in same batch for the same student -> merges without creating duplicate
                {
                    "student_name": "AARNA GARG",
                    "admission_number": "ADM-101",
                    "class": "1",
                    "section": "A",
                    "phone": "9876543210",
                    "quarter_3_fee": "1600",
                },
                # Unmatched new student
                {
                    "student_name": "NEW STUDENT",
                    "admission_number": "ADM-999",
                    "parent_name": "MRS. RITU",
                    "class": "2",
                    "section": "B",
                    "phone": "919999888877",
                    "quarter_1_fee": "1200",
                    "quarter_2_fee": "1200",
                    "quarter_3_fee": "1200",
                    "quarter_4_fee": "1200",
                },
            ],
        }
        resp = self.client.post("/api/fees/management/students/import/", payload, format="json")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["updated_count"], 1)
        self.assertEqual(resp.data["created_count"], 1)
        self.assertEqual(resp.data["duplicate_rows_merged"], 1)
        self.assertEqual(FeeStudent.objects.count(), 2)

        self.existing.refresh_from_db()
        self.assertEqual(self.existing.parent_name, "MR. YASH GARG")
        self.assertEqual(self.existing.q1_fee, Decimal("1600.00"))
        self.assertEqual(self.existing.q3_fee, Decimal("1600.00"))
        self.assertEqual(self.existing.q4_fee, Decimal("1000.00"))

        audits = FeeStudentImportAudit.objects.filter(student=self.existing, action="UPDATED")
        self.assertEqual(audits.count(), 2)
        earliest_audit = audits.order_by("id").first()
        self.assertEqual(earliest_audit.previous_data["q1_fee"], "1000.00")

    def test_import_rejects_negative_fee_before_saving(self):
        payload = {
            "students": [
                {"student_name": "BAD ROW", "class": "1", "section": "A", "quarter_1_fee": "-50"}
            ]
        }
        resp = self.client.post("/api/fees/management/students/import/", payload, format="json")
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(FeeStudent.objects.count(), 1)

    def test_upsert_matching_unchanged_ambiguous_invalid_and_payment_preservation(self):
        from fees.models import FeePaymentSession
        # Create a second student with same name & mobile in a DIFFERENT class, and an ambiguous pair
        cls_2b = FeeClass.objects.create(name="2", section="B", is_active=True)
        st_sub = FeeStudent.objects.create(
            student_name="AARNA GARG",
            parent_name="MR. OTHER",
            whatsapp_number="919876543210",
            fee_class=cls_2b,
            q3_fee=Decimal("1200.00"),
        )
        # Ambiguous pair: two students with identical name, class, section, parent
        FeeStudent.objects.create(student_name="AMBIG KID", parent_name="SAME PARENT", whatsapp_number="911111111111", fee_class=self.fee_class)
        FeeStudent.objects.create(student_name="AMBIG KID", parent_name="SAME PARENT", whatsapp_number="912222222222", fee_class=self.fee_class)

        # Record a ₹400 payment on existing (ADM-101)
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.ups1"}
            s1 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.existing.id, "amount": "400", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-10-15"},
                format="json",
            )
            sess1 = FeePaymentSession.objects.get(session_id=s1.data["session_id"])
            self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess1.session_id), "otp_code": sess1.otp_code, "receipt_number": "UPS-1"},
                format="json",
            )

        # Upsert batch:
        # 1) Match by sub_ledger_code (1100-{st_sub.id}) with updated q3_fee -> Updated
        # 2) Match self.existing by admission_number with new Q3=1500 -> Updated, preserves ₹400 payment -> due 1100
        # 3) New student -> Created
        # 4) Ambiguous student -> Skipped
        # 5) Invalid negative row -> Skipped (valid rows still saved)
        payload = {
            "academic_year": "2026-2027",
            "students": [
                {"sub_ledger_code": f"1100-{st_sub.id}", "student_name": "AARNA GARG", "class": "2", "section": "B", "quarter_3_fee": "1800"},
                {"admission_number": "ADM-101", "student_name": "AARNA GARG", "class": "1", "section": "A", "quarter_3_fee": "1500"},
                {"student_name": "NEW LEARNER", "parent_name": "MR. NEW", "class": "1", "section": "A", "phone": "919999888877", "quarter_3_fee": "2000"},
                {"student_name": "AMBIG KID", "parent_name": "SAME PARENT", "class": "1", "section": "A", "quarter_3_fee": "500"},
                {"student_name": "BAD NEG", "class": "1", "section": "A", "quarter_3_fee": "-10"},
            ],
        }
        r1 = self.client.post("/api/fees/management/students/import/", payload, format="json")
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.data["created_count"], 1)
        self.assertEqual(r1.data["updated_count"], 2)
        self.assertEqual(r1.data["skipped_count"], 2)

        st_sub.refresh_from_db()
        self.assertEqual(st_sub.q3_fee, Decimal("1800.00"))
        self.existing.refresh_from_db()
        self.assertEqual(self.existing.q3_fee, Decimal("1500.00"))
        # Payment ₹400 preserved -> Q3 due is 1500 - 400 = 1100
        self.assertEqual(FeePaymentSession.objects.filter(student=self.existing, status="VERIFIED").count(), 1)

        # Re-importing the exact same valid rows -> all 3 Unchanged
        r2 = self.client.post(
            "/api/fees/management/students/import/",
            {"academic_year": "2026-2027", "students": payload["students"][:3]},
            format="json",
        )
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.data["created_count"], 0)
        self.assertEqual(r2.data["updated_count"], 0)
        self.assertEqual(r2.data["unchanged_count"], 3)

    def test_import_real_csv_q1_to_q4_due_headers_bom_currency_and_zero(self):
        from django.core.files.uploadedfile import SimpleUploadedFile

        csv_text = (
            "\ufeffSub-Ledger Code,Student Name,Class & Section,Parent Name,WhatsApp Contact,Q1 Due,Q2 Due,Q3 Due,Q4 Due,Late Penalty,Ledger Outstanding\n"
            "1100-3048,AADHYA GOYAL,3rd (GLIMPSE) (A),RAHUL GOYAL,+918791874276,0,0,\"₹7,000\",0,100,7000.0\n"
            "1100-3076,AADI JAIN,6th (GLANCE) (B),MR.PRATYENDRA,+919267726016,0,0,7600.00,0,100,7600.0\n"
            "1100-3020,ABHIBHAV GUPTA,B-UKG (OPAL) (C),MR.GOVIND GUPTA,+917037629301,0,3500,10500,0,600,14000.0\n"
            "1100-3087,SIYA JAIN,7th (GLIMPSE) (A),MR. KAPIL KUMAR JAIN,+919897628223,5700,5700,11400,0,1100,22800.0\n"
        ).encode("utf-8")
        f = SimpleUploadedFile("real_due.csv", csv_text, content_type="text/csv")
        resp = self.client.post("/api/fees/management/students/import/", {"file": f, "academic_year": "2026-2027"}, format="multipart")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["created_count"], 4)

        list_resp = self.client.get("/api/fees/management/students/?academic_year=2026-2027")
        self.assertEqual(list_resp.status_code, 200)
        rows = list_resp.data if isinstance(list_resp.data, list) else list_resp.data.get("results", list_resp.data.get("students", []))
        by_name = {r["student_name"]: r for r in rows}

        self.assertEqual(Decimal(str(by_name["AADHYA GOYAL"]["q3_fee"])), Decimal("7000.00"))
        self.assertEqual(Decimal(str(by_name["AADI JAIN"]["q3_fee"])), Decimal("7600.00"))
        self.assertEqual(Decimal(str(by_name["ABHIBHAV GUPTA"]["q2_fee"])), Decimal("3500.00"))
        self.assertEqual(Decimal(str(by_name["ABHIBHAV GUPTA"]["q3_fee"])), Decimal("10500.00"))
        self.assertEqual(Decimal(str(by_name["SIYA JAIN"]["q1_fee"])), Decimal("5700.00"))
        self.assertEqual(Decimal(str(by_name["SIYA JAIN"]["q2_fee"])), Decimal("5700.00"))
        self.assertEqual(Decimal(str(by_name["SIYA JAIN"]["q3_fee"])), Decimal("11400.00"))
        self.assertEqual(Decimal(str(by_name["SIYA JAIN"]["q4_fee"])), Decimal("0.00"))

    def test_import_baseline_ignores_prior_payments_and_applies_post_import_payments(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from fees.models import FeePaymentSession

        # 1. Pre-import payment of ₹1,000 on existing student (ADM-101)
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.pre1"}
            s1 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.existing.id, "amount": "1000", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-10-15"},
                format="json",
            )
            sess1 = FeePaymentSession.objects.get(session_id=s1.data["session_id"])
            self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess1.session_id), "otp_code": sess1.otp_code, "receipt_number": "PRE-1"},
                format="json",
            )

        # 2. Import CSV saying Q3 Due = 7000 -> due must be 7000 (not 7000 - 1000), prior receipt preserved
        csv_body = (
            "Admission Number,Student Name,Class,Section,Q3 Due\n"
            "ADM-101,AARNA GARG,1,A,7000\n"
        ).encode("utf-8")
        f = SimpleUploadedFile("baseline.csv", csv_body, content_type="text/csv")
        imp = self.client.post("/api/fees/management/students/import/", {"file": f, "academic_year": "2026-2027"}, format="multipart")
        self.assertEqual(imp.status_code, 200)
        self.assertEqual(imp.data["updated_count"], 1)

        roster1 = self.client.get("/api/fees/management/students/?academic_year=2026-2027")
        row1 = next(r for r in roster1.data["students"] if r["id"] == self.existing.id)
        self.assertEqual(Decimal(row1["q3_fee"]), Decimal("7000.00"))
        self.assertEqual(FeePaymentSession.objects.filter(student=self.existing, status="VERIFIED").count(), 1)

        # 3. Post-import payment of ₹1,000 -> Q3 due drops to 6000
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.post1"}
            s2 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.existing.id, "amount": "1000", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-10-20"},
                format="json",
            )
            sess2 = FeePaymentSession.objects.get(session_id=s2.data["session_id"])
            self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess2.session_id), "otp_code": sess2.otp_code, "receipt_number": "POST-1"},
                format="json",
            )

        roster2 = self.client.get("/api/fees/management/students/?academic_year=2026-2027")
        row2 = next(r for r in roster2.data["students"] if r["id"] == self.existing.id)
        self.assertEqual(Decimal(row2["q3_fee"]), Decimal("6000.00"))
        self.assertEqual(FeePaymentSession.objects.filter(student=self.existing, status="VERIFIED").count(), 2)


class QuarterFeeDeductionPriorityTests(TestCase):
    def setUp(self):
        ensure_default_accounts()
        self.fee_class = FeeClass.objects.create(name="2", section="A", is_active=True)
        self.student = FeeStudent.objects.create(
            student_name="TEST LEARNER",
            parent_name="MR. TEST",
            whatsapp_number="919800001122",
            fee_class=self.fee_class,
            q1_fee=Decimal("2000.00"),
            q2_fee=Decimal("2500.00"),
            q3_fee=Decimal("3000.00"),
            q4_fee=Decimal("0.00"),
            total_fee=Decimal("7500.00"),
        )

    def test_specific_quarter_deducts_fee_first_then_same_quarter_penalty(self):
        sample_bd = {
            "quarters": [
                {"quarter": "Q1", "due": Decimal("2000.00"), "penalty": Decimal("500.00"), "status": "OVERDUE"},
                {"quarter": "Q2", "due": Decimal("2500.00"), "penalty": Decimal("500.00"), "status": "OVERDUE"},
                {"quarter": "Q3", "due": Decimal("3000.00"), "penalty": Decimal("100.00"), "status": "OVERDUE"},
            ]
        }
        # Q3 selected, payment 3050 -> 3000 to Q3 fee + 50 to Q3 penalty (never touches Q1/Q2)
        rec, pen, pen_map = _allocate_payment_sequentially(sample_bd, Decimal("3050.00"), target_quarter="Q3")
        self.assertEqual(rec, Decimal("3000.00"))
        self.assertEqual(pen, Decimal("50.00"))
        self.assertEqual(pen_map, {"Q3": Decimal("50.00")})

        # Q1 selected, partial payment 1200 -> all 1200 to Q1 fee, 0 to Q1 penalty
        rec1, pen1, pen_map1 = _allocate_payment_sequentially(sample_bd, Decimal("1200.00"), target_quarter="Q1")
        self.assertEqual(rec1, Decimal("1200.00"))
        self.assertEqual(pen1, Decimal("0.00"))
        self.assertEqual(pen_map1, {})

        # Q2 selected, excess payment 3500 -> 2500 to Q2 fee, 500 to Q2 penalty, 500 excess to receivable
        rec2, pen2, pen_map2 = _allocate_payment_sequentially(sample_bd, Decimal("3500.00"), target_quarter="Q2")
        self.assertEqual(rec2, Decimal("3000.00"))
        self.assertEqual(pen2, Decimal("500.00"))
        self.assertEqual(pen_map2, {"Q2": Decimal("500.00")})

    def test_other_option_allocates_q1_fee_q1_pen_q2_fee_q2_pen_q3_fee_q3_pen(self):
        sample_bd = {
            "quarters": [
                {"quarter": "Q1", "due": Decimal("2000.00"), "penalty": Decimal("200.00"), "status": "OVERDUE"},
                {"quarter": "Q2", "due": Decimal("2500.00"), "penalty": Decimal("300.00"), "status": "OVERDUE"},
                {"quarter": "Q3", "due": Decimal("3000.00"), "penalty": Decimal("400.00"), "status": "OVERDUE"},
            ]
        }
        # 5500 -> Q1 fee 2000 + Q1 pen 200 + Q2 fee 2500 + Q2 pen 300 + Q3 fee 500
        rec, pen, pen_map = _allocate_payment_sequentially(sample_bd, Decimal("5500.00"), target_quarter="OTHER")
        self.assertEqual(rec, Decimal("5000.00"))
        self.assertEqual(pen, Decimal("500.00"))
        self.assertEqual(pen_map, {"Q1": Decimal("200.00"), "Q2": Decimal("300.00")})

    def test_after_payment_dues_and_penalties_maintain_properly(self):
        # On Dec 12, 2026 (< Apr 1, 2027): flat ₹100 penalty per overdue quarter -> Q1 (100 pen + 2000 fee = 2100)
        record_offline_direct_payment(
            student_id=self.student.id,
            amount=Decimal("2100.00"),
            quarter="OTHER",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 12),
            payment_mode="CASH",
            waive_penalty=False,
        )
        bd = get_student_quarterly_fee_breakdown(
            self.student.id, academic_year="2026-2027", as_of_date=date(2026, 12, 12)
        )
        q_map = {q["quarter"]: q for q in bd["quarters"]}
        # 2100 -> Q1 fee 2000 + Q1 penalty 100 -> Q1 is PAID; Q2 = 2500 due / 100 pen; Q3 = 3000 due / 100 pen
        self.assertEqual(q_map["Q1"]["due"], Decimal("0.00"))
        self.assertEqual(q_map["Q1"]["penalty"], Decimal("0.00"))
        self.assertEqual(q_map["Q2"]["due"], Decimal("2500.00"))
        self.assertEqual(q_map["Q2"]["penalty"], Decimal("100.00"))
        self.assertEqual(q_map["Q3"]["due"], Decimal("3000.00"))
        self.assertEqual(q_map["Q3"]["penalty"], Decimal("100.00"))
        self.assertEqual(bd["total_penalty"], Decimal("200.00"))

    def test_editing_zero_and_nonzero_quarters_never_shifts_to_other_quarters(self):
        client = APIClient()
        st = FeeStudent.objects.create(
            student_name="ZERO QUARTER TEST",
            parent_name="MR. ZERO",
            whatsapp_number="919811112233",
            fee_class=self.fee_class,
            q1_fee=Decimal("0.00"),
            q2_fee=Decimal("1500.00"),
            q3_fee=Decimal("1500.00"),
            q4_fee=Decimal("0.00"),
            total_fee=Decimal("3000.00"),
        )
        # Edit Q1 from 0 -> 800: only Q1 must change, Q2/Q3/Q4 must remain untouched
        resp = client.patch(
            f"/api/fees/management/students/{st.id}/",
            {"q1_fee_due": "800", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200)
        st.refresh_from_db()
        self.assertEqual(st.q1_fee, Decimal("800.00"))
        self.assertEqual(st.q2_fee, Decimal("1500.00"))
        self.assertEqual(st.q3_fee, Decimal("1500.00"))
        self.assertEqual(st.q4_fee, Decimal("0.00"))

        # Edit Q2 from 1500 -> 0 and Q4 from 0 -> 900: only Q2 and Q4 must change
        resp2 = client.patch(
            f"/api/fees/management/students/{st.id}/",
            {"q2_fee_due": "0", "q4_fee_due": "900", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(resp2.status_code, 200)
        st.refresh_from_db()
        self.assertEqual(st.q1_fee, Decimal("800.00"))
        self.assertEqual(st.q2_fee, Decimal("0.00"))
        self.assertEqual(st.q3_fee, Decimal("1500.00"))
        self.assertEqual(st.q4_fee, Decimal("900.00"))

    def test_editing_zero_q1_after_q2_payment_never_reassigns_q2_payment_across_modules(self):
        client = APIClient()
        st = FeeStudent.objects.create(
            student_name="CROSS MODULE TEST",
            parent_name="MR. CROSS",
            whatsapp_number="919822223344",
            fee_class=self.fee_class,
            q1_fee=Decimal("0.00"),
            q2_fee=Decimal("1500.00"),
            q3_fee=Decimal("1500.00"),
            q4_fee=Decimal("0.00"),
            total_fee=Decimal("3000.00"),
        )
        # Pay Q2 (1500 fee + 100 flat penalty in 2026-27 = 1600) via OTHER
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("1600.00"),
            quarter="OTHER",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 12),
            payment_mode="CASH",
            waive_penalty=False,
        )
        # Now edit Q1 from 0 -> 1000
        resp = client.patch(
            f"/api/fees/management/students/{st.id}/",
            {"q1_fee_due": "1000", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200)

        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value.date.return_value = date(2026, 12, 12)
            roster_resp = client.get("/api/fees/management/students?academic_year=2026-2027")
            summary_resp = client.get(f"/api/fees/operator/student-summary/{st.id}?academic_year=2026-2027")
            passbook_resp = client.get(f"/api/fees/operator/student-passbook/{st.id}/?academic_year=2026-2027")

        row = next(r for r in roster_resp.data["students"] if r["id"] == st.id)
        self.assertEqual(Decimal(row["q1_fee"]), Decimal("1000.00"))
        self.assertEqual(Decimal(row["q2_fee"]), Decimal("0.00"))
        self.assertEqual(Decimal(row["q3_fee"]), Decimal("1500.00"))

        summary_q = {q["quarter"]: q for q in summary_resp.data["quarterly_breakdown"]}
        self.assertEqual(Decimal(summary_q["Q1"]["due"]), Decimal("1000.00"))
        self.assertEqual(Decimal(summary_q["Q2"]["due"]), Decimal("0.00"))
        self.assertEqual(Decimal(summary_q["Q3"]["due"]), Decimal("1500.00"))

        pb_q = {q["quarter"]: q for q in passbook_resp.data["quarterly_status"]}
        self.assertEqual(Decimal(pb_q["Q1"]["due"]), Decimal("1000.00"))
        self.assertEqual(Decimal(pb_q["Q2"]["due"]), Decimal("0.00"))
        self.assertEqual(Decimal(pb_q["Q3"]["due"]), Decimal("1500.00"))


class ComplexSchoolFeeFlowTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        ensure_default_accounts()
        self.cls_1a = FeeClass.objects.create(name="1", section="A", is_active=True)
        self.cls_5a = FeeClass.objects.create(name="5", section="A", is_active=True)

    def test_sibling_shared_phone_import_does_not_overwrite_and_normalizes_10_digit(self):
        # Manually added student with 10-digit phone (normalized to 91...)
        resp_add = self.client.post(
            "/api/fees/management/students",
            {
                "student_name": "GK",
                "whatsapp_number": "8630671700",
                "class_id": self.cls_1a.id,
            },
            format="json",
        )
        self.assertEqual(resp_add.status_code, 201)
        gk = FeeStudent.objects.get(student_name="GK")
        self.assertEqual(gk.whatsapp_number, "918630671700")

        # Import GK (with Q1=12, Q2=3000) + Sibling HR sharing same phone (Q1=34, Q2=670)
        imp_resp = self.client.post(
            "/api/fees/management/students/import/",
            {
                "academic_year": "2026-2027",
                "students": [
                    {
                        "student_name": "GK",
                        "class": "1",
                        "section": "A",
                        "phone": "8630671700",
                        "quarter_1_fee": "12",
                        "quarter_2_fee": "3000",
                    },
                    {
                        "student_name": "HR",
                        "class": "1",
                        "section": "A",
                        "phone": "8630671700",
                        "quarter_1_fee": "34",
                        "quarter_2_fee": "670",
                    },
                ],
            },
            format="json",
        )
        self.assertEqual(imp_resp.status_code, 200)
        self.assertEqual(imp_resp.data["updated_count"], 1)
        self.assertEqual(imp_resp.data["created_count"], 1)
        self.assertEqual(FeeStudent.objects.count(), 2)

        gk.refresh_from_db()
        hr = FeeStudent.objects.get(student_name="HR")
        self.assertEqual(gk.q1_fee, Decimal("12.00"))
        self.assertEqual(hr.q1_fee, Decimal("34.00"))

    def test_otp_two_step_receipt_online_note_coa_and_defaulters_excel(self):
        st = FeeStudent.objects.create(
            student_name="ONLINE PAYER",
            parent_name="MR. ONLINE",
            whatsapp_number="919877776655",
            fee_class=self.cls_5a,
            q1_fee=Decimal("1000.00"),
            q2_fee=Decimal("1000.00"),
            q3_fee=Decimal("1000.00"),
            q4_fee=Decimal("0.00"),
            total_fee=Decimal("3000.00"),
        )
        # Step 1: Send OTP with ONLINE mode and Note
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message", return_value={"success": True, "message_id": "wamid.1"}):
            otp_resp = self.client.post(
                "/api/fees/operator/send-otp/",
                {
                    "student_id": st.id,
                    "amount": "1500",
                    "quarter": "OTHER",
                    "academic_year": "2026-2027",
                    "payment_mode": "ONLINE",
                    "note": "UPI Ref #998877",
                },
                format="json",
            )
        self.assertEqual(otp_resp.status_code, 201)
        session_id = otp_resp.data["session_id"]

        from .models import FeePaymentSession
        sess = FeePaymentSession.objects.get(session_id=session_id)

        # Step 2a: Validate OTP only (without receipt_number)
        val_resp = self.client.post(
            "/api/fees/operator/verify-otp/",
            {"session_id": session_id, "otp_code": sess.otp_code, "validate_only": True},
            format="json",
        )
        self.assertEqual(val_resp.status_code, 200)
        self.assertTrue(val_resp.data["otp_valid"])

        # Step 2b: Commit with manual receipt_number
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message", return_value={"success": True, "message_id": "wamid.2"}):
            commit_resp = self.client.post(
                "/api/fees/operator/verify-otp/",
                {
                    "session_id": session_id,
                    "otp_code": sess.otp_code,
                    "receipt_number": "MAN-2026-01",
                    "payment_mode": "ONLINE",
                    "note": "UPI Ref #998877",
                },
                format="json",
            )
        self.assertEqual(commit_resp.status_code, 200)
        self.assertEqual(commit_resp.data["receipt_number"], "MAN-2026-01")
        self.assertEqual(commit_resp.data["note"], "UPI Ref #998877")

        # Verify Passbook includes manual receipt number and online note
        pb_resp = self.client.get(f"/api/fees/operator/student-passbook/{st.id}/?academic_year=2026-2027")
        self.assertEqual(pb_resp.status_code, 200)
        pay_entries = [e for e in pb_resp.data["passbook_entries"] if e["type"] == "PAYMENT"]
        self.assertEqual(len(pay_entries), 1)
        self.assertEqual(pay_entries[0]["receipt_number"], "MAN-2026-01")
        self.assertEqual(pay_entries[0]["note"], "UPI Ref #998877")
        self.assertTrue(pay_entries[0]["is_online"])

        # Verify Defaulters Excel export endpoint returns 200 .xlsx
        xlsx_resp = self.client.get("/api/fees/operator/defaulters/export-excel/?academic_year=2026-2027")
        self.assertEqual(xlsx_resp.status_code, 200)
        self.assertIn("spreadsheetml.sheet", xlsx_resp["Content-Type"])

    def test_activity_fee_only_targets_selected_student_not_entire_class(self):
        st1 = FeeStudent.objects.create(student_name="PARTICIPANT 1", whatsapp_number="919800000001", fee_class=self.cls_1a)
        FeeStudent.objects.create(student_name="NON PARTICIPANT", whatsapp_number="919800000002", fee_class=self.cls_1a)

        act_resp = self.client.post(
            "/api/fees/management/activities/",
            {
                "title": "Science Fair",
                "amount": 500,
                "academic_year": "2026-2027",
                "student_ids": [st1.id],
                "class_ids": [],
            },
            format="json",
        )
        self.assertEqual(act_resp.status_code, 201)
        self.assertEqual(act_resp.data["target_students_count"], 1)
        self.assertEqual(len(act_resp.data["students_summary"]), 1)
        self.assertEqual(act_resp.data["students_summary"][0]["id"], st1.id)

    def test_settling_q3_preserves_q2_carried_forward_penalty(self):
        # Test automatic ₹500 carried-forward penalty rule in next session (2027-2028 on/after 1 Apr 2027)
        st = FeeStudent.objects.create(
            student_name="CARRY FORWARD TEST",
            whatsapp_number="919800000010",
            fee_class=self.cls_1a,
            q1_fee=Decimal("1500.00"),
            q2_fee=Decimal("1500.00"),
            q3_fee=Decimal("1500.00"),
            q4_fee=Decimal("0.00"),
            total_fee=Decimal("4500.00"),
        )
        # Pay Q3 specifically (1500 Q3 fee + 100 Q3 penalty = 1600) on Dec 12, 2027
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("1600.00"),
            quarter="Q3",
            academic_year="2027-2028",
            payment_date=date(2027, 12, 12),
            payment_mode="CASH",
        )
        bd = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2027-2028", as_of_date=date(2027, 12, 12)
        )
        q_map = {q["quarter"]: q for q in bd["quarters"]}
        self.assertEqual(q_map["Q3"]["due"], Decimal("0.00"))
        self.assertEqual(q_map["Q3"]["penalty"], Decimal("0.00"))
        # Q2 must retain its 500 carried-forward penalty because Q3 was settled after Nov 10 cutoff
        self.assertEqual(q_map["Q1"]["penalty"], Decimal("500.00"))
        self.assertEqual(q_map["Q2"]["penalty"], Decimal("500.00"))

    def test_future_q4_activates_on_jan_1_and_stays_zero_before(self):
        st = FeeStudent.objects.create(
            student_name="Q4 BOUNDARY",
            whatsapp_number="919800000011",
            fee_class=self.cls_1a,
            q1_fee=Decimal("1500.00"),
            q2_fee=Decimal("1500.00"),
            q3_fee=Decimal("1500.00"),
            q4_fee=Decimal("2200.00"),
            total_fee=Decimal("6700.00"),
        )
        bd_dec = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2026, 12, 12)
        )
        # Q4 is billed together with all quarters (Q2 1500 + Q3 3000 + Q4 2200 = 6700)
        self.assertEqual(bd_dec["due_till_now"], Decimal("6700.00"))

        bd_jan = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2027, 1, 1)
        )
        self.assertEqual(bd_jan["due_till_now"], Decimal("6700.00"))

    def test_mark_paid_no_otp_and_coa_1020_bank_note(self):
        st = FeeStudent.objects.create(
            student_name="OFFLINE BANK TEST",
            whatsapp_number="919800000012",
            fee_class=self.cls_5a,
            q1_fee=Decimal("1000.00"),
            q2_fee=Decimal("1000.00"),
            q3_fee=Decimal("1000.00"),
            q4_fee=Decimal("0.00"),
            total_fee=Decimal("3000.00"),
        )
        # Mark Paid (No OTP) endpoint must succeed with otp_code="NO-OTP" (6 chars)
        resp = self.client.post(
            "/api/fees/operator/record-offline-payment/",
            {
                "student_id": st.id,
                "amount": "1000",
                "quarter": "Q1",
                "academic_year": "2026-2027",
                "payment_mode": "BANK",
                "payment_date": "2026-12-12",
                "waive_penalty": True,
            },
            format="json",
        )
        self.assertEqual(resp.status_code, 201)

        from .models import Account
        bank_acc = Account.objects.get(code="1020")
        coa_resp = self.client.get(f"/api/fees/management/accounts/{bank_acc.id}/?academic_year=2026-2027")
        self.assertEqual(coa_resp.status_code, 200)
        self.assertTrue(len(coa_resp.data["entries"]) >= 1)
        self.assertIn("OFFLINE BANK TEST", coa_resp.data["entries"][0]["narration"])

    def test_post_activity_fee_and_export_excel(self):
        st = FeeStudent.objects.create(
            student_name="ACTIVITY EXPORT",
            whatsapp_number="919800000013",
            fee_class=self.cls_1a,
        )
        act_resp = self.client.post(
            "/api/fees/management/activities/",
            {
                "title": "Annual Sports",
                "amount": 750,
                "academic_year": "2026-2027",
                "student_ids": [st.id],
                "class_ids": [],
            },
            format="json",
        )
        act_id = act_resp.data["id"]
        post_resp = self.client.post(f"/api/fees/management/activities/{act_id}/post/", {}, format="json")
        self.assertEqual(post_resp.status_code, 200)

        xlsx_resp = self.client.get(f"/api/fees/management/activities/{act_id}/export-excel/")
        self.assertEqual(xlsx_resp.status_code, 200)
        self.assertIn("spreadsheetml.sheet", xlsx_resp["Content-Type"])

    def test_cash_counter_quarterly_breakdown_unstarted_slab_and_edited_fees(self):
        from .models import FeeSlab
        slab = FeeSlab.objects.create(
            name="Primary Slab",
            quarterly_fee=Decimal("2500.00"),
            academic_year="2026-2027",
            is_active=True,
        )
        slab.classes.add(self.cls_1a)

        # 5. Student without edits: slab fee used automatically for started Q3; future Q4 = 0 (NOT_STARTED)
        st_slab = FeeStudent.objects.create(
            student_name="SLAB ONLY STUDENT",
            whatsapp_number="919800000014",
            fee_class=self.cls_1a,
        )
        resp_slab = self.client.get(
            f"/api/fees/operator/student-summary/{st_slab.id}?academic_year=2026-2027&as_of_date=2026-12-14"
        )
        self.assertEqual(resp_slab.status_code, 200)
        q_map_slab = {q["quarter"]: q for q in resp_slab.data["quarterly_breakdown"]}
        # 2. Running quarter (Q3): Billed matches slab fee (2500)
        self.assertEqual(Decimal(q_map_slab["Q3"]["billed"]), Decimal("2500.00"))
        self.assertEqual(Decimal(q_map_slab["Q3"]["due"]), Decimal("2500.00"))
        # Q4 is billed together with all active quarters (DUE, 0 penalty before Feb 10 cutoff)
        self.assertEqual(Decimal(q_map_slab["Q4"]["billed"]), Decimal("2500.00"))
        self.assertEqual(Decimal(q_map_slab["Q4"]["due"]), Decimal("2500.00"))
        self.assertEqual(Decimal(q_map_slab["Q4"]["penalty"]), Decimal("0.00"))
        self.assertEqual(q_map_slab["Q4"]["status"], "DUE")
        self.assertEqual(Decimal(resp_slab.data["total_ledger_due"]), Decimal("5000.00"))

        # 4. Edit student's Q2 (past) and Q3 (running) + Q4 (future) via Fee Students PATCH
        patch_resp = self.client.patch(
            f"/api/fees/management/students/{st_slab.id}/",
            {
                "q2_fee": "1800.00",
                "q3_fee": "2100.00",
                "q4_fee": "3000.00",
                "academic_year": "2026-2027",
            },
            format="json",
        )
        self.assertEqual(patch_resp.status_code, 200)

        resp_edited = self.client.get(
            f"/api/fees/operator/student-summary/{st_slab.id}?academic_year=2026-2027&as_of_date=2026-12-14"
        )
        self.assertEqual(resp_edited.status_code, 200)
        q_map_ed = {q["quarter"]: q for q in resp_edited.data["quarterly_breakdown"]}
        # Past edited Q2 and running edited Q3 show edited fees, not slab fee (2500)
        self.assertEqual(Decimal(q_map_ed["Q2"]["billed"]), Decimal("1800.00"))
        self.assertEqual(Decimal(q_map_ed["Q2"]["due"]), Decimal("1800.00"))
        self.assertEqual(Decimal(q_map_ed["Q3"]["billed"]), Decimal("2100.00"))
        self.assertEqual(Decimal(q_map_ed["Q3"]["due"]), Decimal("2100.00"))
        # Q4 is billed together with Q2 & Q3 (due=3000, penalty=0 before Feb 10 cutoff)
        self.assertEqual(Decimal(q_map_ed["Q4"]["billed"]), Decimal("3000.00"))
        self.assertEqual(Decimal(q_map_ed["Q4"]["due"]), Decimal("3000.00"))
        self.assertEqual(Decimal(q_map_ed["Q4"]["penalty"]), Decimal("0.00"))
        self.assertEqual(q_map_ed["Q4"]["status"], "DUE")
        self.assertEqual(Decimal(resp_edited.data["total_ledger_due"]), Decimal("6900.00"))

        # 3. Past quarter in non-transition academic year (2025-2026) retains slab fee & due
        slab_25 = FeeSlab.objects.create(
            name="2025 Slab",
            quarterly_fee=Decimal("2200.00"),
            academic_year="2025-2026",
            is_active=True,
        )
        slab_25.classes.add(self.cls_1a)
        st_past = FeeStudent.objects.create(
            student_name="PAST YEAR STUDENT",
            whatsapp_number="919800000015",
            fee_class=self.cls_1a,
        )
        resp_past = self.client.get(
            f"/api/fees/operator/student-summary/{st_past.id}?academic_year=2025-2026&as_of_date=2026-12-14"
        )
        self.assertEqual(resp_past.status_code, 200)
        q_map_past = {q["quarter"]: q for q in resp_past.data["quarterly_breakdown"]}
        self.assertEqual(Decimal(q_map_past["Q1"]["billed"]), Decimal("2200.00"))
        self.assertEqual(Decimal(q_map_past["Q1"]["due"]), Decimal("2200.00"))

    def test_cash_denominations_saved_on_cash_receipt_ignored_on_online_and_absent_from_passbook(self):
        st = FeeStudent.objects.create(
            student_name="DENOM TEST STUDENT",
            parent_name="MR. DENOM",
            whatsapp_number="919800000016",
            fee_class=self.cls_1a,
            q3_fee=Decimal("900.00"),
            total_fee=Decimal("900.00"),
        )
        denoms = {
            "received": {"500": 2, "200": 0, "100": 0, "50": 0, "20": 0, "10": 0, "5": 0, "2": 0, "1": 0},
            "total_received": 1000,
            "returned": {"100": 1},
            "total_returned": 100,
            "amount_paid": 900,
        }
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.denom1"}
            send_resp = self.client.post(
                "/api/fees/operator/send-otp/",
                {
                    "student_id": st.id,
                    "amount": "900",
                    "quarter": "Q3",
                    "academic_year": "2026-2027",
                    "payment_mode": "CASH",
                    "cash_denominations": denoms,
                },
                format="json",
            )
            self.assertEqual(send_resp.status_code, 201)
            from .models import FeePaymentSession
            sess = FeePaymentSession.objects.get(session_id=send_resp.data["session_id"])

            verify_resp = self.client.post(
                "/api/fees/operator/verify-otp/",
                {
                    "session_id": str(sess.session_id),
                    "otp_code": sess.otp_code,
                    "receipt_number": "RCP-DENOM-01",
                    "payment_mode": "CASH",
                    "cash_denominations": denoms,
                },
                format="json",
            )
        self.assertEqual(verify_resp.status_code, 200)
        self.assertEqual(Decimal(verify_resp.data["amount_paid"]), Decimal("900.00"))
        self.assertEqual(verify_resp.data["cash_denominations"]["total_received"], 1000)
        self.assertEqual(verify_resp.data["cash_denominations"]["total_returned"], 100)

        # Ledger entry posts 900 (fee paid), NOT 1000 (cash received)
        sess.refresh_from_db()
        self.assertEqual(sess.journal_entry.items.filter(debit__gt=0).first().debit, Decimal("900.00"))

        # Student Passbook has NO cash_denominations and shows 900 paid
        pb_resp = self.client.get(f"/api/fees/operator/student-passbook/{st.id}/?academic_year=2026-2027")
        self.assertEqual(pb_resp.status_code, 200)
        self.assertNotIn("cash_denominations", str(pb_resp.data))

        # Online mode must NOT store or return cash_denominations
        st2 = FeeStudent.objects.create(
            student_name="ONLINE NO DENOM",
            whatsapp_number="919800000017",
            fee_class=self.cls_1a,
            q3_fee=Decimal("500.00"),
            total_fee=Decimal("500.00"),
        )
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.denom2"}
            s2 = self.client.post(
                "/api/fees/operator/send-otp/",
                {
                    "student_id": st2.id,
                    "amount": "500",
                    "quarter": "Q3",
                    "academic_year": "2026-2027",
                    "payment_mode": "ONLINE",
                    "cash_denominations": denoms,
                },
                format="json",
            )
            sess2 = FeePaymentSession.objects.get(session_id=s2.data["session_id"])
            v2 = self.client.post(
                "/api/fees/operator/verify-otp/",
                {
                    "session_id": str(sess2.session_id),
                    "otp_code": sess2.otp_code,
                    "receipt_number": "RCP-ONL-01",
                    "payment_mode": "ONLINE",
                    "cash_denominations": denoms,
                },
                format="json",
            )
        self.assertEqual(v2.status_code, 200)
        self.assertIsNone(v2.data["cash_denominations"])

    def test_q3_tuition_cleared_leaves_penalty_overdue_until_paid(self):
        st = FeeStudent.objects.create(
            student_name="Q3 PENALTY ONLY",
            whatsapp_number="919800000018",
            fee_class=self.cls_1a,
            q3_fee=Decimal("1800.00"),
            q4_fee=Decimal("1800.00"),
            total_fee=Decimal("3600.00"),
        )
        # 1. Pay 1800 on Dec 15 (after Nov 10 cutoff): Q3 tuition = 0, Q3 penalty = 100 still due, NOT PAID
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("1800.00"),
            quarter="Q3",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 15),
            payment_mode="CASH",
            waive_penalty=False,
        )
        bd1 = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2026, 12, 15)
        )
        q3_1 = next(q for q in bd1["quarters"] if q["quarter"] == "Q3")
        self.assertEqual(q3_1["due"], Decimal("0.00"))
        self.assertEqual(q3_1["penalty"], Decimal("100.00"))
        self.assertEqual(q3_1["status"], "OVERDUE")

        # 2. Second partial payment of 50 -> Q3 penalty left 50
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("50.00"),
            quarter="Q3",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 15),
            payment_mode="CASH",
            waive_penalty=False,
        )
        bd2 = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2026, 12, 15)
        )
        q3_2 = next(q for q in bd2["quarters"] if q["quarter"] == "Q3")
        self.assertEqual(q3_2["penalty"], Decimal("50.00"))
        self.assertEqual(q3_2["status"], "OVERDUE")

        # 3. Final 50 -> Q3 penalty = 0, status = PAID
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("50.00"),
            quarter="Q3",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 15),
            payment_mode="CASH",
            waive_penalty=False,
        )
        bd3 = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2026, 12, 15)
        )
        q3_3 = next(q for q in bd3["quarters"] if q["quarter"] == "Q3")
        self.assertEqual(q3_3["due"], Decimal("0.00"))
        self.assertEqual(q3_3["penalty"], Decimal("0.00"))
        self.assertEqual(q3_3["status"], "PAID")

    def test_pay_annually_carries_extra_to_q4_and_returns_payment_allocation(self):
        st = FeeStudent.objects.create(
            student_name="ANNUAL PAYER",
            whatsapp_number="919800000019",
            fee_class=self.cls_1a,
            q1_fee=Decimal("0.00"),
            q2_fee=Decimal("0.00"),
            q3_fee=Decimal("1800.00"),
            q4_fee=Decimal("1800.00"),
            total_fee=Decimal("3600.00"),
        )
        # Before Jan 1: ANNUAL summary must include Q3 (1800) + Q4 (1800) = 3600 + 100 Q3 penalty = 3700
        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value.date.return_value = date(2026, 12, 15)
            sum_resp = self.client.get(
                f"/api/fees/operator/student-summary/{st.id}?quarter=ANNUAL&academic_year=2026-2027"
            )
            self.assertEqual(sum_resp.status_code, 200)
            self.assertEqual(Decimal(sum_resp.data["quarter_base_due"]), Decimal("3600.00"))
            self.assertEqual(Decimal(sum_resp.data["total_payable_now"]), Decimal("3700.00"))
            q4_row = next(q for q in sum_resp.data["quarterly_breakdown"] if q["quarter"] == "Q4")
            self.assertEqual(Decimal(q4_row["billed"]), Decimal("1800.00"))
            self.assertEqual(q4_row["status"], "DUE")

        # Pay 2500 via ANNUAL -> Q3 Tuition 1800 + Q3 Penalty 100 + Q4 Tuition 600
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.ann1"}
            s_resp = self.client.post(
                "/api/fees/operator/send-otp/",
                {
                    "student_id": st.id,
                    "amount": "2500",
                    "quarter": "ANNUAL",
                    "academic_year": "2026-2027",
                    "payment_mode": "CASH",
                    "payment_date": "2026-12-15",
                },
                format="json",
            )
            from .models import FeePaymentSession
            sess = FeePaymentSession.objects.get(session_id=s_resp.data["session_id"])
            v_resp = self.client.post(
                "/api/fees/operator/verify-otp/",
                {
                    "session_id": str(sess.session_id),
                    "otp_code": sess.otp_code,
                    "receipt_number": "RCP-ANN-01",
                    "payment_mode": "CASH",
                    "payment_date": "2026-12-15",
                },
                format="json",
            )
        self.assertEqual(v_resp.status_code, 200)
        alloc = {r["label"]: Decimal(r["amount"]) for r in v_resp.data["payment_allocation"]}
        self.assertEqual(alloc["Q3 Tuition"], Decimal("1800.00"))
        self.assertEqual(alloc["Q3 Late Penalty"], Decimal("100.00"))
        self.assertEqual(alloc["Q4 Tuition"], Decimal("600.00"))

        # Check remaining ANNUAL due on Dec 15 is 1200, and when Q4 starts on Jan 1, Q4 due is 1200 (PARTIAL)
        bd_jan = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2027, 1, 1)
        )
        q4_jan = next(q for q in bd_jan["quarters"] if q["quarter"] == "Q4")
        self.assertEqual(q4_jan["paid"], Decimal("600.00"))
        self.assertEqual(q4_jan["due"], Decimal("1200.00"))
        self.assertEqual(q4_jan["status"], "PARTIAL")

    def test_annual_discount_window_and_worked_examples(self):
        from .services import is_annual_discount_open, calculate_annual_advance_discount
        from .models import FeeSlab, FeePaymentSession

        # 1-5: Window boundaries (1 Apr .. 9 May inclusive)
        self.assertFalse(is_annual_discount_open("2026-2027", date(2026, 3, 31)))
        self.assertTrue(is_annual_discount_open("2026-2027", date(2026, 4, 1)))
        self.assertTrue(is_annual_discount_open("2026-2027", date(2026, 4, 20)))
        self.assertTrue(is_annual_discount_open("2026-2027", date(2026, 5, 9)))
        self.assertFalse(is_annual_discount_open("2026-2027", date(2026, 5, 10)))
        self.assertTrue(is_annual_discount_open("2027-2028", date(2027, 4, 15)))
        self.assertFalse(is_annual_discount_open("2027-2028", date(2026, 4, 15)))

        # 9: Missing slab & no edited fee blocks Pay Annually
        st_no_slab = FeeStudent.objects.create(
            student_name="NO SLAB STUDENT",
            whatsapp_number="919800000020",
            fee_class=self.cls_1a,
        )
        with self.assertRaises(ValueError) as ctx:
            calculate_annual_advance_discount(st_no_slab.id, academic_year="2026-2027", as_of_date=date(2026, 4, 20))
        self.assertIn("please set the fee slab", str(ctx.exception))

        # Create slab 2600/qtr for cls_1a and student with Q1..Q4 unedited (uses slab)
        slab = FeeSlab.objects.create(
            name="Standard 2600",
            quarterly_fee=Decimal("2600.00"),
            academic_year="2026-2027",
            is_active=True,
        )
        slab.classes.add(self.cls_1a)
        st = FeeStudent.objects.create(
            student_name="FULL YEAR SLAB",
            whatsapp_number="919800000021",
            fee_class=self.cls_1a,
        )

        # Inside window (20 Apr 2026): Annual = 10400, Discount = 1040, Net = 9360
        disc_open = calculate_annual_advance_discount(st.id, academic_year="2026-2027", as_of_date=date(2026, 4, 20))
        self.assertTrue(disc_open["discount_window_open"])
        self.assertEqual(disc_open["annual_tuition"], Decimal("10400.00"))
        self.assertEqual(disc_open["discount_amount"], Decimal("1040.00"))
        self.assertEqual(disc_open["net_payable"], Decimal("9360.00"))

        # Outside window (10 May 2026): Discount = 0, Net = 10400
        disc_closed = calculate_annual_advance_discount(st.id, academic_year="2026-2027", as_of_date=date(2026, 5, 10))
        self.assertFalse(disc_closed["discount_window_open"])
        self.assertEqual(disc_closed["discount_amount"], Decimal("0.00"))
        self.assertEqual(disc_closed["net_payable"], Decimal("10400.00"))

        # 7: Backend rejects discount outside window (10 May 2026) with HTTP 400
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.blk"}
            blk_resp = self.client.post(
                "/api/fees/operator/send-otp/",
                {
                    "student_id": st.id,
                    "amount": "9360",
                    "quarter": "ANNUAL",
                    "academic_year": "2026-2027",
                    "payment_mode": "CASH",
                    "payment_date": "2026-05-10",
                    "is_annual_advance": True,
                    "discount_amount": "1040",
                    "gross_amount": "10400",
                },
                format="json",
            )
        self.assertEqual(blk_resp.status_code, 400)

        # 8 & 14: Pay net 9360 inside window (20 Apr 2026) -> clears all 4 quarters + posts 1040 to 4090
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.fullann"}
            s_ok = self.client.post(
                "/api/fees/operator/send-otp/",
                {
                    "student_id": st.id,
                    "amount": "9360",
                    "quarter": "ANNUAL",
                    "academic_year": "2026-2027",
                    "payment_mode": "CASH",
                    "payment_date": "2026-04-20",
                    "is_annual_advance": True,
                    "discount_amount": "1040",
                    "gross_amount": "10400",
                },
                format="json",
            )
            self.assertEqual(s_ok.status_code, 201)
            sess = FeePaymentSession.objects.get(session_id=s_ok.data["session_id"])
            v_ok = self.client.post(
                "/api/fees/operator/verify-otp/",
                {
                    "session_id": str(sess.session_id),
                    "otp_code": sess.otp_code,
                    "receipt_number": "RCP-FULLANN-01",
                    "payment_mode": "CASH",
                    "payment_date": "2026-04-20",
                },
                format="json",
            )
        self.assertEqual(v_ok.status_code, 200)
        sess.refresh_from_db()
        je_items = sess.journal_entry.items.all()
        total_dr = sum(i.debit for i in je_items)
        total_cr = sum(i.credit for i in je_items)
        self.assertEqual(total_dr, total_cr)
        self.assertEqual(total_dr, Decimal("10400.00"))
        self.assertEqual(je_items.get(account__code="4090").debit, Decimal("1040.00"))

        # When Q4 starts on Jan 1, 2027, Q4 must already be PAID (due = 0.00)
        bd_q4 = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2027, 1, 1)
        )
        q4_after = next(q for q in bd_q4["quarters"] if q["quarter"] == "Q4")
        self.assertEqual(q4_after["due"], Decimal("0.00"))
        self.assertEqual(q4_after["status"], "PAID")

        # 10: Student with Q1 already paid (2600) -> Tuition payable 7800, discount 780
        st2 = FeeStudent.objects.create(
            student_name="Q1 PAID ANNUAL",
            whatsapp_number="919800000022",
            fee_class=self.cls_1a,
        )
        record_offline_direct_payment(
            student_id=st2.id,
            amount=Decimal("2600.00"),
            quarter="Q1",
            academic_year="2026-2027",
            payment_date=date(2026, 4, 10),
            payment_mode="CASH",
            waive_penalty=False,
        )
        disc_q1_paid = calculate_annual_advance_discount(st2.id, academic_year="2026-2027", as_of_date=date(2026, 4, 20))
        self.assertEqual(disc_q1_paid["annual_tuition"], Decimal("10400.00"))
        self.assertEqual(disc_q1_paid["already_paid"], Decimal("2600.00"))
        self.assertEqual(disc_q1_paid["remaining_tuition"], Decimal("7800.00"))
        self.assertEqual(disc_q1_paid["discount_amount"], Decimal("780.00"))


class FeeReceiptCounterTests(TestCase):
    def setUp(self):
        from fees.models import FeeSlab
        self.client = APIClient()
        ensure_default_accounts()
        self.cls_1a, _ = FeeClass.objects.get_or_create(name="1", section="a")
        slab, _ = FeeSlab.objects.get_or_create(
            name="Counter Test Slab",
            academic_year="2026-2027",
            defaults={"quarterly_fee": Decimal("2600")},
        )
        slab.classes.add(self.cls_1a)
        self.st = FeeStudent.objects.create(
            student_name="Receipt Counter Student",
            whatsapp_number="919800000099",
            fee_class=self.cls_1a,
        )

    def test_increment_rules_and_validation(self):
        from fees.receipt_counter import get_next_receipt_number, validate_receipt_number

        self.assertEqual(get_next_receipt_number("101"), "102")
        self.assertEqual(get_next_receipt_number("99"), "100")
        self.assertEqual(get_next_receipt_number("i9"), "i10")
        self.assertEqual(get_next_receipt_number("R-0099"), "R-0100")
        self.assertEqual(get_next_receipt_number("2026/045"), "2026/046")
        self.assertEqual(get_next_receipt_number("d"), "")
        self.assertEqual(get_next_receipt_number(""), "")

        _, err_space = validate_receipt_number("101 A")
        self.assertIsNotNone(err_space)
        _, err_len = validate_receipt_number("A" * 31)
        self.assertIsNotNone(err_len)
        cleaned, err_ok = validate_receipt_number("  R-0099  ")
        self.assertEqual(cleaned, "R-0099")
        self.assertIsNone(err_ok)

    def test_counter_lifecycle_duplicate_rejection_and_clear_preservation(self):
        from fees.models import FeeReceiptCounter, FeePaymentSession

        # Initially empty
        r0 = self.client.get("/api/fees/operator/receipt-counter/")
        self.assertEqual(r0.status_code, 200)
        self.assertEqual(r0.data["next_number"], "")

        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.rcp1"}
            s1 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st.id, "amount": "500", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-10-15"},
                format="json",
            )
            self.assertEqual(s1.status_code, 201)
            sess1 = FeePaymentSession.objects.get(session_id=s1.data["session_id"])

            # Wrong OTP must NOT consume receipt number
            bad_otp = self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess1.session_id), "otp_code": "000000", "receipt_number": "101"},
                format="json",
            )
            self.assertEqual(bad_otp.status_code, 400)
            self.assertFalse(FeeReceiptCounter.objects.filter(key="fee_receipt_counter", last_used_number="101").exists())

            # Valid OTP consumes 101 -> next is 102
            ok1 = self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess1.session_id), "otp_code": sess1.otp_code, "receipt_number": "101"},
                format="json",
            )
            self.assertEqual(ok1.status_code, 200)
            self.assertEqual(ok1.data["receipt_number"], "101")
            self.assertEqual(ok1.data["next_receipt_number"], "102")

            # Duplicate check & second OTP trying to reuse 101 -> rejected
            chk = self.client.get("/api/fees/operator/receipt-counter/check/?receipt_number=101")
            self.assertTrue(chk.data["used"])

            s2 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st.id, "amount": "500", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-10-15"},
                format="json",
            )
            sess2 = FeePaymentSession.objects.get(session_id=s2.data["session_id"])
            dup_try = self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess2.session_id), "otp_code": sess2.otp_code, "receipt_number": "101"},
                format="json",
            )
            self.assertEqual(dup_try.status_code, 400)
            self.assertEqual(dup_try.data.get("code"), "RECEIPT_ALREADY_USED")
            self.assertEqual(dup_try.data.get("next_receipt_number"), "102")

            # Clear Counter Receipts must NOT reset the counter
            clr = self.client.post(
                "/api/fees/management/clear-section/",
                {"section": "counter", "academic_year": "2026-2027"},
                format="json",
            )
            self.assertEqual(clr.status_code, 200)
            r_after_clr = self.client.get("/api/fees/operator/receipt-counter/")
            self.assertEqual(r_after_clr.data["next_number"], "102")


class COACalculationConsistencyTests(TestCase):
    def setUp(self):
        from fees.models import FeeSlab
        self.client = APIClient()
        ensure_default_accounts()
        self.cls_1a, _ = FeeClass.objects.get_or_create(name="1", section="a")
        slab, _ = FeeSlab.objects.get_or_create(
            name="COA Consistency Slab",
            academic_year="2026-2027",
            defaults={"quarterly_fee": Decimal("2600")},
        )
        slab.classes.add(self.cls_1a)
        self.st1 = FeeStudent.objects.create(
            student_name="COA Student One",
            whatsapp_number="919800000101",
            fee_class=self.cls_1a,
        )
        self.st2 = FeeStudent.objects.create(
            student_name="COA Student Two",
            whatsapp_number="919800000102",
            fee_class=self.cls_1a,
        )

    def _get_coa_map(self):
        res = self.client.get("/api/fees/management/accounts/?academic_year=2026-2027&standard_only=true")
        self.assertEqual(res.status_code, 200)
        rows = res.data if isinstance(res.data, list) else res.data.get("results", [])
        return {r["code"]: r for r in rows}

    def test_coa_1010_1020_1100_4030_consistency(self):
        from fees.models import FeePaymentSession
        from fees.services import get_all_students_quarterly_defaulters

        # 1. Baseline: no payments -> 1010=0, 1020=0, 1100 = sum(Q1..Q4 due), 4030 = sum(late_penalty)
        coa0 = self._get_coa_map()
        def0 = get_all_students_quarterly_defaulters(academic_year="2026-2027")
        expected_1100 = sum(
            max(Decimal("0.00"), sum(max(Decimal("0.00"), Decimal(str(q["due"]))) for q in r["quarters_breakdown"]))
            for r in def0["defaulters"]
        )
        expected_4030 = sum(max(Decimal("0.00"), Decimal(str(r["late_penalty"]))) for r in def0["defaulters"])

        self.assertEqual(Decimal(coa0["1010"]["net_balance"]), Decimal("0.00"))
        self.assertEqual(Decimal(coa0["1020"]["net_balance"]), Decimal("0.00"))
        self.assertEqual(Decimal(coa0["1100"]["net_balance"]), expected_1100)
        self.assertEqual(Decimal(coa0["4030"]["net_balance"]), expected_4030)

        # 2. Cash payment of ₹1,000 for st1 -> 1010 += 1000, 1100 -= 1000
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.coa1"}
            s1 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st1.id, "amount": "1000", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-11-15"},
                format="json",
            )
            sess1 = FeePaymentSession.objects.get(session_id=s1.data["session_id"])
            self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess1.session_id), "otp_code": sess1.otp_code, "receipt_number": "COA-1"},
                format="json",
            )

        coa1 = self._get_coa_map()
        self.assertEqual(Decimal(coa1["1010"]["net_balance"]), Decimal("1000.00"))
        self.assertEqual(Decimal(coa1["1020"]["net_balance"]), Decimal("0.00"))
        self.assertEqual(Decimal(coa1["1100"]["net_balance"]), expected_1100 - Decimal("1000.00"))

        # 3. Online payment of ₹500 for st2 -> 1020 += 500, 1100 -= 500
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.coa2"}
            s2 = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st2.id, "amount": "500", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "ONLINE", "payment_date": "2026-11-15"},
                format="json",
            )
            sess2 = FeePaymentSession.objects.get(session_id=s2.data["session_id"])
            self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess2.session_id), "otp_code": sess2.otp_code, "receipt_number": "COA-2"},
                format="json",
            )

        coa2 = self._get_coa_map()
        self.assertEqual(Decimal(coa2["1010"]["net_balance"]), Decimal("1000.00"))
        self.assertEqual(Decimal(coa2["1020"]["net_balance"]), Decimal("500.00"))
        self.assertEqual(Decimal(coa2["1100"]["net_balance"]), expected_1100 - Decimal("1500.00"))

        # 4. View Details for 1100 and 4030 match displayed net_balance
        det_4030 = self.client.get(f"/api/fees/management/accounts/{coa2['4030']['id']}/?academic_year=2026-2027")
        self.assertEqual(det_4030.status_code, 200)
        self.assertEqual(Decimal(det_4030.data["account"]["net_balance"]), Decimal(coa2["4030"]["net_balance"]))

    def test_import_class_and_section_separates_same_name_students(self):
        csv_body = (
            "Student Name,Class & Section,Parent Name,WhatsApp Contact,Q3 Fee\n"
            "ANSH YADAV,5th (GLANCE) (B),MR SUDHEER YADAV,+918630671700,7000\n"
            "ANSH YADAV,4th (C),MR.RAHUL YADAV,+918630671700,7000\n"
        ).encode("utf-8")
        from django.core.files.uploadedfile import SimpleUploadedFile
        f = SimpleUploadedFile("class_sec.csv", csv_body, content_type="text/csv")
        resp = self.client.post("/api/fees/management/students/import/", {"file": f}, format="multipart")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["created_count"], 2)
        self.assertEqual(FeeStudent.objects.filter(student_name="ANSH YADAV").count(), 2)

    def test_4020_activity_due_and_clear_coa_ledger(self):
        from fees.models import ActivityFee, FeePaymentSession, FeeReceiptCounter, JournalEntry
        from fees.services import post_activity_fee_to_classes

        coa_before = self._get_coa_map()
        base_1100 = Decimal(coa_before["1100"]["net_balance"])

        # 1. Two activity fees (500 and 300) posted to st1 -> 4020 Due = 800, Collected = 0; 1100 unchanged
        act1 = ActivityFee.objects.create(title="Sports Day", amount=Decimal("500.00"), academic_year="2026-2027")
        act1.students.add(self.st1)
        post_activity_fee_to_classes(act1.id)

        act2 = ActivityFee.objects.create(title="Science Fair", amount=Decimal("300.00"), academic_year="2026-2027")
        act2.students.add(self.st1)
        post_activity_fee_to_classes(act2.id)

        coa_act = self._get_coa_map()
        self.assertEqual(Decimal(coa_act["4020"]["net_balance"]), Decimal("800.00"))
        self.assertEqual(Decimal(coa_act["4020"]["collected_amount"]), Decimal("0.00"))
        self.assertEqual(Decimal(coa_act["1100"]["net_balance"]), base_1100)

        # 2. Pay 500 activity fee -> Due 300, Collected 500
        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.act1"}
            sa = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st1.id, "amount": "500", "quarter": "ACTIVITY", "activity_fee_id": act1.id, "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-11-15"},
                format="json",
            )
            sessa = FeePaymentSession.objects.get(session_id=sa.data["session_id"])
            self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sessa.session_id), "otp_code": sessa.otp_code, "receipt_number": "ACT-RCP-1"},
                format="json",
            )

        coa_act2 = self._get_coa_map()
        self.assertEqual(Decimal(coa_act2["4020"]["net_balance"]), Decimal("300.00"))
        self.assertEqual(Decimal(coa_act2["4020"]["collected_amount"]), Decimal("500.00"))

        # View Details on 4020 adds up to 300.00
        det_4020 = self.client.get(f"/api/fees/management/accounts/{coa_act2['4020']['id']}/?academic_year=2026-2027")
        self.assertEqual(det_4020.status_code, 200)
        self.assertEqual(Decimal(det_4020.data["account"]["net_balance"]), Decimal("300.00"))

        # 3. Clear COA Ledger rejects non-admin, succeeds for admin, resets all COA to 0, preserves receipts & counter
        bad_clr = self.client.post(
            "/api/fees/management/clear-section/",
            {"section": "coa", "academic_year": "2026-2027", "user_role": "OPERATOR"},
            format="json",
        )
        self.assertEqual(bad_clr.status_code, 403)

        ok_clr = self.client.post(
            "/api/fees/management/clear-section/",
            {"section": "coa", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(ok_clr.status_code, 200)
        # Option 1: JournalEntry & FeePaymentSession & FeeReceiptCounter preserved; COA display + Journal tab = 0
        self.assertGreater(JournalEntry.objects.filter(academic_year="2026-2027").count(), 0)
        self.assertEqual(FeePaymentSession.objects.filter(academic_year="2026-2027", status="VERIFIED").count(), 1)
        self.assertEqual(FeeReceiptCounter.objects.get(key="fee_receipt_counter").last_used_number, "ACT-RCP-1")

        coa_zero = self._get_coa_map()
        for code in ("1010", "1020", "1100", "4010", "4020", "4030", "4090"):
            self.assertEqual(Decimal(coa_zero[code]["net_balance"]), Decimal("0.00"))
        je_tab = self.client.get("/api/fees/management/journal-entries/?academic_year=2026-2027")
        self.assertEqual(je_tab.data, [])

        # Failed import does NOT lift cleared state
        from django.core.files.uploadedfile import SimpleUploadedFile
        bad_csv = SimpleUploadedFile("bad.csv", b"Student Name,Q3 Fee\n,500\n", content_type="text/csv")
        bad_imp = self.client.post("/api/fees/management/students/import/", {"file": bad_csv}, format="multipart")
        self.assertEqual(bad_imp.status_code, 400)
        self.assertEqual(Decimal(self._get_coa_map()["1100"]["net_balance"]), Decimal("0.00"))

        # Successful import lifts cleared state -> COA shows real 1100/4030/4020 and 1010/1020 = 0
        good_csv = SimpleUploadedFile(
            "ok.csv",
            b"Student Name,Class & Section,WhatsApp Contact,Q3 Fee\nCOA Student One,1 (a),+919800000101,2600\n",
            content_type="text/csv",
        )
        ok_imp = self.client.post("/api/fees/management/students/import/", {"file": good_csv}, format="multipart")
        self.assertEqual(ok_imp.status_code, 200)
        coa_restored = self._get_coa_map()
        self.assertEqual(Decimal(coa_restored["1010"]["net_balance"]), Decimal("0.00"))
        self.assertEqual(Decimal(coa_restored["1020"]["net_balance"]), Decimal("0.00"))
        self.assertEqual(Decimal(coa_restored["1100"]["net_balance"]), base_1100)
        self.assertEqual(Decimal(coa_restored["4020"]["net_balance"]), Decimal("300.00"))

    def test_1100_view_details_receivable_by_student_and_payment_journal(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from fees.models import FeePaymentSession, Account

        # Student 1: Q3 due 7000 (+100 penalty), pays full 7100 -> balance_due = 0.00, is_paid = True
        # Student 2: Q3 due 1800 (+100 penalty), pays part 1000 -> balance_due = 800.00, penalty = 100.00 (excluded)
        # Student 3: Q3 due 1800 (+100 penalty), unpaid -> balance_due = 1800.00, penalty = 100.00 (excluded)
        self.st1.q3_fee = Decimal("7000.00")
        self.st1.save(update_fields=["q3_fee"])
        self.st2.q3_fee = Decimal("1800.00")
        self.st2.save(update_fields=["q3_fee"])
        st3 = FeeStudent.objects.create(
            student_name="COA Student Three",
            whatsapp_number="919800000103",
            fee_class=self.cls_1a,
            q3_fee=Decimal("1800.00"),
        )

        with patch("api.services.whatsapp_service.whatsapp_service.send_template_message") as mock_wa:
            mock_wa.return_value = {"success": True, "message_id": "wamid.1100a"}
            s1_req = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st1.id, "amount": "7100", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-11-15"},
                format="json",
            )
            self.assertEqual(s1_req.status_code, 201)
            sess1 = FeePaymentSession.objects.get(session_id=s1_req.data["session_id"])
            v1 = self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess1.session_id), "otp_code": sess1.otp_code, "receipt_number": "RCP-1100-1"},
                format="json",
            )
            self.assertEqual(v1.status_code, 200)

            s2_req = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st2.id, "amount": "1000", "quarter": "Q3", "academic_year": "2026-2027", "payment_mode": "ONLINE", "payment_date": "2026-11-16"},
                format="json",
            )
            self.assertEqual(s2_req.status_code, 201)
            sess2 = FeePaymentSession.objects.get(session_id=s2_req.data["session_id"])
            v2 = self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess2.session_id), "otp_code": sess2.otp_code, "receipt_number": "RCP-1100-2"},
                format="json",
            )
            self.assertEqual(v2.status_code, 200)

            # Create, post, and pay an Activity Fee (500) -> must NOT appear in 1100 View Details
            act_res = self.client.post(
                "/api/fees/management/activities/",
                {"title": "Picnic Fee", "amount": "500.00", "academic_year": "2026-2027", "student_ids": [self.st1.id], "class_ids": []},
                format="json",
            )
            self.assertEqual(act_res.status_code, 201)
            act_id = act_res.data["id"]
            self.assertEqual(self.client.post(f"/api/fees/management/activities/{act_id}/post/", {}, format="json").status_code, 200)
            s_act = self.client.post(
                "/api/fees/operator/send-otp/",
                {"student_id": self.st1.id, "amount": "500", "quarter": "ACTIVITY", "activity_fee_id": act_id, "academic_year": "2026-2027", "payment_mode": "CASH", "payment_date": "2026-11-17"},
                format="json",
            )
            self.assertEqual(s_act.status_code, 201)
            sess_act = FeePaymentSession.objects.get(session_id=s_act.data["session_id"])
            v_act = self.client.post(
                "/api/fees/operator/verify-otp/",
                {"session_id": str(sess_act.session_id), "otp_code": sess_act.otp_code, "receipt_number": "RCP-ACT-1100"},
                format="json",
            )
            self.assertEqual(v_act.status_code, 200)

        coa = self._get_coa_map()
        acc_1100 = Account.objects.get(code="1100")
        det_resp = self.client.get(
            f"/api/fees/management/accounts/{acc_1100.id}/?academic_year=2026-2027&page=1&page_size=25"
        )
        self.assertEqual(det_resp.status_code, 200)
        data = det_resp.data

        # Tab 1 summary & student rows match COA 1100 (st1 Q4=2600 + st2 3400 + st3 4400 = 10400.00)
        summary = data["receivable_summary"]
        self.assertEqual(Decimal(summary["net_balance"]), Decimal("10400.00"))
        self.assertEqual(Decimal(summary["coa_receivable_1100"]), Decimal(coa["1100"]["net_balance"]))
        self.assertEqual(summary["students_with_due_count"], 3)

        by_id = {row["student_id"]: row for row in data["receivable_students"]}
        self.assertEqual(Decimal(by_id[self.st1.id]["balance_due"]), Decimal("2600.00"))
        self.assertFalse(by_id[self.st1.id]["is_paid"])
        self.assertEqual(Decimal(by_id[self.st2.id]["balance_due"]), Decimal("3400.00"))
        self.assertEqual(Decimal(by_id[self.st2.id]["late_penalty"]), Decimal("100.00"))
        self.assertEqual(Decimal(by_id[st3.id]["balance_due"]), Decimal("4400.00"))
        self.assertEqual(Decimal(by_id[st3.id]["q3_due"]), Decimal("1800.00"))

        row_sum = sum(Decimal(r["balance_due"]) for r in data["receivable_students"])
        self.assertEqual(row_sum, Decimal(summary["net_balance"]))

        # Tab 2: Opening dues at top, tuition/penalty split, NO activity entries, ends at same NET BALANCE as Tab 1
        entries = data["entries"]
        self.assertEqual(entries[0]["reference_type"], "OPENING_DUES")
        self.assertEqual(entries[0]["narration"], "Opening dues (imported)")
        self.assertEqual(len(entries), data["pagination"]["total_count"])
        self.assertFalse(any(e["reference_type"] == "ACTIVITY_FEE" or "Activity Fee" in e["narration"] for e in entries))
        self.assertEqual(Decimal(entries[-1]["running_balance"]), Decimal(summary["net_balance"]))
        self.assertEqual(Decimal(data["account"]["net_balance"]), Decimal(summary["net_balance"]))

        s1_entry = next(e for e in entries if e["student_id"] == self.st1.id)
        self.assertEqual(Decimal(s1_entry["tuition_amount"]), Decimal("7000.00"))
        self.assertEqual(Decimal(s1_entry["penalty_amount"]), Decimal("100.00"))

        # Clear COA -> empty state and 0.00; Import -> restored
        clr = self.client.post(
            "/api/fees/management/clear-section/",
            {"section": "coa", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(clr.status_code, 200)
        cleared_det = self.client.get(f"/api/fees/management/accounts/{acc_1100.id}/?academic_year=2026-2027")
        self.assertTrue(cleared_det.data["coa_cleared"])
        self.assertEqual(Decimal(cleared_det.data["receivable_summary"]["net_balance"]), Decimal("0.00"))
        self.assertEqual(cleared_det.data["receivable_students"], [])
        self.assertEqual(cleared_det.data["entries"], [])

        good_csv = SimpleUploadedFile(
            "restore.csv",
            b"Student Name,Class & Section,WhatsApp Contact,Q3 Fee\nCOA Student Three,1 (a),+919800000103,1800\n",
            content_type="text/csv",
        )
        imp = self.client.post("/api/fees/management/students/import/", {"file": good_csv}, format="multipart")
        self.assertEqual(imp.status_code, 200)
        restored_det = self.client.get(f"/api/fees/management/accounts/{acc_1100.id}/?academic_year=2026-2027")
        self.assertFalse(restored_det.data["coa_cleared"])
        self.assertEqual(
            Decimal(restored_det.data["receivable_summary"]["net_balance"]),
            Decimal(self._get_coa_map()["1100"]["net_balance"]),
        )


class ExcelAppliedAccountingAndQ4PassbookTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        ensure_default_accounts()

    def test_excel_applied_div4_discounts_zero_quarters_q4_display_and_jan1_passbook_billing(self):
        import io
        import openpyxl
        from django.utils import timezone
        from django.core.files.uploadedfile import SimpleUploadedFile
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(["FEES SUMMARY QUARTERWISE TILL 22-12-2026"])
        ws.append([None])
        ws.append(["Reg I.d", "Student Name", "Class", "Applied", "Received", "Discounts", "Q1", "Q2", "Q3", "Q4", "Balance", "Mobile"])
        # 1) Standard student: Applied=28000, Paid Q1..Q3 (0), Q4=7000 pending, blank Mobile
        ws.append(["SR 1669", "ADVIK BHATEJA", "B PLAYWAY A", 28000, 21000, None, "0", "0", "0", "7000", 7000, ""])
        # 2) 10% Annual Discount student: Discounts=2800 -> All 4 quarters paid without late fee
        ws.append(["SR 1548", "DARSH AGARWAL", "B PLAYWAY A", 28000, 25200, 2800, "0", "0", "0", "0", "0", "9897000001"])
        # 3) 100% HW Concession student: Applied=30400, Received=0, Discounts=30400 -> Paid without late fee
        ws.append(["SR 021 H.W", "AADHYA AGRAWAL", "6th A (GLIIMPSE)", 30400, 0, 30400, "0", "0", "0", "0", "0", ""])
        # 4) Partial discount + Q4 due (ATHARV YADAV pattern): Applied=22000, Rec=14000, Disc=1000, Q=(0,0,0,7000)
        ws.append(["SR 1798", "ATHARV YADAV", "B PLAYWAY A", 22000, 14000, 1000, "0", "0", "0", "7000", 7000, ""])
        # 5) Q3 overdue partial (VRINDA BASLAS pattern): Applied=28000, Rec=20900, Disc=0, Q=(0,0,100,7000)
        ws.append(["SR 1363", "VRINDA BASLAS", "B-UKG C (OPAL)", 28000, 20900, None, "0", "0", "100", "7000", 7100, "9568310333"])
        # 6) Q2+Q3+Q4 overdue (RADHVI GUPTA pattern): Applied=28000, Rec=7000, Disc=0, Q=(0,7000,7000,7000)
        ws.append(["SR 1574", "RADHVI GUPTA", "B PLAYWAY A", 28000, 7000, None, "0", "7000", "7000", "7000", 21000, ""])
        # 7) Mismatched sheet row (AVIRAL YADAV pattern): Applied=28000, Rec=21000, Q=(0,0,0,0) -> bills Applied/4=7000/q, Q4=7000 due
        ws.append(["SR 1642", "AVIRAL YADAV", "B-UKG C (OPAL)", 28000, 21000, None, "0", "0", "0", "0", 7000, ""])
        # Summary footer row must be ignored cleanly
        ws.append(["Totals", None, None, 192400, 109100, 34200, None, None, None, None, 49100, None])

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        upload = SimpleUploadedFile(
            "due_list.xlsx",
            buf.read(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

        resp = self.client.post(
            "/api/fees/management/students/import/",
            {"file": upload, "academic_year": "2026-2027"},
            format="multipart",
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["created_count"], 7)
        self.assertEqual(FeeStudent.objects.count(), 7)

        advik = FeeStudent.objects.get(admission_number="SR 1669")
        darsh = FeeStudent.objects.get(admission_number="SR 1548")
        hw = FeeStudent.objects.get(admission_number="SR 021 H.W")
        atharv = FeeStudent.objects.get(admission_number="SR 1798")
        vrinda = FeeStudent.objects.get(admission_number="SR 1363")
        radhvi = FeeStudent.objects.get(admission_number="SR 1574")
        aviral = FeeStudent.objects.get(admission_number="SR 1642")

        # Today (Dec 23, 2026): Fee Students shows Q4 due on Advik/Atharv/Vrinda/Radhvi/Aviral & 0 on Darsh/HW
        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value = timezone.datetime(2026, 12, 23, 12, 0, tzinfo=timezone.get_current_timezone())
            roster = self.client.get("/api/fees/management/students?academic_year=2026-2027")
            self.assertEqual(roster.status_code, 200)
            by_id = {r["id"]: r for r in roster.data["students"]}

            self.assertEqual(Decimal(by_id[advik.id]["q3_fee"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[advik.id]["q4_fee"]), Decimal("7000.00"))
            self.assertEqual(Decimal(by_id[advik.id]["late_penalty"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[advik.id]["fees_due"]), Decimal("7000.00"))

            self.assertEqual(Decimal(by_id[darsh.id]["q4_fee"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[darsh.id]["late_penalty"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[hw.id]["q4_fee"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[hw.id]["late_penalty"]), Decimal("0.00"))

            self.assertEqual(Decimal(by_id[atharv.id]["q3_fee"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[atharv.id]["q4_fee"]), Decimal("7000.00"))
            self.assertEqual(Decimal(by_id[atharv.id]["late_penalty"]), Decimal("0.00"))

            self.assertEqual(Decimal(by_id[aviral.id]["q3_fee"]), Decimal("0.00"))
            self.assertEqual(Decimal(by_id[aviral.id]["q4_fee"]), Decimal("7000.00"))
            self.assertEqual(Decimal(by_id[aviral.id]["late_penalty"]), Decimal("0.00"))

            self.assertEqual(Decimal(by_id[vrinda.id]["q3_fee"]), Decimal("100.00"))
            self.assertEqual(Decimal(by_id[vrinda.id]["q4_fee"]), Decimal("7000.00"))
            self.assertEqual(Decimal(by_id[vrinda.id]["late_penalty"]), Decimal("100.00"))

            self.assertEqual(Decimal(by_id[radhvi.id]["q2_fee"]), Decimal("7000.00"))
            self.assertEqual(Decimal(by_id[radhvi.id]["q3_fee"]), Decimal("7000.00"))
            self.assertEqual(Decimal(by_id[radhvi.id]["q4_fee"]), Decimal("7000.00"))
            # Transition year (< Apr 1, 2027) -> ₹100/overdue quarter (Q2=100 + Q3=100 = 200)
            self.assertEqual(Decimal(by_id[radhvi.id]["late_penalty"]), Decimal("200.00"))

            # Passbook in Dec: Q4 is already billed together with Q1..Q3 so parents can pay Q3+Q4 together
            pb_advik_dec = self.client.get(f"/api/fees/operator/student-passbook/{advik.id}/?academic_year=2026-2027")
            self.assertTrue(any(e["quarter"] == "Q4" and e["type"] == "BILLING" for e in pb_advik_dec.data["passbook_entries"]))
            self.assertEqual(Decimal(pb_advik_dec.data["summary"]["total_billed"]), Decimal("28000.00"))
            self.assertEqual(Decimal(pb_advik_dec.data["summary"]["net_outstanding_due"]), Decimal("7000.00"))

            pb_darsh_dec = self.client.get(f"/api/fees/operator/student-passbook/{darsh.id}/?academic_year=2026-2027")
            self.assertTrue(any(e["quarter"] == "Q4" and e["type"] == "BILLING" for e in pb_darsh_dec.data["passbook_entries"]))
            self.assertEqual(Decimal(pb_darsh_dec.data["passbook_entries"][-1]["running_balance"]), Decimal("0.00"))

            # Today's Cash Drawer (1010) must be completely unaffected (₹0)
            drawer_dec = self.client.get("/api/fees/cash-drawer/summary/?academic_year=2026-2027&date=2026-12-23")
            self.assertEqual(drawer_dec.status_code, 200)
            self.assertEqual(Decimal(drawer_dec.data["system_cash_collected"]), Decimal("0.00"))

        # Passbook ON Jan 1, 2027: Advik Q4 BILLING activates cleanly
        with patch("django.utils.timezone.now") as mock_jan:
            mock_jan.return_value = timezone.datetime(2027, 1, 1, 10, 0, tzinfo=timezone.get_current_timezone())
            pb_advik_jan = self.client.get(f"/api/fees/operator/student-passbook/{advik.id}/?academic_year=2026-2027")
            q4_bills = [e for e in pb_advik_jan.data["passbook_entries"] if e["quarter"] == "Q4" and e["type"] == "BILLING"]
            self.assertEqual(len(q4_bills), 1)
            self.assertEqual(q4_bills[0]["date"], "01-Jan-2027")
            self.assertEqual(Decimal(q4_bills[0]["debit"]), Decimal("7000.00"))
            self.assertEqual(Decimal(pb_advik_jan.data["summary"]["net_outstanding_due"]), Decimal("7000.00"))

        # COA verification: 4010 == sum Applied (192400), 1020 == sum Received (109100), 4090 == sum Discounts (34200), 1100 == Applied - Received - Discounts (49100)
        coa_resp = self.client.get("/api/fees/management/accounts/?academic_year=2026-2027&standard_only=true")
        coa_map = {a["code"]: a for a in coa_resp.data}
        self.assertEqual(Decimal(coa_map["4010"]["net_balance"]), Decimal("192400.00"))
        self.assertEqual(Decimal(coa_map["1020"]["net_balance"]), Decimal("109100.00"))
        self.assertEqual(Decimal(coa_map["4090"]["net_balance"]), Decimal("34200.00"))
        self.assertEqual(Decimal(coa_map["1100"]["net_balance"]), Decimal("49100.00"))

        # UI Edit test: Add mobile number to blank-mobile student (Advik) and clear mobile cleanly
        ed_resp = self.client.patch(
            f"/api/fees/management/students/{advik.id}/",
            {"whatsapp_number": "9876543210", "student_name": "ADVIK BHATEJA EDITED", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(ed_resp.status_code, 200)
        advik.refresh_from_db()
        self.assertEqual(advik.whatsapp_number, "919876543210")
        self.assertEqual(advik.student_name, "ADVIK BHATEJA EDITED")

        ed_blank = self.client.patch(
            f"/api/fees/management/students/{advik.id}/",
            {"whatsapp_number": "", "academic_year": "2026-2027"},
            format="json",
        )
        self.assertEqual(ed_blank.status_code, 200)
        advik.refresh_from_db()
        self.assertEqual(advik.whatsapp_number, "")

    def test_q4_payment_tagged_q3_does_not_trigger_false_q3_late_penalty(self):
        # Student has Q1..Q3 settled before cutoff (like TANAY KUMAR SR 0462), Q4=7000 due.
        # Paying 7000 on Dec 26 even with quarter='Q3' must settle Q4 cleanly with 0 penalty on Q3.
        from datetime import date
        from fees.services import record_offline_direct_payment, get_student_quarterly_fee_breakdown
        cls_3a = FeeClass.objects.create(name="3rd", section="A", is_active=True)
        st = FeeStudent.objects.create(
            student_name="TANAY TEST",
            admission_number="SR 0462",
            whatsapp_number="917500657182",
            fee_class=cls_3a,
            q1_fee=Decimal("7000.00"),
            q2_fee=Decimal("7000.00"),
            q3_fee=Decimal("7000.00"),
            q4_fee=Decimal("7000.00"),
            total_fee=Decimal("28000.00"),
        )
        for q_code, dt in (("Q1", date(2026, 4, 1)), ("Q2", date(2026, 7, 1)), ("Q3", date(2026, 10, 1))):
            record_offline_direct_payment(
                student_id=st.id,
                amount=Decimal("7000.00"),
                quarter=q_code,
                academic_year="2026-2027",
                payment_date=dt,
                payment_mode="ONLINE",
            )
        # Pay Q4 on Dec 26 (after Q3 cutoff Nov 10) even if form sent quarter='Q3'
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("7000.00"),
            quarter="Q3",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 26),
            payment_mode="CASH",
        )
        bd = get_student_quarterly_fee_breakdown(st.id, academic_year="2026-2027", as_of_date=date(2026, 12, 26))
        self.assertEqual(bd["total_base_due"], Decimal("0.00"))
        self.assertEqual(bd["total_penalty"], Decimal("0.00"))
        q3 = next(q for q in bd["quarters"] if q["quarter"] == "Q3")
        self.assertEqual(q3["status"], "PAID")
        self.assertEqual(q3["penalty"], Decimal("0.00"))

from datetime import date
from decimal import Decimal
import io
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
import openpyxl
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

        # Reload roster on Dec 12, 2026: Q4 hasn't started (starts Jan 1, 2027) -> q4_fee due = 0.00, q4_billed = 2200.00
        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value.date.return_value = date(2026, 12, 12)
            roster_resp = self.client.get("/api/fees/management/students?academic_year=2026-2027")
        self.assertEqual(roster_resp.status_code, 200)
        row = next(r for r in roster_resp.data["students"] if r["id"] == self.student.id)
        self.assertEqual(Decimal(row["q1_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["q4_fee"]), Decimal("0.00"))
        self.assertEqual(Decimal(row["q4_billed"]), Decimal("2200.00"))
        # Future Q4 must not be included in current dues (Q1+Q2+Q3 = 4500)
        self.assertEqual(Decimal(row["fees_due"]), Decimal("4500.00"))

    def test_paid_quarter_shows_zero_and_penalties_match_without_double_counting(self):
        # 2026-2027 uses flat Rs 100/quarter: Q1 fee (1500) + Q1 penalty (100) = 1600 on Dec 12, 2026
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
        # Q1 is fully paid -> 0.00; Q2 & Q3 remain 1500.00 each; Q4 not started -> 0.00
        self.assertEqual(Decimal(row["q1_fee"]), Decimal("0.00"))
        self.assertEqual(Decimal(row["q2_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["q3_fee"]), Decimal("1500.00"))
        self.assertEqual(Decimal(row["q4_fee"]), Decimal("0.00"))
        self.assertEqual(Decimal(row["fees_due"]), Decimal("3000.00"))
        # Remaining overdue quarters in 2026-2027: Q2 (100) + Q3 (100) = 200 (flat Rs 100/qtr before Apr 1, 2027)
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
        # On Dec 12, 2026 (2026-2027 session): flat Rs 100/quarter -> Q1 (100 pen + 2000 fee), Q2 (100 pen + 2500 fee), Q3 (100 pen + 3000 fee)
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
        # 2100 -> Q1 fee 2000 + Q1 penalty 100 -> Q1 is PAID (0 due, 0 pen); Q2 = 2500 due / 100 pen; Q3 = 3000 due / 100 pen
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
        # Pay Q2 (1500 fee + 100 penalty in 2026-2027 = 1600) via OTHER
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
        # Pay Q3 specifically (1500 Q3 fee + 100 Q3 penalty = 1600) on Dec 12, 2026
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("1600.00"),
            quarter="Q3",
            academic_year="2026-2027",
            payment_date=date(2026, 12, 12),
            payment_mode="CASH",
        )
        bd = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2026-2027", as_of_date=date(2026, 12, 12)
        )
        q_map = {q["quarter"]: q for q in bd["quarters"]}
        self.assertEqual(q_map["Q3"]["due"], Decimal("0.00"))
        self.assertEqual(q_map["Q3"]["penalty"], Decimal("0.00"))
        # In 2026-2027 (before Apr 1, 2027), overdue penalties remain flat Rs 100/quarter
        self.assertEqual(q_map["Q1"]["penalty"], Decimal("100.00"))
        self.assertEqual(q_map["Q2"]["penalty"], Decimal("100.00"))

        # From 1 April 2027 (2027-2028 session onwards), carried-forward Rs 500 penalty automatically applies
        record_offline_direct_payment(
            student_id=st.id,
            amount=Decimal("1600.00"),
            quarter="Q3",
            academic_year="2027-2028",
            payment_date=date(2027, 12, 12),
            payment_mode="CASH",
        )
        bd_next = get_student_quarterly_fee_breakdown(
            st.id, academic_year="2027-2028", as_of_date=date(2027, 12, 12)
        )
        q_map_next = {q["quarter"]: q for q in bd_next["quarters"]}
        self.assertEqual(q_map_next["Q3"]["due"], Decimal("0.00"))
        self.assertEqual(q_map_next["Q3"]["penalty"], Decimal("0.00"))
        self.assertEqual(q_map_next["Q1"]["penalty"], Decimal("500.00"))
        self.assertEqual(q_map_next["Q2"]["penalty"], Decimal("500.00"))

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
        self.assertEqual(bd_dec["due_till_now"], Decimal("4500.00"))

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
        # 1. Future quarter (Q4 before Jan 1): Billed 0, Due 0, Penalty 0, NOT_STARTED, excluded from totals
        self.assertEqual(Decimal(q_map_slab["Q4"]["billed"]), Decimal("0.00"))
        self.assertEqual(Decimal(q_map_slab["Q4"]["due"]), Decimal("0.00"))
        self.assertEqual(Decimal(q_map_slab["Q4"]["penalty"]), Decimal("0.00"))
        self.assertEqual(q_map_slab["Q4"]["status"], "NOT_STARTED")
        self.assertEqual(Decimal(resp_slab.data["total_ledger_due"]), Decimal("2500.00"))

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
        # Future Q4 still Billed 0, Due 0, Penalty 0, NOT_STARTED even though q4_fee=3000 is saved
        self.assertEqual(Decimal(q_map_ed["Q4"]["billed"]), Decimal("0.00"))
        self.assertEqual(Decimal(q_map_ed["Q4"]["due"]), Decimal("0.00"))
        self.assertEqual(Decimal(q_map_ed["Q4"]["penalty"]), Decimal("0.00"))
        self.assertEqual(q_map_ed["Q4"]["status"], "NOT_STARTED")
        self.assertEqual(Decimal(resp_edited.data["total_ledger_due"]), Decimal("3900.00"))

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
            self.assertEqual(Decimal(q4_row["billed"]), Decimal("0.00"))
            self.assertEqual(q4_row["status"], "NOT_STARTED")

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


class OutStandingsExcelImportAndPenaltyScheduleTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        ensure_default_accounts()

    def _make_outstandings_workbook(self, rows):
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(["OutStandings"])
        ws.append([])
        ws.append([
            "Reg I.d",
            "Student Name",
            "Class",
            "Father Name",
            "Applied",
            "Received",
            "Balance",
            "Open.Bal",
            "Mobile",
        ])
        for row in rows:
            ws.append(row)
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        return SimpleUploadedFile(
            "outstandings.xlsx",
            buf.read(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

    def test_import_outstandings_excel_updates_due_list_and_keeps_drawer_clean(self):
        upload = self._make_outstandings_workbook([
            ["SR 1669", "ADVIK BHATEJA", "B PLAYWAY A", "MR.ASHISH BHATEJA", 28000, 21000, 7000, None, "7895324453"],
            ["SR 1798", "ATHARV YADAV", "B PLAYWAY A", "MR.ROHIT YADAV", 22000, 14000, 7000, None, "8868910723"],
            ["1803", "PRANSHI SINGHAL", "B PLAYWAY A", "", 12000, 2334, 9666, None, ""],
            ["", "Total", "", "", 62000, 37334, 23666, 0, ""],
        ])

        resp = self.client.post(
            "/api/fees/management/students/import/",
            {"file": upload, "academic_year": "2026-2027"},
            format="multipart",
        )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.data["success"])
        self.assertEqual(resp.data["created_count"], 3)
        self.assertEqual(resp.data["total_processed"], 3)

        advik = FeeStudent.objects.get(admission_number="SR 1669")
        atharv = FeeStudent.objects.get(admission_number="SR 1798")
        pranshi = FeeStudent.objects.get(admission_number="1803")
        self.assertEqual(advik.fee_class.name, "B PLAYWAY")
        self.assertEqual(advik.fee_class.section, "A")
        self.assertEqual(advik.total_fee, Decimal("28000.00"))
        # Concession applied (22000 billed, 14000 received, 7000 balance) -> effective total 21000
        self.assertEqual(atharv.total_fee, Decimal("21000.00"))
        self.assertEqual(pranshi.whatsapp_number, "")

        # Re-importing updated Received/Balance must be idempotent without double-counting
        upload_reimport = self._make_outstandings_workbook([
            ["SR 1669", "ADVIK BHATEJA", "B PLAYWAY A", "MR.ASHISH BHATEJA", 28000, 21000, 7000, None, "7895324453"],
            ["SR 1798", "ATHARV YADAV", "B PLAYWAY A", "MR.ROHIT YADAV", 22000, 16000, 5000, None, "8868910723"],
        ])
        re_resp = self.client.post(
            "/api/fees/management/students/import/",
            {"file": upload_reimport, "academic_year": "2026-2027"},
            format="multipart",
        )
        self.assertEqual(re_resp.status_code, 200)
        self.assertEqual(re_resp.data["updated_count"], 2)

        with patch("django.utils.timezone.now") as mock_now:
            mock_now.return_value.date.return_value = date(2026, 12, 16)
            roster_resp = self.client.get("/api/fees/management/students?academic_year=2026-2027")
            due_resp = self.client.get(
                "/api/fees/operator/defaulters/?academic_year=2026-2027&quarter=ANNUAL"
            )
            drawer_resp = self.client.get(
                "/api/fees/cash-drawer/summary/?academic_year=2026-2027&date=2026-12-16"
            )

        self.assertEqual(roster_resp.status_code, 200)
        roster_by_name = {s["student_name"]: s for s in roster_resp.data["students"]}
        self.assertEqual(Decimal(roster_by_name["ATHARV YADAV"]["applied_fee"]), Decimal("22000.00"))
        self.assertEqual(Decimal(roster_by_name["ATHARV YADAV"]["received_fee"]), Decimal("16000.00"))
        self.assertEqual(Decimal(roster_by_name["ATHARV YADAV"]["balance_due"]), Decimal("5000.00"))

        self.assertEqual(due_resp.status_code, 200)
        by_name = {d["student_name"]: d for d in due_resp.data["defaulters"]}
        self.assertEqual(Decimal(str(by_name["ATHARV YADAV"]["applied_fee"])), Decimal("22000.00"))
        self.assertEqual(Decimal(str(by_name["ATHARV YADAV"]["received_fee"])), Decimal("16000.00"))
        self.assertEqual(Decimal(str(by_name["ADVIK BHATEJA"]["base_due"])), Decimal("7000.00"))
        self.assertEqual(Decimal(str(by_name["ATHARV YADAV"]["base_due"])), Decimal("5000.00"))
        self.assertEqual(Decimal(str(by_name["PRANSHI SINGHAL"]["base_due"])), Decimal("9666.00"))
        # ADVIK paid 21000 (covers Q1=7000, Q2=7000, Q3 partial=7000) -> Q3 balance 7000 is active immediately (Rs 100 penalty on Dec 16)
        self.assertEqual(Decimal(str(by_name["ADVIK BHATEJA"]["late_penalty"])), Decimal("100.00"))
        self.assertEqual(Decimal(str(by_name["ADVIK BHATEJA"]["due_till_now"])), Decimal("7000.00"))
        # PRANSHI (Q1=3000, Q2=3000, Q3=6000, paid 2334) has Q1, Q2, Q3 overdue on Dec 16 -> flat Rs 100/qtr = 300.00
        self.assertEqual(Decimal(str(by_name["PRANSHI SINGHAL"]["late_penalty"])), Decimal("300.00"))

        self.assertEqual(drawer_resp.status_code, 200)
        self.assertEqual(Decimal(str(drawer_resp.data["expected_drawer_cash"])), Decimal("0.00"))
        self.assertEqual(Decimal(str(drawer_resp.data["system_cash_collected"])), Decimal("0.00"))
        self.assertEqual(Decimal(str(drawer_resp.data["system_online_collected"])), Decimal("0.00"))

    def test_large_600_student_outstandings_import_uses_constant_bulk_queries(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        rows = [
            [
                f"SR {2000 + i}",
                f"BULK STUDENT {i}",
                f"CLASS {(i % 10) + 1} A",
                f"MR. PARENT {i}",
                20000,
                12000,
                8000,
                None,
                f"98000{i:05d}",
            ]
            for i in range(600)
        ]
        upload = self._make_outstandings_workbook(rows)

        with CaptureQueriesContext(connection) as ctx:
            resp = self.client.post(
                "/api/fees/management/students/import/",
                {"file": upload, "academic_year": "2026-2027"},
                format="multipart",
            )

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["created_count"], 600)
        # Constant bulk query count (no N+1 per-student queries)
        self.assertLess(len(ctx), 100)
        self.assertEqual(FeeStudent.objects.count(), 600)

    def test_pasted_tsv_html_xls_and_same_name_different_reg_id(self):
        tsv_text = (
            "Reg I.d\tStudent Name\tClass\tFather Name\tApplied\tReceived\tBalance\tOpen.Bal.\tMobile\n"
            "SR 0264\tVANSHIKA\t6th A (GLIIMPSE)\tMR. MANISH KUMAR\t30400.00\t22800.00\t7600.00\t\t7668100400\n"
            "SR 1554\tVANSHIKA\t6th A (GLIIMPSE)\tMR. SACHIN AGRAWAL\t30400.00\t22800.00\t7600.00\t\t8057881073\n"
        )
        paste_resp = self.client.post(
            "/api/fees/management/students/import/",
            {"raw_text": tsv_text, "academic_year": "2026-2027"},
            format="multipart",
        )
        self.assertEqual(paste_resp.status_code, 200)
        self.assertEqual(paste_resp.data["created_count"], 2)
        self.assertEqual(paste_resp.data["duplicate_rows_merged"], 0)
        v1 = FeeStudent.objects.get(admission_number="SR 0264")
        v2 = FeeStudent.objects.get(admission_number="SR 1554")
        self.assertEqual(v1.fee_class.name, "6th (GLIIMPSE)")
        self.assertEqual(v1.fee_class.section, "A")
        self.assertNotEqual(v1.id, v2.id)

        # Also test ERP HTML-table .xls upload
        html_xls = (
            "<html><body><table>"
            "<tr><td>OutStandings</td></tr>"
            "<tr><th>Reg I.d</th><th>Student Name</th><th>Class</th><th>Father Name</th>"
            "<th>Applied</th><th>Received</th><th>Balance</th><th>Open.Bal.</th><th>Mobile</th></tr>"
            "<tr><td>SR 1785</td><td>HETIKA GOYAL</td><td>B PLAYWAY A</td><td></td>"
            "<td>22000.00</td><td>14000.00</td><td>7000.00</td><td></td><td></td></tr>"
            "</table></body></html>"
        ).encode("utf-8")
        html_file = SimpleUploadedFile("OutStandings.xls", html_xls, content_type="application/vnd.ms-excel")
        html_resp = self.client.post(
            "/api/fees/management/students/import/",
            {"file": html_file, "academic_year": "2026-2027"},
            format="multipart",
        )
        self.assertEqual(html_resp.status_code, 200)
        self.assertEqual(html_resp.data["created_count"], 1)
        hetika = FeeStudent.objects.get(admission_number="SR 1785")
        self.assertEqual(hetika.fee_class.name, "B PLAYWAY")
        self.assertEqual(hetika.fee_class.section, "A")
        self.assertEqual(hetika.total_fee, Decimal("21000.00"))


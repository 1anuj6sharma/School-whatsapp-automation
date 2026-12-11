from django.utils import timezone
from rest_framework import serializers
from .models import (
    FeeClass, FeeStudent, FeeSlab, Account, JournalEntry, JournalItem,
    FeePaymentSession, ActivityFee, CashDrawerClosing
)


class FeeClassSerializer(serializers.ModelSerializer):
    student_count = serializers.SerializerMethodField()

    class Meta:
        model = FeeClass
        fields = ["id", "name", "section", "description", "student_count", "is_active", "created_at"]

    def get_student_count(self, obj):
        if hasattr(obj, "student_count_annotated"):
            return obj.student_count_annotated
        return obj.students.count()


class FeeStudentSerializer(serializers.ModelSerializer):
    class_name = serializers.SerializerMethodField()
    class_id = serializers.IntegerField(source="fee_class_id", allow_null=True, required=False)

    class Meta:
        model = FeeStudent
        fields = [
            "id", "student_name", "parent_name", "whatsapp_number",
            "class_id", "class_name", "fees_due", "admission_number",
            "is_active", "created_at", "updated_at"
        ]

    def get_class_name(self, obj):
        if not obj.fee_class:
            return "General Class"
        return f"{obj.fee_class.name} ({obj.fee_class.section})" if obj.fee_class.section else obj.fee_class.name


class FeeSlabSerializer(serializers.ModelSerializer):
    classes = FeeClassSerializer(many=True, read_only=True)
    class_ids = serializers.PrimaryKeyRelatedField(
        many=True, queryset=FeeClass.objects.all(), write_only=True, source="classes", required=False
    )
    student_count = serializers.SerializerMethodField()

    class Meta:
        model = FeeSlab
        fields = [
            "id", "name", "description", "academic_year",
            "quarterly_fee", "classes", "class_ids", "student_count",
            "is_active", "created_at", "updated_at"
        ]

    def get_student_count(self, obj):
        class_ids = obj.classes.values_list("id", flat=True)
        return FeeStudent.objects.filter(fee_class_id__in=class_ids).count()

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if "classes" in data and isinstance(data["classes"], list):
            import re
            def dict_sort_key(c):
                raw = (c.get("name") or "").strip().upper()
                sec = (c.get("section") or "").strip().upper()
                pre_primary = {
                    "PLAY": 1, "PLAYWAY": 1, "PLAY-WAY": 1, "PRE-NURSERY": 1, "PRE NURSERY": 1,
                    "NURSERY": 2, "NURSURY": 2, "KG": 3, "LKG": 3, "L.K.G": 3, "JR": 3,
                    "UKG": 4, "U.K.G": 4, "SR": 4, "PREP": 4
                }
                for k, rank in pre_primary.items():
                    if k in raw:
                        return (0, rank, sec, raw)
                m = re.search(r'\b(\d+)\b', raw) or re.search(r'(\d+)', raw)
                if m:
                    return (1, int(m.group(1)), sec, raw)
                return (2, 999, sec, raw)
            data["classes"].sort(key=dict_sort_key)
        return data


class AccountSerializer(serializers.ModelSerializer):
    class Meta:
        model = Account
        fields = ["id", "code", "name", "account_type", "is_active", "created_at"]


class JournalItemSerializer(serializers.ModelSerializer):
    account_code = serializers.CharField(source="account.code", read_only=True)
    account_name = serializers.CharField(source="account.name", read_only=True)
    student_name = serializers.CharField(source="student.student_name", read_only=True, default="")
    entry_number = serializers.CharField(source="journal_entry.entry_number", read_only=True)
    entry_date = serializers.DateField(source="journal_entry.date", read_only=True)
    narration = serializers.CharField(source="journal_entry.narration", read_only=True)
    reference_type = serializers.CharField(source="journal_entry.reference_type", read_only=True)
    receipt_number = serializers.CharField(source="journal_entry.receipt_number", read_only=True, default="")

    class Meta:
        model = JournalItem
        fields = [
            "id", "journal_entry_id", "entry_number", "entry_date", "narration",
            "reference_type", "receipt_number", "account_code", "account_name",
            "student_id", "student_name", "debit", "credit", "created_at"
        ]


class JournalEntrySerializer(serializers.ModelSerializer):
    items = JournalItemSerializer(many=True, read_only=True)

    class Meta:
        model = JournalEntry
        fields = [
            "id", "entry_number", "date", "narration", "reference_type",
            "quarter", "academic_year", "receipt_number", "created_by",
            "created_at", "items"
        ]


class FeePaymentSessionSerializer(serializers.ModelSerializer):
    student_name = serializers.CharField(source="student.student_name", read_only=True)
    class_name = serializers.SerializerMethodField()

    class Meta:
        model = FeePaymentSession
        fields = [
            "id", "session_id", "student_id", "student_name", "class_name",
            "amount", "gross_amount", "discount_amount", "is_annual_advance",
            "payment_mode", "activity_fee_id",
            "parent_phone", "quarter", "academic_year", "status",
            "receipt_number", "otp_expires_at", "collected_by", "created_at"
        ]
        read_only_fields = [
            "session_id", "status", "receipt_number", "otp_expires_at", "created_at"
        ]

    def get_class_name(self, obj):
        if not obj.student or not obj.student.fee_class:
            return "General Class"
        return f"{obj.student.fee_class.name} ({obj.student.fee_class.section})" if obj.student.fee_class.section else obj.student.fee_class.name


class ActivityFeeSerializer(serializers.ModelSerializer):
    classes = FeeClassSerializer(many=True, read_only=True)
    class_ids = serializers.PrimaryKeyRelatedField(
        many=True, queryset=FeeClass.objects.all(), write_only=True, source="classes", required=False
    )
    student_ids = serializers.PrimaryKeyRelatedField(
        many=True, queryset=FeeStudent.objects.all(), write_only=True, source="students", required=False
    )
    students_summary = serializers.SerializerMethodField()
    due_date = serializers.DateField(required=False, default=timezone.now)
    target_students_count = serializers.SerializerMethodField()

    class Meta:
        model = ActivityFee
        fields = [
            "id", "title", "description", "academic_year", "amount", "due_date",
            "classes", "class_ids", "student_ids", "students_summary",
            "is_posted", "posted_at", "posted_by",
            "target_students_count", "created_at", "updated_at"
        ]
        read_only_fields = ["is_posted", "posted_at", "posted_by", "created_at", "updated_at"]

    def _sync_classes_from_students(self, activity):
        selected_students = list(activity.students.select_related("fee_class").all())
        if selected_students:
            cls_ids = sorted({s.fee_class_id for s in selected_students if s.fee_class_id})
            if cls_ids:
                activity.classes.set(cls_ids)

    def create(self, validated_data):
        activity = super().create(validated_data)
        self._sync_classes_from_students(activity)
        return activity

    def update(self, instance, validated_data):
        activity = super().update(instance, validated_data)
        if "students" in validated_data:
            self._sync_classes_from_students(activity)
        return activity

    def get_students_summary(self, obj):
        from .services import get_activity_event_student_statuses

        st_qs = obj.students.select_related("fee_class").filter(is_active=True).order_by("student_name")
        if not st_qs.exists():
            # Legacy fallback: derive from assigned classes if no explicit event students were stored
            class_ids = list(obj.classes.values_list("id", flat=True))
            if class_ids:
                st_qs = FeeStudent.objects.select_related("fee_class").filter(
                    fee_class_id__in=class_ids, is_active=True
                ).order_by("student_name")
        students_list = list(st_qs)
        statuses = get_activity_event_student_statuses(obj, students_list)
        return [
            {
                "id": st.id,
                "student_name": st.student_name,
                "class_id": st.fee_class_id,
                "fee_class_name": st.fee_class.name if st.fee_class else "General",
                "section": st.fee_class.section if (st.fee_class and st.fee_class.section) else "",
                "class_name": (
                    f"{st.fee_class.name} ({st.fee_class.section})"
                    if (st.fee_class and st.fee_class.section)
                    else (st.fee_class.name if st.fee_class else "General")
                ),
                "whatsapp_number": st.whatsapp_number,
                **statuses.get(st.id, {
                    "billed": "0.00",
                    "paid": "0.00",
                    "due": str(obj.amount),
                    "payment_status": "NOT_POSTED" if not obj.is_posted else "UNPAID",
                    "receipt_number": "",
                    "payment_mode": "",
                }),
            }
            for st in students_list
        ]

    def get_target_students_count(self, obj):
        explicit_count = obj.students.filter(is_active=True).count()
        if explicit_count > 0:
            return explicit_count
        class_ids = obj.classes.values_list("id", flat=True)
        return FeeStudent.objects.filter(fee_class_id__in=class_ids, is_active=True).count()


class CashDrawerClosingSerializer(serializers.ModelSerializer):
    class Meta:
        model = CashDrawerClosing
        fields = [
            "id", "date", "academic_year", "opening_balance", "system_cash_collected",
            "system_online_collected", "total_receipts_count", "total_discounts_granted",
            "physical_cash_counted", "denominations", "variance", "status",
            "operator_name", "closing_notes", "principal_signed_by", "principal_remarks",
            "signed_at", "created_at", "updated_at"
        ]
        read_only_fields = ["created_at", "updated_at"]

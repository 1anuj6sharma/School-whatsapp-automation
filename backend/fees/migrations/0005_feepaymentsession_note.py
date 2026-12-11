# Generated manually for FeePaymentSession.note

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("fees", "0004_activityfee_students_feepaymentsession_activity_fee_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="feepaymentsession",
            name="note",
            field=models.TextField(
                blank=True,
                default="",
                help_text="Optional operator note (e.g., UPI/Online transaction ref)",
            ),
        ),
    ]

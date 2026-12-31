from django.db import migrations, models
import django.utils.timezone


class Migration(migrations.Migration):

    dependencies = [
        ("fees", "0015_feepaymentsession_payer_name"),
    ]

    operations = [
        migrations.CreateModel(
            name="CashHandover",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("closing_date", models.DateField(db_index=True)),
                ("academic_year", models.CharField(max_length=20)),
                ("destination", models.CharField(choices=[("HOME", "Home"), ("BANK", "Bank")], max_length=10)),
                ("denominations", models.JSONField(blank=True, default=dict)),
                ("total_amount", models.DecimalField(decimal_places=2, default=0.0, max_digits=12)),
                ("bank_details", models.JSONField(blank=True, null=True)),
                ("created_by", models.CharField(blank=True, default="Admin", max_length=150)),
                ("created_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("updated_at", models.DateTimeField(auto_now=True)),
            ],
            options={
                "db_table": "fee_cash_handovers",
                "ordering": ["closing_date", "destination"],
                "unique_together": {("closing_date", "academic_year", "destination")},
            },
        ),
    ]

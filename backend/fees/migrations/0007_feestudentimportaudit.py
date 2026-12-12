# Generated manually for FeeStudentImportAudit

from django.db import migrations, models
import django.db.models.deletion
import django.utils.timezone


class Migration(migrations.Migration):

    dependencies = [
        ("fees", "0006_feestudent_quarterly_fees"),
    ]

    operations = [
        migrations.CreateModel(
            name="FeeStudentImportAudit",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("import_batch_id", models.CharField(db_index=True, max_length=64)),
                ("source_filename", models.CharField(blank=True, default="", max_length=255)),
                ("action", models.CharField(choices=[("CREATED", "Created"), ("UPDATED", "Updated")], default="UPDATED", max_length=20)),
                ("previous_data", models.JSONField(blank=True, default=dict)),
                ("new_data", models.JSONField(blank=True, default=dict)),
                ("created_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("student", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="import_audits", to="fees.feestudent")),
            ],
            options={
                "verbose_name": "Fee Student Import Audit",
                "verbose_name_plural": "Fee Student Import Audits",
                "db_table": "fee_student_import_audits",
                "ordering": ["-created_at", "-id"],
            },
        ),
    ]

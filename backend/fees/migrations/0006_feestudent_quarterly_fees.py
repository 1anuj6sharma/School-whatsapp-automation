# Generated manually for FeeStudent quarterly fee fields

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("fees", "0005_feepaymentsession_note"),
    ]

    operations = [
        migrations.AddField(
            model_name="feestudent",
            name="q1_fee",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True),
        ),
        migrations.AddField(
            model_name="feestudent",
            name="q2_fee",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True),
        ),
        migrations.AddField(
            model_name="feestudent",
            name="q3_fee",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True),
        ),
        migrations.AddField(
            model_name="feestudent",
            name="q4_fee",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True),
        ),
        migrations.AddField(
            model_name="feestudent",
            name="total_fee",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=10, null=True),
        ),
    ]

# Generated manually for additive FeePaymentSession.payer_name field

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('fees', '0014_feepaymentsession_receipt_snapshot'),
    ]

    operations = [
        migrations.AddField(
            model_name='feepaymentsession',
            name='payer_name',
            field=models.CharField(
                blank=True,
                help_text='Optional name of the person paying the fee at the counter',
                max_length=60,
                null=True,
            ),
        ),
    ]

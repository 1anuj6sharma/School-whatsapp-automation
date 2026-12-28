# Generated manually for additive FeePaymentSession.receipt_snapshot field

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('fees', '0013_cashdrawerclosing_mentor_breakdown'),
    ]

    operations = [
        migrations.AddField(
            model_name='feepaymentsession',
            name='receipt_snapshot',
            field=models.JSONField(
                blank=True,
                help_text='Frozen snapshot of the issued receipt payload at payment verification time',
                null=True,
            ),
        ),
    ]

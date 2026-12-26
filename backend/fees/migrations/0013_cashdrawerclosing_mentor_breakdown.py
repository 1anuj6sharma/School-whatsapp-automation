# Generated manually for additive CashDrawerClosing breakdown fields

from decimal import Decimal
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('fees', '0012_feestudent_applied_fee_feestudent_discount_amount_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='cashdrawerclosing',
            name='mentor_cash_collected',
            field=models.DecimalField(decimal_places=2, default=Decimal('0.00'), max_digits=12),
        ),
        migrations.AddField(
            model_name='cashdrawerclosing',
            name='mentor_online_collected',
            field=models.DecimalField(decimal_places=2, default=Decimal('0.00'), max_digits=12),
        ),
        migrations.AddField(
            model_name='cashdrawerclosing',
            name='student_cash_collected',
            field=models.DecimalField(decimal_places=2, default=Decimal('0.00'), max_digits=12),
        ),
        migrations.AddField(
            model_name='cashdrawerclosing',
            name='student_online_collected',
            field=models.DecimalField(decimal_places=2, default=Decimal('0.00'), max_digits=12),
        ),
    ]

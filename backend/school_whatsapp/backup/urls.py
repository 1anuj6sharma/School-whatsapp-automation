from django.urls import path

from .views import (
    BackupAuthLockView,
    BackupAuthVerifyView,
    BackupCreateView,
    BackupStatusView,
)

urlpatterns = [
    path("auth/verify", BackupAuthVerifyView.as_view(), name="backup-auth-verify"),
    path("auth/verify/", BackupAuthVerifyView.as_view(), name="backup-auth-verify-slash"),
    path("auth/lock", BackupAuthLockView.as_view(), name="backup-auth-lock"),
    path("auth/lock/", BackupAuthLockView.as_view(), name="backup-auth-lock-slash"),
    path("status", BackupStatusView.as_view(), name="backup-status"),
    path("status/", BackupStatusView.as_view(), name="backup-status-slash"),
    path("create", BackupCreateView.as_view(), name="backup-create"),
    path("create/", BackupCreateView.as_view(), name="backup-create-slash"),
]

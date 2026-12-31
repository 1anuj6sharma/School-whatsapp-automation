from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from api.views import _verify_admin_auth_token
from .services import (
    _get_client_ip,
    clear_rate_limit,
    create_database_backup,
    get_backup_dashboard_status,
    is_rate_limited,
    issue_backup_token,
    record_failed_attempt,
    revoke_backup_token,
    validate_backup_token,
    verify_superadmin_credentials,
)


def _extract_bearer(header_val):
    if not header_val:
        return ""
    if "Bearer " in header_val:
        return header_val.split("Bearer ", 1)[1].strip()
    return header_val.strip()


def _authenticate_admin(request):
    token = _extract_bearer(request.headers.get("Authorization", ""))
    return _verify_admin_auth_token(token)


def _authenticate_backup(request):
    admin_payload = _authenticate_admin(request)
    if not admin_payload:
        return None, None, Response({"error": "Authentication required."}, status=status.HTTP_401_UNAUTHORIZED)
    bkp_token = _extract_bearer(request.headers.get("X-Backup-Authorization", ""))
    bkp_payload = validate_backup_token(
        bkp_token,
        expected_admin_email=admin_payload.get("email"),
        refresh=True,
    )
    if not bkp_payload:
        return admin_payload, None, Response(
            {"error": "Superadmin verification required or expired."},
            status=status.HTTP_401_UNAUTHORIZED,
        )
    return admin_payload, bkp_payload, None


class BackupAuthVerifyView(APIView):
    """
    Verifies Superadmin credentials separately from the main admin session
    and issues a short-lived, server-validated backup authorization token.
    """

    def post(self, request):
        admin_payload = _authenticate_admin(request)
        if not admin_payload:
            return Response({"error": "Authentication required."}, status=status.HTTP_401_UNAUTHORIZED)

        client_ip = _get_client_ip(request)
        admin_email = admin_payload.get("email", "")

        if is_rate_limited(client_ip, admin_email):
            return Response(
                {"error": "Too many failed Superadmin attempts. Please wait and try again."},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        email = (request.data.get("email") or "").strip()
        password = request.data.get("password") or ""
        if not email or not password:
            return Response({"error": "Invalid Superadmin credentials."}, status=status.HTTP_401_UNAUTHORIZED)

        if not verify_superadmin_credentials(email, password):
            record_failed_attempt(client_ip, admin_email)
            return Response({"error": "Invalid Superadmin credentials."}, status=status.HTTP_401_UNAUTHORIZED)

        clear_rate_limit(client_ip, admin_email)
        token, ttl = issue_backup_token(admin_email=admin_email, superadmin_email=email)
        return Response(
            {
                "authorized": True,
                "backup_token": token,
                "expires_in_seconds": ttl,
            },
            status=status.HTTP_200_OK,
        )


class BackupAuthLockView(APIView):
    """
    Immediately revokes the short-lived Superadmin backup authorization.
    Called on Lock Backup Access, leaving the page, or application logout.
    """

    def post(self, request):
        admin_payload = _authenticate_admin(request)
        if not admin_payload:
            return Response({"locked": True}, status=status.HTTP_200_OK)
        bkp_token = _extract_bearer(request.headers.get("X-Backup-Authorization", ""))
        revoke_backup_token(bkp_token)
        return Response({"locked": True}, status=status.HTTP_200_OK)


class BackupStatusView(APIView):
    """
    Returns non-sensitive Database Backup dashboard metadata.
    """

    def get(self, request):
        _, _, err_resp = _authenticate_backup(request)
        if err_resp is not None:
            return err_resp
        return Response(get_backup_dashboard_status(), status=status.HTTP_200_OK)


class BackupCreateView(APIView):
    """
    Triggers a verified PostgreSQL pg_dump backup with cross-worker locking
    and safe atomic replacement of the previous backup.
    """

    def post(self, request):
        admin_payload, bkp_payload, err_resp = _authenticate_backup(request)
        if err_resp is not None:
            return err_resp

        actor = f"{admin_payload.get('email', 'admin')} (superadmin:{bkp_payload.get('superadmin', 'superadmin')})"
        try:
            result = create_database_backup(authorized_user=actor)
            return Response(result, status=status.HTTP_200_OK)
        except BlockingIOError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_409_CONFLICT)
        except RuntimeError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

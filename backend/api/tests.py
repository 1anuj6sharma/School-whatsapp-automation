import re
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient


class EmailTwoFactorAuthTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        cache.clear()
        mail.outbox.clear()

    @override_settings(
        ADMIN_EMAIL="admin@school.com",
        ADMIN_PASSWORD="secret123",
        ADMIN_2FA_ENABLED=False,
    )
    def test_login_without_2fa_returns_token_directly(self):
        resp = self.client.post(
            "/api/auth/login",
            {"email": "admin@school.com", "password": "secret123"},
            format="json",
        )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.data["success"])
        self.assertIn("token", resp.data)
        self.assertFalse(resp.data.get("requires_2fa", False))
        self.assertEqual(len(mail.outbox), 0)

    @override_settings(
        ADMIN_EMAIL="admin@school.com",
        ADMIN_PASSWORD="secret123",
        ADMIN_2FA_ENABLED=True,
        ADMIN_2FA_EMAIL="principal@school.com",
        EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
        DEFAULT_FROM_EMAIL="noreply@school.com",
    )
    def test_email_2fa_full_flow_verify_replay_and_resend(self):
        # 1. Step 1: password verified -> sends 6-digit OTP to ADMIN_2FA_EMAIL
        login_resp = self.client.post(
            "/api/auth/login",
            {"email": "admin@school.com", "password": "secret123"},
            format="json",
        )
        self.assertEqual(login_resp.status_code, 200)
        self.assertTrue(login_resp.data["requires_2fa"])
        self.assertNotIn("token", login_resp.data)
        self.assertEqual(login_resp.data["masked_email"], "pr*****@school.com")
        challenge = login_resp.data["challenge_token"]

        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["principal@school.com"])
        otp_match = re.search(r"\b(\d{6})\b", mail.outbox[0].body)
        self.assertIsNotNone(otp_match)
        otp_1 = otp_match.group(1)

        # 2. Wrong OTP fails with 401
        wrong_resp = self.client.post(
            "/api/auth/verify-2fa",
            {"challenge_token": challenge, "otp_code": "000000" if otp_1 != "000000" else "111111"},
            format="json",
        )
        self.assertEqual(wrong_resp.status_code, 401)

        # 3. Resend issues a fresh OTP and invalidates the old challenge
        resend_resp = self.client.post(
            "/api/auth/resend-2fa",
            {"challenge_token": challenge},
            format="json",
        )
        self.assertEqual(resend_resp.status_code, 200)
        self.assertEqual(len(mail.outbox), 2)
        new_challenge = resend_resp.data["challenge_token"]
        otp_2 = re.search(r"\b(\d{6})\b", mail.outbox[1].body).group(1)

        old_verify = self.client.post(
            "/api/auth/verify-2fa",
            {"challenge_token": challenge, "otp_code": otp_1},
            format="json",
        )
        self.assertEqual(old_verify.status_code, 401)

        # 4. Valid OTP on latest challenge returns auth token
        ok_resp = self.client.post(
            "/api/auth/verify-2fa",
            {"challenge_token": new_challenge, "otp_code": otp_2},
            format="json",
        )
        self.assertEqual(ok_resp.status_code, 200)
        self.assertTrue(ok_resp.data["success"])
        self.assertIn("token", ok_resp.data)

        # 5. Replay of already-used challenge fails
        replay_resp = self.client.post(
            "/api/auth/verify-2fa",
            {"challenge_token": new_challenge, "otp_code": otp_2},
            format="json",
        )
        self.assertEqual(replay_resp.status_code, 401)

        # 6. Returned token authenticates /api/auth/me
        me_resp = self.client.get(
            "/api/auth/me",
            HTTP_AUTHORIZATION=f"Bearer {ok_resp.data['token']}",
        )
        self.assertEqual(me_resp.status_code, 200)
        self.assertTrue(me_resp.data["authenticated"])

        # 7. Logout revokes session token immediately
        out_resp = self.client.post(
            "/api/auth/logout",
            HTTP_AUTHORIZATION=f"Bearer {ok_resp.data['token']}",
        )
        self.assertEqual(out_resp.status_code, 200)
        me_after_logout = self.client.get(
            "/api/auth/me",
            HTTP_AUTHORIZATION=f"Bearer {ok_resp.data['token']}",
        )
        self.assertEqual(me_after_logout.status_code, 401)

    @override_settings(
        ADMIN_EMAIL="admin@school.com",
        ADMIN_PASSWORD="secret123",
        ADMIN_2FA_ENABLED=False,
        ADMIN_SESSION_TTL_HOURS=12,
    )
    def test_session_expires_when_ttl_exceeded_or_password_changed(self):
        from unittest.mock import patch
        import time

        login_resp = self.client.post(
            "/api/auth/login",
            {"email": "admin@school.com", "password": "secret123"},
            format="json",
        )
        self.assertEqual(login_resp.status_code, 200)
        token = login_resp.data["token"]
        self.assertEqual(login_resp.data["session_ttl_seconds"], 12 * 3600)

        # Valid within 12h
        ok_me = self.client.get("/api/auth/me", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(ok_me.status_code, 200)

        # Expired after 12h + 10s
        future_ts = time.time() + (12 * 3600) + 10
        with patch("time.time", return_value=future_ts):
            exp_me = self.client.get("/api/auth/me", HTTP_AUTHORIZATION=f"Bearer {token}")
            self.assertEqual(exp_me.status_code, 401)

        # Invalidated if ADMIN_PASSWORD changes
        with override_settings(ADMIN_PASSWORD="newpassword456"):
            pw_me = self.client.get("/api/auth/me", HTTP_AUTHORIZATION=f"Bearer {token}")
            self.assertEqual(pw_me.status_code, 401)

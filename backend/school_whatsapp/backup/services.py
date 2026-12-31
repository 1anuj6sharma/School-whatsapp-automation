import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from django.conf import settings
from django.contrib.auth.hashers import check_password
from django.core import signing
from django.core.cache import cache
from django.utils import timezone

MANAGED_BACKUP_RE = re.compile(
    r"^school_database_backup_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.dump$"
)
MANIFEST_FILENAME = ".backup_manifest.json"
STATUS_FILENAME = ".backup_status.json"
LOCK_FILENAME = ".backup.lock"
TOKEN_PREFIX = "bkp_"
TOKEN_SALT = "db-backup-superadmin-token"
MIN_FREE_DISK_BYTES = 50 * 1024 * 1024  # 50 MB minimum safety threshold


def _get_client_ip(request):
    xff = request.META.get("HTTP_X_FORWARDED_FOR", "")
    if xff:
        return xff.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR", "unknown")


def is_rate_limited(client_ip, admin_email):
    key = f"backup_rl:{client_ip}:{(admin_email or '').lower()}"
    attempts = cache.get(key, 0)
    max_attempts = max(1, int(getattr(settings, "BACKUP_RATE_LIMIT_ATTEMPTS", 5)))
    return attempts >= max_attempts


def record_failed_attempt(client_ip, admin_email):
    key = f"backup_rl:{client_ip}:{(admin_email or '').lower()}"
    window = max(60, int(getattr(settings, "BACKUP_RATE_LIMIT_WINDOW_SECONDS", 600)))
    attempts = cache.get(key, 0) + 1
    cache.set(key, attempts, timeout=window)
    return attempts


def clear_rate_limit(client_ip, admin_email):
    key = f"backup_rl:{client_ip}:{(admin_email or '').lower()}"
    cache.delete(key)


def verify_superadmin_credentials(email, password):
    configured_email = getattr(settings, "BACKUP_SUPERADMIN_EMAIL", "").strip()
    configured_secret = (
        getattr(settings, "BACKUP_SUPERADMIN_PASSWORD_HASH", "").strip()
        or os.getenv("BACKUP_SUPERADMIN_PASSWORD", "").strip()
    )
    if not configured_email or not configured_secret:
        return False

    submitted_email = (email or "").strip().lower()
    expected_email = configured_email.lower()
    email_ok = hmac.compare_digest(submitted_email, expected_email)

    if configured_secret.startswith(("pbkdf2_sha256$", "pbkdf2_sha1$", "argon2$", "bcrypt_sha256$", "bcrypt$", "scrypt$")):
        pw_ok = bool(password) and check_password(password, configured_secret)
    else:
        pw_ok = bool(password) and hmac.compare_digest(password, configured_secret)
    return bool(email_ok and pw_ok)


def issue_backup_token(admin_email, superadmin_email):
    ttl = max(60, int(getattr(settings, "BACKUP_AUTH_TTL_SECONDS", 900)))
    nonce = secrets.token_urlsafe(24)
    payload = {
        "nonce": nonce,
        "admin": (admin_email or "").lower(),
        "superadmin": (superadmin_email or "").lower(),
    }
    cache.set(
        f"backup_auth_session:{nonce}",
        payload,
        timeout=ttl,
    )
    signed = signing.dumps(payload, salt=TOKEN_SALT)
    return f"{TOKEN_PREFIX}{signed}", ttl


def validate_backup_token(raw_token, expected_admin_email=None, refresh=True):
    if not raw_token or not raw_token.startswith(TOKEN_PREFIX):
        return None
    ttl = max(60, int(getattr(settings, "BACKUP_AUTH_TTL_SECONDS", 900)))
    signed_part = raw_token[len(TOKEN_PREFIX):]
    try:
        payload = signing.loads(signed_part, salt=TOKEN_SALT, max_age=ttl)
    except (signing.SignatureExpired, signing.BadSignature):
        return None

    nonce = payload.get("nonce", "")
    if not nonce:
        return None
    session_data = cache.get(f"backup_auth_session:{nonce}")
    if not session_data:
        return None
    if expected_admin_email and session_data.get("admin") != expected_admin_email.lower():
        return None

    if refresh:
        cache.set(f"backup_auth_session:{nonce}", session_data, timeout=ttl)
    return session_data


def revoke_backup_token(raw_token):
    if not raw_token or not raw_token.startswith(TOKEN_PREFIX):
        return
    signed_part = raw_token[len(TOKEN_PREFIX):]
    try:
        payload = signing.loads(signed_part, salt=TOKEN_SALT)
        nonce = payload.get("nonce", "")
        if nonce:
            cache.delete(f"backup_auth_session:{nonce}")
    except (signing.SignatureExpired, signing.BadSignature):
        pass


def _audit_log_path():
    data_dir = Path("/app/data") if Path("/app/data").is_dir() else Path(settings.BASE_DIR) / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    return data_dir / "backup_audit.log"


def log_backup_audit(
    authorized_user,
    initiated_at,
    completed_at,
    status_str,
    replacement_status,
    backup_filename="",
    detail="",
):
    entry = {
        "authorized_user": authorized_user or "unknown",
        "initiated_at": initiated_at,
        "completed_at": completed_at,
        "status": status_str,
        "replacement_status": replacement_status,
        "backup_filename": backup_filename,
        "detail": detail,
    }
    try:
        log_path = _audit_log_path()
        with open(log_path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        try:
            os.chmod(log_path, 0o600)
        except OSError:
            pass
    except Exception:
        pass


def _validate_destination_dir():
    raw_path = getattr(settings, "DATABASE_BACKUP_PATH", "").strip()
    if not raw_path:
        raise RuntimeError("Backup destination is not configured on the server.")
    dest = Path(raw_path).resolve()
    media_root = Path(getattr(settings, "MEDIA_ROOT", "")).resolve() if getattr(settings, "MEDIA_ROOT", None) else None
    static_root = Path(getattr(settings, "STATIC_ROOT", "")).resolve() if getattr(settings, "STATIC_ROOT", None) else None
    for forbidden in (media_root, static_root):
        if forbidden and (dest == forbidden or forbidden in dest.parents):
            raise RuntimeError("Backup destination cannot be inside a public static or media directory.")
    if not dest.exists() or not dest.is_dir():
        raise RuntimeError("Configured backup destination directory does not exist.")
    if not os.access(dest, os.W_OK | os.R_OK):
        raise RuntimeError("Backup destination directory is not writable.")
    usage = shutil.disk_usage(dest)
    if usage.free < MIN_FREE_DISK_BYTES:
        raise RuntimeError("Insufficient disk space available at the backup destination.")
    return dest


@contextmanager
def _acquire_backup_lock(dest_dir):
    lock_path = dest_dir / LOCK_FILENAME
    fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
    locked = False
    try:
        if os.name == "nt":
            import msvcrt
            try:
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                locked = True
            except OSError:
                raise BlockingIOError("A database backup is already in progress.")
        else:
            import fcntl
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
            except BlockingIOError:
                raise BlockingIOError("A database backup is already in progress.")
        yield
    finally:
        if locked:
            if os.name == "nt":
                import msvcrt
                try:
                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                except OSError:
                    pass
            else:
                import fcntl
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError:
                    pass
        os.close(fd)


def _read_json_safe(path):
    try:
        if path.is_file():
            with open(path, "r", encoding="utf-8") as fh:
                return json.load(fh)
    except Exception:
        pass
    return {}


def _write_json_atomic(path, data):
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _find_previous_managed_backup(dest_dir):
    manifest = _read_json_safe(dest_dir / MANIFEST_FILENAME)
    recorded = manifest.get("latest_filename", "")
    if recorded and MANAGED_BACKUP_RE.match(recorded):
        candidate = dest_dir / recorded
        if candidate.is_file():
            return candidate
    matches = sorted(
        (p for p in dest_dir.iterdir() if p.is_file() and MANAGED_BACKUP_RE.match(p.name)),
        key=lambda p: p.name,
        reverse=True,
    )
    return matches[0] if matches else None


def get_backup_dashboard_status():
    db_engine = settings.DATABASES.get("default", {}).get("ENGINE", "")
    if "postgresql" in db_engine:
        db_type = "PostgreSQL"
    elif "sqlite" in db_engine:
        db_type = "SQLite"
    elif "mssql" in db_engine:
        db_type = "SQL Server"
    else:
        db_type = "Unknown"

    status_payload = {
        "database_type": db_type,
        "last_backup_at": None,
        "last_backup_status": "NEVER_RUN",
        "backup_file_size_bytes": None,
        "backup_filename": None,
        "operation_status": "IDLE",
        "last_error": "",
    }

    try:
        dest_dir = _validate_destination_dir()
    except RuntimeError as exc:
        status_payload["last_error"] = str(exc)
        return status_payload

    manifest = _read_json_safe(dest_dir / MANIFEST_FILENAME)
    op_state = _read_json_safe(dest_dir / STATUS_FILENAME)

    latest_file = _find_previous_managed_backup(dest_dir)
    if latest_file and latest_file.is_file():
        status_payload["backup_filename"] = latest_file.name
        status_payload["backup_file_size_bytes"] = latest_file.stat().st_size
        status_payload["last_backup_at"] = manifest.get("completed_at") or datetime.fromtimestamp(
            latest_file.stat().st_mtime, tz=timezone.get_current_timezone()
        ).isoformat()
        status_payload["last_backup_status"] = "SUCCESS"
    elif op_state.get("last_status"):
        status_payload["last_backup_status"] = op_state.get("last_status")

    if op_state.get("operation_status") == "RUNNING":
        # Check lock non-blocking to detect stale RUNNING status after a crash
        try:
            with _acquire_backup_lock(dest_dir):
                status_payload["operation_status"] = "IDLE"
        except BlockingIOError:
            status_payload["operation_status"] = "RUNNING"
    if op_state.get("last_status") == "FAILED" and not latest_file:
        status_payload["last_error"] = op_state.get("last_error", "")
    elif op_state.get("cleanup_warning"):
        status_payload["last_error"] = op_state.get("cleanup_warning", "")

    return status_payload


def create_database_backup(authorized_user):
    initiated_at = timezone.now().isoformat()
    db_cfg = settings.DATABASES.get("default", {})
    engine = db_cfg.get("ENGINE", "")
    if "postgresql" not in engine:
        completed_at = timezone.now().isoformat()
        log_backup_audit(
            authorized_user, initiated_at, completed_at, "FAILED", "KEPT_OLD",
            detail="Configured database engine is not PostgreSQL.",
        )
        raise RuntimeError("Database backup requires a PostgreSQL database configuration.")

    dest_dir = _validate_destination_dir()
    pg_dump_bin = shutil.which("pg_dump")
    pg_restore_bin = shutil.which("pg_restore")
    if not pg_dump_bin or not pg_restore_bin:
        completed_at = timezone.now().isoformat()
        log_backup_audit(
            authorized_user, initiated_at, completed_at, "FAILED", "KEPT_OLD",
            detail="PostgreSQL backup utilities unavailable.",
        )
        raise RuntimeError("PostgreSQL backup utilities (pg_dump/pg_restore) are unavailable on the server.")

    with _acquire_backup_lock(dest_dir):
        status_path = dest_dir / STATUS_FILENAME
        manifest_path = dest_dir / MANIFEST_FILENAME

        # Step 1: Identify & preserve previous backup
        prev_backup = _find_previous_managed_backup(dest_dir)

        stamp = timezone.localtime(timezone.now()).strftime("%Y-%m-%d_%H-%M-%S")
        final_name = f"school_database_backup_{stamp}.dump"
        partial_path = dest_dir / f"{final_name}.partial"
        final_path = dest_dir / final_name

        _write_json_atomic(status_path, {
            "operation_status": "RUNNING",
            "started_at": initiated_at,
        })

        sub_env = os.environ.copy()
        if db_cfg.get("PASSWORD"):
            sub_env["PGPASSWORD"] = str(db_cfg["PASSWORD"])

        cmd = [
            pg_dump_bin,
            "-Fc",
            "--no-password",
            "-h", str(db_cfg.get("HOST") or "localhost"),
            "-p", str(db_cfg.get("PORT") or "5432"),
            "-U", str(db_cfg.get("USER") or "postgres"),
            "-f", str(partial_path),
            str(db_cfg.get("NAME") or ""),
        ]

        try:
            # Step 2: Generate temporary .partial backup
            dump_res = subprocess.run(
                cmd,
                env=sub_env,
                capture_output=True,
                text=True,
                timeout=600,
                check=False,
            )
            if dump_res.returncode != 0:
                err_low = (dump_res.stderr or "").lower()
                if "version mismatch" in err_low:
                    raise RuntimeError("PostgreSQL backup failed: pg_dump client version does not match the database server.")
                if "authentication failed" in err_low or "no password supplied" in err_low:
                    raise RuntimeError("PostgreSQL backup failed: database authentication failed.")
                if "could not connect" in err_low or "connection" in err_low or "timed out" in err_low:
                    raise RuntimeError("PostgreSQL backup failed: could not connect to the database server.")
                if "permission denied" in err_low:
                    raise RuntimeError("PostgreSQL backup failed: permission denied.")
                raise RuntimeError("PostgreSQL backup process failed.")

            # Step 3: Verify new backup
            if not partial_path.is_file() or partial_path.stat().st_size <= 0:
                raise RuntimeError("Generated backup file is missing or empty.")

            # Flush file to persistent storage
            with open(partial_path, "rb") as fh:
                os.fsync(fh.fileno())

            verify_res = subprocess.run(
                [pg_restore_bin, "--list", str(partial_path)],
                env=sub_env,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if verify_res.returncode != 0 or not (verify_res.stdout or "").strip():
                raise RuntimeError("Backup archive verification failed.")

            # Step 4: Atomically finalize new backup
            os.replace(partial_path, final_path)
            try:
                os.chmod(final_path, 0o600)
            except OSError:
                pass
            if not final_path.is_file() or final_path.stat().st_size <= 0:
                raise RuntimeError("Finalized backup file could not be verified.")

            completed_at = timezone.now().isoformat()
            file_size = final_path.stat().st_size

            _write_json_atomic(manifest_path, {
                "latest_filename": final_name,
                "size_bytes": file_size,
                "completed_at": completed_at,
                "authorized_user": authorized_user,
                "status": "SUCCESS",
            })

            # Step 5: Delete previous managed backup only after Step 4 succeeds
            replacement_status = "FIRST_BACKUP"
            cleanup_warning = ""
            if prev_backup and prev_backup.resolve() != final_path.resolve() and MANAGED_BACKUP_RE.match(prev_backup.name):
                try:
                    prev_backup.unlink()
                    replacement_status = "REPLACED_OLD"
                except OSError:
                    replacement_status = "CLEANUP_FAILED"
                    cleanup_warning = "New backup succeeded, but previous backup cleanup failed and was retained."

            _write_json_atomic(status_path, {
                "operation_status": "IDLE",
                "last_status": "SUCCESS",
                "completed_at": completed_at,
                "cleanup_warning": cleanup_warning,
            })

            log_backup_audit(
                authorized_user,
                initiated_at,
                completed_at,
                "SUCCESS",
                replacement_status,
                backup_filename=final_name,
                detail=cleanup_warning or "Backup created and verified via pg_restore.",
            )

            return {
                "status": "SUCCESS",
                "backup_filename": final_name,
                "backup_file_size_bytes": file_size,
                "completed_at": completed_at,
                "replacement_status": replacement_status,
                "cleanup_warning": cleanup_warning,
            }

        except Exception as exc:
            # Remove only incomplete .partial belonging to this failed operation
            try:
                if partial_path.is_file():
                    partial_path.unlink()
            except OSError:
                pass

            completed_at = timezone.now().isoformat()
            safe_err = str(exc) if isinstance(exc, RuntimeError) else "Database backup failed unexpectedly."
            _write_json_atomic(status_path, {
                "operation_status": "IDLE",
                "last_status": "FAILED",
                "last_error": safe_err,
                "completed_at": completed_at,
            })
            log_backup_audit(
                authorized_user,
                initiated_at,
                completed_at,
                "FAILED",
                "KEPT_OLD",
                detail=safe_err,
            )
            raise RuntimeError(safe_err)

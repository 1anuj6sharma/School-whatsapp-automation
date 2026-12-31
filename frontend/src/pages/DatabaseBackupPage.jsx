import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  HardDrive,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api } from '../services/api';
import { formatIST } from '../utils/academicYears';
import { BackupSuperadminLogin } from '../components/backup/BackupSuperadminLogin';

const formatFileSize = (bytes) => {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return '—';
  const num = Number(bytes);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export function DatabaseBackupPage({ showToast, backupToken, setBackupToken }) {
  const [statusData, setStatusData] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const tokenRef = useRef(backupToken);

  useEffect(() => {
    tokenRef.current = backupToken;
  }, [backupToken]);

  // Require fresh Superadmin verification whenever re-entering Database Backup
  useEffect(() => {
    return () => {
      const currentToken = tokenRef.current;
      if (currentToken) {
        api.lockBackupAccess(currentToken).catch(() => {});
        setBackupToken('');
      }
    };
  }, [setBackupToken]);

  const fetchStatus = async (tokenOverride) => {
    const activeToken = tokenOverride || backupToken;
    if (!activeToken) return;
    setLoadingStatus(true);
    setErrorMsg('');
    try {
      const data = await api.getBackupStatus(activeToken);
      setStatusData(data);
      if (data?.last_error) {
        setErrorMsg(data.last_error);
      }
    } catch (err) {
      if (err?.status === 401) {
        setBackupToken('');
        setStatusData(null);
        showToast?.({
          type: 'warning',
          title: 'Backup Session Expired',
          message: 'Please complete Superadmin verification again.',
        });
        return;
      }
      setErrorMsg(err?.message || 'Could not load backup status.');
    } finally {
      setLoadingStatus(false);
    }
  };

  useEffect(() => {
    if (backupToken) {
      fetchStatus(backupToken);
    } else {
      setStatusData(null);
      setConfirmOpen(false);
    }
  }, [backupToken]);

  const handleLockAccess = async () => {
    try {
      await api.lockBackupAccess(backupToken);
    } catch {
      // Ignore network errors when locking
    } finally {
      setBackupToken('');
      setStatusData(null);
      setConfirmOpen(false);
      showToast?.({
        type: 'info',
        title: 'Backup Access Locked',
        message: 'Superadmin verification will be required next time.',
      });
    }
  };

  const handleConfirmCreateBackup = async () => {
    if (creating || !backupToken) return;
    setConfirmOpen(false);
    setCreating(true);
    setErrorMsg('');
    try {
      const res = await api.createDatabaseBackup(backupToken);
      showToast?.({
        type: res?.cleanup_warning ? 'warning' : 'success',
        title: 'Database Backup Created',
        message:
          res?.cleanup_warning ||
          'Verified PostgreSQL backup created and safely finalized.',
      });
      await fetchStatus(backupToken);
    } catch (err) {
      if (err?.status === 401) {
        setBackupToken('');
        setStatusData(null);
        showToast?.({
          type: 'warning',
          title: 'Backup Session Expired',
          message: 'Please complete Superadmin verification again.',
        });
        return;
      }
      const msg = err?.message || 'Database backup failed.';
      setErrorMsg(msg);
      showToast?.({
        type: 'error',
        title: 'Backup Failed',
        message: msg,
      });
      await fetchStatus(backupToken);
    } finally {
      setCreating(false);
    }
  };

  if (!backupToken) {
    return (
      <BackupSuperadminLogin
        showToast={showToast}
        onVerified={(token) => setBackupToken(token)}
      />
    );
  }

  const isRunning = creating || statusData?.operation_status === 'RUNNING';
  const lastStatus = statusData?.last_backup_status || 'NEVER_RUN';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Database Backup Dashboard
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Superadmin verified. Create and verify full PostgreSQL backups safely.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => fetchStatus()}
            disabled={loadingStatus || isRunning}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleLockAccess}
            disabled={isRunning}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Lock className="w-3.5 h-3.5 text-emerald-400" />
            <span>Lock Backup Access</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2.5 text-xs font-semibold text-rose-800 bg-rose-50 p-4 rounded-2xl border border-rose-200">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Status Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
            <Database className="w-4 h-4 text-emerald-600" />
            <span>Database Type</span>
          </div>
          <p className="text-lg font-black text-slate-900">
            {statusData?.database_type || '—'}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
            <Clock className="w-4 h-4 text-emerald-600" />
            <span>Last Successful Backup</span>
          </div>
          <p className="text-sm font-bold text-slate-900">
            {statusData?.last_backup_at ? formatIST(statusData.last_backup_at) : 'Never run'}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Last Backup Status</span>
          </div>
          <div>
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                lastStatus === 'SUCCESS'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : lastStatus === 'FAILED'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {lastStatus === 'NEVER_RUN' ? 'No Backup Yet' : lastStatus}
            </span>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider">
            <HardDrive className="w-4 h-4 text-emerald-600" />
            <span>Backup File Size</span>
          </div>
          <p className="text-lg font-black font-mono text-slate-900">
            {formatFileSize(statusData?.backup_file_size_bytes)}
          </p>
        </div>
      </div>

      {/* Action Card */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-slate-900">
            Operation Status:{' '}
            <span className={isRunning ? 'text-amber-600' : 'text-emerald-700'}>
              {isRunning ? 'Backup in progress...' : 'Idle & Ready'}
            </span>
          </h3>
          <p className="text-xs text-slate-500">
            Creates a new verified custom-format archive and only replaces the previous backup after verification succeeds.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          disabled={isRunning || loadingStatus}
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-xs inline-flex items-center justify-center gap-2 cursor-pointer transition-all shrink-0"
        >
          {isRunning ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Creating Backup...</span>
            </>
          ) : (
            <>
              <Database className="w-4 h-4" />
              <span>Create Database Backup</span>
            </>
          )}
        </button>
      </div>

      {/* Confirmation Dialog */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-fade-in"
          onClick={() => setConfirmOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-backup-title"
            className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 bg-slate-50/70">
              <h3 id="confirm-backup-title" className="text-base font-bold text-slate-900">
                Confirm Database Backup
              </h3>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-600 leading-relaxed">
              <p>
                This will generate a full PostgreSQL backup, verify its archive integrity, and safely replace the previous backup only after verification succeeds.
              </p>
              <p className="font-semibold text-slate-800">
                Do you want to proceed?
              </p>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmCreateBackup}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                Yes, Create Backup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

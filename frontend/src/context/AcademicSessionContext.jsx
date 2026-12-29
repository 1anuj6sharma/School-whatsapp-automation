import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { getCurrentSession, isValidSession } from '../utils/academicYears';

export const SESSION_STORAGE_KEY = 'school_academic_session';

const AcademicSessionContext = createContext(null);

function readStoredSessionState() {
  const current = getCurrentSession();
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) {
      return { mode: 'auto', session: current };
    }
    const parsed = JSON.parse(raw);
    const mode = parsed?.mode === 'manual' ? 'manual' : 'auto';
    if (mode === 'manual' && isValidSession(parsed?.session)) {
      if (parsed.session === current) {
        return { mode: 'auto', session: current };
      }
      return { mode: 'manual', session: parsed.session };
    }
  } catch {
    // Corrupt storage falls back to AUTO / current session
  }
  return { mode: 'auto', session: current };
}

function writeStoredSessionState(mode, session) {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ mode, session }));
  } catch {
    // Ignore storage quota errors
  }
}

export function AcademicSessionProvider({ children, showToast }) {
  const [state, setState] = useState(() => readStoredSessionState());
  const [currentSession, setCurrentSession] = useState(() => getCurrentSession());
  const [lockState, setLockState] = useState({ locked: false, reason: '' });
  const pendingAutoSessionRef = useRef(null);
  const showToastRef = useRef(showToast);

  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  const applyAutoTransition = useCallback((nextCurrent) => {
    setState((prev) => {
      if (prev.mode !== 'auto' || prev.session === nextCurrent) {
        return prev;
      }
      const next = { mode: 'auto', session: nextCurrent };
      writeStoredSessionState(next.mode, next.session);
      showToastRef.current?.({
        type: 'info',
        title: 'Academic Session Updated',
        message: `New session ${nextCurrent} started`,
      });
      return next;
    });
  }, []);

  const checkSessionRollover = useCallback(() => {
    const nextCurrent = getCurrentSession();
    setCurrentSession((prevCur) => (prevCur === nextCurrent ? prevCur : nextCurrent));

    if (state.mode === 'auto' && state.session !== nextCurrent) {
      if (lockState.locked) {
        pendingAutoSessionRef.current = nextCurrent;
      } else {
        pendingAutoSessionRef.current = null;
        applyAutoTransition(nextCurrent);
      }
    }
  }, [state.mode, state.session, lockState.locked, applyAutoTransition]);

  // Apply postponed auto-switch as soon as in-progress action (e.g., OTP payment) finishes
  useEffect(() => {
    if (!lockState.locked && pendingAutoSessionRef.current) {
      const target = pendingAutoSessionRef.current;
      pendingAutoSessionRef.current = null;
      applyAutoTransition(target);
    }
  }, [lockState.locked, applyAutoTransition]);

  // Periodic 60s timer + tab visibility check for 1 April 00:00 IST rollover
  useEffect(() => {
    const interval = setInterval(checkSessionRollover, 60000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkSessionRollover();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [checkSessionRollover]);

  // Cross-tab sync via storage event
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== SESSION_STORAGE_KEY) return;
      if (lockState.locked) return;
      setState(readStoredSessionState());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [lockState.locked]);

  const setSession = useCallback((nextValue) => {
    if (lockState.locked) return;
    const nowCur = getCurrentSession();
    setCurrentSession(nowCur);
    if (!isValidSession(nextValue)) {
      const fallback = { mode: 'auto', session: nowCur };
      setState(fallback);
      writeStoredSessionState(fallback.mode, fallback.session);
      return;
    }
    const mode = nextValue === nowCur ? 'auto' : 'manual';
    const next = { mode, session: nextValue };
    setState(next);
    writeStoredSessionState(next.mode, next.session);
  }, [lockState.locked]);

  const useAutoSession = useCallback(() => {
    if (lockState.locked) return;
    const nowCur = getCurrentSession();
    setCurrentSession(nowCur);
    const next = { mode: 'auto', session: nowCur };
    setState(next);
    writeStoredSessionState(next.mode, next.session);
  }, [lockState.locked]);

  const setSessionLock = useCallback((locked, reason = '') => {
    setLockState((prev) => {
      const nextLocked = Boolean(locked);
      const nextReason = nextLocked ? reason : '';
      if (prev.locked === nextLocked && prev.reason === nextReason) return prev;
      return { locked: nextLocked, reason: nextReason };
    });
  }, []);

  return (
    <AcademicSessionContext.Provider
      value={{
        academicYear: state.session,
        mode: state.mode,
        currentSession,
        isLocked: lockState.locked,
        lockReason: lockState.reason,
        setSession,
        useAutoSession,
        setSessionLock,
      }}
    >
      {children}
    </AcademicSessionContext.Provider>
  );
}

export function useAcademicSession() {
  const ctx = useContext(AcademicSessionContext);
  if (!ctx) {
    throw new Error('useAcademicSession must be used within AcademicSessionProvider');
  }
  return ctx;
}

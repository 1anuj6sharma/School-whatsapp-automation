import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useAcademicSession } from '../context/AcademicSessionContext';
import {
  SESSION_MIN_START_YEAR,
  getMaxSessionStartYear,
  parseSession,
  sessionFromStartYear,
  getSessionRange,
} from '../utils/academicYears';

const GRID_SIZE = 12;

export function SessionPicker() {
  const {
    academicYear,
    mode,
    currentSession,
    isLocked,
    lockReason,
    setSession,
    useAutoSession,
  } = useAcademicSession();

  const [open, setOpen] = useState(false);
  const maxStartYear = getMaxSessionStartYear();

  const selectedParsed = parseSession(academicYear);
  const selectedStartYear = selectedParsed ? selectedParsed.startYear : 2026;

  // Align 12-session page window to multiples of 12 around SESSION_MIN_START_YEAR
  const getPageBase = (startYear) => {
    const offset = Math.max(0, startYear - SESSION_MIN_START_YEAR);
    return SESSION_MIN_START_YEAR + Math.floor(offset / GRID_SIZE) * GRID_SIZE;
  };

  const [pageStartYear, setPageStartYear] = useState(() => getPageBase(selectedStartYear));
  const [focusedStartYear, setFocusedStartYear] = useState(selectedStartYear);

  const containerRef = useRef(null);
  const buttonRef = useRef(null);
  const cellRefs = useRef({});

  // Keep page window synced when opened
  useEffect(() => {
    if (open) {
      setPageStartYear(getPageBase(selectedStartYear));
      setFocusedStartYear(selectedStartYear);
    }
  }, [open, selectedStartYear]);

  // Focus active cell when popover opens or arrow key moves focus
  useEffect(() => {
    if (open && cellRefs.current[focusedStartYear]) {
      cellRefs.current[focusedStartYear].focus();
    }
  }, [open, focusedStartYear, pageStartYear]);

  // Close on outside click or Esc
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const cells = useMemo(() => {
    const list = [];
    for (let i = 0; i < GRID_SIZE; i++) {
      const sy = pageStartYear + i;
      const label = sessionFromStartYear(sy);
      const disabled = sy < SESSION_MIN_START_YEAR || sy > maxStartYear;
      list.push({ startYear: sy, label, disabled });
    }
    return list;
  }, [pageStartYear, maxStartYear]);

  const canGoPrev = pageStartYear > SESSION_MIN_START_YEAR;
  const canGoNext = pageStartYear + GRID_SIZE <= maxStartYear;

  const highlightedSession = sessionFromStartYear(focusedStartYear) || academicYear;
  const highlightedRange = getSessionRange(highlightedSession);

  const handleSelectCell = (label, disabled) => {
    if (disabled || !label) return;
    setSession(label);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const handleCellKeyDown = (e, startYear) => {
    let delta = 0;
    if (e.key === 'ArrowRight') delta = 1;
    else if (e.key === 'ArrowLeft') delta = -1;
    else if (e.key === 'ArrowDown') delta = 3;
    else if (e.key === 'ArrowUp') delta = -3;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const target = cells.find((c) => c.startYear === startYear);
      if (target) handleSelectCell(target.label, target.disabled);
      return;
    } else {
      return;
    }

    e.preventDefault();
    const nextYear = startYear + delta;
    if (nextYear < SESSION_MIN_START_YEAR || nextYear > maxStartYear) return;
    if (nextYear < pageStartYear) {
      setPageStartYear(getPageBase(nextYear));
    } else if (nextYear >= pageStartYear + GRID_SIZE) {
      setPageStartYear(getPageBase(nextYear));
    }
    setFocusedStartYear(nextYear);
  };

  const rangeHeader = `${pageStartYear} - ${pageStartYear + GRID_SIZE - 1}`;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        disabled={isLocked}
        onClick={() => !isLocked && setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Academic session ${academicYear}${mode === 'manual' ? ' (Manual)' : ''}`}
        title={isLocked ? (lockReason || 'Finish or cancel the payment to change the session') : 'Select Academic Session'}
        className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 min-h-[40px] sm:min-h-0 rounded-full text-xs font-semibold border transition-all ${
          isLocked
            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
            : mode === 'manual'
            ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100/70 cursor-pointer'
            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 cursor-pointer'
        }`}
      >
        {isLocked ? (
          <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        ) : (
          <Calendar className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        )}
        <span className="font-mono font-bold whitespace-nowrap">{academicYear}</span>
        {mode === 'manual' && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-amber-200/80 text-amber-900">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-600" />
            <span className="hidden sm:inline"></span>
          </span>
        )}
        <ChevronDown className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <>
          {/* Mobile backdrop */}
          <div
            className="fixed inset-0 z-40 bg-slate-900/40 sm:hidden"
            onClick={() => setOpen(false)}
          />

          {/* Popover on sm+ / Bottom Sheet on mobile */}
          <div
            role="dialog"
            aria-label="Select Academic Session"
            className="fixed inset-x-0 bottom-0 z-50 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-full sm:mt-2 w-full sm:w-80 bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 shadow-2xl p-4 space-y-3"
          >
            {/* Header row with range & prev/next arrows */}
            <div className="flex items-center justify-between">
              <button
                type="button"
                disabled={!canGoPrev}
                onClick={() => setPageStartYear((y) => Math.max(SESSION_MIN_START_YEAR, y - GRID_SIZE))}
                aria-label="Previous 12 sessions"
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs font-bold text-slate-800 tracking-wide">
                {rangeHeader}
              </span>
              <button
                type="button"
                disabled={!canGoNext}
                onClick={() => setPageStartYear((y) => y + GRID_SIZE)}
                aria-label="Next 12 sessions"
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* 3x4 Session Grid */}
            <div role="grid" aria-label="Academic sessions" className="grid grid-cols-3 gap-2">
              {cells.map((cell) => {
                const isSelected = cell.label === academicYear;
                const isCurrent = cell.label === currentSession;
                return (
                  <button
                    key={cell.startYear}
                    ref={(el) => {
                      if (el) cellRefs.current[cell.startYear] = el;
                    }}
                    type="button"
                    role="gridcell"
                    aria-selected={isSelected}
                    disabled={cell.disabled}
                    onClick={() => handleSelectCell(cell.label, cell.disabled)}
                    onFocus={() => setFocusedStartYear(cell.startYear)}
                    onMouseEnter={() => !cell.disabled && setFocusedStartYear(cell.startYear)}
                    onKeyDown={(e) => handleCellKeyDown(e, cell.startYear)}
                    className={`relative min-h-[44px] px-2 py-2 rounded-xl text-xs font-mono font-bold transition-all flex flex-col items-center justify-center ${
                      cell.disabled
                        ? 'bg-slate-50 text-slate-300 border border-slate-100 cursor-not-allowed'
                        : isSelected
                        ? 'bg-emerald-600 text-white border border-emerald-600 shadow-xs cursor-pointer'
                        : isCurrent
                        ? 'bg-emerald-50/70 text-emerald-800 border-2 border-emerald-500 hover:bg-emerald-100/70 cursor-pointer'
                        : 'bg-slate-50 text-slate-700 border border-slate-200 hover:bg-slate-100 cursor-pointer'
                    }`}
                  >
                    <span>{cell.label}</span>
                    {isCurrent && (
                      <span
                        className={`text-[9px] font-sans font-bold uppercase leading-none mt-0.5 ${
                          isSelected ? 'text-emerald-100' : 'text-emerald-700'
                        }`}
                      >
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Highlighted Session Date Range */}
            {/* {highlightedRange && (
              <div className="text-center text-[11px] font-medium text-slate-500 pt-0.5">
                {highlightedRange.rangeText}
              </div> */}
            {/* )} */}

          </div>
        </>
      )}
    </div>
  );
}

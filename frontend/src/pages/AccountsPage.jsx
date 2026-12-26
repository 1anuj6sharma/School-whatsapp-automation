import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  BookOpen,
  Eye,
  Search,
  RefreshCw,
  FileText,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Layers,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  X,
  Printer,
  Calendar,
  CreditCard,
  Building2,
  Users,
  GraduationCap,
  Sparkles,
  Info,
  Scale,
  Receipt,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Loader2,
  Plus,
  AlertCircle
} from 'lucide-react';
import { api } from '../services/api';
import { ACADEMIC_YEARS } from '../utils/academicYears';
import { OnlineNoteModal } from '../components/OnlineNoteModal';

// Module-level in-memory cache for Stale-While-Revalidate (persists across navigation)
const coaMemoryCache = {
  accounts: null,
  journalEntries: null,
  feeStudents: null,
  feeClasses: null,
  academicYear: '2026-2027',
};

export const invalidateCoaCache = () => {
  coaMemoryCache.accounts = null;
  coaMemoryCache.journalEntries = null;
  coaMemoryCache.feeStudents = null;
};

// Delayed-loading helper (200ms show delay, 400ms minimum visible duration to avoid flicker)
function useDelayedLoading(isLoading, delayMs = 200, minVisibleMs = 400) {
  const [visible, setVisible] = useState(false);
  const shownAtRef = useRef(0);

  useEffect(() => {
    let showTimer = null;
    let hideTimer = null;

    if (isLoading) {
      if (!visible) {
        showTimer = setTimeout(() => {
          shownAtRef.current = Date.now();
          setVisible(true);
        }, delayMs);
      }
    } else if (visible) {
      const elapsed = Date.now() - shownAtRef.current;
      const remaining = Math.max(0, minVisibleMs - elapsed);
      hideTimer = setTimeout(() => {
        setVisible(false);
      }, remaining);
    }

    return () => {
      if (showTimer) clearTimeout(showTimer);
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, [isLoading, visible, delayMs, minVisibleMs]);

  return visible;
}

function sortFeeClassesList(list) {
  const prePrimary = [
    ['PLAYWAY', 1],
    ['PLAY', 1],
    ['PRE-NURSERY', 1],
    ['NURSERY', 2],
    ['NURSURY', 2],
    ['LKG', 3],
    ['UKG', 4],
    ['KG', 3],
  ];
  const getKey = (c) => {
    const raw = String(c?.name || '').trim().toUpperCase();
    const sec = String(c?.section || '').trim().toUpperCase();
    for (const [k, rank] of prePrimary) {
      if (raw.includes(k)) return [0, rank, sec, raw];
    }
    const m = raw.match(/\b(\d+)\b/) || raw.match(/(\d+)/);
    if (m) return [1, parseInt(m[1], 10), sec, raw];
    return [2, 999, sec, raw];
  };
  return [...list].sort((a, b) => {
    const ka = getKey(a);
    const kb = getKey(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    if (ka[2] !== kb[2]) return ka[2].localeCompare(kb[2]);
    return ka[3].localeCompare(kb[3]);
  });
}

export const AccountsPage = ({ showToast, initialSubTab = 'COA', standaloneMode = false }) => {
  const [activeSubTab, setActiveSubTab] = useState(initialSubTab); // 'COA' | 'JOURNAL' | 'STUDENTS' | 'CLASSES'
  const [academicYear, setAcademicYear] = useState('2026-2027');
  const [searchQuery, setSearchQuery] = useState('');
  const [showOnlyStandard, setShowOnlyStandard] = useState(true);

  // Data states (initialized from in-memory cache if available for instant display)
  const [accounts, setAccounts] = useState(() => (coaMemoryCache.academicYear === academicYear ? coaMemoryCache.accounts || [] : []));
  const [journalEntries, setJournalEntries] = useState(() => (coaMemoryCache.academicYear === academicYear ? coaMemoryCache.journalEntries || [] : []));
  const [feeStudents, setFeeStudents] = useState(() => (coaMemoryCache.academicYear === academicYear ? coaMemoryCache.feeStudents || [] : []));
  const [loadingStudents, setLoadingStudents] = useState(() => !coaMemoryCache.feeStudents || coaMemoryCache.academicYear !== academicYear);
  const showStudentsLoader = useDelayedLoading(loadingStudents && feeStudents.length === 0, 200, 400);
  const [feeClasses, setFeeClasses] = useState(() => coaMemoryCache.feeClasses || []);
  const [loadingClasses, setLoadingClasses] = useState(() => !coaMemoryCache.feeClasses);
  const [classesError, setClassesError] = useState(null);
  const showClassesLoader = useDelayedLoading(loadingClasses && feeClasses.length === 0, 200, 400);
  const [showAddClassModal, setShowAddClassModal] = useState(false);
  const [newClassName, setNewClassName] = useState('');
  const [newClassSection, setNewClassSection] = useState('');
  const [addClassTouched, setAddClassTouched] = useState({ name: false, section: false });
  const [addClassAttempted, setAddClassAttempted] = useState(false);
  const [addClassServerError, setAddClassServerError] = useState('');
  const [addingClass, setAddingClass] = useState(false);
  const [highlightedClassId, setHighlightedClassId] = useState(null);
  const [loading, setLoading] = useState(() => !coaMemoryCache.accounts || coaMemoryCache.academicYear !== academicYear);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Modals state
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [accountDetailsData, setAccountDetailsData] = useState(null);
  const [loadingAccountDetails, setLoadingAccountDetails] = useState(false);
  const [accountDetailsPage, setAccountDetailsPage] = useState(1);

  // Account 1100 View Details modal state
  const [rec1100Tab, setRec1100Tab] = useState('students'); // 'students' | 'journal'
  const [rec1100Search, setRec1100Search] = useState('');
  const [rec1100ClassFilter, setRec1100ClassFilter] = useState('ALL');
  const [rec1100Page, setRec1100Page] = useState(1);
  const rec1100PageSize = 25;

  const [selectedJournalEntry, setSelectedJournalEntry] = useState(null);

  const [selectedStudentPassbook, setSelectedStudentPassbook] = useState(null);
  const [studentPassbookData, setStudentPassbookData] = useState(null);
  const [loadingStudentPassbook, setLoadingStudentPassbook] = useState(false);
  const [selectedOnlineNoteEntry, setSelectedOnlineNoteEntry] = useState(null);
  const [clearingSection, setClearingSection] = useState(false);
  const [syncingClasses, setSyncingClasses] = useState(false);

  // Pagination states
  const [coaPage, setCoaPage] = useState(1);
  const coaPageSize = 15;

  const [journalPage, setJournalPage] = useState(1);
  const journalPageSize = 20;

  const [studentsPage, setStudentsPage] = useState(1);
  const studentsPageSize = 20;

  // Fetch Accounts (SWR: silent background refresh if cache exists)
  const loadAccounts = async (onlyStandard = showOnlyStandard) => {
    try {
      if (!coaMemoryCache.accounts || coaMemoryCache.accounts.length === 0) {
        setLoading(true);
      } else {
        setIsRefreshing(true);
      }
      const params = { academic_year: academicYear };
      if (onlyStandard) params.standard_only = true;
      const res = await api.getFeeAccounts(params);
      const rawAccounts = Array.isArray(res) ? res : (res?.results || []);

      coaMemoryCache.accounts = rawAccounts;
      coaMemoryCache.academicYear = academicYear;
      setAccounts(rawAccounts);
    } catch (err) {
      console.error('Failed to load accounts:', err);
      if (!coaMemoryCache.accounts || coaMemoryCache.accounts.length === 0) {
        showToast?.({
          type: 'error',
          title: 'Error Loading Accounts',
          message: err.message || 'Could not fetch Chart of Accounts.'
        });
      }
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  };

  // Fetch Journal Entries
  const loadJournalEntries = async () => {
    try {
      const res = await api.getJournalEntries({ academic_year: academicYear });
      const entries = Array.isArray(res) ? res : (res?.results || []);
      coaMemoryCache.journalEntries = entries;
      setJournalEntries(entries);
    } catch (err) {
      console.error('Failed to load journal entries:', err);
    }
  };

  // Fetch Fee Students
  const loadFeeStudents = async () => {
    setLoadingStudents(true);
    try {
      const res = await api.getFeeStudents({ academic_year: academicYear });
      const list = Array.isArray(res) ? res : (res?.students || res?.results || []);
      coaMemoryCache.feeStudents = list;
      setFeeStudents(list);
    } catch (err) {
      console.error('Failed to load fee students:', err);
    } finally {
      setLoadingStudents(false);
    }
  };

  // Fetch Fee Classes
  const loadFeeClasses = async (force = false) => {
    setLoadingClasses(true);
    setClassesError(null);
    try {
      const res = await api.getFeeClasses(force);
      const list = Array.isArray(res) ? res : (res?.results || []);
      coaMemoryCache.feeClasses = list;
      setFeeClasses(list);
    } catch (err) {
      console.error('Failed to load fee classes:', err);
      setClassesError(err?.message || 'Could not load fee classes.');
    } finally {
      setLoadingClasses(false);
    }
  };

  useEffect(() => {
    if (activeSubTab === 'COA' || !standaloneMode) {
      loadAccounts(showOnlyStandard);
    }
  }, [academicYear, showOnlyStandard]);

  // Lazy-load heavy sub-tabs only when opened
  useEffect(() => {
    if (activeSubTab === 'JOURNAL') {
      loadJournalEntries();
    } else if (activeSubTab === 'STUDENTS') {
      loadFeeStudents();
    } else if (activeSubTab === 'CLASSES' || standaloneMode === 'fee-classes') {
      loadFeeClasses(true);
    }
  }, [activeSubTab, standaloneMode, academicYear]);

  // Reset pagination on filter change
  useEffect(() => {
    setCoaPage(1);
    setJournalPage(1);
    setStudentsPage(1);
  }, [searchQuery, activeSubTab, showOnlyStandard]);

  // Handle Account View Details with pagination
  const handleViewAccountDetails = async (account, page = 1) => {
    setSelectedAccount(account);
    setAccountDetailsPage(page);
    if (page === 1) {
      setAccountDetailsData(null);
      if (account?.code === '1100') {
        setRec1100Tab('students');
        setRec1100Search('');
        setRec1100ClassFilter('ALL');
        setRec1100Page(1);
      }
    }
    setLoadingAccountDetails(true);
    try {
      const res = await api.getFeeAccountDetails(account.id, { academic_year: academicYear, page, page_size: 25 });
      if (account.code === '4030' && (!res?.entries || res.entries.length === 0)) {
        const defRes = await api.getFeeDefaulters({ academic_year: academicYear, only_late: true }).catch(() => null);
        const list = defRes?.defaulters || defRes?.students || [];
        const penaltyTotal = defRes?.total_penalties || defRes?.total_late_penalties || '0.00';
        let rBal = 0;
        const fallbackEntries = list.map((s) => {
          const p = parseFloat(s.late_penalty || 0);
          rBal += p;
          const qLabel = s.quarter_name || s.quarter || 'Overdue';
          return {
            id: `penalty-${s.student_id}`,
            entry_number: `PEN-${(academicYear || '2026').slice(0, 4)}-${String(s.student_id).padStart(4, '0')}`,
            date: s.cutoff_date || '',
            time: '11:59 PM',
            narration: `${qLabel} Late Fee Penalty (${s.penalty_reason || 'Past 10th cutoff'})`,
            student_name: s.student_name,
            class_name: s.class_name,
            debit: '0.00',
            credit: p.toFixed(2),
            running_balance: rBal.toFixed(2),
          };
        });
        setAccountDetailsData({
          account,
          meta: res?.meta || { type: 'Income', purpose: '₹100 / ₹500 penalties' },
          total_dr: '0.00',
          total_cr: penaltyTotal,
          net_balance: penaltyTotal,
          total_count: defRes?.overdue_students_count || list.length,
          total_pages: 1,
          current_page: 1,
          entries: fallbackEntries,
        });
      } else {
        setAccountDetailsData(res);
      }
    } catch (err) {
      showToast?.({
        type: 'error',
        title: 'Details Error',
        message: err.message || 'Could not fetch ledger details for this account.'
      });
    } finally {
      setLoadingAccountDetails(false);
    }
  };

  // Handle Student Passbook View Details
  const handleViewStudentPassbook = async (student) => {
    setSelectedStudentPassbook(student);
    setStudentPassbookData(null);
    setLoadingStudentPassbook(true);
    try {
      const res = await api.getStudentPassbook(student.id, { academic_year: academicYear });
      setStudentPassbookData(res);
    } catch (err) {
      showToast?.({
        type: 'error',
        title: 'Passbook Error',
        message: err.message || 'Could not load student passbook.'
      });
    } finally {
      setLoadingStudentPassbook(false);
    }
  };

  // Section-Isolated Data Clear & Fee Class Sync
  const refreshAllAccountData = async () => {
    if (api.clearFeeClassesCache) api.clearFeeClassesCache();
    coaMemoryCache.accounts = null;
    coaMemoryCache.journalEntries = null;
    coaMemoryCache.feeStudents = null;
    coaMemoryCache.feeClasses = null;
    await Promise.all([
      loadAccounts(),
      loadJournalEntries(),
      loadFeeStudents(),
      loadFeeClasses(true),
    ]);
  };

  const handleClearAccountsSection = async (sectionKey) => {
    const prompts = {
      coa: `Clear COA Ledger display for FY ${academicYear}?\n\nStudents, dues and receipts are not deleted. Only the COA ledger display is cleared.`,
      journal: `Clear ALL General Journal Entries for FY ${academicYear}?\n\nThis will delete all journal entries for this year.\nStudents, Classes, Fee Slabs, Activities, and WhatsApp Broadcast data will NOT be deleted.`,
      students: `Clear ALL Fee Students & Sub-Ledgers (1100-xxx)?\n\nThis will ONLY delete Fee Management Students & their sub-ledgers.\nFee Classes, Slabs, Activities, and WhatsApp Broadcast Students/Chats will NOT be touched.`,
      classes: `Clear ALL Fee Classes?\n\nThis will ONLY delete Fee Classes (you can re-sync anytime with "Sync School Classes").\nFee Students, Slabs, Activities, and WhatsApp Broadcast Classes will NOT be deleted.`,
    };
    if (!window.confirm(prompts[sectionKey])) return;

    setClearingSection(true);
    try {
      const res = await api.clearFeesSectionData({ section: sectionKey, academic_year: academicYear });
      showToast?.({ type: 'success', title: 'Section Data Cleared', message: res.message });
      await refreshAllAccountData();
    } catch (err) {
      showToast?.({ type: 'error', title: 'Clear Failed', message: err.message || 'Could not clear section data.' });
    } finally {
      setClearingSection(false);
    }
  };

  const handleSyncSchoolClasses = async () => {
    setSyncingClasses(true);
    try {
      const res = await api.syncFeeClasses();
      showToast?.({ type: 'success', title: 'Classes Synced', message: res.message });
      await refreshAllAccountData();
    } catch (err) {
      showToast?.({ type: 'error', title: 'Sync Failed', message: err.message || 'Could not sync school classes.' });
    } finally {
      setSyncingClasses(false);
    }
  };

  const handleDeleteSingleFeeClass = async (cls) => {
    if (!window.confirm(`Delete Fee Class "${cls.name} (${cls.section || 'A'})"?`)) return;
    try {
      const res = await api.deleteFeeClass(cls.id);
      showToast?.({ type: 'success', title: 'Class Deleted', message: res.message });
      await refreshAllAccountData();
    } catch (err) {
      showToast?.({ type: 'error', title: 'Delete Failed', message: err.message || 'Could not delete fee class.' });
    }
  };

  const handleDeleteSingleJournalEntry = async (je) => {
    if (!window.confirm(`Delete Journal Entry "${je.entry_number}"?`)) return;
    try {
      const res = await api.deleteJournalEntry(je.id);
      showToast?.({ type: 'success', title: 'Entry Deleted', message: res.message });
      await refreshAllAccountData();
    } catch (err) {
      showToast?.({ type: 'error', title: 'Delete Failed', message: err.message || 'Could not delete journal entry.' });
    }
  };

  // Filtered Accounts
  const filteredAccounts = useMemo(() => {
    return accounts.filter((acc) => {
      if (showOnlyStandard && acc.code.includes('-')) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        acc.code?.toLowerCase().includes(q) ||
        acc.name?.toLowerCase().includes(q) ||
        acc.type_label?.toLowerCase().includes(q) ||
        acc.purpose?.toLowerCase().includes(q)
      );
    });
  }, [accounts, showOnlyStandard, searchQuery]);

  // Filtered Journal Entries
  const filteredJournalEntries = useMemo(() => {
    if (!searchQuery.trim()) return journalEntries;
    const q = searchQuery.toLowerCase();
    return journalEntries.filter((je) =>
      je.entry_number?.toLowerCase().includes(q) ||
      je.narration?.toLowerCase().includes(q) ||
      je.receipt_number?.toLowerCase().includes(q) ||
      je.reference_type?.toLowerCase().includes(q)
    );
  }, [journalEntries, searchQuery]);

  // Filtered Fee Students
  const filteredFeeStudents = useMemo(() => {
    if (!searchQuery.trim()) return feeStudents;
    const q = searchQuery.toLowerCase();
    return feeStudents.filter((st) =>
      st.student_name?.toLowerCase().includes(q) ||
      st.parent_name?.toLowerCase().includes(q) ||
      st.whatsapp_number?.includes(q) ||
      st.class_name?.toLowerCase().includes(q)
    );
  }, [feeStudents, searchQuery]);

  // Paginated Slices for Performance
  const paginatedAccounts = useMemo(() => {
    const start = (coaPage - 1) * coaPageSize;
    return filteredAccounts.slice(start, start + coaPageSize);
  }, [filteredAccounts, coaPage, coaPageSize]);

  const coaTotalPages = Math.max(1, Math.ceil(filteredAccounts.length / coaPageSize));

  const paginatedJournalEntries = useMemo(() => {
    const start = (journalPage - 1) * journalPageSize;
    return filteredJournalEntries.slice(start, start + journalPageSize);
  }, [filteredJournalEntries, journalPage, journalPageSize]);

  const journalTotalPages = Math.max(1, Math.ceil(filteredJournalEntries.length / journalPageSize));

  const paginatedFeeStudents = useMemo(() => {
    const start = (studentsPage - 1) * studentsPageSize;
    return filteredFeeStudents.slice(start, start + studentsPageSize);
  }, [filteredFeeStudents, studentsPage, studentsPageSize]);

  const studentsTotalPages = Math.max(1, Math.ceil(filteredFeeStudents.length / studentsPageSize));

  // Master Control & Sub-ledger Totals
  const totalCashAtCounter = useMemo(() => {
    return accounts
      .filter((a) => a.code === '1010' || a.code.startsWith('1010-'))
      .reduce((sum, a) => sum + parseFloat(a.net_balance || 0), 0);
  }, [accounts]);

  const totalBankOnline = useMemo(() => {
    return accounts
      .filter((a) => a.code === '1020' || a.code.startsWith('1020-'))
      .reduce((sum, a) => sum + parseFloat(a.net_balance || 0), 0);
  }, [accounts]);

  const totalReceivable = useMemo(() => {
    const master = accounts.find((a) => a.code === '1100');
    if (master) {
      const bal = parseFloat(master.net_balance || 0);
      return Number.isFinite(bal) ? Math.max(0, bal) : 0;
    }
    return accounts
      .filter((a) => a.code.startsWith('1100-'))
      .reduce((sum, a) => sum + Math.max(0, parseFloat(a.net_balance || 0)), 0);
  }, [accounts]);

  const totalTuitionRevenue = useMemo(() => {
    return accounts
      .filter((a) => a.code === '4010' || a.code.startsWith('4010-'))
      .reduce((sum, a) => sum + parseFloat(a.net_balance || 0), 0);
  }, [accounts]);

  // Format Currency
  const formatINR = (val) => {
    const parsed = parseFloat(val);
    const num = Number.isFinite(parsed) && Math.abs(parsed) >= 0.005 ? parsed : 0;
    return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  // Account 1100 ("Receivable by Student") derived lists & totals
  const rec1100AllStudents = useMemo(() => {
    if (selectedAccount?.code !== '1100') return [];
    return accountDetailsData?.receivable_students || [];
  }, [selectedAccount?.code, accountDetailsData]);

  const rec1100ClassOptions = useMemo(() => {
    const set = new Set();
    rec1100AllStudents.forEach((st) => {
      const label = st.section ? `${st.class_name} (${st.section})` : st.class_name;
      if (label) set.add(label);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [rec1100AllStudents]);

  const rec1100FilteredStudents = useMemo(() => {
    const q = rec1100Search.trim().toLowerCase();
    return rec1100AllStudents.filter((st) => {
      if (parseFloat(st.balance_due || 0) <= 0) return false;
      const clsLabel = st.section ? `${st.class_name} (${st.section})` : st.class_name;
      if (rec1100ClassFilter !== 'ALL' && clsLabel !== rec1100ClassFilter) return false;
      if (q) {
        const hay = [
          st.student_name,
          st.sub_ledger_code,
          st.parent_name,
          st.whatsapp_number,
          clsLabel,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rec1100AllStudents, rec1100ClassFilter, rec1100Search]);

  const rec1100TotalPages = Math.max(1, Math.ceil(rec1100FilteredStudents.length / rec1100PageSize));
  const rec1100PagedStudents = useMemo(() => {
    const safePage = Math.min(rec1100Page, rec1100TotalPages);
    const start = (safePage - 1) * rec1100PageSize;
    return rec1100FilteredStudents.slice(start, start + rec1100PageSize);
  }, [rec1100FilteredStudents, rec1100Page, rec1100TotalPages]);

  const rec1100GrandTotals = useMemo(() => {
    return rec1100AllStudents.reduce(
      (acc, st) => ({
        q1: acc.q1 + parseFloat(st.q1_due || 0),
        q2: acc.q2 + parseFloat(st.q2_due || 0),
        q3: acc.q3 + parseFloat(st.q3_due || 0),
        q4: acc.q4 + parseFloat(st.q4_due || 0),
        billed: acc.billed + parseFloat(st.billed || 0),
        received: acc.received + parseFloat(st.received || 0),
        due: acc.due + parseFloat(st.balance_due || 0),
        penalty: acc.penalty + parseFloat(st.late_penalty || 0),
      }),
      { q1: 0, q2: 0, q3: 0, q4: 0, billed: 0, received: 0, due: 0, penalty: 0 }
    );
  }, [rec1100AllStudents]);

  const rec1100CoaDiff = useMemo(() => {
    if (selectedAccount?.code !== '1100' || !accountDetailsData?.receivable_summary) return 0;
    const coaVal = parseFloat(accountDetailsData.receivable_summary.coa_receivable_1100 ?? selectedAccount.net_balance ?? 0);
    return rec1100GrandTotals.due - coaVal;
  }, [selectedAccount, accountDetailsData, rec1100GrandTotals.due]);

  // Add Class validation & modal helpers
  const normalizedClassName = newClassName.trim().replace(/\s+/g, ' ');
  const normalizedClassSection = newClassSection.trim().replace(/\s+/g, '').toUpperCase();

  const addClassErrors = useMemo(() => {
    const errs = {};
    if (!normalizedClassName) {
      errs.name = 'Class is required.';
    } else if (normalizedClassName.length > 30) {
      errs.name = 'Class must be at most 30 characters.';
    } else if (!/^[A-Za-z0-9\s\-\(\)\.]+$/.test(normalizedClassName)) {
      errs.name = 'Use letters, digits, spaces, hyphens, brackets, or dots only.';
    }

    if (!normalizedClassSection) {
      errs.section = 'Section is required.';
    } else if (normalizedClassSection.length > 10) {
      errs.section = 'Section must be at most 10 characters.';
    } else if (!/^[A-Za-z0-9]+$/.test(normalizedClassSection)) {
      errs.section = 'Use letters and digits only.';
    }

    if (!errs.name && !errs.section) {
      const targetName = normalizedClassName.toLowerCase();
      const dup = feeClasses.some((c) => {
        const cName = String(c?.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
        const cSec = String(c?.section || '').trim().replace(/\s+/g, '').toUpperCase();
        return cName === targetName && cSec === normalizedClassSection;
      });
      if (dup) {
        errs.duplicate = `Class ${normalizedClassName} section ${normalizedClassSection} already exists`;
      }
    }
    return errs;
  }, [normalizedClassName, normalizedClassSection, feeClasses]);

  const isAddClassValid = Object.keys(addClassErrors).length === 0;

  const openAddClassModal = () => {
    setNewClassName('');
    setNewClassSection('');
    setAddClassTouched({ name: false, section: false });
    setAddClassAttempted(false);
    setAddClassServerError('');
    setShowAddClassModal(true);
  };

  const closeAddClassModal = () => {
    if (addingClass) return;
    setShowAddClassModal(false);
  };

  useEffect(() => {
    if (!showAddClassModal) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeAddClassModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAddClassModal, addingClass]);

  const handleAddClassSubmit = async (e) => {
    e.preventDefault();
    setAddClassAttempted(true);
    setAddClassServerError('');
    if (!isAddClassValid || addingClass) return;

    setAddingClass(true);
    try {
      const created = await api.createFeeClass({
        name: normalizedClassName,
        section: normalizedClassSection,
      });
      setFeeClasses((prev) => {
        const updated = sortFeeClassesList([...prev, created]);
        coaMemoryCache.feeClasses = updated;
        return updated;
      });
      setShowAddClassModal(false);
      setHighlightedClassId(created?.id ?? null);
      setTimeout(() => setHighlightedClassId(null), 2500);
      showToast?.({
        type: 'success',
        title: 'Class added',
        message: `Class ${created?.name || normalizedClassName} (${created?.section || normalizedClassSection}) added.`,
      });
    } catch (err) {
      setAddClassServerError(err?.message || 'Could not create class.');
    } finally {
      setAddingClass(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Top Header Card */}
      <div className="bg-white rounded-2xl p-3.5 sm:p-6 border border-slate-200/80 shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5 w-full md:w-auto min-w-0">
          <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-gradient-to-tr from-slate-900 to-slate-700 flex items-center justify-center text-white shadow-xs shrink-0">
            <Scale className="w-5 h-5 sm:w-6 sm:h-6 text-emerald-400" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight leading-snug">Chart of Accounts (COA) Structure</h1>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 w-fit shrink-0">
                Double-Entry Active
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              General Ledger Chart of Accounts, Sub-Ledgers, and Immutable Journal Audit Postings
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 w-full md:w-auto justify-center md:justify-end">
          <div className="flex-1 md:flex-initial min-h-[44px] md:min-h-0 flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs text-slate-600">
            <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="font-semibold text-slate-700 shrink-0">FY:</span>
            <select
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
              className="w-full md:w-auto bg-transparent font-bold text-slate-800 border-none outline-hidden cursor-pointer"
            >
              {ACADEMIC_YEARS.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={() => {
              if (api.clearFeeClassesCache) api.clearFeeClassesCache();
              coaMemoryCache.feeClasses = null;
              coaMemoryCache.feeStudents = null;
              loadAccounts();
              loadJournalEntries();
              loadFeeStudents();
              loadFeeClasses(true);
            }}
            disabled={loading && accounts.length === 0}
            className="w-[44px] h-[44px] md:w-auto md:h-auto md:p-2 flex items-center justify-center shrink-0 text-slate-500 hover:text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer"
            title="Refresh All Ledgers"
          >
            <RefreshCw className={`w-4 h-4 ${(loading && accounts.length === 0) || isRefreshing ? 'animate-spin text-emerald-600' : ''}`} />
          </button>
        </div>
      </div>

      {/* Accounting Control Alert Box (Directly matching official spec) */}
      <div className="rounded-xl bg-slate-50 border-l-4 border-slate-700 p-4 border border-slate-200/90 shadow-2xs">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-700 leading-relaxed">
            <span className="font-bold text-slate-900">Accounting control: </span>
            Journal entries should be immutable once posted. Corrections should be made through traceable
            adjustment/reversal entries rather than silently editing historical financial records.
          </div>
        </div>
      </div>

      {/* Metric Quick Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-1">
            <span>Cash at Counter (1010)</span>
            <Building2 className="w-4 h-4 text-emerald-600" />
          </div>
          {loading && accounts.length === 0 ? (
            <div className="h-7 w-28 bg-slate-100 animate-pulse rounded-md my-0.5" />
          ) : (
            <div className="text-xl font-bold text-slate-900">
              {formatINR(totalCashAtCounter)}
            </div>
          )}
          <p className="text-[10px] text-slate-400 mt-1">Cash held by counter operators</p>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-1">
            <span>Bank / Online Gateway (1020)</span>
            <CreditCard className="w-4 h-4 text-sky-600" />
          </div>
          {loading && accounts.length === 0 ? (
            <div className="h-7 w-28 bg-slate-100 animate-pulse rounded-md my-0.5" />
          ) : (
            <div className="text-xl font-bold text-slate-900">
              {formatINR(totalBankOnline)}
            </div>
          )}
          <p className="text-[10px] text-slate-400 mt-1">Direct bank & UPI settlements</p>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-1">
            <span>Fees Receivable (1100)</span>
            <Users className="w-4 h-4 text-amber-600" />
          </div>
          {loading && accounts.length === 0 ? (
            <div className="h-7 w-28 bg-slate-100 animate-pulse rounded-md my-0.5" />
          ) : (
            <div className="text-xl font-bold text-amber-900">
              {formatINR(totalReceivable)}
            </div>
          )}
          <p className="text-[10px] text-slate-400 mt-1">Total pending base dues (without penalty)</p>
        </div>

        <div className="bg-white p-4 rounded-xl border border-slate-200/80 shadow-2xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-1">
            <span>Tuition Revenue (4010)</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          {loading && accounts.length === 0 ? (
            <div className="h-7 w-28 bg-slate-100 animate-pulse rounded-md my-0.5" />
          ) : (
            <div className="text-xl font-bold text-emerald-900">
              {formatINR(totalTuitionRevenue)}
            </div>
          )}
          <p className="text-[10px] text-slate-400 mt-1">Total recognized earned revenue</p>
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        {standaloneMode && (activeSubTab === 'STUDENTS' || activeSubTab === 'CLASSES') ? (
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-900 text-white flex items-center gap-1.5 shadow-2xs">
              {activeSubTab === 'STUDENTS' ? <Users className="w-3.5 h-3.5 text-emerald-400" /> : <GraduationCap className="w-3.5 h-3.5 text-amber-400" />}
              <span>{activeSubTab === 'STUDENTS' ? 'Fee Students Ledger Roster' : 'Fee Classes Directory'}</span>
            </span>
            <span className="text-xs font-semibold text-slate-500">
              Total {activeSubTab === 'STUDENTS' ? feeStudents.length : feeClasses.length} records
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 bg-slate-100/80 p-1 rounded-xl">
            <button
              onClick={() => setActiveSubTab('COA')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${activeSubTab === 'COA'
                ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/60'
                : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-emerald-600" />
              Chart of Accounts (COA)
              {loading && accounts.length === 0 ? (
                <span className="ml-1 w-4 h-3 bg-slate-200 animate-pulse rounded-full inline-block" />
              ) : (
                <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-100 text-slate-700">
                  {filteredAccounts.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveSubTab('JOURNAL')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${activeSubTab === 'JOURNAL'
                ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/60'
                : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Receipt className="w-3.5 h-3.5 text-sky-600" />
              General Journal (Audit Log)
              {loading && journalEntries.length === 0 ? (
                <span className="ml-1 w-4 h-3 bg-slate-200 animate-pulse rounded-full inline-block" />
              ) : (
                <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-100 text-slate-700">
                  {journalEntries.length}
                </span>
              )}
            </button>

            {!standaloneMode && (
              <>
                <button
                  onClick={() => setActiveSubTab('STUDENTS')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${activeSubTab === 'STUDENTS'
                    ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/60'
                    : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  <Users className="w-3.5 h-3.5 text-indigo-600" />
                  Fee Students Ledger Roster
                  <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-100 text-slate-700">
                    {feeStudents.length}
                  </span>
                </button>

                <button
                  onClick={() => setActiveSubTab('CLASSES')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2 ${activeSubTab === 'CLASSES'
                    ? 'bg-white text-slate-900 shadow-2xs border border-slate-200/60'
                    : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  <GraduationCap className="w-3.5 h-3.5 text-amber-600" />
                  Fee Classes
                  <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-slate-100 text-slate-700">
                    {feeClasses.length}
                  </span>
                </button>
              </>
            )}
          </div>
        )}

        {/* Search & Filter Controls */}
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder={`Search ${activeSubTab.toLowerCase()}...`}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 outline-hidden focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all"
            />
          </div>

          {activeSubTab === 'COA' && (
            <button
              onClick={() => setShowOnlyStandard(!showOnlyStandard)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${showOnlyStandard
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200 font-semibold'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
            >
              {showOnlyStandard ? 'Standard COA Only' : 'Showing All Sub-ledgers'}
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: CHART OF ACCOUNTS (COA) TABLE */}
      {activeSubTab === 'COA' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Chart of Accounts (COA) Structure</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Standard baseline accounts adhering to dual-aspect double-entry debit/credit rules
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="text-xs text-slate-500">
                {loading && accounts.length === 0 ? (
                  <span className="inline-block w-24 h-4 bg-slate-200 animate-pulse rounded" />
                ) : (
                  <>Showing <span className="font-bold text-slate-800">{filteredAccounts.length}</span> accounts</>
                )}
              </div>
              <button
                type="button"
                onClick={() => handleClearAccountsSection('coa')}
                disabled={clearingSection}
                className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                title="Clear COA ledger entries & reset balances to ₹0"
              >
                {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Clear COA Ledger</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                  <th className="py-3 px-4 w-28">Account Code</th>
                  <th className="py-3 px-4">Account Name</th>
                  <th className="py-3 px-4 w-32">Type</th>
                  <th className="py-3 px-4">Purpose / Description</th>
                  <th className="py-3 px-4 text-right w-36">Net Balance</th>
                  <th className="py-3 px-4 text-center w-28">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && accounts.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-12 text-center text-slate-400">
                      <div className="flex flex-col items-center gap-2">
                        <RefreshCw className="w-5 h-5 animate-spin text-emerald-600" />
                        <span>Loading Chart of Accounts...</span>
                      </div>
                    </td>
                  </tr>
                ) : filteredAccounts.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="py-12 text-center text-slate-400">
                      No accounts found matching your query.
                    </td>
                  </tr>
                ) : (
                  paginatedAccounts.map((acc) => {
                    const isSubLedger = acc.code.includes('-');
                    return (
                      <tr
                        key={acc.id}
                        className="hover:bg-slate-50/80 transition-colors group cursor-pointer"
                        onClick={() => handleViewAccountDetails(acc)}
                      >
                        <td className="py-3.5 px-4 font-mono font-bold text-slate-800">
                          {acc.code}
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-900">
                          {acc.name}
                          {isSubLedger && acc.student_name && (
                            <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 font-normal">
                              Student: {acc.student_name}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${acc.type_label === 'Asset'
                              ? 'bg-sky-50 text-sky-700 border-sky-200'
                              : acc.type_label === 'Income'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : acc.type_label === 'Contra-Income'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-slate-50 text-slate-700 border-slate-200'
                              }`}
                          >
                            {acc.type_label || acc.account_type}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-slate-600">
                          {acc.purpose || 'General account'}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                          <div>{formatINR(acc.net_balance)}</div>
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleViewAccountDetails(acc);
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 transition-all cursor-pointer group-hover:shadow-2xs"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View Details</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* COA Pagination */}
          {filteredAccounts.length > coaPageSize && (
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <span className="text-slate-500">
                Showing <strong className="text-slate-800">{(coaPage - 1) * coaPageSize + 1}</strong> to{' '}
                <strong className="text-slate-800">{Math.min(coaPage * coaPageSize, filteredAccounts.length)}</strong> of{' '}
                <strong className="text-slate-800">{filteredAccounts.length}</strong> accounts
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setCoaPage((p) => Math.max(1, p - 1))}
                  disabled={coaPage <= 1}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                  title="Previous Page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-3 py-1 font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg">
                  Page {coaPage} of {coaTotalPages}
                </span>
                <button
                  onClick={() => setCoaPage((p) => Math.min(coaTotalPages, p + 1))}
                  disabled={coaPage >= coaTotalPages}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                  title="Next Page"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: GENERAL JOURNAL ENTRIES TABLE */}
      {activeSubTab === 'JOURNAL' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">General Journal (Double-Entry Postings)</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Every transaction strictly balances Total Debits (Dr) == Total Credits (Cr)
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="text-xs text-slate-500">
                Total <span className="font-bold text-slate-800">{filteredJournalEntries.length}</span> postings
              </div>
              {journalEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleClearAccountsSection('journal')}
                  disabled={clearingSection}
                  className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                  title="Delete all Journal Entries for this year"
                >
                  {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  <span>Clear Journal Entries</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                  <th className="py-3 px-4 w-36">Entry Number</th>
                  <th className="py-3 px-4 w-28">Date</th>
                  <th className="py-3 px-4">Narration</th>
                  <th className="py-3 px-4 w-32">Ref Type</th>
                  <th className="py-3 px-4 w-32">Receipt No</th>
                  <th className="py-3 px-4 text-right w-28">Total Amount</th>
                  <th className="py-3 px-4 text-center w-24">Status</th>
                  <th className="py-3 px-4 text-center w-28">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredJournalEntries.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="py-12 text-center text-slate-400">
                      No journal entries found for FY {academicYear}.
                    </td>
                  </tr>
                ) : (
                  paginatedJournalEntries.map((je) => {
                    const totalAmt = je.items?.reduce((s, it) => s + parseFloat(it.debit || 0), 0) || 0;
                    return (
                      <tr
                        key={je.id}
                        className="hover:bg-slate-50/80 transition-colors group cursor-pointer"
                        onClick={() => setSelectedJournalEntry(je)}
                      >
                        <td className="py-3.5 px-4 font-mono font-bold text-emerald-700">
                          {je.entry_number}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600">
                          {je.date}
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-900 line-clamp-1 max-w-xs">
                          {je.narration}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            {je.reference_type}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-700">
                          {je.receipt_number || '—'}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-bold text-slate-900">
                          {formatINR(totalAmt)}
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            Balanced
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedJournalEntry(je);
                              }}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 transition-all cursor-pointer group-hover:shadow-2xs"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>View</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteSingleJournalEntry(je);
                              }}
                              className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                              title="Delete Journal Entry"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Journal Pagination */}
          {filteredJournalEntries.length > journalPageSize && (
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <span className="text-slate-500">
                Showing <strong className="text-slate-800">{(journalPage - 1) * journalPageSize + 1}</strong> to{' '}
                <strong className="text-slate-800">{Math.min(journalPage * journalPageSize, filteredJournalEntries.length)}</strong> of{' '}
                <strong className="text-slate-800">{filteredJournalEntries.length}</strong> postings
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setJournalPage((p) => Math.max(1, p - 1))}
                  disabled={journalPage <= 1}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                  title="Previous Page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-3 py-1 font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg">
                  Page {journalPage} of {journalTotalPages}
                </span>
                <button
                  onClick={() => setJournalPage((p) => Math.min(journalTotalPages, p + 1))}
                  disabled={journalPage >= journalTotalPages}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                  title="Next Page"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: FEE STUDENTS LEDGER ROSTER */}
      {activeSubTab === 'STUDENTS' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Fee Students (Accounting Sub-Ledgers)</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Isolated students roster strictly mapped to double-entry account 1100-&#123;id&#125;
              </p>
            </div>
            <div className="flex items-center gap-3">
              {loadingStudents && feeStudents.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <Loader2 className="w-3.5 h-3.5 animate-spin [animation-duration:1.6s] motion-reduce:animate-none" />
                  <span>Updating...</span>
                </span>
              )}
              <div className="text-xs text-slate-500">
                Total <span className="font-bold text-slate-800">{filteredFeeStudents.length}</span> students
              </div>
              {feeStudents.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleClearAccountsSection('students')}
                  disabled={clearingSection}
                  className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                  title="Delete all Fee Students & sub-ledgers (WhatsApp students untouched)"
                >
                  {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  <span>Clear Students Roster</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                  <th className="py-3 px-4 w-32">Sub-Ledger Code</th>
                  <th className="py-3 px-4">Student Name</th>
                  <th className="py-3 px-4 w-32">Class & Section</th>
                  <th className="py-3 px-4">Parent Name</th>
                  <th className="py-3 px-4 w-36">WhatsApp Number</th>
                  <th className="py-3 px-4 text-right w-36">Ledger Due</th>
                  <th className="py-3 px-4 text-center w-28">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {feeStudents.length === 0 && loadingStudents ? (
                  showStudentsLoader ? (
                    <>
                      <tr>
                        <td colSpan="7" className="py-5 px-4 text-center">
                          <div className="flex flex-col items-center justify-center gap-2 text-slate-500">
                            <Loader2 className="w-6 h-6 animate-spin [animation-duration:1.6s] motion-reduce:animate-none text-emerald-600" />
                            <span className="text-xs font-semibold text-slate-600">Loading students...</span>
                          </div>
                        </td>
                      </tr>
                      {[0, 1, 2, 3, 4].map((idx) => (
                        <tr key={`skeleton-${idx}`}>
                          <td className="py-3.5 px-4"><div className="h-4 w-20 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-36 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-28 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4 text-right"><div className="h-4 w-20 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md ml-auto" /></td>
                          <td className="py-3.5 px-4 text-center"><div className="h-6 w-20 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-lg mx-auto" /></td>
                        </tr>
                      ))}
                    </>
                  ) : (
                    <tr>
                      <td colSpan="7" className="h-[280px]" />
                    </tr>
                  )
                ) : filteredFeeStudents.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="py-12 text-center text-slate-400">
                      No fee students found.
                    </td>
                  </tr>
                ) : (
                  paginatedFeeStudents.map((st) => (
                    <tr
                      key={st.id}
                      className="hover:bg-slate-50/80 transition-colors group cursor-pointer"
                      onClick={() => handleViewStudentPassbook(st)}
                    >
                      <td className="py-3.5 px-4 font-mono font-bold text-indigo-700">
                        1100-{st.id}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900">
                        {st.student_name}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-slate-700">
                        {st.class_name || 'General'}
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        {st.parent_name || '—'}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-700">
                        {st.whatsapp_number ? `+${st.whatsapp_number}` : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono font-bold text-slate-900">
                        <div>{formatINR(st.fees_due || 0)}</div>
                        {Number(st.activity_due || 0) > 0 && (
                          <span className="mt-0.5 inline-block px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-bold">
                            + {formatINR(st.activity_due)} Activity
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleViewStudentPassbook(st);
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 transition-all cursor-pointer group-hover:shadow-2xs"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View Details</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Students Pagination */}
          {filteredFeeStudents.length > studentsPageSize && (
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
              <span className="text-slate-500">
                Showing <strong className="text-slate-800">{(studentsPage - 1) * studentsPageSize + 1}</strong> to{' '}
                <strong className="text-slate-800">{Math.min(studentsPage * studentsPageSize, filteredFeeStudents.length)}</strong> of{' '}
                <strong className="text-slate-800">{filteredFeeStudents.length}</strong> students
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setStudentsPage((p) => Math.max(1, p - 1))}
                  disabled={studentsPage <= 1}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                  title="Previous Page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-3 py-1 font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg">
                  Page {studentsPage} of {studentsTotalPages}
                </span>
                <button
                  onClick={() => setStudentsPage((p) => Math.min(studentsTotalPages, p + 1))}
                  disabled={studentsPage >= studentsTotalPages}
                  className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                  title="Next Page"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: FEE CLASSES TABLE */}
      {activeSubTab === 'CLASSES' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="px-3.5 sm:px-5 py-3.5 sm:py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Fee Classes (Accounting Directory)</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Academic classes dedicated to fee slabs and accounting roster
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(loadingClasses || syncingClasses) && feeClasses.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 mr-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin [animation-duration:1.6s] motion-reduce:animate-none" />
                  <span>{syncingClasses ? 'Syncing...' : 'Updating...'}</span>
                </span>
              )}
              <div className="text-xs text-slate-500 mr-1">
                Total <span className="font-bold text-slate-800">{feeClasses.length}</span> classes
              </div>
              <button
                type="button"
                onClick={openAddClassModal}
                className="min-h-[44px] sm:min-h-0 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-600 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
                title="Add a new Fee Class"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Class</span>
              </button>
              <button
                type="button"
                onClick={handleSyncSchoolClasses}
                disabled={syncingClasses}
                className="min-h-[44px] sm:min-h-0 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                title="Sync school classes into Fee Classes"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingClasses ? 'animate-spin [animation-duration:1.6s] motion-reduce:animate-none' : ''}`} />
                <span>Sync Classes</span>
              </button>
              {feeClasses.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleClearAccountsSection('classes')}
                  disabled={clearingSection}
                  className="min-h-[44px] sm:min-h-0 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                  title="Delete all Fee Classes only (WhatsApp classes untouched)"
                >
                  {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  <span>Clear Fee Classes</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                  <th className="py-3 px-4 w-24">Class ID</th>
                  <th className="py-3 px-4">Class Name</th>
                  <th className="py-3 px-4 w-28">Section</th>
                  <th className="py-3 px-4">Description</th>
                  <th className="py-3 px-4 text-center w-36">Enrolled Students</th>
                  <th className="py-3 px-4 text-center w-28">Status</th>
                  <th className="py-3 px-4 text-center w-24">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {feeClasses.length === 0 && classesError ? (
                  <tr>
                    <td colSpan="7" className="py-12 px-4 text-center">
                      <div className="flex flex-col items-center justify-center gap-2.5 text-rose-700">
                        <AlertCircle className="w-6 h-6 text-rose-600" />
                        <p className="text-xs font-semibold">{classesError}</p>
                        <button
                          type="button"
                          onClick={() => loadFeeClasses(true)}
                          className="px-3.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold cursor-pointer transition-colors"
                        >
                          Retry
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : feeClasses.length === 0 && loadingClasses ? (
                  showClassesLoader ? (
                    <>
                      <tr>
                        <td colSpan="7" className="py-4 px-4 text-center">
                          <div className="flex flex-col items-center justify-center gap-2 text-slate-500">
                            <Loader2 className="w-6 h-6 animate-spin [animation-duration:1.6s] motion-reduce:animate-none text-emerald-600" />
                            <span className="text-xs font-semibold text-slate-600">Loading classes...</span>
                          </div>
                        </td>
                      </tr>
                      {[0, 1, 2, 3].map((idx) => (
                        <tr key={`class-skeleton-${idx}`}>
                          <td className="py-3.5 px-4"><div className="h-4 w-12 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-24 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4"><div className="h-5 w-10 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-full" /></td>
                          <td className="py-3.5 px-4"><div className="h-4 w-36 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md" /></td>
                          <td className="py-3.5 px-4 text-center"><div className="h-4 w-20 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-md mx-auto" /></td>
                          <td className="py-3.5 px-4 text-center"><div className="h-5 w-14 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-full mx-auto" /></td>
                          <td className="py-3.5 px-4 text-center"><div className="h-6 w-8 bg-slate-100 animate-pulse motion-reduce:animate-none rounded-lg mx-auto" /></td>
                        </tr>
                      ))}
                    </>
                  ) : (
                    <tr>
                      <td colSpan="7" className="h-[240px]" />
                    </tr>
                  )
                ) : feeClasses.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="py-12 text-center text-slate-400">
                      No fee classes configured yet. Click "Sync Classes" above to populate.
                    </td>
                  </tr>
                ) : (
                  feeClasses.map((cls) => (
                    <tr
                      key={cls.id}
                      className={`transition-colors ${cls.id === highlightedClassId ? 'bg-emerald-50/90' : 'hover:bg-slate-50/80'}`}
                    >
                      <td className="py-3.5 px-4 font-mono text-slate-500">
                        #{cls.id}
                      </td>
                      <td className="py-3.5 px-4 font-bold text-slate-900">
                        {cls.name}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                          {cls.section || 'A'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        {cls.description || `Fee Class ${cls.name}`}
                      </td>
                      <td className="py-3.5 px-4 text-center font-bold text-slate-800">
                        {(cls.student_count !== undefined && cls.student_count !== null && cls.student_count > 0)
                          ? cls.student_count
                          : feeStudents.filter((s) => s.class_id === cls.id || s.fee_class_id === cls.id).length
                        } students
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Active
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteSingleFeeClass(cls)}
                          className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                          title="Delete Fee Class"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ═════════════════════════════════════════════════════════════════════════ */}
      {/* MODAL 1: ACCOUNT DETAILS & GENERAL LEDGER POSTINGS */}
      {/* ═════════════════════════════════════════════════════════════════════════ */}
      {selectedAccount && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
          onClick={() => setSelectedAccount(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-[calc(100vw-24px)] sm:max-w-6xl w-full max-h-[90dvh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-4 sm:px-6 py-4 sm:py-5 bg-gradient-to-r from-slate-900 to-slate-800 text-white flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-emerald-400 shrink-0">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold border border-emerald-400/30">
                      Code: {selectedAccount.code}
                    </span>
                    <h3 className="font-bold text-base text-white">{selectedAccount.name}</h3>
                  </div>
                  <p className="text-xs text-slate-300 mt-1">
                    Type: <span className="font-semibold text-white">{selectedAccount.type_label || selectedAccount.account_type}</span> • {selectedAccount.purpose}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedAccount(null)}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Account Summary Cards */}
            {selectedAccount?.code === '1100' ? (
              <div className="p-4 sm:p-6 bg-slate-50 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Billed</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-1">
                    {formatINR(accountDetailsData?.receivable_summary?.total_billed ?? 0)}
                  </p>
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Received</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
                    {formatINR(accountDetailsData?.receivable_summary?.total_received ?? 0)}
                  </p>
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Net Balance</p>
                  </div>
                  <p className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {formatINR(
                      Math.max(
                        0,
                        parseFloat(accountDetailsData?.receivable_summary?.net_balance ?? selectedAccount.net_balance ?? 0)
                      )
                    )}
                  </p>
                </div>
              </div>
            ) : (
              <div className="p-4 sm:p-6 bg-slate-50 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Debits (Dr)</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-1">
                    {formatINR(accountDetailsData?.account?.total_debit ?? selectedAccount.total_debit ?? 0)}
                  </p>
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Credits (Cr)</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-1">
                    {formatINR(accountDetailsData?.account?.total_credit ?? selectedAccount.total_credit ?? 0)}
                  </p>
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs">
                  <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Net Balance</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {formatINR(accountDetailsData?.account?.net_balance ?? selectedAccount.net_balance ?? 0)}
                  </p>
                </div>
              </div>
            )}

            {/* Account 1100 Tabs */}
            {selectedAccount?.code === '1100' && (
              <div className="px-4 sm:px-6 pt-3 bg-white border-b border-slate-200 flex items-center gap-2 overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setRec1100Tab('students')}
                  className={`px-3.5 py-2.5 min-h-[44px] text-xs font-bold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    rec1100Tab === 'students'
                      ? 'border-emerald-600 text-emerald-700'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Receivable by Student
                </button>
                <button
                  type="button"
                  onClick={() => setRec1100Tab('journal')}
                  className={`px-3.5 py-2.5 min-h-[44px] text-xs font-bold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    rec1100Tab === 'journal'
                      ? 'border-emerald-600 text-emerald-700'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Payment Journal
                </button>
              </div>
            )}

            {/* Postings / Receivable Table */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3">
              {selectedAccount?.code === '1100' && rec1100Tab === 'students' ? (
                loadingAccountDetails ? (
                  <div className="py-12 text-center text-slate-400">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto text-emerald-600 mb-2" />
                    <span>Loading student receivables...</span>
                  </div>
                ) : accountDetailsData?.coa_cleared || rec1100AllStudents.length === 0 ? (
                  <div className="py-12 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                    <Info className="w-6 h-6 mx-auto mb-1 text-slate-300" />
                    <p className="text-xs font-medium">No ledger postings recorded for this account yet.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {Math.abs(rec1100CoaDiff) > 0.01 && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center justify-between gap-2">
                        <span className="font-semibold">
                          Warning: Student sum differs from COA 1100 balance by {formatINR(Math.abs(rec1100CoaDiff))}.
                        </span>
                      </div>
                    )}

                    {/* Search & Class Filter */}
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                      <div className="relative flex-1 min-w-0">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={rec1100Search}
                          onChange={(e) => {
                            setRec1100Search(e.target.value);
                            setRec1100Page(1);
                          }}
                          placeholder="Search name, code, parent, mobile..."
                          className="w-full pl-9 pr-3 py-2 min-h-[44px] text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                        />
                      </div>

                      <select
                        value={rec1100ClassFilter}
                        onChange={(e) => {
                          setRec1100ClassFilter(e.target.value);
                          setRec1100Page(1);
                        }}
                        className="px-3 py-2 min-h-[44px] text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 sm:min-w-[180px]"
                      >
                        <option value="ALL">All Classes</option>
                        {rec1100ClassOptions.map((cls) => (
                          <option key={cls} value={cls}>
                            {cls}
                          </option>
                        ))}
                      </select>
                    </div>

                    {rec1100FilteredStudents.length === 0 ? (
                      <div className="py-10 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">
                        No students match the selected filters.
                      </div>
                    ) : (
                      <>
                        {/* Desktop / Tablet Table (fits without horizontal scroll) */}
                        <div className="hidden sm:block max-h-[44vh] overflow-y-auto border border-slate-200 rounded-xl shadow-2xs">
                          <table className="w-full text-left text-xs border-collapse tabular-nums">
                            <thead className="sticky top-0 z-10 bg-slate-100 shadow-[0_1px_0_0_#e2e8f0]">
                              <tr className="font-bold text-slate-700 text-[11px] uppercase">
                                <th className="py-2.5 px-3">Student & Sub-Ledger</th>
                                <th className="py-2.5 px-2 text-right whitespace-nowrap">Q1 Due</th>
                                <th className="py-2.5 px-2 text-right whitespace-nowrap">Q2 Due</th>
                                <th className="py-2.5 px-2 text-right whitespace-nowrap">Q3 Due</th>
                                <th className="py-2.5 px-2 text-right whitespace-nowrap">Q4 Due</th>
                                <th className="py-2.5 px-2.5 text-right whitespace-nowrap">Balance Due</th>
                                <th className="py-2.5 px-3 text-center whitespace-nowrap">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 bg-white">
                              {rec1100PagedStudents.map((st, idx) => {
                                const clsLabel = st.section ? `${st.class_name} (${st.section})` : st.class_name;
                                const penVal = parseFloat(st.late_penalty || 0);
                                return (
                                  <tr
                                    key={st.student_id}
                                    className={`transition-colors hover:bg-emerald-50/40 ${idx % 2 === 1 ? 'bg-slate-50/40' : ''}`}
                                  >
                                    <td className="py-2.5 px-3 align-top">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-mono font-bold text-indigo-700 text-[10px] bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-100">
                                          {st.sub_ledger_code}
                                        </span>
                                        <span className="font-semibold text-slate-800">{st.student_name}</span>
                                      </div>
                                      <div className="text-[11px] text-slate-500 mt-0.5">
                                        {clsLabel}{st.parent_name ? ` • ${st.parent_name}` : ''}
                                      </div>
                                    </td>
                                    <td className="py-2.5 px-2 text-right font-mono text-slate-700 whitespace-nowrap align-top">{formatINR(st.q1_due)}</td>
                                    <td className="py-2.5 px-2 text-right font-mono text-slate-700 whitespace-nowrap align-top">{formatINR(st.q2_due)}</td>
                                    <td className="py-2.5 px-2 text-right font-mono text-slate-700 whitespace-nowrap align-top">{formatINR(st.q3_due)}</td>
                                    <td className="py-2.5 px-2 text-right font-mono text-slate-700 whitespace-nowrap align-top">{formatINR(st.q4_due)}</td>
                                    <td className="py-2.5 px-2.5 text-right font-mono whitespace-nowrap align-top">
                                      <div className="font-bold text-slate-900">{formatINR(st.balance_due)}</div>
                                      {penVal > 0 && (
                                        <div className="text-[10px] text-slate-400">
                                          Pen: {formatINR(penVal)} (excl.)
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-3 text-center whitespace-nowrap align-top">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleViewStudentPassbook({
                                            id: st.student_id,
                                            student_name: st.student_name,
                                            class_name: clsLabel,
                                            parent_name: st.parent_name,
                                            whatsapp_number: st.whatsapp_number,
                                          })
                                        }
                                        className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 transition-colors cursor-pointer"
                                      >
                                        Passbook
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                            <tfoot className="sticky bottom-0 bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900 text-[11px]">
                              <tr>
                                <td className="py-2.5 px-3 uppercase tracking-wider">
                                  Grand Total ({rec1100AllStudents.length} students)
                                </td>
                                <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap">{formatINR(rec1100GrandTotals.q1)}</td>
                                <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap">{formatINR(rec1100GrandTotals.q2)}</td>
                                <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap">{formatINR(rec1100GrandTotals.q3)}</td>
                                <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap">{formatINR(rec1100GrandTotals.q4)}</td>
                                <td className="py-2.5 px-2.5 text-right font-mono whitespace-nowrap">
                                  <div className="text-slate-900">{formatINR(rec1100GrandTotals.due)}</div>
                                  {rec1100GrandTotals.penalty > 0 && (
                                    <div className="text-[10px] text-slate-400 font-normal">
                                      Pen: {formatINR(rec1100GrandTotals.penalty)} (excl.)
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3" />
                              </tr>
                            </tfoot>
                          </table>
                        </div>

                        {/* Mobile (360px+) Compact Cards */}
                        <div className="sm:hidden space-y-2.5">
                          {rec1100PagedStudents.map((st) => {
                            const clsLabel = st.section ? `${st.class_name} (${st.section})` : st.class_name;
                            const isPaid = parseFloat(st.balance_due || 0) <= 0;
                            return (
                              <div
                                key={st.student_id}
                                className="p-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-2.5"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="font-mono text-[11px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                                        {st.sub_ledger_code}
                                      </span>
                                      {isPaid && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700 border border-emerald-200">
                                          Paid
                                        </span>
                                      )}
                                    </div>
                                    <p className="font-bold text-sm text-slate-900 mt-1 truncate">{st.student_name}</p>
                                    <p className="text-[11px] text-slate-500">
                                      {clsLabel} • {st.parent_name || 'N/A'}
                                    </p>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <p className="text-[10px] font-semibold text-slate-400 uppercase">Balance Due</p>
                                    <p className="text-sm font-bold font-mono tabular-nums text-slate-900">
                                      {formatINR(st.balance_due)}
                                    </p>
                                  </div>
                                </div>

                                <div className="grid grid-cols-4 gap-1.5 text-[11px] bg-slate-50 p-2 rounded-lg font-mono tabular-nums">
                                  <div>
                                    <span className="text-[10px] text-slate-400 block">Q1</span>
                                    <span className="font-semibold text-slate-700">{formatINR(st.q1_due)}</span>
                                  </div>
                                  <div>
                                    <span className="text-[10px] text-slate-400 block">Q2</span>
                                    <span className="font-semibold text-slate-700">{formatINR(st.q2_due)}</span>
                                  </div>
                                  <div>
                                    <span className="text-[10px] text-slate-400 block">Q3</span>
                                    <span className="font-semibold text-slate-700">{formatINR(st.q3_due)}</span>
                                  </div>
                                  <div>
                                    <span className="text-[10px] text-slate-400 block">Q4</span>
                                    <span className="font-semibold text-slate-700">{formatINR(st.q4_due)}</span>
                                  </div>
                                </div>

                                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 font-mono tabular-nums">
                                  <span>Billed: {formatINR(st.billed)}</span>
                                  <span className="text-emerald-700">Paid: {formatINR(st.received)}</span>
                                </div>
                                {parseFloat(st.late_penalty || 0) > 0 && (
                                  <p className="text-[10px] text-slate-400 font-mono tabular-nums">
                                    Penalty (not included): {formatINR(st.late_penalty)}
                                  </p>
                                )}

                                <button
                                  type="button"
                                  onClick={() =>
                                    handleViewStudentPassbook({
                                      id: st.student_id,
                                      student_name: st.student_name,
                                      class_name: clsLabel,
                                      parent_name: st.parent_name,
                                      whatsapp_number: st.whatsapp_number,
                                    })
                                  }
                                  className="w-full min-h-[44px] rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 transition-colors cursor-pointer"
                                >
                                  Passbook
                                </button>
                              </div>
                            );
                          })}

                          {/* Mobile Grand Total Card */}
                          <div className="p-3.5 rounded-xl bg-slate-100 border border-slate-300 flex items-center justify-between text-xs font-bold text-slate-900">
                            <span>Grand Total ({rec1100AllStudents.length})</span>
                            <span className="font-mono tabular-nums">{formatINR(rec1100GrandTotals.due)}</span>
                          </div>
                        </div>

                        {/* Client-side Pagination for 100+ students */}
                        {rec1100TotalPages > 1 && (
                          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setRec1100Page((p) => Math.max(1, p - 1))}
                                disabled={rec1100Page <= 1}
                                className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer flex items-center justify-center"
                              >
                                <ChevronLeft className="w-4 h-4" />
                              </button>
                              <span className="px-3 py-1.5 font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg">
                                Page {Math.min(rec1100Page, rec1100TotalPages)} of {rec1100TotalPages}
                              </span>
                              <button
                                type="button"
                                onClick={() => setRec1100Page((p) => Math.min(rec1100TotalPages, p + 1))}
                                disabled={rec1100Page >= rec1100TotalPages}
                                className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer flex items-center justify-center"
                              >
                                <ChevronRight className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )
              ) : (
                <>
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                      Journal Transactions & Ledger Postings
                    </h4>
                    <span className="text-xs text-slate-500">
                      {accountDetailsData?.pagination?.total_count || accountDetailsData?.entries?.length || 0} entries recorded
                    </span>
                  </div>

                  {loadingAccountDetails ? (
                    <div className="py-12 text-center text-slate-400">
                      <RefreshCw className="w-5 h-5 animate-spin mx-auto text-emerald-600 mb-2" />
                      <span>Loading ledger entries...</span>
                    </div>
                  ) : !accountDetailsData?.entries || accountDetailsData.entries.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                      <Info className="w-6 h-6 mx-auto mb-1 text-slate-300" />
                      <p className="text-xs font-medium">No ledger postings recorded for this account yet.</p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-[48vh] overflow-y-auto border border-slate-200 rounded-xl shadow-2xs">
                      <table className="w-full text-left text-xs border-collapse tabular-nums">
                        <thead className="sticky top-0 z-10 bg-slate-100 shadow-[0_1px_0_0_#e2e8f0]">
                          <tr className="font-bold text-slate-700 text-[11px] uppercase">
                            <th className="py-3 px-3.5 whitespace-nowrap">Date</th>
                            <th className="py-3 px-3.5 whitespace-nowrap">Entry No</th>
                            <th className="py-3 px-3.5 min-w-[240px]">Narration</th>
                            <th className="py-3 px-3.5 whitespace-nowrap">Ref Type</th>
                            <th className="py-3 px-3.5 text-right whitespace-nowrap">Debit (Dr)</th>
                            <th className="py-3 px-3.5 text-right whitespace-nowrap">Credit (Cr)</th>
                            <th className="py-3 px-3.5 text-right whitespace-nowrap">Balance</th>
                            {selectedAccount?.code === '1020' && (
                              <th className="py-3 px-3.5 min-w-[160px]">Note</th>
                            )}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {accountDetailsData.entries.map((entry, idx) => (
                            <tr
                              key={entry.id}
                              className={`transition-colors hover:bg-emerald-50/40 ${idx % 2 === 1 ? 'bg-slate-50/40' : ''}`}
                            >
                              <td className="py-3 px-3.5 text-slate-600 font-mono text-[11px] whitespace-nowrap align-top">
                                <div>{entry.date}</div>
                                {entry.time && <div className="text-[10px] text-slate-400">{entry.time}</div>}
                              </td>
                              <td className="py-3 px-3.5 font-mono font-bold text-emerald-700 text-[11px] whitespace-nowrap align-top">
                                {entry.entry_number}
                              </td>
                              <td className="py-3 px-3.5 text-slate-800 align-top leading-relaxed">
                                <div className="font-medium">{entry.narration}</div>
                                {selectedAccount?.code === '1100' &&
                                  entry.reference_type !== 'OPENING_DUES' &&
                                  parseFloat(entry.credit || 0) > 0 && (
                                    <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                                      Tuition {formatINR(entry.tuition_amount ?? entry.credit)}
                                      {parseFloat(entry.penalty_amount || 0) > 0
                                        ? ` • Penalty ${formatINR(entry.penalty_amount)} (not in receivable)`
                                        : ''}
                                    </div>
                                  )}
                                {entry.student_name && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md mt-1">
                                    Student: {entry.student_name}{entry.class_name ? ` (${entry.class_name})` : ''}
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-3.5 whitespace-nowrap align-top">
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                  {entry.reference_type}
                                </span>
                              </td>
                              <td className="py-3 px-3.5 text-right font-mono text-emerald-700 font-semibold whitespace-nowrap align-top">
                                {parseFloat(entry.debit) > 0 ? formatINR(entry.debit) : '—'}
                              </td>
                              <td className="py-3 px-3.5 text-right font-mono text-rose-700 font-semibold whitespace-nowrap align-top">
                                {parseFloat(entry.credit) > 0 ? formatINR(entry.credit) : '—'}
                              </td>
                              <td className="py-3 px-3.5 text-right font-mono font-bold text-slate-900 whitespace-nowrap align-top">
                                {formatINR(entry.running_balance)}
                              </td>
                              {selectedAccount?.code === '1020' && (
                                <td className="py-3 px-3.5 text-[11px] align-top">
                                  {entry.note ? (
                                    <span className="inline-block px-2 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 font-medium break-words">
                                      {entry.note}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 italic">No note</span>
                                  )}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>

                      {/* Account Details Modal Pagination */}
                      {accountDetailsData.pagination && accountDetailsData.pagination.total_pages > 1 && (
                        <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
                          <span className="text-slate-500">
                            Showing {(accountDetailsPage - 1) * 25 + 1} to{' '}
                            {Math.min(accountDetailsPage * 25, accountDetailsData.pagination.total_count)} of{' '}
                            {accountDetailsData.pagination.total_count} transactions
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => handleViewAccountDetails(selectedAccount, Math.max(1, accountDetailsPage - 1))}
                              disabled={accountDetailsPage <= 1 || loadingAccountDetails}
                              className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                              title="Previous Page"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <span className="px-3 py-1 font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg">
                              Page {accountDetailsPage} of {accountDetailsData.pagination.total_pages}
                            </span>
                            <button
                              onClick={() => handleViewAccountDetails(selectedAccount, Math.min(accountDetailsData.pagination.total_pages, accountDetailsPage + 1))}
                              disabled={accountDetailsPage >= accountDetailsData.pagination.total_pages || loadingAccountDetails}
                              className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 transition-all cursor-pointer"
                              title="Next Page"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Account 1100 Journal Summary & Card Reconciliation */}
                  {selectedAccount?.code === '1100' &&
                    !accountDetailsData?.coa_cleared &&
                    accountDetailsData?.entries?.length > 0 && (() => {
                      const jBilled = parseFloat(accountDetailsData?.account?.total_debit || 0);
                      const jReceived = parseFloat(accountDetailsData?.account?.total_credit || 0);
                      const jBalance = parseFloat(accountDetailsData?.account?.net_balance || 0);
                      const cBilled = parseFloat(accountDetailsData?.receivable_summary?.total_billed || 0);
                      const cReceived = parseFloat(accountDetailsData?.receivable_summary?.total_received || 0);
                      const cBalance = parseFloat(accountDetailsData?.receivable_summary?.net_balance || 0);
                      const diffReceived = jReceived - cReceived;
                      const diffBalance = jBalance - cBalance;
                      const hasDiff = Math.abs(diffReceived) > 0.01 || Math.abs(diffBalance) > 0.01;
                      return (
                        <div className="space-y-2 pt-1">
                        </div>
                      );
                    })()}
                </>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-xs text-slate-500">
                School Accounting Module • Strict Double-Entry Ledger
              </span>
              <button
                type="button"
                onClick={() => setSelectedAccount(null)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                Close View
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═════════════════════════════════════════════════════════════════════════ */}
      {/* MODAL 2: JOURNAL ENTRY VOUCHER VIEW DETAILS */}
      {/* ═════════════════════════════════════════════════════════════════════════ */}
      {selectedJournalEntry && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
          onClick={() => setSelectedJournalEntry(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-[calc(100vw-24px)] sm:max-w-4xl w-full max-h-[90dvh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-6 py-5 bg-gradient-to-r from-slate-900 to-slate-800 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-sky-400">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-bold border border-sky-400/30">
                      {selectedJournalEntry.entry_number}
                    </span>
                    <h3 className="font-bold text-base text-white">Journal Voucher Details</h3>
                  </div>
                  <p className="text-xs text-slate-300 mt-1">
                    Date: {selectedJournalEntry.date} • Ref: {selectedJournalEntry.reference_type}
                    {selectedJournalEntry.receipt_number && ` • Receipt: ${selectedJournalEntry.receipt_number}`}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedJournalEntry(null)}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Narration */}
            <div className="p-4 bg-slate-50 border-b border-slate-200">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">Narration</p>
              <p className="text-xs text-slate-800 bg-white p-3 rounded-lg border border-slate-200 font-medium leading-relaxed">
                {selectedJournalEntry.narration}
              </p>
            </div>

            {/* Legs Table */}
            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                Double-Entry Legs Breakdown
              </h4>

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 font-bold text-slate-700 text-[11px] uppercase border-b border-slate-200">
                      <th className="py-2.5 px-3 w-28">Account Code</th>
                      <th className="py-2.5 px-3">Account Name</th>
                      <th className="py-2.5 px-3">Sub-ledger / Student</th>
                      <th className="py-2.5 px-3 text-right w-28">Debit (Dr)</th>
                      <th className="py-2.5 px-3 text-right w-28">Credit (Cr)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedJournalEntry.items?.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50 transition-colors">
                        <td className="py-3 px-3 font-mono font-bold text-slate-800">
                          {item.account_code}
                        </td>
                        <td className="py-3 px-3 font-medium text-slate-900">
                          {item.account_name}
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          {item.student_name ? (
                            <span className="font-semibold text-slate-800">{item.student_name}</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-emerald-700">
                          {parseFloat(item.debit) > 0 ? formatINR(item.debit) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-rose-700">
                          {parseFloat(item.credit) > 0 ? formatINR(item.credit) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300">
                      <td colSpan="3" className="py-2.5 px-3 text-right uppercase tracking-wider text-[11px]">
                        Total (Balanced):
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-emerald-800">
                        {formatINR(
                          selectedJournalEntry.items?.reduce((s, it) => s + parseFloat(it.debit || 0), 0) || 0
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-rose-800">
                        {formatINR(
                          selectedJournalEntry.items?.reduce((s, it) => s + parseFloat(it.credit || 0), 0) || 0
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {/* Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                Immutable General Ledger Transaction
              </span>
              <button
                type="button"
                onClick={() => setSelectedJournalEntry(null)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                Close Voucher
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═════════════════════════════════════════════════════════════════════════ */}
      {/* MODAL 3: STUDENT FEE PASSBOOK / LEDGER DETAILS */}
      {/* ═════════════════════════════════════════════════════════════════════════ */}
      {selectedStudentPassbook && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-[calc(100vw-24px)] sm:max-w-4xl w-full max-h-[90dvh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Header */}
            <div className="px-6 py-5 bg-gradient-to-r from-slate-900 to-slate-800 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center text-indigo-400">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-bold border border-indigo-400/30">
                      Sub-Ledger: 1100-{selectedStudentPassbook.id}
                    </span>
                    <h3 className="font-bold text-base text-white">{selectedStudentPassbook.student_name}</h3>
                  </div>
                  <p className="text-xs text-slate-300 mt-1">
                    Class: <span className="font-semibold text-white">{selectedStudentPassbook.class_name}</span> • Parent: {selectedStudentPassbook.parent_name || 'N/A'} • WhatsApp: +{selectedStudentPassbook.whatsapp_number}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedStudentPassbook(null)}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Passbook Content */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {loadingStudentPassbook ? (
                <div className="py-12 text-center text-slate-400">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto text-emerald-600 mb-2" />
                  <span>Loading student passbook ledger...</span>
                </div>
              ) : !studentPassbookData ? (
                <div className="py-12 text-center text-slate-400">
                  Could not retrieve student passbook.
                </div>
              ) : (
                <>
                  {/* Balance Summary */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Billed Fees</p>
                      <p className="text-xl font-bold font-mono text-slate-900 mt-1">
                        {formatINR(studentPassbookData.summary?.total_billed || 0)}
                      </p>
                    </div>

                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Total Paid Fees</p>
                      <p className="text-xl font-bold font-mono text-emerald-700 mt-1">
                        {formatINR(studentPassbookData.summary?.total_paid || 0)}
                      </p>
                    </div>

                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200">
                      <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Current Outstanding Due</p>
                      <p className="text-xl font-bold font-mono text-amber-900 mt-1">
                        {formatINR(studentPassbookData.summary?.current_due || 0)}
                      </p>
                    </div>
                  </div>

                  {/* Passbook Lines */}
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider mb-2">
                      Passbook Transactions History
                    </h4>
                    <div className="overflow-x-auto border border-slate-200 rounded-xl">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-slate-100 font-bold text-slate-700 text-[11px] uppercase border-b border-slate-200">
                            <th className="py-2.5 px-3 w-28">Date</th>
                            <th className="py-2.5 px-3 w-32">Receipt / Ref</th>
                            <th className="py-2.5 px-3">Description</th>
                            <th className="py-2.5 px-3 text-right w-24">Fee Charged (Dr)</th>
                            <th className="py-2.5 px-3 text-right w-24">Paid (Cr)</th>
                            <th className="py-2.5 px-3 text-right w-28">Balance</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {studentPassbookData.passbook_entries?.length === 0 ? (
                            <tr>
                              <td colSpan="6" className="py-8 text-center text-slate-400">
                                No passbook entries recorded yet.
                              </td>
                            </tr>
                          ) : (
                            studentPassbookData.passbook_entries?.map((row, idx) => (
                              <tr key={idx} className="hover:bg-slate-50 transition-colors">
                                <td className="py-2.5 px-3 text-slate-600 font-mono text-[11px]">
                                  {row.date}
                                  {row.time && <span className="block text-[10px] text-slate-400 font-normal">{row.time}</span>}
                                </td>
                                <td className="py-2.5 px-3 font-mono font-bold text-emerald-700 text-[11px]">
                                  {row.reference_no || row.receipt_number || row.entry_number || '—'}
                                </td>
                                <td className="py-2.5 px-3 text-slate-800">
                                  <div className="font-medium">{row.particulars || row.description || '—'}</div>
                                  {row.type === 'PAYMENT' && (row.is_online || String(row.payment_mode || '').toLowerCase().includes('online')) && (
                                    <button
                                      type="button"
                                      onClick={() => setSelectedOnlineNoteEntry(row)}
                                      className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-bold cursor-pointer transition-colors"
                                    >
                                      <FileText className="w-2.5 h-2.5" />
                                      <span>Note</span>
                                    </button>
                                  )}
                                  {row.type === 'ACTIVITY_FEE' && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200 mt-0.5">
                                      Activity Fee
                                    </span>
                                  )}
                                  {row.type === 'PENALTY' && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 mt-0.5">
                                      Late Fee Penalty
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-slate-800">
                                  {parseFloat(row.debit || 0) > 0 ? formatINR(row.debit) : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono text-emerald-700 font-bold">
                                  {parseFloat(row.credit || 0) > 0 ? formatINR(row.credit) : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                                  {formatINR(row.balance || row.running_balance || 0)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-xs text-slate-500">
                Official Student Fee Passbook
              </span>
              <button
                type="button"
                onClick={() => setSelectedStudentPassbook(null)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl transition-colors cursor-pointer"
              >
                Close Passbook
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ADD CLASS */}
      {showAddClassModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-3"
          onClick={closeAddClassModal}
        >
          <div
            className="w-[calc(100vw-24px)] max-w-md max-h-[calc(100dvh-24px)] overflow-y-auto bg-white rounded-2xl border border-slate-200 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Add Class</h3>
              <button
                type="button"
                onClick={closeAddClassModal}
                disabled={addingClass}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddClassSubmit}>
              <div className="p-5 space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Class <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newClassName}
                    maxLength={30}
                    onChange={(e) => {
                      setNewClassName(e.target.value);
                      setAddClassServerError('');
                      if (!addClassTouched.name) setAddClassTouched((t) => ({ ...t, name: true }));
                    }}
                    onBlur={() => setAddClassTouched((t) => ({ ...t, name: true }))}
                    placeholder="e.g. 1, 2, Nursery or 5th"
                    autoFocus
                    className="w-full min-h-[44px] px-3 py-2 bg-slate-50 focus:bg-white border border-slate-200 focus:border-emerald-500 rounded-xl text-base sm:text-xs text-slate-900 outline-none transition-all"
                  />
                  {(addClassTouched.name || addClassAttempted) && addClassErrors.name && (
                    <p className="text-xs text-rose-600 font-medium mt-1">{addClassErrors.name}</p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Section <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newClassSection}
                    maxLength={10}
                    onChange={(e) => {
                      setNewClassSection(e.target.value.toUpperCase());
                      setAddClassServerError('');
                      if (!addClassTouched.section) setAddClassTouched((t) => ({ ...t, section: true }));
                    }}
                    onBlur={() => setAddClassTouched((t) => ({ ...t, section: true }))}
                    placeholder="e.g. A"
                    className="w-full min-h-[44px] px-3 py-2 bg-slate-50 focus:bg-white border border-slate-200 focus:border-emerald-500 rounded-xl text-base sm:text-xs text-slate-900 uppercase outline-none transition-all"
                  />
                  {(addClassTouched.section || addClassAttempted) && addClassErrors.section && (
                    <p className="text-xs text-rose-600 font-medium mt-1">{addClassErrors.section}</p>
                  )}
                </div>

                {(addClassTouched.name || addClassTouched.section || addClassAttempted) && addClassErrors.duplicate && (
                  <p className="text-xs text-rose-600 font-semibold">{addClassErrors.duplicate}</p>
                )}

                {addClassServerError && (
                  <p className="text-xs text-rose-600 font-semibold">{addClassServerError}</p>
                )}
              </div>

              <div className="px-5 py-4 bg-slate-50 border-t border-slate-200 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={closeAddClassModal}
                  disabled={addingClass}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!isAddClassValid || addingClass}
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  {addingClass ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin [animation-duration:1.6s] motion-reduce:animate-none" />
                      <span>Adding...</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Class</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <OnlineNoteModal
        entry={selectedOnlineNoteEntry}
        onClose={() => setSelectedOnlineNoteEntry(null)}
      />
    </div>
  );
};

export default AccountsPage;

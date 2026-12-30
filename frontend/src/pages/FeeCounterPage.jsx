import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  IndianRupee,
  ShieldCheck,
  Send,
  CheckCircle,
  AlertTriangle,
  Clock,
  Printer,
  X,
  Loader2,
  User,
  GraduationCap,
  KeyRound,
  RotateCcw,
  Users,
  Filter,
  Calendar,
  AlertCircle,
  BookOpen,
  FileText,
  ChevronLeft,
  ChevronRight,
  Percent,
  Sparkles,
  Tag,
  Trash2,
  CreditCard,
  Download,
  Pencil,
  Check,
  Hash,
  Phone,
} from 'lucide-react';
import { api } from '../services/api';
import { validateReceiptNumber } from '../utils/receiptNumber';
import { sortClassesAscending } from '../utils/classSort';
import {
  isAnnualDiscountOpen,
  getAnnualDiscountWindowMessage,
  getLocalDateString,
} from '../utils/academicYears';
import { useAcademicSession } from '../context/AcademicSessionContext';
import { getPrintPortalContainer, triggerPortalPrint, triggerIsolatedReceiptPrint } from '../utils/printHelper';
import { OnlineNoteModal } from '../components/OnlineNoteModal';
import {
  CashDenominationGrid,
  createEmptyDenomCounts,
  computeDenominationTotal,
} from '../components/CashDenominationGrid';
import { CashDetailsTables, CashDetailsSummary } from '../components/CashDetailsTables';
import { FeeReceiptSlip, buildFeeReceiptDisplay, getValidFatherName, formatAllocationLabel, getClassOnlyDisplay, getReceiptSchoolName } from '../components/FeeReceiptSlip';

// Module-level in-memory cache for Quarter Due & Defaulters List (SWR)
const defaultersMemoryCache = {
  data: null,
  totalPages: 1,
};

export function FeeCounterPage({ showToast, initialTab = 'counter', standaloneMode = false, onNavigate }) {
  // Sub-tabs: 'counter' | 'defaulters' | 'passbook'
  const [activeTab, setActiveTab] = useState(initialTab);
  const { academicYear, setSessionLock } = useAcademicSession();
  const isTransitionYear = academicYear === '2026-2027' || academicYear.startsWith('2026');

  const [searchQuery, setSearchQuery] = useState('');
  const [classes, setClasses] = useState([]);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [students, setStudents] = useState([]);
  const [searching, setSearching] = useState(false);

  // Active Selected Student
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [feeSummary, setFeeSummary] = useState(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  // Cash/Online Payment Form (Transition year starts Oct / Q3)
  const [cashAmount, setCashAmount] = useState('');
  const [selectedQuarter, setSelectedQuarter] = useState('OTHER');
  const [paymentMode, setPaymentMode] = useState('CASH');
  const [paymentNote, setPaymentNote] = useState('');
  const [waiveLatePenalty, setWaiveLatePenalty] = useState(false);
  const [selectedActivityFeeId, setSelectedActivityFeeId] = useState('');
  const [initiatingSession, setInitiatingSession] = useState(false);

  // Cash Denomination Counters (CASH mode only)
  const [receivedDenoms, setReceivedDenoms] = useState(createEmptyDenomCounts);
  const [returnedDenoms, setReturnedDenoms] = useState(createEmptyDenomCounts);

  useEffect(() => {
    setReceivedDenoms(createEmptyDenomCounts());
    setReturnedDenoms(createEmptyDenomCounts());
  }, [selectedStudent?.id, cashAmount, paymentMode]);

  const payableAmountNum = Math.round((Number(cashAmount) || 0) * 100) / 100;
  const cashTotalReceived = computeDenominationTotal(receivedDenoms);
  const cashTotalReturned = computeDenominationTotal(returnedDenoms);
  const changeToReturn = Math.max(0, Math.round((cashTotalReceived - payableAmountNum) * 100) / 100);
  const changeRemaining = Math.round((changeToReturn - cashTotalReturned) * 100) / 100;
  const isCashMode = paymentMode === 'CASH';
  const showCashDenoms = isCashMode && Boolean(selectedStudent);
  const showChangeDenoms = showCashDenoms && payableAmountNum > 0 && cashTotalReceived > payableAmountNum;
  const isCashDenomValid = !isCashMode || (
    payableAmountNum > 0 &&
    cashTotalReceived >= payableAmountNum &&
    (cashTotalReceived === payableAmountNum || changeRemaining === 0)
  );

  // Phase 2: 10% Upfront Annual Advance Payment Discount
  const [applyAnnualDiscount, setApplyAnnualDiscount] = useState(false);
  const [annualDiscountInfo, setAnnualDiscountInfo] = useState(null);
  const [loadingDiscount, setLoadingDiscount] = useState(false);

  const annualDiscountWindowOpen =
    feeSummary?.annual_discount_open !== undefined
      ? Boolean(feeSummary.annual_discount_open)
      : isAnnualDiscountOpen(academicYear);
  const annualDiscountWindowMsg = getAnnualDiscountWindowMessage(academicYear);
  const annualFeeError = selectedQuarter === 'ANNUAL' ? feeSummary?.annual_fee_error : null;

  useEffect(() => {
    if (!annualDiscountWindowOpen && applyAnnualDiscount) {
      setApplyAnnualDiscount(false);
      setAnnualDiscountInfo(null);
    }
  }, [annualDiscountWindowOpen, applyAnnualDiscount]);

  useEffect(() => {
    setApplyAnnualDiscount(false);
    setAnnualDiscountInfo(null);
  }, [academicYear, selectedStudent?.id]);

  // Live quarter-by-quarter split preview for Options 1–6 (Q1..Q4, TILL_NOW, ANNUAL)
  const livePaymentSplitText = (() => {
    const qUp = String(selectedQuarter || '').toUpperCase();
    if (!feeSummary?.quarterly_breakdown || payableAmountNum <= 0) return '';
    if (!['Q1', 'Q2', 'Q3', 'Q4', 'TILL_NOW', 'ANNUAL', 'ALL', 'ALL_YEAR', 'FULL_YEAR'].includes(qUp)) {
      return '';
    }
    const isAnnualTarget = ['ANNUAL', 'ALL', 'ALL_YEAR', 'FULL_YEAR'].includes(qUp);
    const isSingleQTarget = ['Q1', 'Q2', 'Q3', 'Q4'].includes(qUp);
    const quarters = feeSummary.quarterly_breakdown;
    let targetItems = [];
    if (isAnnualTarget && Array.isArray(feeSummary.annual_quarters) && feeSummary.annual_quarters.length > 0) {
      targetItems = feeSummary.annual_quarters;
    } else if (isSingleQTarget) {
      targetItems = quarters.filter((it) => it.quarter === qUp);
    } else if (qUp === 'TILL_NOW') {
      targetItems = quarters.filter((it) => it.status !== 'PRE_PORTAL' && it.is_commenced !== false);
    } else {
      targetItems = quarters.filter((it) => it.status !== 'PRE_PORTAL');
    }

    const discountCredit =
      isAnnualTarget && applyAnnualDiscount && annualDiscountWindowOpen && annualDiscountInfo
        ? Number(annualDiscountInfo.discount_amount || 0)
        : 0;
    let rem = Math.round((payableAmountNum + discountCredit) * 100) / 100;
    const parts = [];
    for (const qItem of targetItems) {
      if (rem <= 0) break;
      const qDueRaw =
        isAnnualTarget || (isSingleQTarget && qItem.is_commenced === false)
          ? (qItem.annual_due !== undefined ? qItem.annual_due : qItem.due)
          : qItem.due;
      const qDue = Math.max(0, Number(qDueRaw || 0));
      const qPen = waiveLatePenalty ? 0 : Math.max(0, Number(qItem.penalty || 0));
      const takeFee = Math.min(rem, qDue);
      rem = Math.round((rem - takeFee) * 100) / 100;
      const takePen = Math.min(rem, qPen);
      rem = Math.round((rem - takePen) * 100) / 100;

      const sub = [];
      if (takeFee > 0) {
        sub.push(`Tuition ₹${takeFee.toLocaleString('en-IN')}${qItem.is_commenced === false ? ' (advance)' : ''}`);
      }
      if (takePen > 0) sub.push(`Penalty ₹${takePen.toLocaleString('en-IN')}`);
      if (sub.length > 0) parts.push(`${qItem.quarter}: ${sub.join(' + ')}`);
    }
    return parts.join(' • ');
  })();

  // OTP Verification Modal
  const [additionalMobile, setAdditionalMobile] = useState('');
  const [additionalMobileTouched, setAdditionalMobileTouched] = useState(false);
  const [payerName, setPayerName] = useState('');
  const [payerNameTouched, setPayerNameTouched] = useState(false);
  const [paymentDate, setPaymentDate] = useState('');
  const [showOtpModal, setShowOtpModal] = useState(false);

  const payerNameValidation = (() => {
    const collapsed = payerName.trim().replace(/\s+/g, ' ');
    if (!collapsed) return { valid: true, normalized: '', error: '' };
    if (collapsed.length > 60) {
      return {
        valid: false,
        normalized: '',
        error: 'Payer name must be 60 characters or fewer.',
      };
    }
    if (!/^[\p{L}\p{M}\s.\-'’]+$/u.test(collapsed)) {
      return {
        valid: false,
        normalized: '',
        error: "Use letters, spaces, dots, hyphens, or apostrophes only.",
      };
    }
    return { valid: true, normalized: collapsed, error: '' };
  })();

  const additionalMobileValidation = (() => {
    const trimmed = additionalMobile.trim();
    if (!trimmed) return { valid: true, normalized: '', error: '' };
    const digits = trimmed.replace(/\D/g, '').replace(/^0+/, '');
    if (digits.length < 10 || digits.length > 15) {
      return {
        valid: false,
        normalized: '',
        error: 'Enter a valid 10 igit mobile number.',
      };
    }
    return {
      valid: true,
      normalized: digits.length === 10 ? `91${digits}` : digits,
      error: '',
    };
  })();
  const [otpSession, setOtpSession] = useState(null);
  const [inputOtp, setInputOtp] = useState('');
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [countdown, setCountdown] = useState(300);

  // Header Auto-Incrementing Receipt Number
  const [receiptNumber, setReceiptNumber] = useState('');
  const [autoReceiptNumber, setAutoReceiptNumber] = useState('');
  const [isCustomReceipt, setIsCustomReceipt] = useState(false);
  const [editingReceipt, setEditingReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState('');
  const [receiptCheckPending, setReceiptCheckPending] = useState(false);
  const [noAutoReason, setNoAutoReason] = useState(false);

  // Receipt Modal on Successful Payment
  const [verifiedReceipt, setVerifiedReceipt] = useState(null);
  const [clearingSection, setClearingSection] = useState(false);

  // Defaulters / Due Fees Section State (initialized from memory cache for instant rendering)
  const [defaultersData, setDefaultersData] = useState(() => defaultersMemoryCache.data || {
    defaulters: [],
    total_students: 0,
    overdue_students_count: 0,
    total_outstanding_dues: '0',
    total_penalties: '0',
  });
  const [loadingDefaulters, setLoadingDefaulters] = useState(() => !defaultersMemoryCache.data);
  const [isRefreshingDefaulters, setIsRefreshingDefaulters] = useState(false);
  const [defaulterQuarter, setDefaulterQuarter] = useState('TILL_NOW');
  const [onlyLate, setOnlyLate] = useState(false);
  const [defaulterClassId, setDefaulterClassId] = useState('');
  const [defaulterClassName, setDefaulterClassName] = useState('');
  const [defaulterSection, setDefaulterSection] = useState('');
  const [defaulterSearch, setDefaulterSearch] = useState('');
  const [defaulterPage, setDefaulterPage] = useState(1);
  const [defaulterPageSize, setDefaulterPageSize] = useState(25);
  const [defaulterTotalPages, setDefaulterTotalPages] = useState(() => defaultersMemoryCache.totalPages || 1);
  const [exportingDefaultersExcel, setExportingDefaultersExcel] = useState(false);
  const [selectedOnlineNoteEntry, setSelectedOnlineNoteEntry] = useState(null);

  // Passbook Section State
  const [passbookStudent, setPassbookStudent] = useState(null);
  const [passbookData, setPassbookData] = useState(null);
  const [loadingPassbook, setLoadingPassbook] = useState(false);
  const [passbookSearch, setPassbookSearch] = useState('');
  const [passbookClassId, setPassbookClassId] = useState('');
  const [passbookStudents, setPassbookStudents] = useState([]);
  const [searchingPassbookStudents, setSearchingPassbookStudents] = useState(false);

  // Offline / Transition Payment Modal (from Quarter Due List - No OTP)
  const [offlineModalStudent, setOfflineModalStudent] = useState(null);
  const [offlineAmount, setOfflineAmount] = useState('');
  const [offlineDate, setOfflineDate] = useState('2026-11-10');
  const [offlineWaivePenalty, setOfflineWaivePenalty] = useState(true);
  const [offlineReceiptNo, setOfflineReceiptNo] = useState('');
  const [offlinePaymentMode, setOfflinePaymentMode] = useState('CASH');
  const [recordingOffline, setRecordingOffline] = useState(false);

  const handleOpenOfflineModal = (defaulter) => {
    setOfflineModalStudent(defaulter);
    setOfflineWaivePenalty(true);
    setOfflineDate('2026-11-10');
    // Pre-fill base tuition due when waived
    setOfflineAmount(String(defaulter.base_due || defaulter.total_payable || ''));
    setOfflineReceiptNo('');
    setOfflinePaymentMode('CASH');
  };

  const handleToggleOfflineWaive = (waive) => {
    setOfflineWaivePenalty(waive);
    if (!offlineModalStudent) return;
    const baseDue = Number(offlineModalStudent.base_due || 0);
    const penaltyAmt = Number(offlineModalStudent.late_penalty || 0);
    if (waive) {
      // If waived (checked): only base due
      setOfflineAmount(String(baseDue > 0 ? baseDue : (offlineModalStudent.total_payable || '')));
    } else {
      // If not waived (unchecked): add late fee penalty
      const totalWithPen = baseDue + penaltyAmt;
      setOfflineAmount(String(totalWithPen > 0 ? totalWithPen : (offlineModalStudent.total_payable || '')));
    }
  };

  const handleOfflineDateChange = (newDate) => {
    setOfflineDate(newDate);
    if (!offlineModalStudent) return;
    const cutoff = getQuarterCutoff(offlineModalStudent.quarter || selectedQuarter || 'Q3');
    // If date is on or before cutoff, automatically check waive
    if (newDate <= cutoff) {
      setOfflineWaivePenalty(true);
      const baseDue = Number(offlineModalStudent.base_due || 0);
      setOfflineAmount(String(baseDue > 0 ? baseDue : (offlineModalStudent.total_payable || '')));
    }
  };

  const handleSubmitOfflinePayment = async (e) => {
    e.preventDefault();
    if (!offlineModalStudent || !offlineAmount || Number(offlineAmount) <= 0) {
      showToast?.({ type: 'error', title: 'Invalid Amount', message: 'Please enter a valid amount.' });
      return;
    }

    setRecordingOffline(true);
    try {
      const res = await api.recordOfflinePayment({
        student_id: offlineModalStudent.student_id,
        amount: offlineAmount,
        quarter: offlineModalStudent.quarter || selectedQuarter || 'Q3',
        academic_year: academicYear,
        payment_date: offlineDate,
        payment_mode: offlinePaymentMode,
        receipt_number: offlineReceiptNo.trim() || undefined,
        waive_penalty: offlineWaivePenalty,
        operator_name: 'Fee Counter Operator',
      });

      showToast?.({
        type: 'success',
        title: 'Offline Payment Recorded!',
        message: `Payment of ₹${Number(offlineAmount).toLocaleString('en-IN')} recorded for ${offlineModalStudent.student_name}. Dues cleared!`,
      });

      setOfflineModalStudent(null);
      // Immediately reload the defaulters list
      loadDefaulters();
    } catch (err) {
      showToast?.({
        type: 'error',
        title: 'Recording Failed',
        message: err.message || 'Could not record offline payment.',
      });
    } finally {
      setRecordingOffline(false);
    }
  };

  useEffect(() => {
    loadClasses();
  }, []);

  const loadDefaulters = async (pageToLoad = defaulterPage, pageSizeToLoad = defaulterPageSize) => {
    // SWR: silent background revalidation if data is already cached
    if (!defaultersMemoryCache.data || (defaultersData.defaulters && defaultersData.defaulters.length === 0)) {
      setLoadingDefaulters(true);
    } else {
      setIsRefreshingDefaulters(true);
    }
    try {
      const res = await api.getFeeDefaulters({
        quarter: defaulterQuarter,
        class_id: defaulterClassId || undefined,
        class_name: defaulterClassName || undefined,
        section: defaulterSection || undefined,
        only_late: onlyLate ? 'true' : 'false',
        search: defaulterSearch.trim() || undefined,
        academic_year: academicYear,
        page: pageToLoad,
        page_size: pageSizeToLoad,
      });
      const nextData = {
        defaulters: res.defaulters || [],
        total_students: res.total_students || 0,
        overdue_students_count: res.overdue_students_count || 0,
        total_outstanding_dues: res.total_outstanding_dues || '0',
        total_penalties: res.total_penalties || '0',
      };
      defaultersMemoryCache.data = nextData;
      defaultersMemoryCache.totalPages = res.total_pages || 1;
      setDefaultersData(nextData);
      setDefaulterTotalPages(res.total_pages || 1);
      setDefaulterPage(res.page || pageToLoad);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Defaulters Error', message: 'Failed to load fee dues list.' });
    } finally {
      setLoadingDefaulters(false);
      setIsRefreshingDefaulters(false);
    }
  };

  const handleDownloadDefaultersExcel = async () => {
    setExportingDefaultersExcel(true);
    try {
      await api.exportFeeDefaultersExcel({
        quarter: defaulterQuarter,
        class_id: defaulterClassId || undefined,
        class_name: defaulterClassName || undefined,
        section: defaulterSection || undefined,
        only_late: onlyLate ? 'true' : 'false',
        search: defaulterSearch.trim() || undefined,
        academic_year: academicYear,
      });
    } catch (err) {
      showToast?.({ type: 'error', title: 'Export Failed', message: err.message || 'Could not download Quarter Due List Excel.' });
    } finally {
      setExportingDefaultersExcel(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'defaulters') {
      setDefaulterPage(1);
      loadDefaulters(1, defaulterPageSize);
    }
  }, [activeTab, academicYear, defaulterQuarter, onlyLate, defaulterClassId, defaulterClassName, defaulterSection]);

  const getQuarterCutoff = (quarter) => {
    const baseYear = parseInt((academicYear || '2026-2027').slice(0, 4), 10) || 2026;
    if (quarter === 'Q1') return `${baseYear}-05-10`;
    if (quarter === 'Q2') return `${baseYear}-08-10`;
    if (quarter === 'Q3') return `${baseYear}-11-10`;
    if (quarter === 'Q4') return `${baseYear + 1}-02-10`;
    return isTransitionYear ? `${baseYear}-11-10` : `${baseYear}-05-10`;
  };

  const handleQuickCollect = (defaulter) => {
    setActiveTab('counter');
    const stObj = {
      id: defaulter.student_id,
      student_name: defaulter.student_name,
      parent_name: defaulter.parent_name,
      whatsapp_number: defaulter.whatsapp_number,
      class_name: defaulter.class_name,
      fees_due: defaulter.base_due,
    };
    const targetQ = defaulter.quarter || 'Q3';
    setSelectedQuarter(targetQ);
    handleSelectStudent(stObj, targetQ);
  };

  const loadClasses = async () => {
    try {
      const res = api.getFeeClasses ? await api.getFeeClasses() : await api.getClasses();
      const list = Array.isArray(res) ? res : (res?.results || res?.classes || []);
      setClasses(sortClassesAscending(list));
    } catch (err) {
      console.error('Failed to load classes in fee counter:', err);
    }
  };

  // Load Passbook for a given student
  const handleLoadPassbook = async (student) => {
    if (!student) return;
    setPassbookStudent(student);
    setPassbookStudents([]);
    setPassbookData(null);
    setLoadingPassbook(true);
    try {
      const data = await api.getStudentPassbook(student.id, { academic_year: academicYear });
      setPassbookData(data);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Error', message: 'Failed to load student passbook.' });
    } finally {
      setLoadingPassbook(false);
    }
  };

  // Search students within Passbook tab
  const handleSearchPassbookStudents = async (e) => {
    e?.preventDefault();
    if (!passbookSearch.trim() && !passbookClassId) {
      showToast?.({
        type: 'info',
        title: 'Search Required',
        message: 'Please enter student name, mobile or select class to search passbook.',
      });
      return;
    }

    setSearchingPassbookStudents(true);
    try {
      const res = api.getFeeStudents
        ? await api.getFeeStudents({ search: passbookSearch.trim(), class_id: passbookClassId || undefined })
        : await api.getStudents({ search: passbookSearch.trim(), class_id: passbookClassId || undefined, limit: 25 });
      const list = res.students || res || [];
      const sorted = Array.isArray(list) ? list : [];

      if (sorted.length === 0) {
        showToast?.({ type: 'warning', title: 'Not Found', message: 'No student found matching your search.' });
        setPassbookStudents([]);
      } else if (sorted.length === 1) {
        setPassbookStudents([]);
        handleLoadPassbook(sorted[0]);
      } else {
        setPassbookStudents(sorted);
      }
    } catch (err) {
      showToast?.({ type: 'error', title: 'Search Failed', message: 'Could not search students for passbook.' });
    } finally {
      setSearchingPassbookStudents(false);
    }
  };

  // Search Students
  const handleSearchStudents = async (e) => {
    e?.preventDefault();
    if (!searchQuery.trim() && !selectedClassId) return;

    setSearching(true);
    try {
      const res = api.getFeeStudents
        ? await api.getFeeStudents({ search: searchQuery.trim(), class_id: selectedClassId || undefined, academic_year: academicYear })
        : await api.getStudents({ search: searchQuery.trim(), class_id: selectedClassId || undefined, limit: 25 });
      const list = res.students || res || [];
      const arr = (Array.isArray(list) ? list : []).map((st) => ({
        ...st,
        activity_fee_due: st.activity_due || st.activity_fee_due || '0.00',
      }));
      setStudents(arr);
      if (arr.length === 1) {
        handleSelectStudent(arr[0]);
      }
    } catch (err) {
      showToast?.({ type: 'error', title: 'Search Failed', message: err.message || 'Could not search students.' });
    } finally {
      setSearching(false);
    }
  };

  // Select a Student & Fetch Live Ledger Due & Penalty
  const handleSelectStudent = async (
    st,
    targetQuarter = selectedQuarter,
    nextWaivePenalty = waiveLatePenalty,
    nextActivityFeeId = selectedActivityFeeId
  ) => {
    const isSameStudent = selectedStudent?.id === st.id;
    const effectiveWaive = isSameStudent ? nextWaivePenalty : false;
    const effectiveActivityId = isSameStudent ? nextActivityFeeId : '';
    if (!isSameStudent) {
      setWaiveLatePenalty(false);
      setSelectedActivityFeeId('');
      setAdditionalMobile('');
      setAdditionalMobileTouched(false);
      setPayerName('');
      setPayerNameTouched(false);
      setPaymentDate('');
      setOtpSession(null);
      setShowOtpModal(false);
    }

    setSelectedStudent(st);
    setFeeSummary(null);
    setCashAmount('');
    setApplyAnnualDiscount(false);
    setAnnualDiscountInfo(null);
    setLoadingSummary(true);

    try {
      const params = {
        quarter: targetQuarter,
        academic_year: academicYear,
        waive_penalty: effectiveWaive ? 'true' : 'false',
      };
      if (targetQuarter === 'ACTIVITY' && effectiveActivityId) {
        params.activity_fee_id = effectiveActivityId;
      }

      const data = await api.getOperatorStudentFeeSummary(st.id, params);
      setFeeSummary(data);

      // Default amount for collection form
      if (targetQuarter === 'ACTIVITY') {
        const items = data.activity_fees?.items || [];
        const pendingItems = items.filter((it) => Number(it.due || 0) > 0);
        if (!effectiveActivityId && pendingItems.length === 1) {
          setSelectedActivityFeeId(String(pendingItems[0].activity_id || ''));
        }
        setCashAmount(Number(data.total_payable_now) > 0 ? data.total_payable_now : '0');
      } else {
        setCashAmount(Number(data.total_payable_now) > 0 ? data.total_payable_now : '0');
      }

      // Instantly update the selected student card on the left with live calculated fees!
      const activeDue = data.tuition_payable_now ?? data.total_payable_now ?? data.quarter_base_due ?? data.current_due;
      const totalPen = data.total_late_penalty ?? data.penalty?.amount ?? '0.00';
      setStudents((prev) =>
        prev.map((item) =>
          item.id === st.id
            ? {
              ...item,
              quarter_due: data.quarter_base_due,
              total_payable: data.total_payable_now,
              tuition_with_penalty_due: data.tuition_payable_now ?? activeDue,
              late_penalty: totalPen,
              activity_fee_due: data.activity_fee_due,
              fees_due: data.tuition_due_till_now ?? activeDue,
            }
            : item
        )
      );
      setSelectedStudent((prev) =>
        prev && prev.id === st.id
          ? {
            ...prev,
            quarter_due: data.quarter_base_due,
            total_payable: data.total_payable_now,
            tuition_with_penalty_due: data.tuition_payable_now ?? activeDue,
            late_penalty: totalPen,
            activity_fee_due: data.activity_fee_due,
            fees_due: data.tuition_due_till_now ?? activeDue,
          }
          : prev
      );
    } catch (err) {
      showToast?.({ type: 'error', title: 'Error', message: 'Failed to fetch student fee ledger.' });
    } finally {
      setLoadingSummary(false);
    }
  };

  // Phase 2: Toggle 10% Upfront Annual Advance Payment Discount
  const handleToggleAnnualDiscount = async (checked) => {
    if (checked && !annualDiscountWindowOpen) {
      setApplyAnnualDiscount(false);
      setAnnualDiscountInfo(null);
      return;
    }
    setApplyAnnualDiscount(checked);
    if (!checked) {
      setAnnualDiscountInfo(null);
      if (feeSummary) {
        setCashAmount(feeSummary.total_payable_now || feeSummary.current_due || '');
      }
      return;
    }
    if (!selectedStudent) return;
    setLoadingDiscount(true);
    try {
      const info = await api.getAnnualAdvanceDiscount(selectedStudent.id, { academic_year: academicYear });
      setAnnualDiscountInfo(info);
      setCashAmount(waiveLatePenalty ? info.net_payable : (info.grand_total_with_penalty || info.net_payable));
      setSelectedQuarter('ANNUAL');
      showToast?.({
        type: 'success',
        title: '10% Annual Discount Applied',
        message: `₹${Number(info.discount_amount).toLocaleString('en-IN')} saved on advance full-year payment!`
      });
    } catch (err) {
      console.error('Failed to load annual discount:', err);
      showToast?.({ type: 'error', title: 'Discount Calculation Failed', message: err.message });
      setApplyAnnualDiscount(false);
      setAnnualDiscountInfo(null);
    } finally {
      setLoadingDiscount(false);
    }
  };

  const isPaymentInProgress = Boolean(initiatingSession || showOtpModal);
  const receiptValidation = validateReceiptNumber(receiptNumber);
  const isReceiptReady = Boolean(!receiptError && !receiptCheckPending && receiptValidation.error === null);

  const loadReceiptCounter = async (force = false) => {
    try {
      const res = await api.getFeeReceiptCounter();
      const nextNum = res?.next_number || '';
      const hasLastUsed = Boolean(res?.last_used_number);
      setAutoReceiptNumber(nextNum);
      setNoAutoReason(hasLastUsed && !nextNum);
      if (force || (!isCustomReceipt && !isPaymentInProgress)) {
        setReceiptNumber(nextNum);
        setIsCustomReceipt(false);
        setEditingReceipt(!nextNum);
        setReceiptError('');
      }
    } catch (err) {
      console.error('Failed to load receipt counter:', err);
    }
  };

  useEffect(() => {
    loadReceiptCounter(true);
  }, []);

  useEffect(() => {
    const onFocus = () => {
      if (!isCustomReceipt && !isPaymentInProgress) {
        loadReceiptCounter(false);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [isCustomReceipt, isPaymentInProgress]);

  useEffect(() => {
    const { cleaned, error } = validateReceiptNumber(receiptNumber);
    if (!receiptNumber.trim()) {
      setReceiptError('');
      setReceiptCheckPending(false);
      return;
    }
    if (error) {
      setReceiptError(error);
      setReceiptCheckPending(false);
      return;
    }
    setReceiptError('');
    let cancelled = false;
    setReceiptCheckPending(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api.checkFeeReceiptNumber(cleaned);
        if (!cancelled) {
          setReceiptError(res?.used ? 'Receipt number already used.' : '');
        }
      } catch {
        // Ignore transient network errors during typing; server validates on save
      } finally {
        if (!cancelled) setReceiptCheckPending(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [receiptNumber]);

  // Step 1: Initiate Cash / Online Collection & Send OTP to Parent WhatsApp
  const handleInitiateCashPayment = async (e) => {
    e.preventDefault();
    if (!isReceiptReady) {
      showToast?.({ type: 'error', title: 'Receipt Number Required', message: receiptError || 'Enter a valid receipt number to continue.' });
      return;
    }
    if (!selectedStudent || !cashAmount || Number(cashAmount) <= 0) {
      showToast?.({ type: 'error', title: 'Invalid Amount', message: 'Please enter valid fee amount.' });
      return;
    }
    if (!additionalMobileValidation.valid) {
      setAdditionalMobileTouched(true);
      showToast?.({ type: 'error', title: 'Invalid Mobile Number', message: additionalMobileValidation.error });
      return;
    }
    if (!payerNameValidation.valid) {
      setPayerNameTouched(true);
      showToast?.({ type: 'error', title: 'Invalid Payer Name', message: payerNameValidation.error });
      return;
    }
    if (paymentMode === 'CASH' && !isCashDenomValid) {
      showToast?.({ type: 'error', title: 'Cash Count Mismatch', message: 'Please verify cash received and change returned denominations.' });
      return;
    }

    const cashDenomPayload = paymentMode === 'CASH' ? {
      received: receivedDenoms,
      total_received: cashTotalReceived,
      returned: cashTotalReceived > payableAmountNum ? returnedDenoms : createEmptyDenomCounts(),
      total_returned: cashTotalReceived > payableAmountNum ? cashTotalReturned : 0,
      amount_paid: payableAmountNum,
    } : null;

    const isActivityMode = selectedQuarter === 'ACTIVITY';
    setInitiatingSession(true);
    try {
      const res = await api.sendCashPaymentOTP({
        student_id: selectedStudent.id,
        amount: cashAmount,
        quarter: selectedQuarter,
        academic_year: academicYear,
        operator_name: 'Fee Counter Operator',
        payment_mode: paymentMode,
        note: paymentMode === 'ONLINE' ? paymentNote.trim() : '',
        cash_denominations: cashDenomPayload,
        waive_penalty: waiveLatePenalty,
        activity_fee_id: isActivityMode && selectedActivityFeeId ? Number(selectedActivityFeeId) : null,
        is_annual_advance: !isActivityMode && applyAnnualDiscount,
        discount_amount: !isActivityMode && applyAnnualDiscount && annualDiscountInfo ? annualDiscountInfo.discount_amount : 0,
        gross_amount: !isActivityMode && applyAnnualDiscount && annualDiscountInfo ? (annualDiscountInfo.remaining_tuition || annualDiscountInfo.annual_tuition) : null,
        additional_mobile: additionalMobileValidation.normalized,
        payer_name: payerNameValidation.normalized,
        payment_date: paymentDate || null,
      });

      setOtpSession(res);
      setInputOtp('');
      setCountdown(res.expires_in_seconds || 300);
      setShowOtpModal(true);
      if (res.whatsapp_warning) {
        showToast?.({
          type: 'warning',
          title: 'WhatsApp Notice',
          message: `OTP generated. WhatsApp note: ${res.whatsapp_warning}`,
        });
      } else {
        showToast?.({
          type: 'success',
          title: 'OTP Dispatched',
          message: `OTP sent to parent's WhatsApp (${res.parent_phone_masked}).`,
        });
      }
    } catch (err) {
      showToast?.({ type: 'error', title: 'Failed to Send OTP', message: err.message || 'OTP dispatch failed.' });
    } finally {
      setInitiatingSession(false);
    }
  };

  // Countdown timer for OTP
  useEffect(() => {
    let timer = null;
    if (showOtpModal && countdown > 0) {
      timer = setInterval(() => setCountdown((c) => c - 1), 1000);
    }
    return () => clearInterval(timer);
  }, [showOtpModal, countdown]);

  // Step 2: Verify OTP & Commit to Double-Entry Ledger using header Receipt Number
  const handleVerifyOtpAndCollect = async (e) => {
    e.preventDefault();
    if (!inputOtp || inputOtp.trim().length !== 6) {
      showToast?.({ type: 'error', title: 'Invalid OTP', message: 'Please enter 6-digit OTP code.' });
      return;
    }
    const { cleaned: finalReceiptNumber, error: rcpErr } = validateReceiptNumber(receiptNumber);
    if (rcpErr) {
      setReceiptError(rcpErr);
      showToast?.({ type: 'error', title: 'Invalid Receipt Number', message: rcpErr });
      return;
    }

    setVerifyingOtp(true);
    try {
      const effectiveMode = otpSession.payment_mode || paymentMode;
      const cashDenomPayload = effectiveMode === 'CASH' ? {
        received: receivedDenoms,
        total_received: cashTotalReceived,
        returned: cashTotalReceived > payableAmountNum ? returnedDenoms : createEmptyDenomCounts(),
        total_returned: cashTotalReceived > payableAmountNum ? cashTotalReturned : 0,
        amount_paid: payableAmountNum,
      } : null;

      const res = await api.verifyPaymentOTP({
        session_id: otpSession.session_id,
        otp_code: inputOtp.trim(),
        receipt_number: finalReceiptNumber,
        operator_name: 'Fee Counter Operator',
        payment_mode: effectiveMode,
        note: effectiveMode === 'ONLINE' ? paymentNote.trim() : '',
        cash_denominations: cashDenomPayload,
        additional_mobile: additionalMobileValidation.normalized,
        payer_name: payerNameValidation.normalized,
        payment_date: paymentDate || null,
      });

      setShowOtpModal(false);
      setOtpSession(null);
      setPaymentNote('');
      setAdditionalMobile('');
      setAdditionalMobileTouched(false);
      setPayerName('');
      setPayerNameTouched(false);
      setPaymentDate('');
      setReceivedDenoms(createEmptyDenomCounts());
      setReturnedDenoms(createEmptyDenomCounts());
      setVerifiedReceipt(res);

      // Update header receipt number immediately to the next free auto number
      const nextRcp = res?.next_receipt_number ?? '';
      setAutoReceiptNumber(nextRcp);
      setNoAutoReason(!nextRcp);
      setReceiptNumber(nextRcp);
      setIsCustomReceipt(false);
      setEditingReceipt(!nextRcp);
      setReceiptError('');

      showToast?.({
        type: 'success',
        title: 'Payment Verified!',
        message: `Receipt ${res.receipt_number} (${res.payment_mode || paymentMode}) generated and sent to WhatsApp.`,
      });

      // Refresh student dues and left search list
      await handleSelectStudent(selectedStudent, selectedQuarter, waiveLatePenalty, selectedActivityFeeId);
      setStudents((prev) =>
        prev.map((s) =>
          s.id === selectedStudent.id
            ? {
              ...s,
              fees_due: res.tuition_balance ?? s.fees_due,
              tuition_with_penalty_due: res.tuition_balance ?? s.tuition_with_penalty_due,
              late_penalty: res.late_penalty ?? s.late_penalty,
              activity_due: res.activity_due ?? s.activity_due,
            }
            : s
        )
      );
    } catch (err) {
      const msg = err?.message || 'Incorrect OTP code.';
      if (msg.toLowerCase().includes('already used')) {
        await loadReceiptCounter(true);
        showToast?.({
          type: 'warning',
          title: 'Receipt Number Already Used',
          message: 'Receipt number was updated to the next available number. Please confirm and click Verify OTP & Save Receipt again.',
        });
      } else {
        showToast?.({ type: 'error', title: 'Verification Failed', message: msg });
      }
    } finally {
      setVerifyingOtp(false);
    }
  };

  // Lock top-bar session switcher while an OTP payment is in progress
  useEffect(() => {
    setSessionLock(Boolean(otpSession), 'Finish or cancel the payment to change the session');
    return () => setSessionLock(false, '');
  }, [otpSession, setSessionLock]);

  // Refetch active student / passbook / defaulters when shared session changes
  const prevAcademicYearRef = useRef(academicYear);
  useEffect(() => {
    if (prevAcademicYearRef.current === academicYear) return;
    prevAcademicYearRef.current = academicYear;
    const nextIsTransition = academicYear === '2026-2027' || academicYear.startsWith('2026');
    const nextQ = nextIsTransition ? 'Q3' : 'Q1';
    setSelectedQuarter(nextQ);
    setDefaulterQuarter('TILL_NOW');
    defaultersMemoryCache.data = null;
    if (selectedStudent) {
      handleSelectStudent(selectedStudent, nextQ, waiveLatePenalty, '');
    }
    if (passbookStudent) {
      api.getStudentPassbook(passbookStudent.id, { academic_year: academicYear }).then(setPassbookData).catch(() => { });
    }
  }, [academicYear]);

  // Section-Isolated Data Clear
  const handleClearCounterSection = async (sectionKey) => {
    const targetStudentId = sectionKey === 'passbook' ? passbookStudent?.id : undefined;
    if (sectionKey === 'passbook' && !targetStudentId) {
      showToast?.({ type: 'warning', title: 'Select Student', message: 'Please open a student passbook first.' });
      return;
    }

    const prompts = {
      counter: `Clear ALL Cash Counter & OTP Payment Receipts for ${academicYear}?\n\nThis will ONLY delete Counter OTP sessions and Cash/Bank payment receipts.\nTuition Billing, Activity Fees, Drawer Closings, Students, and WhatsApp Broadcast data will NOT be touched.`,
      defaulters: `Clear ALL Quarterly Tuition Dues & Penalties for ${academicYear}?\n\nThis will ONLY delete Quarterly Tuition Billing & Late Penalty entries.\nActivity Fees, Counter Receipts, Students, Slabs, and WhatsApp Broadcast data will NOT be touched.`,
      passbook: `Clear Passbook Ledger for "${passbookStudent?.student_name}" (${academicYear})?\n\nThis will ONLY delete fee & payment entries for this student.\nOther students, Fee Slabs, Activities, and WhatsApp Broadcast data will NOT be touched.`,
    };
    if (!window.confirm(prompts[sectionKey])) return;

    setClearingSection(true);
    try {
      const res = await api.clearFeesSectionData({
        section: sectionKey,
        academic_year: academicYear,
        student_id: targetStudentId,
      });
      defaultersMemoryCache.data = null;
      showToast?.({ type: 'success', title: 'Section Data Cleared', message: res.message });

      if (sectionKey === 'counter' && selectedStudent) {
        await handleSelectStudent(selectedStudent, selectedQuarter);
      } else if (sectionKey === 'defaulters') {
        await loadDefaulters(1);
      } else if (sectionKey === 'passbook' && passbookStudent) {
        await handleLoadPassbook(passbookStudent);
      }
    } catch (err) {
      showToast?.({ type: 'error', title: 'Clear Failed', message: err.message || 'Could not clear section data.' });
    } finally {
      setClearingSection(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">
      {/* Top Banner */}
      <div className="bg-white p-3.5 sm:p-5 rounded-2xl border border-slate-200/90 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:gap-4">
        <div className="min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 w-fit shrink-0">
              {activeTab === 'counter'
                ? 'OPERATOR CASH DESK'
                : activeTab === 'defaulters'
                  ? 'QUARTER DUE LIST & DEFAULTERS'
                  : 'STUDENT FEE PASSBOOK'}
            </span>
            <span className="text-xs font-semibold text-slate-500">
              {activeTab === 'counter'
                ? 'Anti-Fraud OTP Verification'
                : activeTab === 'defaulters'
                  ? 'Live Outstanding Dues'
                  : 'Audit Trail Statement'}
            </span>
          </div>
          <h1 className="text-xl font-black text-slate-900 tracking-tight mt-1">
            {activeTab === 'counter'
              ? 'Cash Collection Counter & Receipt Desk'
              : activeTab === 'defaulters'
                ? 'Quarter Due List & Defaulters Tracking'
                : 'Student Fee Passbook Statement'}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {activeTab === 'counter'
              ? 'Accept physical cash with parent OTP verification. Every payment is automatically recorded in the Double-Entry General Ledger.'
              : activeTab === 'defaulters'
                ? 'Filter students with pending quarterly balances, track overdue cutoffs, and collect fees directly.'
                : 'Complete running balance ledger statement with official receipt numbers and voucher breakdown.'}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
          {activeTab === 'counter' && (
            <div className="w-full sm:w-auto flex flex-col gap-1">
              <div className="flex items-center justify-start gap-2">
                <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                  <Hash className="w-3 h-3 text-emerald-600" />
                  <span>Receipt Number</span>
                </label>
                {autoReceiptNumber && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase ${isCustomReceipt
                      ? 'bg-amber-100 text-amber-800 border border-amber-200'
                      : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                      }`}
                  >
                    {isCustomReceipt ? 'Custom' : 'Auto'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  maxLength={30}
                  value={receiptNumber}
                  readOnly={!editingReceipt || isPaymentInProgress}
                  onChange={(e) => {
                    const val = e.target.value;
                    setReceiptNumber(val);
                    setIsCustomReceipt(Boolean(autoReceiptNumber && val.trim() !== autoReceiptNumber));
                  }}
                  placeholder={noAutoReason ? 'Enter next receipt no.' : 'Enter first receipt no.'}
                  className={`w-full sm:w-36 min-h-[44px] sm:min-h-0 px-2.5 py-1.5 rounded-xl border font-mono font-bold text-base sm:text-xs outline-hidden transition-all ${receiptError
                    ? 'bg-rose-50 border-rose-400 text-rose-900'
                    : !editingReceipt || isPaymentInProgress
                      ? 'bg-slate-100 border-slate-200 text-slate-700 cursor-default'
                      : 'bg-white border-emerald-500 text-slate-900'
                    }`}
                />
                {!editingReceipt ? (
                  <button
                    type="button"
                    disabled={isPaymentInProgress}
                    onClick={() => setEditingReceipt(true)}
                    className="min-h-[44px] sm:min-h-0 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-40 text-xs font-bold text-slate-700 flex items-center gap-1 cursor-pointer active:scale-[0.98]"
                    title="Edit Receipt Number"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>Edit</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={isPaymentInProgress}
                      onClick={() => setEditingReceipt(false)}
                      className="min-h-[44px] sm:min-h-0 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1 cursor-pointer active:scale-[0.98]"
                    >
                      <Check className="w-3 h-3" />
                      <span>Done</span>
                    </button>
                    {autoReceiptNumber && isCustomReceipt && (
                      <button
                        type="button"
                        disabled={isPaymentInProgress}
                        onClick={() => {
                          setReceiptNumber(autoReceiptNumber);
                          setIsCustomReceipt(false);
                          setEditingReceipt(false);
                          setReceiptError('');
                        }}
                        className="text-[11px] font-semibold text-emerald-700 hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Reset to auto
                      </button>
                    )}
                  </>
                )}
              </div>
              {receiptError ? (
                <p className="text-[10px] font-semibold text-rose-600">{receiptError}</p>
              ) : (
                <p className="text-[10px] text-slate-500">
                  {!receiptNumber && noAutoReason
                    ? 'Enter the next receipt number'
                    : !receiptNumber
                      ? 'Enter the first receipt number'
                      : 'Next receipt will use this number. It increases by 1 after each saved receipt.'}
                </p>
              )}
            </div>
          )}
          {activeTab === 'defaulters' && (
            <>
              <select
                value={defaulterClassName}
                onChange={(e) => {
                  setDefaulterClassName(e.target.value);
                  setDefaulterSection('');
                }}
                className="px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-hidden cursor-pointer"
                title="Filter by Class"
              >
                <option value="">All Classes</option>
                {Array.from(new Set(classes.map((c) => c.name).filter(Boolean))).map((cname) => (
                  <option key={cname} value={cname}>{cname}</option>
                ))}
              </select>
              <select
                value={defaulterSection}
                onChange={(e) => setDefaulterSection(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 outline-hidden cursor-pointer"
                title="Filter by Section"
              >
                <option value="">All Sections</option>
                {Array.from(
                  new Set(
                    classes
                      .filter((c) => (!defaulterClassName || c.name === defaulterClassName) && c.section)
                      .map((c) => c.section)
                  )
                )
                  .sort()
                  .map((sec) => (
                    <option key={sec} value={sec}>{sec}</option>
                  ))}
              </select>
              <button
                type="button"
                onClick={handleDownloadDefaultersExcel}
                disabled={exportingDefaultersExcel}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                title="Download Quarter Due List as Excel (.xlsx)"
              >
                {exportingDefaultersExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                <span>{exportingDefaultersExcel ? 'Exporting...' : 'Export Excel'}</span>
              </button>
            </>
          )}
          {activeTab === 'counter' && (
            <button
              type="button"
              onClick={() => handleClearCounterSection('counter')}
              disabled={clearingSection}
              className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
              title="Delete Cash Counter OTP sessions & payment receipts only"
            >
              {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>Clear Counter Receipts</span>
            </button>
          )}
          <span className="px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Anti-Theft Active</span>
          </span>
        </div>
      </div>

      {/* Sub-Tabs Navigation (Hidden in standaloneMode since left sidebar has dedicated items) */}
      {!standaloneMode && (
        <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
          <button
            onClick={() => setActiveTab('counter')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${activeTab === 'counter'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'bg-white hover:bg-slate-100 text-slate-600 border border-slate-200'
              }`}
          >
            <IndianRupee className="w-3.5 h-3.5" />
            <span>Cash Counter &amp; OTP Desk</span>
          </button>

          <button
            onClick={() => setActiveTab('defaulters')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${activeTab === 'defaulters'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'bg-white hover:bg-slate-100 text-slate-600 border border-slate-200'
              }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Quarter Due List</span>
            {defaultersData.overdue_students_count > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-black leading-none">
                {defaultersData.overdue_students_count}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              setActiveTab('passbook');
              if (selectedStudent && !passbookStudent) {
                handleLoadPassbook(selectedStudent);
              }
            }}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${activeTab === 'passbook'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'bg-white hover:bg-slate-100 text-slate-600 border border-slate-200'
              }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Student Fee Passbook</span>
          </button>
        </div>
      )}

      {/* ── Tab 1: Main 2-Column Interface (Search & Counter Desk) ── */}
      {activeTab === 'counter' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-start">
          {/* Left Column on Desktop (5 cols); on mobile/tablet uses contents so Search -> Balance Desk -> Denoms */}
          <div className="contents lg:block lg:col-span-5 lg:space-y-4">
            <div className="order-1 bg-white rounded-2xl border border-slate-200/90 p-3.5 sm:p-5 space-y-4 shadow-xs min-w-0">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Search className="w-4 h-4 text-emerald-600" />
                <span>1. Search Student at Counter</span>
              </h3>

              <form onSubmit={handleSearchStudents} className="space-y-2.5">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search by student name or mobile..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:border-emerald-500 outline-hidden"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={selectedClassId}
                    onChange={(e) => setSelectedClassId(e.target.value)}
                    className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-hidden cursor-pointer"
                  >
                    <option value="">All Classes</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.section ? `(${c.section})` : ''}
                      </option>
                    ))}
                  </select>

                  <button
                    type="submit"
                    disabled={searching}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition-all shrink-0 cursor-pointer"
                  >
                    {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Search</span>}
                  </button>
                </div>
              </form>

              {/* Student Search Results List */}
              <div className="space-y-1.5 max-h-[440px] overflow-y-auto no-scrollbar pt-2 border-t border-slate-100">
                {students.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-8">
                    Search by name or select a class above to find student.
                  </p>
                ) : (
                  students.map((st) => {
                    const isSelected = selectedStudent?.id === st.id;
                    return (
                      <div
                        key={st.id}
                        onClick={() => handleSelectStudent(st)}
                        className={`p-3 rounded-xl border transition-all cursor-pointer flex items-center justify-between ${isSelected
                          ? 'bg-emerald-50/80 border-emerald-500 text-emerald-950 shadow-xs'
                          : 'bg-white hover:bg-slate-50 border-slate-200/80 text-slate-800'
                          }`}
                      >
                        <div className="min-w-0">
                          <h4 className="text-xs font-bold truncate">{st.student_name}</h4>
                          <p className="text-[11px] text-slate-500 truncate">
                            Parent: {st.parent_name || 'N/A'} &bull; {st.whatsapp_number}
                          </p>
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 mt-1 inline-block">
                            {st.class_name || 'General Class'}
                          </span>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="text-xs font-bold text-slate-900 block">
                            ₹{Number(
                              (isSelected && feeSummary?.tuition_payable_now !== undefined)
                                ? feeSummary.tuition_payable_now
                                : (st.tuition_with_penalty_due !== undefined
                                  ? st.tuition_with_penalty_due
                                  : (Number(st.fees_due || 0) + Number(st.late_penalty || 0)))
                            ).toLocaleString('en-IN')}
                          </span>
                          <span className="text-[10px] text-slate-400 block">
                            {(isSelected && Number(feeSummary?.total_late_penalty ?? feeSummary?.penalty?.amount ?? 0) > 0) || Number(st.late_penalty || 0) > 0
                              ? 'Tuition + Late Fee'
                              : 'Tuition Due'}
                          </span>
                          {Number((isSelected ? feeSummary?.activity_fee_due : (st.activity_fee_due ?? st.activity_due)) || 0) > 0 && (
                            <span className="mt-0.5 inline-block px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[9px] font-bold">
                              +₹{Number(isSelected ? feeSummary.activity_fee_due : (st.activity_fee_due ?? st.activity_due)).toLocaleString('en-IN')} Activity
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* FEATURE 1: Cash Received Denomination Counter (Cash mode + student selected only) */}
            {showCashDenoms && (
              <div className="order-3 min-w-0">
                <CashDenominationGrid
                  title="Cash Received"
                  badgeLabel="Total Received"
                  badgeTone="emerald"
                  counts={receivedDenoms}
                  onChange={(next) => {
                    setReceivedDenoms(next);
                    const nextTotal = computeDenominationTotal(next);
                    if (nextTotal <= payableAmountNum) {
                      setReturnedDenoms(createEmptyDenomCounts());
                    }
                  }}
                  onClear={() => {
                    setReceivedDenoms(createEmptyDenomCounts());
                    setReturnedDenoms(createEmptyDenomCounts());
                  }}
                  footer={
                    payableAmountNum > 0 ? (
                      cashTotalReceived < payableAmountNum ? (
                        <div className="px-2.5 py-1.5 rounded-xl bg-red-50 border border-red-200 text-[11px] font-semibold text-red-700 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Short by ₹{(payableAmountNum - cashTotalReceived).toLocaleString('en-IN')} (Payable: ₹{payableAmountNum.toLocaleString('en-IN')})
                          </span>
                        </div>
                      ) : cashTotalReceived === payableAmountNum ? (
                        <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-700 flex items-center gap-1.5">
                          <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Cash verified</span>
                        </div>
                      ) : null
                    ) : null
                  }
                />
              </div>
            )}

            {/* FEATURE 2: Cash Returned Denomination Counter (only when Total Received > Payable) */}
            {showChangeDenoms && (
              <div className="order-4 min-w-0">
                <CashDenominationGrid
                  title="Cash Returned"
                  badgeLabel="Returned"
                  badgeTone={changeRemaining === 0 ? 'emerald' : 'amber'}
                  counts={returnedDenoms}
                  onChange={setReturnedDenoms}
                  onClear={() => setReturnedDenoms(createEmptyDenomCounts())}
                  banner={
                    <div className="px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-800 flex items-center justify-between gap-2">
                      <span>Cash to return: ₹{changeToReturn.toLocaleString('en-IN')}</span>
                      <span className="font-mono">Remaining: ₹{changeRemaining.toLocaleString('en-IN')}</span>
                    </div>
                  }
                  footer={
                    changeRemaining === 0 ? (
                      <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-700 flex items-center gap-1.5">
                        <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Cash verified</span>
                      </div>
                    ) : changeRemaining > 0 ? (
                      <div className="px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Remaining to enter: ₹{changeRemaining.toLocaleString('en-IN')}</span>
                      </div>
                    ) : (
                      <div className="px-2.5 py-1.5 rounded-xl bg-red-50 border border-red-200 text-[11px] font-semibold text-red-700 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Returned exceeds change by ₹{Math.abs(changeRemaining).toLocaleString('en-IN')}</span>
                      </div>
                    )
                  }
                />
              </div>
            )}
          </div>

          {/* Right Column: Fee Details & Cash Collection with OTP (7 cols) */}
          <div className="order-2 lg:order-none lg:col-span-7 bg-white rounded-2xl border border-slate-200/90 p-3.5 sm:p-5 space-y-5 shadow-xs min-w-0">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <IndianRupee className="w-4 h-4 text-emerald-600" />
              <span>2. Fee Ledger Balance &amp; Cash Collection Desk</span>
            </h3>

            {!selectedStudent ? (
              <div className="p-12 text-center flex flex-col items-center justify-center border border-dashed border-slate-200 rounded-2xl bg-slate-50/50">
                <User className="w-10 h-10 text-slate-300 mb-2" />
                <p className="text-xs font-bold text-slate-700">No Student Selected</p>
                <p className="text-[11px] text-slate-400 max-w-xs mt-1">
                  Select a student from the left panel to inspect their live double-entry ledger and collect cash.
                </p>
              </div>
            ) : loadingSummary || !feeSummary ? (
              <div className="p-12 flex flex-col items-center justify-center text-slate-400 gap-2">
                <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
                <p className="text-xs font-semibold">Calculating live ledger dues &amp; late penalty...</p>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Student Header Snapshot */}
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-black text-slate-900">{feeSummary.student_name}</h2>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                        {feeSummary.class_name}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Parent: <strong className="text-slate-700">{feeSummary.parent_name || 'N/A'}</strong> &bull; WhatsApp: <strong className="text-slate-700">{feeSummary.whatsapp_number}</strong>
                    </p>
                    {feeSummary.fee_slab && (
                      <p className="text-[11px] text-teal-700 font-semibold mt-1">
                        Assigned Slab: {feeSummary.fee_slab.name} (₹{feeSummary.fee_slab.quarterly_fee}/qtr)
                      </p>
                    )}
                  </div>

                  <div className="text-right">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                      Total Tuition Payable (Incl. Late Fee)
                    </span>
                    <span className="text-xl font-black text-slate-900 flex items-center justify-end">
                      <IndianRupee className="w-5 h-5 text-emerald-600" />
                      <span>
                        {Number(
                          feeSummary.tuition_payable_now !== undefined
                            ? feeSummary.tuition_payable_now
                            : (feeSummary.due_till_now_payable ?? feeSummary.total_payable_now ?? 0)
                        ).toLocaleString('en-IN')}
                      </span>
                    </span>
                    {Number(feeSummary.activity_fee_due || 0) > 0 && (
                      <span className="text-[10px] text-purple-700 font-bold block mt-0.5">
                        + ₹{Number(feeSummary.activity_fee_due).toLocaleString('en-IN')} Activity Fee (Separate)
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('passbook');
                        handleLoadPassbook(selectedStudent);
                      }}
                      className="mt-2 px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-[10px] font-bold flex items-center gap-1.5 transition-all shadow-xs ml-auto cursor-pointer"
                    >
                      <BookOpen className="w-3 h-3 text-emerald-600" />
                      <span>View Passbook</span>
                    </button>
                  </div>
                </div>

                {/* Due & Penalty Breakdown Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3 rounded-xl border border-slate-200 bg-white">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-slate-500 block">
                        Total Tuition Due:
                      </span>
                      {feeSummary.annual_ledger_due && (
                        <span className="text-[10px] text-slate-400 font-semibold" title="Full Academic Year Dues">
                          Year: ₹{Number(feeSummary.annual_ledger_due).toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>
                    <span className="text-base font-bold text-slate-900 flex items-center mt-0.5">
                      <IndianRupee className="w-4 h-4 text-slate-400" />
                      <span>{Number(feeSummary.tuition_due_till_now ?? feeSummary.total_ledger_due ?? 0).toLocaleString('en-IN')}</span>
                    </span>
                    {feeSummary.annual_ledger_due && (
                      <span className="text-[10px] text-emerald-700 font-medium block mt-1">
                        Excl. Late Penalty &amp; Activity
                      </span>
                    )}
                  </div>

                  <div className={`p-3 rounded-xl border ${Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0) > 0 ? 'border-purple-200 bg-purple-50/50' : 'border-slate-200 bg-white'}`}>
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] font-bold ${Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0) > 0 ? 'text-purple-900' : 'text-slate-500'}`}>
                        Activity &amp; Event Fees:
                      </span>
                      <span className={`text-base font-bold flex items-center ${Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0) > 0 ? 'text-purple-900' : 'text-slate-900'}`}>
                        <IndianRupee className="w-4 h-4" />
                        <span>{Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0).toLocaleString('en-IN')}</span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between mt-1 gap-1">
                      <p className={`text-[10px] line-clamp-1 ${Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0) > 0 ? 'text-purple-700 font-medium' : 'text-slate-400'}`}>
                        {Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0) > 0
                          ? `Billed: ₹${Number(feeSummary.activity_fees?.billed || 0).toLocaleString('en-IN')} • Due: ₹${Number(feeSummary.activity_fees?.due || 0).toLocaleString('en-IN')}`
                          : 'No activity fees pending'}
                      </p>
                      {Number(feeSummary.activity_fee_due || feeSummary.activity_fees?.due || 0) > 0 && selectedQuarter !== 'ACTIVITY' && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedQuarter('ACTIVITY');
                            setSelectedActivityFeeId('');
                            handleSelectStudent(selectedStudent, 'ACTIVITY', waiveLatePenalty, '');
                          }}
                          className="px-1.5 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white text-[9px] font-bold shrink-0 cursor-pointer"
                        >
                          Collect
                        </button>
                      )}
                    </div>
                  </div>

                  <div className={`p-3 rounded-xl border ${Number(feeSummary.total_late_penalty ?? feeSummary.penalty?.amount ?? 0) > 0 ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200 bg-white'}`}>
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] font-bold ${Number(feeSummary.total_late_penalty ?? feeSummary.penalty?.amount ?? 0) > 0 ? 'text-amber-900' : 'text-slate-500'}`}>
                        Late Fee Penalty:
                      </span>
                      <span className={`text-base font-bold flex items-center ${Number(feeSummary.total_late_penalty ?? feeSummary.penalty?.amount ?? 0) > 0 ? 'text-amber-900' : 'text-slate-900'}`}>
                        <IndianRupee className="w-4 h-4" />
                        <span>{Number(feeSummary.total_late_penalty ?? feeSummary.penalty?.amount ?? 0).toLocaleString('en-IN')}</span>
                      </span>
                    </div>
                    <p className={`text-[10px] mt-1 line-clamp-1 ${Number(feeSummary.total_late_penalty ?? feeSummary.penalty?.amount ?? 0) > 0 ? 'text-amber-800' : 'text-slate-400'}`}>
                      {waiveLatePenalty ? 'Late fee waived for this collection' : (feeSummary.total_penalty_reason || feeSummary.penalty?.reason || 'No late penalty applicable')}
                    </p>
                    {(Number(feeSummary.total_late_penalty ?? feeSummary.penalty?.amount ?? 0) > 0 || waiveLatePenalty) && selectedQuarter !== 'ACTIVITY' && (
                      <label className="mt-1.5 flex items-center gap-1.5 cursor-pointer select-none text-[10px] font-bold text-amber-900">
                        <input
                          type="checkbox"
                          checked={waiveLatePenalty}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setWaiveLatePenalty(checked);
                            handleSelectStudent(selectedStudent, selectedQuarter, checked, selectedActivityFeeId);
                          }}
                          className="w-3.5 h-3.5 rounded text-emerald-600 border-amber-400 cursor-pointer"
                        />
                        <span>Waive Late Penalty</span>
                      </label>
                    )}
                  </div>
                </div>

                {/* Quarterly Fee Breakdown Table */}
                {feeSummary.quarterly_breakdown && feeSummary.quarterly_breakdown.length > 0 && (
                  <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-700">Quarterly Fee Breakdown &amp; Overdue Status</span>
                      <span className="text-[10px] text-slate-500">Cutoff: 10th of 2nd Month</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50/50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-100">
                          <tr>
                            <th className="py-2 px-3">Quarter</th>
                            <th className="py-2 px-3 text-right">Billed</th>
                            <th className="py-2 px-3 text-right">Paid</th>
                            <th className="py-2 px-3 text-right">Due</th>
                            <th className="py-2 px-3 text-right">Late Penalty</th>
                            <th className="py-2 px-3 text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-[11px]">
                          {feeSummary.quarterly_breakdown.map((q) => (
                            <tr key={q.quarter} className={q.is_overdue ? 'bg-red-50/40' : ''}>
                              <td className="py-2 px-3 font-semibold text-slate-800">
                                {q.name}
                                <span className="block text-[9px] text-slate-400 font-normal">Cutoff: {q.cutoff_date}</span>
                              </td>
                              <td className="py-2 px-3 text-right font-mono">₹{Number(q.billed).toLocaleString('en-IN')}</td>
                              <td className="py-2 px-3 text-right font-mono text-emerald-700">₹{Number(q.paid).toLocaleString('en-IN')}</td>
                              <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">₹{Number(q.due).toLocaleString('en-IN')}</td>
                              <td className="py-2 px-3 text-right font-mono font-bold text-amber-700">
                                {Number(q.penalty) > 0 ? `+₹${Number(q.penalty).toLocaleString('en-IN')}` : '₹0'}
                              </td>
                              <td className="py-2 px-3 text-center">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${q.status === 'PAID' ? 'bg-emerald-100 text-emerald-800' :
                                  q.status === 'OVERDUE' ? 'bg-red-100 text-red-800' :
                                    q.status === 'PARTIAL' ? 'bg-blue-100 text-blue-800' :
                                      q.status === 'PRE_PORTAL' ? 'bg-slate-100 text-slate-500' :
                                        (q.status === 'NOT_BILLED' || q.status === 'NOT_STARTED' || q.status === 'UPCOMING') ? 'bg-slate-100 text-slate-600' :
                                          'bg-amber-100 text-amber-800'
                                  }`}>
                                  {q.status === 'NOT_STARTED' ? 'Not Started' : q.status}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Activity & Event Fees Breakdown Table */}
                {feeSummary.activity_fees?.items && feeSummary.activity_fees.items.length > 0 && (
                  <div className="rounded-xl border border-purple-200 overflow-hidden bg-white">
                    <div className="px-3 py-2 bg-purple-50/70 border-b border-purple-100 flex items-center justify-between">
                      <span className="text-[11px] font-bold text-purple-900 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-purple-700" />
                        <span>Extracurricular Activity &amp; Event Charges (Separate Ledger)</span>
                      </span>
                      <span className="text-[10px] font-semibold text-purple-700">
                        Total Activity Due: ₹{Number(feeSummary.activity_fees.due || feeSummary.activity_fee_due || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-purple-50/30 text-[10px] uppercase font-bold text-slate-500 border-b border-purple-100">
                          <tr>
                            <th className="py-2 px-3">Activity / Event Name</th>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3 font-mono">Ref No.</th>
                            <th className="py-2 px-3 text-right">Billed</th>
                            <th className="py-2 px-3 text-right">Paid</th>
                            <th className="py-2 px-3 text-right">Due</th>
                            <th className="py-2 px-3 text-center">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-purple-100/60 text-[11px]">
                          {feeSummary.activity_fees.items.map((act, i) => {
                            const actDue = Number(act.due !== undefined ? act.due : act.amount || 0);
                            const actPaid = Number(act.paid || 0);
                            const actBilled = Number(act.billed || act.amount || 0);
                            return (
                              <tr key={i} className="hover:bg-purple-50/20">
                                <td className="py-2 px-3 font-semibold text-slate-800">{act.title}</td>
                                <td className="py-2 px-3 text-slate-500">{act.date}</td>
                                <td className="py-2 px-3 font-mono text-purple-700 font-bold">{act.entry_number}</td>
                                <td className="py-2 px-3 text-right font-mono text-slate-600">
                                  ₹{actBilled.toLocaleString('en-IN')}
                                </td>
                                <td className="py-2 px-3 text-right font-mono text-emerald-700 font-semibold">
                                  ₹{actPaid.toLocaleString('en-IN')}
                                </td>
                                <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">
                                  ₹{actDue.toLocaleString('en-IN')}
                                </td>
                                <td className="py-2 px-3 text-center">
                                  {actDue > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const idStr = act.activity_id ? String(act.activity_id) : '';
                                        setSelectedQuarter('ACTIVITY');
                                        setSelectedActivityFeeId(idStr);
                                        handleSelectStudent(selectedStudent, 'ACTIVITY', waiveLatePenalty, idStr);
                                      }}
                                      className="px-2 py-0.5 rounded bg-purple-600 hover:bg-purple-700 text-white text-[10px] font-bold cursor-pointer"
                                    >
                                      Pay Event
                                    </button>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                      PAID
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Fee Collection Form */}
                <form onSubmit={handleInitiateCashPayment} className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/40 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-700" />
                      <span>Fee Collection &amp; Parent OTP Authorization</span>
                    </span>
                    <span className="text-[10px] font-semibold text-emerald-800">
                      Parent WhatsApp Verification Required
                    </span>
                  </div>

                  {/* Payment Mode Selection: Cash vs Online */}
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1.5">Payment Mode:</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentMode('CASH');
                          setPaymentNote('');
                        }}
                        className={`px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${paymentMode === 'CASH'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                      >
                        <IndianRupee className="w-3.5 h-3.5" />
                        <span>Cash at Counter (1010)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentMode('ONLINE')}
                        className={`px-3 py-2.5 sm:py-2 min-h-[44px] sm:min-h-0 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${paymentMode === 'ONLINE'
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>Online / UPI / Bank (1020)</span>
                      </button>
                    </div>
                    {paymentMode === 'ONLINE' && (
                      <div className="flex items-start gap-3 mt-2.5">
                        <label className="text-[11px] font-semibold text-slate-700 pt-2 shrink-0 whitespace-nowrap">Add Reference</label>
                        <textarea
                          rows={2}
                          value={paymentNote}
                          onChange={(e) => setPaymentNote(e.target.value)}
                          placeholder="Enter UPI / transaction reference or note..."
                          className="flex-1 px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 focus:border-indigo-500 outline-hidden resize-none"
                        />
                      </div>
                    )}
                  </div>

                  {(Number(feeSummary?.activity_fee_due || 0) > 0 || selectedQuarter === 'ACTIVITY') && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedQuarter('OTHER');
                          setSelectedActivityFeeId('');
                          if (selectedStudent) {
                            handleSelectStudent(selectedStudent, 'OTHER', waiveLatePenalty, '');
                          }
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer ${selectedQuarter !== 'ACTIVITY'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                      >
                        Tuition Fee (Auto Q1→Q4)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedQuarter('ACTIVITY');
                          if (selectedStudent) {
                            handleSelectStudent(selectedStudent, 'ACTIVITY', waiveLatePenalty, selectedActivityFeeId);
                          }
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all cursor-pointer ${selectedQuarter === 'ACTIVITY'
                          ? 'bg-purple-600 text-white border-purple-600 shadow-xs'
                          : 'bg-white text-purple-800 border-purple-200 hover:bg-purple-50'
                          }`}
                      >
                        Activity Fee (₹{Number(feeSummary?.activity_fee_due || 0).toLocaleString('en-IN')} Due)
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        {paymentMode === 'ONLINE' ? 'Online Amount Received (₹):' : 'Cash Received (₹):'}
                      </label>
                      <div className="relative">
                        <IndianRupee className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="number"
                          step="0.01"
                          placeholder="Amount"
                          value={cashAmount}
                          onChange={(e) => setCashAmount(e.target.value)}
                          required
                          className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-hidden"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Mobile Number
                      </label>
                      <div className="relative">
                        <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="tel"
                          placeholder="Enter mobile number (optional)"
                          value={additionalMobile}
                          onChange={(e) => {
                            setAdditionalMobile(e.target.value);
                            if (!additionalMobileTouched) setAdditionalMobileTouched(true);
                            if (showOtpModal || otpSession) {
                              setShowOtpModal(false);
                              setOtpSession(null);
                              setInputOtp('');
                            }
                          }}
                          onBlur={() => setAdditionalMobileTouched(true)}
                          className={`w-full pl-9 pr-3 py-2 bg-white border rounded-xl text-xs font-bold text-slate-900 outline-hidden ${additionalMobileTouched && !additionalMobileValidation.valid
                            ? 'border-rose-400'
                            : 'border-slate-200'
                            }`}
                        />
                      </div>
                      {additionalMobileTouched && !additionalMobileValidation.valid && (
                        <p className="text-[11px] text-rose-600 font-medium mt-1">
                          {additionalMobileValidation.error}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Payer
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          maxLength={60}
                          placeholder="Name of the person paying the fee"
                          value={payerName}
                          readOnly={Boolean(otpSession)}
                          disabled={Boolean(otpSession)}
                          onChange={(e) => {
                            setPayerName(e.target.value);
                            if (!payerNameTouched) setPayerNameTouched(true);
                          }}
                          onBlur={() => setPayerNameTouched(true)}
                          className={`w-full pl-9 pr-3 py-2 min-h-[44px] sm:min-h-0 bg-white border rounded-xl text-base sm:text-xs font-bold text-slate-900 outline-hidden disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed ${!payerNameValidation.valid
                            ? 'border-rose-400'
                            : 'border-slate-200'
                            }`}
                        />
                      </div>
                      {!payerNameValidation.valid && (
                        <p className="text-[11px] text-rose-600 font-medium mt-1">
                          {payerNameValidation.error}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Date
                      </label>
                      <div className="relative">
                        <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="date"
                          value={paymentDate}
                          min={`${(academicYear || '2026-2027').slice(0, 4)}-04-01`}
                          max={(() => {
                            const todayIst = getLocalDateString();
                            const startYr = parseInt((academicYear || '2026-2027').slice(0, 4), 10) || 2026;
                            const fyEnd = `${startYr + 1}-03-31`;
                            return todayIst < fyEnd ? todayIst : fyEnd;
                          })()}
                          title="Optional: leave empty to use today's date"
                          readOnly={Boolean(otpSession)}
                          disabled={Boolean(otpSession)}
                          onChange={(e) => setPaymentDate(e.target.value)}
                          className="w-full pl-9 pr-3 py-2 min-h-[44px] sm:min-h-0 bg-white border border-slate-200 rounded-xl text-base sm:text-xs font-bold text-slate-900 outline-hidden disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                        />
                      </div>
                    </div>
                  </div>
                  {livePaymentSplitText && (
                    <p className="text-[11px] font-medium text-emerald-800 bg-white/80 border border-emerald-200/80 rounded-lg px-2.5 py-1 tabular-nums">
                      {livePaymentSplitText}
                    </p>
                  )}

                  {/* Specific Event Selector when collecting Activity Fees */}
                  {selectedQuarter === 'ACTIVITY' && (feeSummary?.activity_fees?.items?.length || 0) > 0 && (
                    <div className="p-3 bg-purple-50/70 border border-purple-200 rounded-xl space-y-1.5">
                      <label className="block text-[11px] font-bold text-purple-900">
                        Select Specific Event / Activity to Collect:
                      </label>
                      <select
                        value={selectedActivityFeeId}
                        onChange={(e) => {
                          const actId = e.target.value;
                          setSelectedActivityFeeId(actId);
                          if (selectedStudent) {
                            handleSelectStudent(selectedStudent, 'ACTIVITY', waiveLatePenalty, actId);
                          }
                        }}
                        className="w-full px-3 py-2 bg-white border border-purple-200 rounded-xl text-xs font-bold text-purple-950 outline-hidden cursor-pointer"
                      >
                        <option value="">
                          All Pending Activity Events (₹{Number(feeSummary?.activity_fee_due || 0).toLocaleString('en-IN')} Total Due)
                        </option>
                        {feeSummary.activity_fees.items
                          .filter((act) => Number(act.due !== undefined ? act.due : act.amount) > 0)
                          .map((act) => (
                            <option key={act.activity_id || act.entry_number} value={act.activity_id || ''}>
                              {act.title} ({act.entry_number}) — ₹{Number(act.due !== undefined ? act.due : act.amount).toLocaleString('en-IN')} Due
                            </option>
                          ))}
                      </select>
                    </div>
                  )}

                  {annualFeeError && (
                    <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-[11px] font-semibold text-red-700 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{annualFeeError}</span>
                    </div>
                  )}

                  {/* Phase 2: 10% Upfront Annual Advance Payment Discount Card (Tuition Only) */}
                  {selectedQuarter !== 'ACTIVITY' && (
                    <div className="p-3 bg-amber-50/70 border border-amber-200/80 rounded-xl space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className={`flex items-center gap-2 select-none ${annualDiscountWindowOpen ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                          <input
                            type="checkbox"
                            checked={applyAnnualDiscount && annualDiscountWindowOpen}
                            disabled={!annualDiscountWindowOpen}
                            onChange={(e) => handleToggleAnnualDiscount(e.target.checked)}
                            className="w-4 h-4 text-emerald-600 rounded-sm border-slate-300 focus:ring-emerald-500 cursor-pointer disabled:cursor-not-allowed"
                          />
                          <span className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                            <span>Apply 10% Upfront Annual Advance Discount</span>
                          </span>
                        </label>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${annualDiscountWindowOpen ? 'bg-amber-200/80 text-amber-800' : 'bg-slate-200 text-slate-600'
                          }`}>
                          {annualDiscountWindowOpen ? '10% OFF' : 'WINDOW CLOSED'}
                        </span>
                      </div>
                      {!annualDiscountWindowOpen && (
                        <p className="text-[10px] text-slate-600 font-medium">
                          10% Annual Advance Discount {annualDiscountWindowMsg}.
                        </p>
                      )}

                      {applyAnnualDiscount && annualDiscountWindowOpen && (
                        <div className="pt-2 border-t border-amber-200/60 text-xs">
                          {loadingDiscount ? (
                            <div className="flex items-center gap-2 text-amber-700 py-1">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Calculating annual advance discount...</span>
                            </div>
                          ) : annualDiscountInfo ? (
                            <div className="space-y-1.5 text-[11px]">
                              <div className="flex justify-between text-slate-600">
                                <span>Annual Tuition Fee:</span>
                                <span className="font-semibold text-slate-900">
                                  ₹{Number(annualDiscountInfo.annual_tuition).toLocaleString('en-IN')}
                                </span>
                              </div>
                              {Number(annualDiscountInfo.already_paid) > 0 && (
                                <div className="flex justify-between text-slate-600">
                                  <span>Already Paid This Year:</span>
                                  <span className="font-semibold text-emerald-600">
                                    -₹{Number(annualDiscountInfo.already_paid).toLocaleString('en-IN')}
                                  </span>
                                </div>
                              )}
                              <div className="flex justify-between text-slate-600">
                                <span>Tuition Payable:</span>
                                <span className="font-semibold text-slate-900">
                                  ₹{Number(annualDiscountInfo.remaining_tuition || 0).toLocaleString('en-IN')}
                                </span>
                              </div>
                              <div className="flex justify-between text-amber-700 font-bold bg-amber-100/70 p-1.5 rounded-lg border border-amber-200">
                                <span className="flex items-center gap-1">
                                  <Tag className="w-3 h-3 text-amber-600" />
                                  <span>10% Upfront Advance Discount:</span>
                                </span>
                                <span>-₹{Number(annualDiscountInfo.discount_amount).toLocaleString('en-IN')}</span>
                              </div>
                              {!waiveLatePenalty && Number(annualDiscountInfo.total_penalty || 0) > 0 && (
                                <div className="flex justify-between text-red-700 font-semibold">
                                  <span>Late Penalties:</span>
                                  <span>+₹{Number(annualDiscountInfo.total_penalty).toLocaleString('en-IN')}</span>
                                </div>
                              )}
                              <div className="flex justify-between text-slate-900 font-black text-xs pt-1 border-t border-amber-200">
                                <span>Net Cash Payable by Parent:</span>
                                <span className="text-emerald-700">
                                  ₹{Number(waiveLatePenalty ? annualDiscountInfo.net_payable : (annualDiscountInfo.grand_total_with_penalty || annualDiscountInfo.net_payable)).toLocaleString('en-IN')}
                                </span>
                              </div>
                              <p className="text-[10px] text-amber-800 italic">
                                Full-year tuition will be cleared on the student's ledger with automated credit to Account 4090.
                              </p>
                            </div>
                          ) : null}
                        </div>
                      )}
                    </div>
                  )}

                  {!isReceiptReady && (
                    <p className="text-[11px] font-semibold text-rose-600">
                      {receiptError || 'Enter a receipt number to continue.'}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={initiatingSession || !isReceiptReady || Boolean(annualFeeError) || !cashAmount || Number(cashAmount) <= 0 || !isCashDenomValid}
                    className={`w-full py-2.5 min-h-[44px] sm:min-h-0 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center justify-center gap-2 transition-all cursor-pointer mt-1 ${paymentMode === 'ONLINE' ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                  >
                    {initiatingSession ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <KeyRound className="w-4 h-4" />
                        <span>
                          Send OTP to Parent WhatsApp &amp; Collect {paymentMode === 'ONLINE' ? 'Online Payment' : 'Cash'}
                        </span>
                      </>
                    )}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Tab 2: Quarter Due & Defaulters List ── */}
      {activeTab === 'defaulters' && (
        <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-5 shadow-xs">
          {/* Header & Controls */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-600" />
                <span>Quarter Due List</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Real-time ledger dues with automatic 10th-cutoff penalty tracking (₹100 for current overdue, ₹500 for prior quarters).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleClearCounterSection('defaulters')}
                disabled={clearingSection}
                className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                title="Delete posted quarterly dues & penalties only"
              >
                {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>Clear Quarterly Dues</span>
              </button>
              <button
                onClick={() => loadDefaulters(1)}
                disabled={loadingDefaulters && defaultersData.defaulters.length === 0}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${(loadingDefaulters && defaultersData.defaulters.length === 0) || isRefreshingDefaulters ? 'animate-spin text-emerald-600' : ''}`} />
                <span>{isRefreshingDefaulters ? 'Syncing...' : 'Refresh List'}</span>
              </button>
            </div>
          </div>

          {/* Metric Stats Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-[11px] font-semibold text-slate-500 block">Total Due Students</span>
              {loadingDefaulters && defaultersData.defaulters.length === 0 ? (
                <div className="h-6 w-16 bg-slate-200 animate-pulse rounded mt-1" />
              ) : (
                <span className="text-lg font-black text-slate-900 mt-0.5 block">{defaultersData.total_students}</span>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-red-50/70 border border-red-200">
              <span className="text-[11px] font-bold text-red-700 block">Overdue Students</span>
              {loadingDefaulters && defaultersData.defaulters.length === 0 ? (
                <div className="h-6 w-16 bg-red-200/60 animate-pulse rounded mt-1" />
              ) : (
                <span className="text-lg font-black text-red-900 mt-0.5 block">{defaultersData.overdue_students_count}</span>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-[11px] font-semibold text-slate-500 block">Outstanding Base Dues</span>
              {loadingDefaulters && defaultersData.defaulters.length === 0 ? (
                <div className="h-6 w-24 bg-slate-200 animate-pulse rounded mt-1" />
              ) : (
                <span className="text-lg font-black text-slate-900 mt-0.5 flex items-center">
                  <IndianRupee className="w-4 h-4 text-slate-400" />
                  <span>{Number(defaultersData.total_outstanding_dues).toLocaleString('en-IN')}</span>
                </span>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200">
              <span className="text-[11px] font-bold text-amber-800 block">Total Late Penalties</span>
              {loadingDefaulters && defaultersData.defaulters.length === 0 ? (
                <div className="h-6 w-24 bg-amber-200/60 animate-pulse rounded mt-1" />
              ) : (
                <span className="text-lg font-black text-amber-900 mt-0.5 flex items-center">
                  <IndianRupee className="w-4 h-4 text-amber-600" />
                  <span>{Number(defaultersData.total_penalties).toLocaleString('en-IN')}</span>
                </span>
              )}
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
            {/* Quarter Filter */}
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-xs font-bold text-slate-600">Quarter View:</span>
              <select
                value={defaulterQuarter}
                onChange={(e) => setDefaulterQuarter(e.target.value)}
                className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800 outline-hidden cursor-pointer"
              >
                <option value="TILL_NOW">Till Now Due (Commenced to Date) &bull; Default</option>
                <option value="ANNUAL">
                  Full Year Due (All Quarters Q1–Q4)
                </option>
                {isTransitionYear ? (
                  <>
                    <option value="Q3">Q3 (Oct - Dec) &bull; Portal Active (Cutoff 10-Nov)</option>
                    <option value="Q4">Q4 (Jan - Mar) &bull; Cutoff 10-Feb</option>
                    <option value="Q1">Q1 (Apr - Jun) &bull; Pre-Portal Legacy</option>
                    <option value="Q2">Q2 (Jul - Sep) &bull; Pre-Portal Legacy</option>
                  </>
                ) : (
                  <>
                    <option value="Q1">Q1 (Apr - Jun) &bull; Cutoff 10-May</option>
                    <option value="Q2">Q2 (Jul - Sep) &bull; Cutoff 10-Aug</option>
                    <option value="Q3">Q3 (Oct - Dec) &bull; Cutoff 10-Nov</option>
                    <option value="Q4">Q4 (Jan - Mar) &bull; Cutoff 10-Feb</option>
                  </>
                )}
              </select>
            </div>

            {/* Class Filter */}
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-xs font-bold text-slate-600">Class:</span>
              <select
                value={defaulterClassId}
                onChange={(e) => setDefaulterClassId(e.target.value)}
                className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-hidden cursor-pointer"
              >
                <option value="">All Classes</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.section ? `(${c.section})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search student or phone..."
                value={defaulterSearch}
                onChange={(e) => setDefaulterSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadDefaulters()}
                className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 focus:border-emerald-500 outline-hidden"
              />
            </div>

            {/* Only Late Overdue Toggle */}
            <label className="flex items-center gap-2 text-xs font-bold text-red-700 cursor-pointer shrink-0 select-none bg-white px-3 py-1.5 rounded-lg border border-red-200">
              <input
                type="checkbox"
                checked={onlyLate}
                onChange={(e) => setOnlyLate(e.target.checked)}
                className="accent-red-600 rounded"
              />
              <span>Only Overdue (Past Cutoff)</span>
            </label>
          </div>

          {/* Table */}
          {loadingDefaulters && defaultersData.defaulters.length === 0 ? (
            <div className="p-12 text-center text-slate-400 flex flex-col items-center justify-center gap-2">
              <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
              <p className="text-xs font-semibold">Loading student ledger balances...</p>
            </div>
          ) : defaultersData.defaulters.length === 0 ? (
            <div className="p-12 text-center border border-dashed border-slate-200 rounded-xl bg-slate-50/50">
              <CheckCircle className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
              <p className="text-xs font-bold text-slate-700">No Pending Dues Found</p>
              <p className="text-[11px] text-slate-400 mt-1">
                All students are clear of dues for the selected filter!
              </p>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">Student &amp; Class</th>
                      <th className="py-2.5 px-3">Parent Contact</th>
                      <th className="py-2.5 px-3">Quarter</th>
                      <th className="py-2.5 px-3 text-right">Base Due</th>
                      <th className="py-2.5 px-3 text-right">Late Penalty</th>
                      <th className="py-2.5 px-3 text-right">Total Payable</th>
                      <th className="py-2.5 px-3 text-center">Status</th>
                      <th className="py-2.5 px-3 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-[11px]">
                    {defaultersData.defaulters.map((d) => (
                      <tr key={d.student_id} className={`hover:bg-slate-50/80 transition-colors ${d.is_overdue ? 'bg-red-50/30' : ''}`}>
                        <td className="py-2.5 px-3 font-semibold text-slate-900">
                          <div>{d.student_name}</div>
                          <span className="text-[10px] font-normal text-slate-500">{d.class_name}</span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div>{d.parent_name || 'N/A'}</div>
                          <div className="text-[10px] font-mono text-slate-400">{d.whatsapp_number}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold text-slate-700">{d.quarter_name}</span>
                          {d.cutoff_date && (
                            <span className="block text-[9px] text-slate-400 font-normal">Cutoff: {d.cutoff_date}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900">
                          ₹{Number(d.base_due).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-amber-700 align-top">
                          {Number(d.late_penalty) > 0 ? (
                            <div className="max-w-[220px] ml-auto space-y-0.5">
                              <span className="block">+₹{Number(d.late_penalty).toLocaleString('en-IN')}</span>
                              {d.penalty_reason && (
                                <div className="font-sans text-[9px] font-normal text-amber-800 space-y-0.5 leading-snug">
                                  {String(d.penalty_reason)
                                    .split(' + ')
                                    .map((reasonPart, rIdx) => (
                                      <div key={rIdx} className="whitespace-normal">
                                        {reasonPart}
                                      </div>
                                    ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400 font-normal">₹0</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-black text-emerald-800 text-xs">
                          ₹{Number(d.total_payable).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${d.is_overdue ? 'bg-red-100 text-red-800 border border-red-200' : 'bg-amber-100 text-amber-800'
                            }`}>
                            {d.is_overdue ? '⚠️ OVERDUE' : '⏳ DUE'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => handleQuickCollect(d)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold shadow-xs transition-all cursor-pointer whitespace-nowrap"
                              title="Collect live cash with parent WhatsApp OTP"
                            >
                              Collect Cash
                            </button>
                            <button
                              onClick={() => handleOpenOfflineModal(d)}
                              className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-[10px] font-bold shadow-2xs transition-all cursor-pointer whitespace-nowrap flex items-center gap-1"
                              title="Student already paid offline in past (Record without OTP)"
                            >
                              <CheckCircle className="w-3 h-3 text-emerald-600" />
                              <span>Mark Paid</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination Controls */}
              {defaultersData.total_students > 0 && (
                <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-slate-500">
                    <span>
                      Showing <strong className="text-slate-800">{(defaulterPage - 1) * defaulterPageSize + 1}</strong> to{' '}
                      <strong className="text-slate-800">
                        {Math.min(defaulterPage * defaulterPageSize, defaultersData.total_students)}
                      </strong>{' '}
                      of <strong className="text-slate-800">{defaultersData.total_students}</strong> students
                    </span>
                    <span className="text-slate-300">|</span>
                    <div className="flex items-center gap-1.5">
                      <span>Per page:</span>
                      <select
                        value={defaulterPageSize}
                        onChange={(e) => {
                          const newSize = Number(e.target.value);
                          setDefaulterPageSize(newSize);
                          setDefaulterPage(1);
                          loadDefaulters(1, newSize);
                        }}
                        className="px-2 py-1 bg-white border border-slate-200 rounded-md font-semibold text-slate-700 outline-hidden cursor-pointer"
                      >
                        <option value="15">15</option>
                        <option value="25">25</option>
                        <option value="50">50</option>
                        <option value="100">100</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => {
                        if (defaulterPage > 1) {
                          const prev = defaulterPage - 1;
                          setDefaulterPage(prev);
                          loadDefaulters(prev, defaulterPageSize);
                        }
                      }}
                      disabled={defaulterPage <= 1 || loadingDefaulters}
                      className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white transition-all cursor-pointer"
                      title="Previous Page"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>

                    <span className="px-3 py-1 font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg">
                      Page {defaulterPage} of {defaulterTotalPages}
                    </span>

                    <button
                      onClick={() => {
                        if (defaulterPage < defaulterTotalPages) {
                          const next = defaulterPage + 1;
                          setDefaulterPage(next);
                          loadDefaulters(next, defaulterPageSize);
                        }
                      }}
                      disabled={defaulterPage >= defaulterTotalPages || loadingDefaulters}
                      className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white transition-all cursor-pointer"
                      title="Next Page"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ─── Tab 3: Student Fee Passbook (Ledger View) ───────────────────────── */}
      {activeTab === 'passbook' && (
        <div className="space-y-5">
          {/* Top Search & Filter Bar */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-emerald-600" />
                  <span>Student Fee Passbook &amp; Transaction Ledger</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Chronological bank-style record of all fee charges, cash payments, dates, receipt numbers, and running balance.
                </p>
              </div>

              {passbookData && (
                <div className="w-full sm:w-auto grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleClearCounterSection('passbook')}
                    disabled={clearingSection}
                    className="px-3 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                    title="Clear ledger transactions for this student only"
                  >
                    {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    <span>Clear Student Passbook</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerPortalPrint()}
                    className="px-3.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print Passbook</span>
                  </button>
                </div>
              )}
            </div>

            {/* Student Search & Select */}
            <form onSubmit={handleSearchPassbookStudents} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search student by name or mobile..."
                  value={passbookSearch}
                  onChange={(e) => setPassbookSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:bg-white focus:border-emerald-500 outline-hidden"
                />
              </div>

              <div className="w-full sm:w-56">
                <select
                  value={passbookClassId}
                  onChange={(e) => setPassbookClassId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 outline-hidden cursor-pointer"
                >
                  <option value="">All Classes</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.section ? `(${c.section})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={searchingPassbookStudents}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 shrink-0 transition-all cursor-pointer"
              >
                {searchingPassbookStudents ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                <span>Find Student</span>
              </button>
            </form>

            {/* Matching Search Results Selector (Only shown if multiple students match search query) */}
            {passbookStudents.length > 1 && (
              <div className="pt-2 border-t border-slate-100">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1.5">
                  Multiple matches found ({passbookStudents.length}). Select student to open passbook:
                </span>
                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                  {passbookStudents.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => handleLoadPassbook(st)}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2 border bg-white hover:bg-slate-50 text-slate-700 border-slate-200 transition-all cursor-pointer shadow-2xs"
                    >
                      <User className="w-3 h-3" />
                      <span>{st.student_name}</span>
                      <span className="text-[10px] opacity-75">({st.class_name || 'Class'})</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Passbook Content */}
          {loadingPassbook ? (
            <div className="p-16 bg-white rounded-2xl border border-slate-200/90 text-center flex flex-col items-center justify-center text-slate-400 gap-2">
              <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
              <p className="text-xs font-semibold">Generating chronological bank passbook ledger...</p>
            </div>
          ) : !passbookStudent ? (
            <div className="p-16 bg-white rounded-2xl border border-slate-200/90 text-center flex flex-col items-center justify-center">
              <BookOpen className="w-12 h-12 text-slate-300 mb-2" />
              <h3 className="text-sm font-bold text-slate-700">No Student Selected</h3>
              <p className="text-xs text-slate-400 max-w-sm mt-1">
                Search and select a student above to inspect on which day they paid, how much amount was collected, and their running ledger balance.
              </p>
            </div>
          ) : passbookData ? (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-xs space-y-5">
              {/* Passbook Header Card */}
              <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-50 via-teal-50 to-slate-50 border border-emerald-200/80 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider bg-emerald-600 text-white">
                      Official Passbook
                    </span>
                    <h2 className="text-base font-black text-slate-900">{passbookData.student.student_name}</h2>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-white text-emerald-800 border border-emerald-200">
                      Class: {passbookData.student.class_name}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    Parent: <strong className="text-slate-800">{passbookData.student.parent_name}</strong> &bull; WhatsApp: <strong className="text-slate-800">{passbookData.student.whatsapp_number}</strong>
                  </p>
                </div>

                {/* Net Due Balance Highlight */}
                <div className="text-left sm:text-right shrink-0">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block">
                    Till Now Due Balance
                  </span>
                  <span className="text-xl font-black text-slate-900 flex items-center sm:justify-end">
                    <IndianRupee className="w-5 h-5 text-emerald-600" />
                    <span>{Number(passbookData.summary.net_outstanding_due).toLocaleString('en-IN')}</span>
                  </span>
                  {passbookData.summary.annual_outstanding_due && (
                    <span className="text-[10px] text-slate-500 font-semibold block mt-0.5">
                      Full Year Dues: ₹{Number(passbookData.summary.annual_outstanding_due).toLocaleString('en-IN')}
                    </span>
                  )}
                </div>
              </div>

              {/* 4 Summary Metrics Badges */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold text-slate-500 uppercase block">Total Fees Billed</span>
                    {passbookData.summary.annual_total_billed && (
                      <span className="text-[9px] text-slate-400 font-semibold" title="Annual Total Billed">
                        Year: ₹{Number(passbookData.summary.annual_total_billed).toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                  <span className="text-base font-black text-slate-900 flex items-center mt-0.5">
                    <IndianRupee className="w-3.5 h-3.5 text-slate-400" />
                    <span>{Number(passbookData.summary.total_billed).toLocaleString('en-IN')}</span>
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5 font-medium">Commenced to date</span>
                </div>

                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <span className="text-[10px] font-bold text-emerald-800 uppercase block">Total Cash Paid</span>
                  <span className="text-base font-black text-emerald-900 flex items-center mt-0.5">
                    <IndianRupee className="w-3.5 h-3.5 text-emerald-600" />
                    <span>{Number(passbookData.summary.total_paid).toLocaleString('en-IN')}</span>
                  </span>
                  <span className="text-[10px] text-emerald-700 block mt-0.5 font-medium">Verified receipts</span>
                </div>

                <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                  <span className="text-[10px] font-bold text-amber-800 uppercase block">Late Penalties</span>
                  <span className="text-base font-black text-amber-900 flex items-center mt-0.5">
                    <IndianRupee className="w-3.5 h-3.5 text-amber-600" />
                    <span>{Number(passbookData.summary.total_penalty).toLocaleString('en-IN')}</span>
                  </span>
                  <span className="text-[10px] text-amber-700 block mt-0.5 font-medium">Charged penalties</span>
                </div>

                <div className="p-3 rounded-xl bg-red-50/70 border border-red-200">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold text-red-800 uppercase block">Till Now Due</span>
                    {passbookData.summary.annual_outstanding_due && (
                      <span className="text-[9px] text-red-500 font-semibold" title="Full Year Total Due">
                        Year: ₹{Number(passbookData.summary.annual_outstanding_due).toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                  <span className="text-base font-black text-red-900 flex items-center mt-0.5">
                    <IndianRupee className="w-3.5 h-3.5 text-red-600" />
                    <span>{Number(passbookData.summary.net_outstanding_due).toLocaleString('en-IN')}</span>
                  </span>
                  <span className="text-[10px] text-red-700 block mt-0.5 font-medium">Active ledger balance</span>
                </div>
              </div>

              {/* Passbook Table */}
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-800 text-white flex items-center justify-between text-xs font-bold">
                  <span className="flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Official Passbook Statement &bull; Academic Year {passbookData.summary.academic_year}</span>
                  </span>
                  <span className="text-[10px] font-normal text-slate-300">
                    {passbookData.passbook_entries.length} Transaction{passbookData.passbook_entries.length !== 1 ? 's' : ''} Recorded
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase font-bold text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Date &amp; Time (IST)</th>
                        <th className="py-2.5 px-3">Particulars / Narration</th>
                        <th className="py-2.5 px-3">Ref / Receipt No.</th>
                        <th className="py-2.5 px-3 text-center">Type</th>
                        <th className="py-2.5 px-3 text-right">Debit (Fee ₹)</th>
                        <th className="py-2.5 px-3 text-right">Credit (Paid ₹)</th>
                        <th className="py-2.5 px-3 text-right">Balance Due (₹)</th>
                        <th className="py-2.5 px-3">Mode &amp; Operator</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-[11px]">
                      {passbookData.passbook_entries.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-8 text-center text-slate-400">
                            No transactions recorded yet for this student.
                          </td>
                        </tr>
                      ) : (
                        passbookData.passbook_entries.map((entry, idx) => (
                          <tr
                            key={idx}
                            className={
                              entry.type === 'PAYMENT'
                                ? 'bg-emerald-50/30 hover:bg-emerald-50/60'
                                : entry.type === 'PENALTY'
                                  ? 'bg-amber-50/30 hover:bg-amber-50/60'
                                  : entry.type === 'ACTIVITY_FEE'
                                    ? 'bg-purple-50/30 hover:bg-purple-50/60'
                                    : 'hover:bg-slate-50'
                            }
                          >
                            <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">
                              {entry.date}
                              <span className="block text-[10px] text-slate-400 font-normal">{entry.time}</span>
                            </td>
                            <td className="py-2.5 px-3 font-medium text-slate-800">
                              {entry.particulars}
                              <span className="block text-[10px] text-slate-400 font-normal">
                                Quarter: {entry.quarter} &bull; Status: {entry.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                              {entry.reference_no}
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold ${entry.type === 'PAYMENT'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : entry.type === 'PENALTY'
                                    ? 'bg-amber-100 text-amber-800'
                                    : entry.type === 'ACTIVITY_FEE'
                                      ? 'bg-purple-100 text-purple-800'
                                      : 'bg-blue-100 text-blue-800'
                                  }`}
                              >
                                {entry.type}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-800 whitespace-nowrap">
                              {Number(entry.debit) > 0 ? `₹${Number(entry.debit).toLocaleString('en-IN')}` : '-'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                              {Number(entry.credit) > 0 ? `+₹${Number(entry.credit).toLocaleString('en-IN')}` : '-'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-black text-slate-900 whitespace-nowrap">
                              ₹{Number(entry.running_balance).toLocaleString('en-IN')}
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                              <span className="font-semibold text-slate-800 block">{entry.payment_mode}</span>
                              {entry.type === 'PAYMENT' && (entry.is_online || String(entry.payment_mode || '').toLowerCase().includes('online')) && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedOnlineNoteEntry(entry)}
                                  className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-bold cursor-pointer transition-colors"
                                >
                                  <FileText className="w-2.5 h-2.5" />
                                  <span>Note</span>
                                </button>
                              )}
                              <span className="text-[10px] text-slate-400 block mt-0.5">{entry.handled_by}</span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* ─── Modal 1: OTP Entry Popup ───────────────────────────────────────── */}
      {showOtpModal && otpSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-emerald-50/60">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Verify Parent WhatsApp OTP</h3>
                  <p className="text-[10px] text-slate-500">Security check against counter fraud</p>
                </div>
              </div>
              <button
                onClick={() => {
                  setShowOtpModal(false);
                  setOtpSession(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleVerifyOtpAndCollect} className="p-5 space-y-4">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-1">
                <span
                  className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${(otpSession.payment_mode || paymentMode) === 'ONLINE'
                    ? 'bg-indigo-100 text-indigo-800'
                    : 'bg-emerald-100 text-emerald-800'
                    }`}
                >
                  {(otpSession.payment_mode || paymentMode) === 'ONLINE' ? 'Online / UPI / Bank (1020)' : 'Cash at Counter (1010)'}
                </span>
                <span className="text-[11px] text-slate-500 block">
                  {(otpSession.payment_mode || paymentMode) === 'ONLINE' ? 'Online Amount to Confirm:' : 'Cash Amount to Collect:'}
                </span>
                <span className="text-xl font-black text-slate-900 block">₹{Number(otpSession.amount).toLocaleString('en-IN')}</span>
                <p className="text-[11px] text-slate-600 mt-1">
                  Receipt No: <strong className="font-mono">{receiptNumber}</strong> &bull; Sent to parent: <strong>{otpSession.parent_phone_masked}</strong>
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 text-center mb-2">
                  Enter 6-Digit OTP Spoken by Parent:
                </label>
                <input
                  type="text"
                  maxLength={6}
                  placeholder="000000"
                  value={inputOtp}
                  onChange={(e) => setInputOtp(e.target.value.replace(/\D/g, ''))}
                  autoFocus
                  required
                  className="w-full text-center text-2xl font-mono font-black tracking-widest py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:bg-white focus:border-emerald-600 outline-hidden"
                />
              </div>

              <div className="flex items-center justify-between text-xs text-slate-500 font-semibold px-1">
                <span className="flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  Expires in: {Math.floor(countdown / 60)}:{(countdown % 60).toString().padStart(2, '0')}
                </span>

                <button
                  type="button"
                  onClick={handleInitiateCashPayment}
                  className="text-emerald-700 hover:underline cursor-pointer flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Resend OTP</span>
                </button>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={verifyingOtp || inputOtp.length !== 6 || !isReceiptReady}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                >
                  {verifyingOtp ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      <span>Verify OTP &amp; Save Receipt</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── Modal 2: Official Printable Receipt on Success ─────────────────── */}
      {verifiedReceipt && (() => {
        const hasCashDetails = verifiedReceipt.payment_mode !== 'ONLINE' && Boolean(verifiedReceipt.cash_denominations);
        const hasCashReturned = hasCashDetails && Number(verifiedReceipt.cash_denominations?.total_returned || 0) > 0;
        const rcpDisplay = buildFeeReceiptDisplay(verifiedReceipt, selectedStudent);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4">
            <div className={`bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-[calc(100vw-24px)] ${hasCashDetails ? 'sm:max-w-3xl' : 'sm:max-w-md'
              } max-h-[90dvh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150`}>
              <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-emerald-600 text-white shrink-0">
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-5 h-5" />
                  <h3 className="text-sm font-bold">Payment Verified &amp; Recorded</h3>
                </div>
                <button
                  onClick={() => setVerifiedReceipt(null)}
                  className="p-1.5 rounded-lg hover:bg-emerald-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="px-4 sm:px-5 py-4 space-y-3.5 text-center overflow-y-auto flex-1">
                <div className="flex items-center justify-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shadow-xs shrink-0">
                    <IndianRupee className="w-5 h-5" />
                  </div>
                  <div className="text-left">
                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block leading-tight">
                      {getReceiptSchoolName(verifiedReceipt)}
                    </span>
                    <h2 className="text-base font-black text-slate-900 font-mono leading-tight">{verifiedReceipt.receipt_number}</h2>
                  </div>
                </div>

                <div className={hasCashDetails && !hasCashReturned ? 'grid grid-cols-1 md:grid-cols-12 gap-4 text-left items-start' : 'space-y-3.5 text-left'}>
                  {/* Student & Payment Card */}
                  <div className={`${hasCashDetails && !hasCashReturned ? 'md:col-span-6' : ''} p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-2`}>
                    {hasCashDetails && (
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-700 pb-1 border-b border-slate-200">
                        Student &amp; Payment
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 shrink-0">Student Name:</span>
                      <span className="font-bold text-slate-900 text-right">{verifiedReceipt.student_name}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 shrink-0">SR No:</span>
                      <span className="font-mono font-semibold text-slate-800 text-right break-words">{rcpDisplay.srNo}</span>
                    </div>
                    {verifiedReceipt.whatsapp_number && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 shrink-0">Mobile No:</span>
                        <span className="font-mono font-semibold text-slate-800 text-right">{verifiedReceipt.whatsapp_number}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 shrink-0">Class:</span>
                      <span className="font-semibold text-slate-800 text-right">{getClassOnlyDisplay(verifiedReceipt)}</span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 shrink-0">Father&apos;s Name:</span>
                      <span className="font-semibold text-slate-800 text-right break-words">{getValidFatherName(verifiedReceipt)}</span>
                    </div>
                    {verifiedReceipt.payer_name && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 shrink-0">Payer:</span>
                        <span className="font-semibold text-slate-800 text-right break-words">{verifiedReceipt.payer_name}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 shrink-0">Fee Category:</span>
                      <span className="font-bold text-slate-800 text-right">{rcpDisplay.displayCategory}</span>
                    </div>
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-slate-500 shrink-0">Payment Mode:</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${verifiedReceipt.payment_mode === 'ONLINE'
                        ? 'bg-indigo-100 text-indigo-800'
                        : 'bg-emerald-100 text-emerald-800'
                        }`}>
                        {verifiedReceipt.payment_mode === 'ONLINE' ? 'ONLINE / UPI / BANK' : 'CASH AT COUNTER'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 shrink-0">Date:</span>
                      <span className="text-slate-700 font-medium">{verifiedReceipt.date}</span>
                    </div>

                    {/* Highlighted Fee Paid Box */}
                    <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wide text-emerald-900">Fee Paid</span>
                      <span className="text-base font-black font-mono text-emerald-700">
                        ₹{Number(verifiedReceipt.amount_paid).toLocaleString('en-IN')}
                      </span>
                    </div>

                    {verifiedReceipt.discount_amount && Number(verifiedReceipt.discount_amount) > 0 && (
                      <div className="flex justify-between text-[11px] text-amber-700 bg-amber-50 p-1.5 rounded-lg border border-amber-200">
                        <span className="font-semibold">10% Advance Discount:</span>
                        <span className="font-bold font-mono">-₹{Number(verifiedReceipt.discount_amount).toLocaleString('en-IN')}</span>
                      </div>
                    )}
                    {rcpDisplay.hasAllocation && (
                      <div className="pt-1.5 mt-1 border-t border-slate-200 space-y-1 text-[11px]">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                          Payment Allocation
                        </div>
                        {rcpDisplay.tuitionAllocRows.map((row, idx) => (
                          <div key={idx} className="flex justify-between text-slate-700">
                            <span>{formatAllocationLabel(row.label)}</span>
                            <span className="font-mono font-semibold text-slate-900">₹{Number(row.amount || 0).toLocaleString('en-IN')}</span>
                          </div>
                        ))}
                        {rcpDisplay.latePenaltyPaid > 0 && (
                          <div className="flex justify-between text-slate-700">
                            <span>Late Payment Paid</span>
                            <span className="font-mono font-semibold text-slate-900">
                              ₹{rcpDisplay.latePenaltyPaid.toLocaleString('en-IN')}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                    <div className="flex justify-between text-[11px] text-slate-600 pt-1 border-t border-slate-200/80">
                      <span>Late Payment Due:</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {rcpDisplay.latePenaltyDue !== null ? `₹${rcpDisplay.latePenaltyDue.toLocaleString('en-IN')}` : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <span>Total Tuition Due:</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {rcpDisplay.totalTuitionDue !== null ? `₹${rcpDisplay.totalTuitionDue.toLocaleString('en-IN')}` : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[11px] pt-1 border-t border-slate-200/80">
                      <span className="font-bold text-slate-800">Total Due:</span>
                      <span className="font-bold font-mono text-slate-900">
                        {rcpDisplay.totalDue !== null ? `₹${rcpDisplay.totalDue.toLocaleString('en-IN')}` : '—'}
                      </span>
                    </div>
                    {Number(verifiedReceipt.activity_due || 0) > 0 && (
                      <div className="flex justify-between text-[11px] text-purple-800">
                        <span className="font-semibold">Activity Fee Due (Separate):</span>
                        <span className="font-bold font-mono">₹{Number(verifiedReceipt.activity_due).toLocaleString('en-IN')}</span>
                      </div>
                    )}
                    {verifiedReceipt.note && (
                      <div className="flex justify-between gap-3 pt-1 border-t border-slate-200/70 text-[11px]">
                        <span className="text-slate-500 shrink-0 whitespace-nowrap">Add Reference:</span>
                        <span className="font-semibold text-slate-800 text-right break-words">{verifiedReceipt.note}</span>
                      </div>
                    )}
                  </div>

                  {/* Cash Details: Right side when no cash returned; Below (Received left, Returned right) when cash returned */}
                  {hasCashDetails && (
                    <div className={hasCashDetails && !hasCashReturned ? 'md:col-span-6' : ''}>
                      <CashDetailsTables receipt={verifiedReceipt} variant="modal" showSummary={false} />
                    </div>
                  )}
                </div>

                {hasCashDetails && <CashDetailsSummary receipt={verifiedReceipt} variant="modal" />}

                <p className="text-[11px] text-emerald-700 font-medium">
                  Receipt confirmation has been pushed to the parent's WhatsApp!
                </p>
              </div>

              <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => triggerIsolatedReceiptPrint('printable-receipt')}
                  className="flex-1 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print Receipt</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const st = selectedStudent;
                    setVerifiedReceipt(null);
                    setActiveTab('passbook');
                    handleLoadPassbook(st);
                  }}
                  className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Passbook</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVerifiedReceipt(null)}
                  className="px-4 py-2 border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ─── Modal 3: Record Past Offline Payment (No OTP) ────────────────────── */}
      {offlineModalStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-900 text-white">
              <div className="flex items-center gap-2">
                <CheckCircle className="w-5 h-5 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-bold">Record Past Offline Payment</h3>
                  <p className="text-[10px] text-slate-300">Direct ledger entry for students who already paid (No OTP)</p>
                </div>
              </div>
              <button
                onClick={() => setOfflineModalStudent(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitOfflinePayment} className="p-5 space-y-4">
              {/* Student Header */}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-slate-900">{offlineModalStudent.student_name}</h4>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                    {offlineModalStudent.class_name}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Parent: <strong className="text-slate-700">{offlineModalStudent.parent_name || 'N/A'}</strong> &bull; Phone: <strong className="text-slate-700">{offlineModalStudent.whatsapp_number}</strong>
                </p>
                <p className="text-[11px] text-slate-600 mt-1">
                  Quarter: <strong className="text-slate-800">{offlineModalStudent.quarter_name || offlineModalStudent.quarter || 'Q3'}</strong> &bull; Total Ledger Due: <strong className="text-slate-900">₹{Number(offlineModalStudent.total_payable || offlineModalStudent.base_due).toLocaleString('en-IN')}</strong>
                </p>
              </div>

              {/* Amount & Penalty Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Settlement Amount (₹):
                  </label>
                  <div className="relative">
                    <IndianRupee className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={offlineAmount}
                      onChange={(e) => setOfflineAmount(e.target.value)}
                      className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-emerald-600 outline-hidden"
                    />
                  </div>
                  <span className="text-[10px] text-slate-500 block mt-1">
                    {offlineWaivePenalty ? 'Base tuition fee only (No penalty)' : `Base fee + ₹${offlineModalStudent.late_penalty || 0} late penalty`}
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Late Fee Penalty:
                  </label>
                  <label className={`flex items-center justify-between p-2 rounded-xl border transition-all cursor-pointer select-none ${offlineWaivePenalty
                    ? 'bg-emerald-50/70 border-emerald-300 text-emerald-950'
                    : 'bg-amber-50/60 border-amber-300 text-amber-950'
                    }`}>
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={offlineWaivePenalty}
                        onChange={(e) => handleToggleOfflineWaive(e.target.checked)}
                        className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 border-slate-300 accent-emerald-600"
                      />
                      <div>
                        <span className="text-xs font-bold block leading-tight">Waive Late Fee</span>
                        <span className="text-[10px] opacity-75 block leading-tight mt-0.5">
                          {offlineWaivePenalty ? 'Penalty removed (₹0.00)' : `Penalty added (+₹${offlineModalStudent.late_penalty || 0})`}
                        </span>
                      </div>
                    </div>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${offlineWaivePenalty ? 'bg-emerald-200 text-emerald-900' : 'bg-amber-200 text-amber-900'
                      }`}>
                      {offlineWaivePenalty ? '₹0.00 Waived' : `+₹${offlineModalStudent.late_penalty || 0}`}
                    </span>
                  </label>
                </div>
              </div>

              {/* Date & Mode */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Actual Payment Date:
                  </label>
                  <input
                    type="date"
                    required
                    value={offlineDate}
                    onChange={(e) => handleOfflineDateChange(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:bg-white focus:border-emerald-600 outline-hidden"
                  />
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Recorded in ledger on this date
                  </span>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Payment Mode:
                  </label>
                  <select
                    value={offlinePaymentMode}
                    onChange={(e) => setOfflinePaymentMode(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-900 focus:bg-white focus:border-emerald-600 outline-hidden cursor-pointer"
                  >
                    <option value="CASH">Cash at Counter (1010)</option>
                    <option value="BANK">Bank Transfer / UPI (1020)</option>
                  </select>
                </div>
              </div>

              {/* Receipt / Voucher Number */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Offline Paper Receipt / Voucher # (Optional):
                </label>
                <input
                  type="text"
                  placeholder="e.g. REC-1025 or Diary Page 42"
                  value={offlineReceiptNo}
                  onChange={(e) => setOfflineReceiptNo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 focus:bg-white focus:border-emerald-600 outline-hidden"
                />
              </div>

              {/* Notice */}
              <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p>
                  This directly records the collection into the Double-Entry General Ledger and clears the student dues. <strong>No OTP is sent to the parent</strong>.
                </p>
              </div>

              {/* Buttons */}
              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setOfflineModalStudent(null)}
                  className="px-4 py-2 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={recordingOffline || !offlineAmount || Number(offlineAmount) <= 0}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  {recordingOffline ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      <span>Confirm &amp; Clear Due (No OTP)</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Online Payment Note Popup */}
      <OnlineNoteModal
        entry={selectedOnlineNoteEntry}
        onClose={() => setSelectedOnlineNoteEntry(null)}
      />

      {/* ─── Isolated 1-Page Print Portal (10.4 x 14.5 cm Slip) ─── */}
      {getPrintPortalContainer() && verifiedReceipt && createPortal(
        <FeeReceiptSlip receipt={verifiedReceipt} fallbackStudent={selectedStudent} id="printable-receipt" />,
        getPrintPortalContainer()
      )}

      {getPrintPortalContainer() && !verifiedReceipt && activeTab === 'passbook' && passbookData && createPortal(
        <div
          id="printable-passbook"
          className="text-slate-900 font-sans p-2 bg-white w-full"
          style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
        >
          <div className="flex items-start justify-between border-b border-slate-400 pb-2 mb-2">
            <div>
              <h2 className="text-sm font-black uppercase">Wonder World School, Firozabad — Student Fee Passbook</h2>
              <p className="text-[10px] text-slate-700 mt-0.5">
                Student: <strong>{passbookData.student.student_name}</strong> ({passbookData.student.class_name}) &bull; Parent: {passbookData.student.parent_name} &bull; Academic Year: {passbookData.summary.academic_year}
              </p>
            </div>
            <div className="text-right text-[10px]">
              <div>Tuition Due: <strong>₹{Number(passbookData.summary.net_outstanding_due || 0).toLocaleString('en-IN')}</strong></div>
              <div>Activity Due: <strong>₹{Number(passbookData.summary.activity_fees?.due || 0).toLocaleString('en-IN')}</strong></div>
            </div>
          </div>
          <table className="w-full text-left border-collapse text-[9px]">
            <thead>
              <tr className="border-y border-slate-400 bg-slate-100 uppercase">
                <th className="py-1 px-1.5">Date</th>
                <th className="py-1 px-1.5">Particulars</th>
                <th className="py-1 px-1.5">Ref #</th>
                <th className="py-1 px-1.5">Mode</th>
                <th className="py-1 px-1.5 text-right">Debit (₹)</th>
                <th className="py-1 px-1.5 text-right">Credit (₹)</th>
                <th className="py-1 px-1.5 text-right">Balance (₹)</th>
              </tr>
            </thead>
            <tbody>
              {passbookData.passbook_entries.map((entry, idx) => (
                <tr key={idx} className="border-b border-slate-200">
                  <td className="py-1 px-1.5 whitespace-nowrap">{entry.date}</td>
                  <td className="py-1 px-1.5">{entry.particulars}</td>
                  <td className="py-1 px-1.5 font-mono">{entry.reference_no}</td>
                  <td className="py-1 px-1.5">{entry.payment_mode}</td>
                  <td className="py-1 px-1.5 text-right font-mono">{Number(entry.debit) > 0 ? `₹${Number(entry.debit).toLocaleString('en-IN')}` : '-'}</td>
                  <td className="py-1 px-1.5 text-right font-mono">{Number(entry.credit) > 0 ? `₹${Number(entry.credit).toLocaleString('en-IN')}` : '-'}</td>
                  <td className="py-1 px-1.5 text-right font-mono font-bold">₹{Number(entry.running_balance).toLocaleString('en-IN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        getPrintPortalContainer()
      )}
    </div>
  );
}

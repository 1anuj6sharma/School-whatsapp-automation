import React, { useState, useEffect, useRef } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { ToastContainer } from './components/Toast';
import { useNotification } from './hooks/useNotification';
import { api, authStorage } from './services/api';

import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { SendMessagePage } from './pages/SendMessagePage';
import { StudentsPage } from './pages/StudentsPage';
import { ClassesPage } from './pages/ClassesPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { CampaignsPage } from './pages/CampaignsPage';
import { CampaignDetailPage } from './pages/CampaignDetailPage';
import { MessageLogsPage } from './pages/MessageLogsPage';
import { ComplaintsFeedbackPage } from './pages/ComplaintsFeedbackPage';
import { ParentInboxPage } from './pages/ParentInboxPage';
import { FeeManagementPage } from './pages/FeeManagementPage';
import { FeeCounterPage } from './pages/FeeCounterPage';
import { AccountsPage } from './pages/AccountsPage';
import { ActivityFeesPage } from './pages/ActivityFeesPage';
import { CashDrawerPage } from './pages/CashDrawerPage';
import { SettingsPage } from './pages/SettingsPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import MentorPaymentPage from './pages/mentor/MentorPaymentPage';
import MentorPassbookPage from './pages/mentor/MentorPassbookPage';
import { ReportsPage } from './pages/ReportsPage';
import { DatabaseBackupPage } from './pages/DatabaseBackupPage';
import { AcademicSessionProvider } from './context/AcademicSessionContext';

const SESSION_ENABLED_TABS = new Set([
  'fee-counter',
  'quarter-due-list',
  'student-passbook',
  'accounts',
  'fee-student-ledger',
  'fee-classes',
  'fee-students-mgmt',
  'fee-management',
  'activity-fees',
  'post-active-fees',
  'reports',
]);

const VALID_TABS = new Set([
  'dashboard',
  'inbox',
  'send-message',
  'complaints-feedback',
  'students',
  'classes',
  'templates',
  'campaigns',
  'campaign-detail',
  'logs',
  'settings',
  'accounts',
  'fee-counter',
  'cash-drawer',
  'quarter-due-list',
  'student-passbook',
  'fee-student-ledger',
  'fee-classes',
  'reports',
  'fee-students-mgmt',
  'fee-management',
  'activity-fees',
  'post-active-fees',
  'mentor-payment',
  'mentor-passbook',
  'database-backup',
]);

function parseRouteFromLocation() {
  try {
    const cleanPath = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
    if (cleanPath === '/' || cleanPath === '/dashboard') {
      return { tab: 'dashboard', campaignId: null };
    }
    if (cleanPath.startsWith('/campaign-detail/')) {
      const cid = cleanPath.slice('/campaign-detail/'.length).split('/')[0];
      if (cid) return { tab: 'campaign-detail', campaignId: cid };
    }
    const tabSlug = cleanPath.slice(1);
    if (VALID_TABS.has(tabSlug) && tabSlug !== 'campaign-detail') {
      return { tab: tabSlug, campaignId: null };
    }
  } catch {
    // Ignore location access errors
  }
  return { tab: 'dashboard', campaignId: null };
}

function getPathForRoute(tab, campaignId) {
  if (!tab || tab === 'dashboard') return '/';
  if (tab === 'campaign-detail' && campaignId) {
    return `/campaign-detail/${encodeURIComponent(campaignId)}`;
  }
  return `/${tab}`;
}

export function App() {
  const [initialRoute] = useState(() => parseRouteFromLocation());
  const isPopStateNavRef = useRef(false);
  const [currentUser, setCurrentUser] = useState(() => authStorage.getUser());
  const [isAuthenticated, setIsAuthenticated] = useState(() => Boolean(authStorage.getToken()));
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);

  const [activeTab, setActiveTab] = useState(initialRoute.tab);
  const [selectedCampaignId, setSelectedCampaignId] = useState(initialRoute.campaignId);
  const [selectedLogCampaignId, setSelectedLogCampaignId] = useState(null);
  const [selectedInboxContact, setSelectedInboxContact] = useState(null);
  const [sendWorkflow, setSendWorkflow] = useState('FEES');
  const [sendStudentIds, setSendStudentIds] = useState(null);
  const [sendClassIds, setSendClassIds] = useState(null);
  const [logsMountKey, setLogsMountKey] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [backupToken, setBackupToken] = useState('');
  const { toasts, addToast, removeToast } = useNotification();

  // Verify stored token on initial mount
  useEffect(() => {
    const checkSession = async () => {
      const token = authStorage.getToken();
      if (!token || authStorage.isSessionExpired()) {
        authStorage.clear();
        setIsAuthenticated(false);
        setCurrentUser(null);
        setIsCheckingAuth(false);
        return;
      }

      try {
        const data = await api.getMe();
        if (data.authenticated && data.user) {
          setIsAuthenticated(true);
          setCurrentUser(data.user);
          authStorage.setUser(data.user);
        } else {
          setIsAuthenticated(false);
          setCurrentUser(null);
          authStorage.clear();
        }
      } catch (err) {
        if (err?.status === 401 || authStorage.isSessionExpired()) {
          authStorage.clear();
          setIsAuthenticated(false);
          setCurrentUser(null);
        } else {
          const cachedUser = authStorage.getUser();
          if (cachedUser && token) {
            setIsAuthenticated(true);
            setCurrentUser(cachedUser);
          } else {
            setIsAuthenticated(false);
            setCurrentUser(null);
          }
        }
      } finally {
        setIsCheckingAuth(false);
      }
    };

    checkSession();

    const handleVisibilityOrInterval = () => {
      if (document.visibilityState === 'visible' && authStorage.getToken() && authStorage.isSessionExpired()) {
        authStorage.clear();
        setIsAuthenticated(false);
        setCurrentUser(null);
      }
    };
    const intervalId = setInterval(handleVisibilityOrInterval, 60 * 1000);
    document.addEventListener('visibilitychange', handleVisibilityOrInterval);
    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityOrInterval);
    };
  }, []);

  // Sync activeTab & campaignId to clean browser path URL (History API, no '#')
  useEffect(() => {
    try {
      const targetPath = getPathForRoute(activeTab, selectedCampaignId);
      const currentPath = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
      if (currentPath !== targetPath) {
        if (isPopStateNavRef.current) {
          isPopStateNavRef.current = false;
        } else {
          window.history.pushState({ tab: activeTab, campaignId: selectedCampaignId }, '', targetPath);
        }
      } else {
        isPopStateNavRef.current = false;
      }
    } catch {
      // Ignore history API errors
    }
  }, [activeTab, selectedCampaignId]);

  // Handle browser Back / Forward buttons cleanly
  useEffect(() => {
    const onPopState = () => {
      isPopStateNavRef.current = true;
      const next = parseRouteFromLocation();
      setActiveTab(next.tab);
      setSelectedCampaignId(next.campaignId);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleLoginSuccess = (user, token) => {
    setCurrentUser(user);
    setIsAuthenticated(true);
    setActiveTab('dashboard');
    setSelectedCampaignId(null);
    try {
      window.history.replaceState(null, '', '/');
    } catch {
      // Ignore history API errors
    }
  };

  const handleLogout = async () => {
    if (backupToken) {
      await api.lockBackupAccess(backupToken).catch(() => {});
      setBackupToken('');
    }
    await api.logout();
    setIsAuthenticated(false);
    setCurrentUser(null);
    setActiveTab('dashboard');
    setSelectedCampaignId(null);
    try {
      window.history.replaceState(null, '', '/');
    } catch {
      // Ignore history API errors
    }
    addToast({
      type: 'info',
      title: 'Logged Out',
      message: 'You have been signed out of your administrator session.',
    });
  };

  const handleNavigate = (tab, extra) => {
    if (tab === 'campaign-detail' && extra) {
      setSelectedCampaignId(extra);
      setActiveTab('campaign-detail');
    } else if (tab === 'logs') {
      setSelectedLogCampaignId(extra || null);
      setLogsMountKey((k) => k + 1);
      setActiveTab('logs');
    } else if (tab === 'inbox') {
      setSelectedInboxContact(extra || null);
      setActiveTab('inbox');
    } else if (tab === 'send-message') {
      if (typeof extra === 'string') {
        setSendWorkflow(extra);
        setSendStudentIds(null);
        setSendClassIds(null);
      } else if (extra?.workflow) {
        setSendWorkflow(extra.workflow);
        setSendStudentIds(extra.studentIds || null);
        setSendClassIds(extra.classIds || null);
      } else {
        setSendStudentIds(null);
        setSendClassIds(null);
      }
      setActiveTab('send-message');
    } else {
      if (tab !== 'logs') setSelectedLogCampaignId(null);
      setActiveTab(tab);
    }
  };

  const getPageTitle = () => {
    switch (activeTab) {
      case 'dashboard':
        return { title: 'Dashboard Overview', subtitle: 'Real-time overview of school messaging & broadcasts' };
      case 'inbox':
        return { title: 'Parent Inbox', subtitle: 'WhatsApp Web 2-way live chat and parent inquiry response hub' };
      case 'send-message':
        return { title: 'Broadcast Messaging', subtitle: 'Send individual Meta WhatsApp messages to whole classes' };
      case 'complaints-feedback':
        return { title: 'Complaints & Feedback', subtitle: 'WhatsApp parent and student submissions, feedback, and issue tracking' };
      case 'students':
        return { title: 'Students Directory', subtitle: 'Manage student phone records and WhatsApp consent' };
      case 'classes':
        return { title: 'Class Sections', subtitle: 'Organize academic classrooms and student rosters' };
      case 'templates':
        return { title: 'Meta WhatsApp Templates', subtitle: 'Approved template catalog for school communications' };
      case 'campaigns':
        return { title: 'Broadcast Campaigns', subtitle: 'Live status and history of classroom broadcasts' };
      case 'campaign-detail':
        return { title: `Campaign #${selectedCampaignId || ''}`, subtitle: 'Live message delivery breakdown' };
      case 'fee-counter':
        return { title: 'Cash & OTP Counter', subtitle: 'Anti-fraud OTP verification & live cash receipting' };
      case 'cash-drawer':
        return { title: 'Day-End Cash Drawer Closing', subtitle: 'Reconcile physical counter cash vs verified receipts with Principal sign-off' };
      case 'quarter-due-list':
        return { title: 'Quarter Due List & Defaulters', subtitle: 'Live quarterly fee dues, defaulters tracking & late fee cutoff' };
      case 'student-passbook':
        return { title: 'Student Fee Passbook', subtitle: 'Complete running ledger statement, payments & balance audit' };
      case 'accounts':
        return { title: 'Chart of Accounts (COA)', subtitle: 'Standard Chart of Accounts, General Ledger & Double-Entry Postings' };
      case 'fee-student-ledger':
        return { title: 'Fee Students Ledger Roster', subtitle: 'Individual sub-ledger receivables (1100-xxx) & live balances' };
      case 'fee-classes':
        return { title: 'Fee Classes Directory', subtitle: 'Official academic class sections and fee mappings' };
      case 'reports':
        return { title: 'Fee Receipt Reports', subtitle: 'Search, view & reprint saved student fee receipts' };
      case 'database-backup':
        return { title: 'Database Backup', subtitle: 'Superadmin-protected PostgreSQL backup management' };
      case 'fee-students-mgmt':
        return { title: 'Fee Students', subtitle: 'Manage fee students, Excel/CSV bulk import & sub-ledger accounts' };
      case 'fee-management':
        return { title: 'Fee Slabs & Schedulers', subtitle: 'Quarterly fee structures and billing automation' };
      case 'activity-fees':
        return { title: 'Activity & Event Fees', subtitle: 'Extracurricular and event charges with automated ledger posting' };
      case 'post-active-fees':
        return { title: 'Post All Active Fees', subtitle: 'Automated double-entry quarterly fee billing engine' };
      case 'mentor-payment':
        return { title: 'Mentor Payment', subtitle: 'Record mentor payments in Cash or Online / UPI with instant receipts' };
      case 'mentor-passbook':
        return { title: 'Mentor Passbook', subtitle: 'Complete mentor payment history, filters & A4 receipt reprint' };
      case 'logs':
        return { title: 'Delivery Audit Logs', subtitle: 'Granular logs and WhatsApp message receipts' };
      case 'settings':
        return { title: 'System Diagnostics & Testing', subtitle: 'Verify Meta Cloud API connectivity & send test messages' };
      default:
        return { title: 'School WhatsApp Automation', subtitle: 'Broadcast Suite' };
    }
  };

  // While checking initial authentication token
  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-emerald-500/30 border-t-emerald-500 rounded-full animate-spin"></div>
          <p className="text-xs text-slate-400 font-medium tracking-wide">Starting School WhatsApp...</p>
        </div>
      </div>
    );
  }

  // If not logged in, render LoginPage
  if (!isAuthenticated) {
    return (
      <>
        <LoginPage onLoginSuccess={handleLoginSuccess} showToast={addToast} />
        <ToastContainer toasts={toasts} onDismiss={removeToast} />
      </>
    );
  }

  const { title, subtitle } = getPageTitle();

  return (
    <AcademicSessionProvider showToast={addToast}>
    <div className="flex min-h-screen min-h-[100dvh] bg-slate-50 text-slate-900 selection:bg-emerald-500 selection:text-white font-sans">
      {/* Sidebar (Desktop Sticky + Mobile Drawer) */}
      <Sidebar
        activeTab={activeTab === 'campaign-detail' ? 'campaigns' : activeTab}
        setActiveTab={(tab) => {
          setSelectedCampaignId(null);
          if (tab === 'logs') {
            setLogsMountKey((k) => k + 1);
          }
          setActiveTab(tab);
        }}
        isOpen={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        currentUser={currentUser}
        onLogout={handleLogout}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 bg-slate-50">
        <Header
          title={title}
          subtitle={subtitle}
          onQuickSendClick={
            !['accounts', 'fee-counter', 'cash-drawer', 'quarter-due-list', 'student-passbook', 'fee-student-ledger', 'fee-classes', 'reports', 'fee-students-mgmt', 'fee-management', 'activity-fees', 'post-active-fees', 'database-backup'].includes(activeTab) && activeTab !== 'send-message'
              ? () => setActiveTab('send-message')
              : undefined
          }
          onMenuToggle={() => setMobileMenuOpen((prev) => !prev)}
          currentUser={currentUser}
          onLogout={handleLogout}
          showSessionControl={SESSION_ENABLED_TABS.has(activeTab)}
        />

        <main className="flex-1 p-3 sm:p-4 md:p-6 lg:p-8 max-w-7xl w-full mx-auto min-w-0">
          <ErrorBoundary key={activeTab}>
            {activeTab === 'dashboard' && <DashboardPage onNavigate={handleNavigate} />}
            {activeTab === 'inbox' && (
              <ParentInboxPage
                initialContact={selectedInboxContact}
                showToast={addToast}
              />
            )}
            {activeTab === 'cash-drawer' && (
              <CashDrawerPage showToast={addToast} />
            )}
            {activeTab === 'activity-fees' && (
              <ActivityFeesPage showToast={addToast} />
            )}
            {(activeTab === 'fee-counter' || activeTab === 'quarter-due-list' || activeTab === 'student-passbook') && (
              <FeeCounterPage
                key={activeTab}
                initialTab={activeTab === 'quarter-due-list' ? 'defaulters' : activeTab === 'student-passbook' ? 'passbook' : 'counter'}
                standaloneMode={true}
                showToast={addToast}
                onNavigate={handleNavigate}
              />
            )}
            {(activeTab === 'accounts' || activeTab === 'fee-student-ledger' || activeTab === 'fee-classes') && (
              <AccountsPage
                key={activeTab}
                initialSubTab={activeTab === 'fee-student-ledger' ? 'STUDENTS' : activeTab === 'fee-classes' ? 'CLASSES' : 'COA'}
                standaloneMode={true}
                showToast={addToast}
                onNavigate={handleNavigate}
              />
            )}
            {(activeTab === 'fee-management' || activeTab === 'fee-students-mgmt' || activeTab === 'post-active-fees') && (
              <FeeManagementPage
                key={activeTab}
                initialTab={activeTab === 'fee-students-mgmt' ? 'students' : activeTab === 'post-active-fees' ? 'billing' : 'slabs'}
                standaloneMode={true}
                showToast={addToast}
                onNavigate={handleNavigate}
              />
            )}
            {activeTab === 'reports' && <ReportsPage showToast={addToast} />}
            {activeTab === 'mentor-payment' && <MentorPaymentPage onNavigate={handleNavigate} />}
            {activeTab === 'mentor-passbook' && <MentorPassbookPage />}
            {activeTab === 'database-backup' && (
              <DatabaseBackupPage
                showToast={addToast}
                backupToken={backupToken}
                setBackupToken={setBackupToken}
              />
            )}
            {activeTab === 'send-message' && (
              <SendMessagePage
                key={`${sendWorkflow}-${(sendStudentIds || []).join(',')}-${(sendClassIds || []).join(',')}`}
                initialWorkflow={sendWorkflow}
                initialStudentIds={sendStudentIds}
                initialClassIds={sendClassIds}
                onNavigateToCampaign={(id) => handleNavigate('campaign-detail', id)}
                showToast={addToast}
              />
            )}
            {activeTab === 'complaints-feedback' && (
              <ComplaintsFeedbackPage
                showToast={addToast}
              />
            )}
            {activeTab === 'students' && (
              <StudentsPage
                onNavigateToSendMessage={(navData) => handleNavigate('send-message', navData)}
                showToast={addToast}
              />
            )}
            {activeTab === 'classes' && (
              <ClassesPage
                onNavigateToSendMessage={() => setActiveTab('send-message')}
                showToast={addToast}
              />
            )}
            {activeTab === 'templates' && (
              <TemplatesPage
                onNavigateToSend={() => setActiveTab('send-message')}
                showToast={addToast}
              />
            )}
            {activeTab === 'campaigns' && (
              <CampaignsPage
                onNavigateToDetail={(id) => handleNavigate('campaign-detail', id)}
                onNavigateToSend={() => setActiveTab('send-message')}
                onNavigateToLogsWithCampaign={(id) => handleNavigate('logs', id)}
                showToast={addToast}
              />
            )}
            {activeTab === 'campaign-detail' && selectedCampaignId && (
              <CampaignDetailPage
                campaignId={selectedCampaignId}
                onBack={() => setActiveTab('campaigns')}
                showToast={addToast}
              />
            )}
            {activeTab === 'logs' && (
              <MessageLogsPage
                key={`logs-${selectedLogCampaignId || 'all'}-${logsMountKey}`}
                initialCampaignId={selectedLogCampaignId}
                showToast={addToast}
              />
            )}
            {activeTab === 'settings' && <SettingsPage showToast={addToast} />}
          </ErrorBoundary>
        </main>
      </div>

      {/* Floating Notifications */}
      <ToastContainer toasts={toasts} onDismiss={removeToast} />
    </div>
    </AcademicSessionProvider>
  );
}

export default App;


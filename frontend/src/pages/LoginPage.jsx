import React, { useState, useEffect } from 'react';
import {
  MessageSquareShare,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  AlertCircle,
  ShieldCheck,
  ArrowLeft,
  RotateCw,
} from 'lucide-react';
import { api } from '../services/api';

export const LoginPage = ({ onLoginSuccess, showToast }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Email 2FA Step State
  const [twoFactorChallenge, setTwoFactorChallenge] = useState(null); // { challengeToken, maskedEmail }
  const [otpCode, setOtpCode] = useState('');
  const [resendingOtp, setResendingOtp] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setErrorMsg('Please enter both email and password.');
      return;
    }

    setLoading(true);
    setErrorMsg('');

    try {
      const data = await api.login(email.trim(), password.trim());
      if (data.requires_2fa && data.challenge_token) {
        setTwoFactorChallenge({
          challengeToken: data.challenge_token,
          maskedEmail: data.masked_email || email.trim(),
        });
        setOtpCode('');
        setResendCooldown(30);
        if (showToast) {
          showToast({
            type: 'success',
            title: 'Verification Code Sent',
            message: data.message || `Check ${data.masked_email || 'your email'} for the 6-digit code.`,
          });
        }
        return;
      }

      if (data.success && data.token) {
        if (showToast) {
          showToast({
            type: 'success',
            title: 'Welcome Back!',
            message: `Signed in as ${data.user?.name || 'Administrator'}.`,
          });
        }
        onLoginSuccess(data.user, data.token);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid credentials. Please verify your .env settings.';
      setErrorMsg(msg);
      if (showToast) {
        showToast({
          type: 'error',
          title: 'Authentication Failed',
          message: msg,
        });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleVerify2FA = async (e) => {
    e.preventDefault();
    if (!twoFactorChallenge?.challengeToken) return;
    const cleanOtp = otpCode.replace(/\D/g, '').trim();
    if (cleanOtp.length !== 6) {
      setErrorMsg('Please enter the 6-digit verification code sent to your email.');
      return;
    }

    setLoading(true);
    setErrorMsg('');
    try {
      const data = await api.verify2FA(twoFactorChallenge.challengeToken, cleanOtp);
      if (data.success && data.token) {
        if (showToast) {
          showToast({
            type: 'success',
            title: '2FA Verified',
            message: `Signed in as ${data.user?.name || 'Administrator'}.`,
          });
        }
        onLoginSuccess(data.user, data.token);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid or expired verification code.';
      setErrorMsg(msg);
      if (showToast) {
        showToast({
          type: 'error',
          title: 'Verification Failed',
          message: msg,
        });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResend2FA = async () => {
    if (!twoFactorChallenge?.challengeToken || resendingOtp || resendCooldown > 0) return;
    setResendingOtp(true);
    setErrorMsg('');
    try {
      const data = await api.resend2FA(twoFactorChallenge.challengeToken);
      if (data.challenge_token) {
        setTwoFactorChallenge({
          challengeToken: data.challenge_token,
          maskedEmail: data.masked_email || twoFactorChallenge.maskedEmail,
        });
        setOtpCode('');
        setResendCooldown(30);
        if (showToast) {
          showToast({
            type: 'success',
            title: 'New Code Sent',
            message: data.message || 'A fresh 6-digit code has been sent to your email.',
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not resend verification code.';
      setErrorMsg(msg);
    } finally {
      setResendingOtp(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-800 to-emerald-950 flex flex-col justify-center items-center p-4 sm:p-6 font-sans text-slate-100 selection:bg-emerald-500 selection:text-white relative overflow-hidden">
      {/* Ambient background glows */}
      <div className="absolute top-1/4 -left-20 w-96 h-96 bg-emerald-600/15 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute bottom-1/4 -right-20 w-96 h-96 bg-teal-500/10 rounded-full blur-3xl pointer-events-none"></div>

      <div className="w-full max-w-md space-y-6 relative z-10">
        {/* Brand Header */}
        <div className="text-center space-y-3">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-tr from-emerald-500 to-teal-400 text-white shadow-lg shadow-emerald-500/25 ring-4 ring-white/10">
            <MessageSquareShare className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
              School WhatsApp
            </h1>
            <p className="text-xs sm:text-sm font-medium text-emerald-300/90 mt-1">
              Cloud Broadcast &amp; Automation Suite
            </p>
          </div>
        </div>

        {/* Login Card */}
        <div className="bg-white/95 backdrop-blur-xl rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/40 border border-white/20 text-slate-900">
          <div className="mb-6 space-y-1">
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <span>{twoFactorChallenge ? 'Email Verification (2FA)' : 'Admin Access'}</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">
                {twoFactorChallenge ? 'Step 2 of 2' : 'Secure'}
              </span>
            </h2>
            <p className="text-xs text-slate-500">
              {twoFactorChallenge
                ? `Enter the 6-digit code sent to ${twoFactorChallenge.maskedEmail}.`
                : 'Sign in with your configured administrator credentials.'}
            </p>
          </div>

          {errorMsg && (
            <div className="mb-5 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5 animate-shake">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="font-medium leading-relaxed">{errorMsg}</div>
            </div>
          )}

          {twoFactorChallenge ? (
            <form onSubmit={handleVerify2FA} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">
                  6-Digit Verification Code
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-emerald-600">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    required
                    placeholder="000000"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50/80 hover:bg-white focus:bg-white border border-slate-300 focus:border-emerald-600 rounded-xl text-base font-mono font-bold tracking-[0.35em] text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all shadow-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || otpCode.length !== 6}
                className="w-full py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-emerald-700/20 transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                    <span>Verifying Code...</span>
                  </>
                ) : (
                  <>
                    <span>Verify &amp; Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <div className="flex items-center justify-between pt-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setTwoFactorChallenge(null);
                    setOtpCode('');
                    setErrorMsg('');
                  }}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 font-semibold cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>

                <button
                  type="button"
                  onClick={handleResend2FA}
                  disabled={resendingOtp || resendCooldown > 0}
                  className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-900 disabled:text-slate-400 font-bold cursor-pointer disabled:cursor-not-allowed"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${resendingOtp ? 'animate-spin' : ''}`} />
                  <span>
                    {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend Code'}
                  </span>
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
            {/* Email Field */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">
                Admin Email Address
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <Mail className="w-4 h-4" />
                </div>
                <input
                  type="email"
                  required
                  autoFocus
                  autoComplete="email"
                  placeholder="admin@school.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-10 pr-3.5 py-2.5 bg-slate-50/80 hover:bg-white focus:bg-white border border-slate-300 focus:border-emerald-600 rounded-xl text-xs sm:text-sm text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all shadow-xs"
                />
              </div>
            </div>

            {/* Password Field */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 block">
                Password
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  placeholder="••••••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-10 pr-10 py-2.5 bg-slate-50/80 hover:bg-white focus:bg-white border border-slate-300 focus:border-emerald-600 rounded-xl text-xs sm:text-sm text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all shadow-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 transition-colors"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Submit CTA */}
            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-emerald-700/20 transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {loading ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                  <span>Signing In...</span>
                </>
              ) : (
                <>
                  <span>Sign In to Dashboard</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
            </form>
          )}
        </div>

        {/* Footer info */}
        <p className="text-center text-xs text-slate-400/80">
          Protected School Messaging System &bull; InveroSoft
        </p>
      </div>
    </div>
  );
};

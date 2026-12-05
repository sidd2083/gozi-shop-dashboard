import React, { useState } from 'react';
import { Store, Lock, User, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { useShopAuth } from '../context/ShopAuthContext';

export const ShopLogin: React.FC = () => {
  const { loginWithShopId, authError } = useShopAuth();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginId.trim() || !password) {
      setError('Please enter your Shop Login ID and Password.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await loginWithShopId(loginId, password);
    } catch (err: any) {
      const code = err?.code || '';
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found'
      ) {
        setError('Invalid Shop Login ID or Password. Check for typos or spaces.');
      } else if (code === 'auth/operation-not-allowed') {
        setError(
          'Email/Password login is disabled in Firebase Console. Enable Email/Password in Authentication -> Sign-in method.'
        );
      } else if (code === 'permission-denied') {
        setError(
          'Firestore permission denied on shopAccounts. Deploy the updated firestore.rules in Firebase Console.'
        );
      } else if (code === 'auth/too-many-requests') {
        setError('Too many failed attempts. Please wait a moment and try again.');
      } else {
        setError(err?.message || 'Sign in failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = error || authError;

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 shadow-xl p-8 space-y-6">
        <div className="text-center space-y-2">
          <div className="w-14 h-14 rounded-2xl bg-[#25A689] text-white flex items-center justify-center mx-auto shadow-md shadow-emerald-600/20">
            <Store size={28} />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Gozi Partner Shop
          </h1>
          <p className="text-xs font-medium text-slate-500">
            Sign in with the Shop Login ID and password issued by Gozi Admin.
          </p>
        </div>

        {displayError && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700">
            <AlertCircle size={16} className="shrink-0 mt-0.5" />
            <span>{displayError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Shop Login ID
            </label>
            <div className="relative">
              <User size={16} className="absolute left-3.5 top-3 text-slate-400" />
              <input
                type="text"
                autoComplete="username"
                required
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                placeholder="e.g. hetauda_mart"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 text-sm font-medium text-slate-900 focus:outline-none focus:border-[#25A689]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-3 text-slate-400" />
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-200 text-sm font-medium text-slate-900 focus:outline-none focus:border-[#25A689]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-2.5 p-0.5 text-slate-400 hover:text-slate-700"
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-xl bg-[#25A689] hover:bg-[#1e8c73] text-white text-sm font-bold shadow-md shadow-emerald-600/20 disabled:opacity-60 transition-colors"
          >
            {submitting ? 'Signing in...' : 'Sign In to Shop Portal'}
          </button>
        </form>
      </div>
    </div>
  );
};

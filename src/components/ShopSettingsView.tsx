import React, { useState } from 'react';
import { Store, MapPin, Clock, Lock, Volume2, LogOut } from 'lucide-react';
import { useShopAuth } from '../context/ShopAuthContext';
import { Shop } from '../types';

interface ShopSettingsViewProps {
  shop: Shop;
  soundEnabled: boolean;
  onToggleSound: () => void;
}

export const ShopSettingsView: React.FC<ShopSettingsViewProps> = ({
  shop,
  soundEnabled,
  onToggleSound,
}) => {
  const { changePassword, logout } = useShopAuth();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwMessage, setPwMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      setPwMessage({ type: 'err', text: 'Password must be at least 6 characters.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwMessage({ type: 'err', text: 'Passwords do not match.' });
      return;
    }
    setSavingPw(true);
    setPwMessage(null);
    try {
      await changePassword(newPassword);
      setPwMessage({ type: 'ok', text: 'Password updated successfully.' });
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      setPwMessage({
        type: 'err',
        text: err?.message || 'Failed to update password. Please sign out and back in first.',
      });
    } finally {
      setSavingPw(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-5">
      <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-[#25A689] flex items-center justify-center">
            <Store size={22} />
          </div>
          <div>
            <h3 className="text-base font-black text-slate-900">{shop.name}</h3>
            <p className="text-xs text-slate-500">
              Login ID: <span className="font-mono font-bold">{shop.loginId || shop.id}</span> •{' '}
              Owner: {shop.ownerName}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-100">
          <div className="flex items-center gap-2 text-slate-700">
            <MapPin size={14} className="text-[#F26A1B]" />
            <span>
              {shop.address} ({shop.operationalZone || 'Hetauda'})
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <Clock size={14} className="text-slate-400" />
            <span>
              Hours: {shop.openTime} - {shop.closeTime} • Avg Prep: {shop.prepTimeMinutes || 10} min
            </span>
          </div>
        </div>
      </div>

      <div className="bg-white p-6 rounded-2xl border border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Volume2 size={20} className="text-[#25A689]" />
          <div>
            <p className="text-sm font-black text-slate-900">Incoming Order Buzzer (10s)</p>
            <p className="text-xs text-slate-500">
              Plays a 10-second alert when new orders arrive. Preference is saved automatically.
            </p>
          </div>
        </div>
        <button
          onClick={onToggleSound}
          className={`px-4 py-2 rounded-xl text-xs font-black ${
            soundEnabled ? 'bg-[#25A689] text-white' : 'bg-slate-200 text-slate-700'
          }`}
        >
          {soundEnabled ? 'SOUND ON' : 'SOUND OFF'}
        </button>
      </div>

      <form
        onSubmit={handlePasswordChange}
        className="bg-white p-6 rounded-2xl border border-slate-200 space-y-4"
      >
        <div className="flex items-center gap-2">
          <Lock size={16} className="text-slate-700" />
          <h3 className="text-sm font-black text-slate-900">Change Shop Password</h3>
        </div>

        {pwMessage && (
          <div
            className={`p-3 rounded-xl text-xs font-bold ${
              pwMessage.type === 'ok'
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-red-50 text-red-700 border border-red-200'
            }`}
          >
            {pwMessage.text}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <input
            type="password"
            placeholder="New password (min 6 chars)"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
          <input
            type="password"
            placeholder="Confirm new password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
        </div>

        <div className="flex items-center justify-between pt-2">
          <button
            type="submit"
            disabled={savingPw}
            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold disabled:opacity-60"
          >
            {savingPw ? 'Updating...' : 'Update Password'}
          </button>

          <button
            type="button"
            onClick={logout}
            className="px-4 py-2 rounded-xl bg-red-50 text-red-700 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <LogOut size={14} />
            Sign Out
          </button>
        </div>
      </form>
    </div>
  );
};

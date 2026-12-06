import React, { useEffect, useRef, useState } from 'react';
import {
  ShoppingBag,
  Package,
  DollarSign,
  Clock,
  Settings,
  Volume2,
  VolumeX,
  Power,
  Bell,
  LogOut,
  Menu,
  X,
  Store,
} from 'lucide-react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db, isFirebaseConfigured, missingFirebaseEnvKeys } from './lib/firebase';
import {
  playTenSecondBuzzer,
  stopTenSecondBuzzer,
  unlockBuzzerAudio,
} from './lib/buzzer';
import { evaluateShopAvailability } from './lib/orderStateMachine';
import { formatRs } from './lib/numberUtils';
import { ShopAuthProvider, useShopAuth } from './context/ShopAuthContext';
import { toggleAcceptingOrders } from './services/shopService';
import { ShopLogin } from './components/ShopLogin';
import { ShopOrdersView } from './components/ShopOrdersView';
import { ShopInventoryView } from './components/ShopInventoryView';
import { ShopFinanceView } from './components/ShopFinanceView';
import { ShopHistoryView } from './components/ShopHistoryView';
import { ShopSettingsView } from './components/ShopSettingsView';
import { Product, ShopLedgerEntry, SubOrder } from './types';

type NavTab = 'orders' | 'inventory' | 'finance' | 'history' | 'settings';

const SOUND_PREF_KEY = 'gozi_shop_sound_enabled';

const ShopDashboardShell: React.FC = () => {
  const { user, shop, loading, logout } = useShopAuth();
  const [activeTab, setActiveTab] = useState<NavTab>('orders');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [subOrders, setSubOrders] = useState<SubOrder[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [ledgerEntries, setLedgerEntries] = useState<ShopLedgerEntry[]>([]);
  const [togglingAccepting, setTogglingAccepting] = useState(false);

  // Sound preference persisted in localStorage
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(SOUND_PREF_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [incomingQueue, setIncomingQueue] = useState<SubOrder[]>([]);
  const [listenerError, setListenerError] = useState<string | null>(null);

  // Keep soundEnabled in a ref so toggling sound never tears down Firestore listeners
  const soundEnabledRef = useRef(soundEnabled);
  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  // Track seen order IDs to prevent duplicate buzzer on repeated Firestore updates
  const seenOrderIdsRef = useRef<Set<string>>(new Set());
  const initialSnapshotRef = useRef(true);

  useEffect(() => {
    if (!shop?.id) return;
    initialSnapshotRef.current = true;
    seenOrderIdsRef.current.clear();
    setListenerError(null);

    const qOrders = query(
      collection(db, 'subOrders'),
      where('shopId', '==', shop.id)
    );
    const unsubOrders = onSnapshot(
      qOrders,
      async (snap) => {
        setListenerError(null);
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SubOrder, 'id'>),
        })) as SubOrder[];
        setSubOrders(list);

        const newlyArrived: SubOrder[] = [];
        for (const ord of list) {
          if (
            !initialSnapshotRef.current &&
            ord.status === 'PENDING_ACCEPTANCE' &&
            !seenOrderIdsRef.current.has(ord.id)
          ) {
            newlyArrived.push(ord);
          }
          seenOrderIdsRef.current.add(ord.id);
        }

        if (newlyArrived.length > 0) {
          setIncomingQueue((prev) => {
            const existingIds = new Set(prev.map((p) => p.id));
            return [...newlyArrived.filter((n) => !existingIds.has(n.id)), ...prev];
          });
          if (soundEnabledRef.current) {
            const played = await playTenSecondBuzzer();
            if (!played) setAutoplayBlocked(true);
          }
        } else if (initialSnapshotRef.current) {
          // On initial mount, surface any pending orders in the incoming banner without false-buzzing
          const waiting = list.filter((o) => o.status === 'PENDING_ACCEPTANCE');
          if (waiting.length > 0) {
            setIncomingQueue(waiting);
          }
        }

        initialSnapshotRef.current = false;
      },
      (err) => {
        console.error('[ShopDashboard] subOrders listener error:', err);
        setListenerError(
          err?.code === 'permission-denied'
            ? 'Permission denied reading shop orders. Check Firestore rules and shopAccounts mapping.'
            : err?.message || 'Lost connection to live orders stream. Retrying...'
        );
      }
    );

    const unsubProducts = onSnapshot(
      collection(db, 'products'),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Product, 'id'>),
        })) as Product[];
        setProducts(list);
      },
      (err) => {
        console.warn('[ShopDashboard] products listener error:', err);
      }
    );

    const qLedger = query(
      collection(db, 'shopLedger'),
      where('shopId', '==', shop.id)
    );
    const unsubLedger = onSnapshot(
      qLedger,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ShopLedgerEntry, 'id'>),
        })) as ShopLedgerEntry[];
        setLedgerEntries(list);
      },
      (err) => {
        console.warn('[ShopDashboard] shopLedger listener error:', err);
      }
    );

    return () => {
      unsubOrders();
      unsubProducts();
      unsubLedger();
      stopTenSecondBuzzer();
    };
  }, [shop?.id]);

  const handleToggleSound = async () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    try {
      localStorage.setItem(SOUND_PREF_KEY, String(next));
    } catch {}
    if (next) {
      const ok = await unlockBuzzerAudio();
      setAutoplayBlocked(!ok);
    } else {
      stopTenSecondBuzzer();
    }
  };

  const handleEnableSoundInteraction = async () => {
    const ok = await unlockBuzzerAudio();
    if (ok) {
      setAutoplayBlocked(false);
      if (incomingQueue.length > 0 && soundEnabled) {
        await playTenSecondBuzzer();
      }
    }
  };

  const handleToggleAccepting = async () => {
    if (!shop) return;
    setTogglingAccepting(true);
    try {
      const current = shop.isAcceptingOrders !== false;
      await toggleAcceptingOrders(shop.id, !current);
    } finally {
      setTogglingAccepting(false);
    }
  };

  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-red-200 p-6 space-y-2 text-center">
          <p className="text-sm font-black text-red-700">Firebase Configuration Missing</p>
          <p className="text-xs text-slate-600">
            Configure <code className="font-mono">.env.local</code> with:{' '}
            {missingFirebaseEnvKeys.join(', ')}
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 border-4 border-emerald-200 border-t-[#25A689] rounded-full animate-spin mx-auto" />
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
            Loading Shop Portal...
          </p>
        </div>
      </div>
    );
  }

  if (!user || !shop) {
    return <ShopLogin />;
  }

  const newOrdersCount = subOrders.filter((o) => o.status === 'PENDING_ACCEPTANCE').length;
  const isAccepting = shop.isAcceptingOrders !== false;
  const availability = evaluateShopAvailability(shop);
  const isOnline = availability.eligible;

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode }> = [
    { id: 'orders', label: 'Orders', icon: <ShoppingBag size={18} /> },
    { id: 'inventory', label: 'Inventory', icon: <Package size={18} /> },
    { id: 'finance', label: 'Finance', icon: <DollarSign size={18} /> },
    { id: 'history', label: 'Order History', icon: <Clock size={18} /> },
    { id: 'settings', label: 'Settings', icon: <Settings size={18} /> },
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed z-50 top-0 left-0 h-full w-64 bg-white border-r border-slate-200 flex flex-col transition-transform lg:translate-x-0 lg:static ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="p-5 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#25A689] text-white flex items-center justify-center shrink-0">
              <Store size={20} />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-black text-slate-900 truncate">{shop.name}</p>
              <p className="text-[11px] font-semibold text-slate-500 truncate">
                {shop.shopNumber || shop.loginId}
              </p>
            </div>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="p-1 rounded-lg lg:hidden text-slate-400"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                setActiveTab(item.id);
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-colors ${
                activeTab === item.id
                  ? 'bg-[#25A689] text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.id === 'orders' && newOrdersCount > 0 && (
                <span
                  className={`ml-auto px-2 py-0.5 rounded-full text-[10px] font-black ${
                    activeTab === 'orders'
                      ? 'bg-white text-[#25A689]'
                      : 'bg-[#F26A1B] text-white animate-pulse'
                  }`}
                >
                  {newOrdersCount}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-100">
          <button
            onClick={logout}
            className="w-full py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-red-50 hover:text-red-700 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
          >
            <LogOut size={15} />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="p-2 rounded-xl hover:bg-slate-100 lg:hidden"
            >
              <Menu size={18} />
            </button>
            <div>
              <h1 className="text-base font-black text-slate-900">{shop.name}</h1>
              <div className="flex items-center gap-1.5 text-[11px] font-bold">
                <span
                  className={`w-2 h-2 rounded-full ${
                    isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'
                  }`}
                />
                <span className={isOnline ? 'text-emerald-700' : 'text-red-600'}>
                  {isOnline
                    ? 'Online — Live on Gozi'
                    : `Offline — ${availability.reason || 'Excluded from New Orders'}`}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {autoplayBlocked && (
              <button
                onClick={handleEnableSoundInteraction}
                className="px-3 py-1.5 rounded-xl bg-[#F26A1B] text-white text-xs font-black inline-flex items-center gap-1.5 animate-pulse"
              >
                <Bell size={14} />
                Enable Order Sound
              </button>
            )}

            <button
              onClick={handleToggleSound}
              className={`px-3 py-2 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 ${
                soundEnabled
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
              <span>Sound {soundEnabled ? 'ON' : 'OFF'}</span>
            </button>

            <button
              disabled={togglingAccepting}
              onClick={handleToggleAccepting}
              className={`px-3.5 py-2 rounded-xl text-xs font-black inline-flex items-center gap-1.5 transition-colors ${
                isAccepting
                  ? 'bg-[#25A689] text-white hover:bg-[#1e8c73]'
                  : 'bg-red-600 text-white hover:bg-red-700'
              }`}
            >
              <Power size={14} />
              <span>Accepting Orders: {isAccepting ? 'ON' : 'OFF'}</span>
            </button>
          </div>
        </header>

        {listenerError && (
          <div className="mx-4 sm:mx-6 mt-4 p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-800">
            {listenerError}
          </div>
        )}

        {/* Incoming Order Banner */}
        {incomingQueue.length > 0 && (
          <div className="mx-4 sm:mx-6 mt-4 p-4 rounded-2xl bg-[#F26A1B] text-white shadow-lg flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Bell size={22} className="animate-bounce shrink-0" />
              <div>
                <p className="text-sm font-black">
                  {incomingQueue.length} New Incoming Order
                  {incomingQueue.length > 1 ? 's' : ''}! (#{incomingQueue[0].subOrderNumber})
                </p>
                <p className="text-xs text-orange-100">
                  {incomingQueue[0].items.length} items •{' '}
                  {formatRs(incomingQueue[0].subtotal)} • {incomingQueue[0].customerName}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  setActiveTab('orders');
                  stopTenSecondBuzzer();
                  setIncomingQueue([]);
                }}
                className="px-3.5 py-2 rounded-xl bg-white text-[#F26A1B] text-xs font-black"
              >
                View Order
              </button>
              <button
                onClick={() => {
                  stopTenSecondBuzzer();
                  setIncomingQueue([]);
                }}
                className="p-2 rounded-xl bg-white/20 hover:bg-white/30"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {activeTab === 'orders' && (
            <ShopOrdersView
              subOrders={subOrders}
              actorUid={user.uid}
              onOrderActionSuccess={(subId) => {
                stopTenSecondBuzzer();
                setIncomingQueue((prev) => prev.filter((o) => o.id !== subId));
              }}
            />
          )}
          {activeTab === 'inventory' && (
            <ShopInventoryView shop={shop} products={products} actorUid={user.uid} />
          )}
          {activeTab === 'finance' && (
            <ShopFinanceView shop={shop} ledgerEntries={ledgerEntries} />
          )}
          {activeTab === 'history' && <ShopHistoryView subOrders={subOrders} />}
          {activeTab === 'settings' && (
            <ShopSettingsView
              shop={shop}
              soundEnabled={soundEnabled}
              onToggleSound={handleToggleSound}
            />
          )}
        </main>
      </div>
    </div>
  );
};

export default function App() {
  return (
    <ShopAuthProvider>
      <ShopDashboardShell />
    </ShopAuthProvider>
  );
}

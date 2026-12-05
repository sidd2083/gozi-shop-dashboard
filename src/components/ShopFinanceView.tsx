import React, { useMemo, useState } from 'react';
import { Calendar, DollarSign, TrendingUp, Package, CheckCircle } from 'lucide-react';
import { formatRs, toSafeNumber, toSafePositiveInt } from '../lib/numberUtils';
import { Shop, ShopLedgerEntry } from '../types';

type DateRangePreset = 'today' | 'yesterday' | 'week' | 'month' | 'custom';

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

interface ShopFinanceViewProps {
  shop: Shop;
  ledgerEntries: ShopLedgerEntry[];
}

export const ShopFinanceView: React.FC<ShopFinanceViewProps> = ({ shop, ledgerEntries }) => {
  const [preset, setPreset] = useState<DateRangePreset>('today');
  const [customStart, setCustomStart] = useState(() => localDateKey(new Date()));
  const [customEnd, setCustomEnd] = useState(() => localDateKey(new Date()));

  // Always compute from trusted backend `shopLedger` records (only delivered/settled ledger entries)
  const deliveredEntries = useMemo(
    () => ledgerEntries.filter((e) => e.type === 'ORDER_DELIVERED'),
    [ledgerEntries]
  );

  const summaryBuckets = useMemo(() => {
    const now = new Date();
    const todayStr = localDateKey(now);
    const weekAgo = new Date(now);
    weekAgo.setDate(now.getDate() - 6);
    const weekStartStr = localDateKey(weekAgo);
    const monthStartStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
      2,
      '0'
    )}-01`;

    let todayEarnings = 0;
    let weeklyEarnings = 0;
    let monthlyEarnings = 0;
    let totalCompletedSales = 0;

    for (const entry of deliveredEntries) {
      const net = toSafeNumber(entry.netEarnings, 0);
      const gross = toSafeNumber(entry.grossSales, 0);
      totalCompletedSales += gross;
      if (entry.deliveredDate === todayStr) todayEarnings += net;
      if (entry.deliveredDate >= weekStartStr) weeklyEarnings += net;
      if (entry.deliveredDate >= monthStartStr) monthlyEarnings += net;
    }

    return {
      todayEarnings,
      weeklyEarnings,
      monthlyEarnings,
      totalCompletedSales,
      totalDeliveredOrders: deliveredEntries.length,
    };
  }, [deliveredEntries]);

  const filteredEntries = useMemo(() => {
    const now = new Date();
    const todayStr = localDateKey(now);
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    const yesterdayStr = localDateKey(yest);
    const weekAgo = new Date(now);
    weekAgo.setDate(now.getDate() - 6);
    const weekStartStr = localDateKey(weekAgo);
    const monthStartStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
      2,
      '0'
    )}-01`;

    return ledgerEntries
      .filter((e) => {
        const d = e.deliveredDate || localDateKey(new Date(e.createdAt));
        if (preset === 'today') return d === todayStr;
        if (preset === 'yesterday') return d === yesterdayStr;
        if (preset === 'week') return d >= weekStartStr && d <= todayStr;
        if (preset === 'month') return d >= monthStartStr && d <= todayStr;
        return d >= customStart && d <= customEnd;
      })
      .sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      );
  }, [ledgerEntries, preset, customStart, customEnd]);

  const rangeTotals = useMemo(() => {
    let sales = 0;
    let commission = 0;
    let refunds = 0;
    let earnings = 0;
    for (const e of filteredEntries) {
      sales += toSafeNumber(e.grossSales, 0);
      commission += toSafeNumber(e.commissionDeducted, 0);
      refunds += toSafeNumber(e.refundAdjustment, 0);
      earnings += toSafeNumber(e.netEarnings, 0);
    }
    return { sales, commission, refunds, earnings };
  }, [filteredEntries]);

  const productWiseSales = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const entry of filteredEntries) {
      if (entry.type !== 'ORDER_DELIVERED') continue;
      for (const item of entry.itemsSummary || []) {
        const existing = map.get(item.productId) || {
          name: item.name,
          qty: 0,
          revenue: 0,
        };
        existing.qty += toSafePositiveInt(item.qty, 0);
        existing.revenue += toSafeNumber(item.revenue, 0);
        map.set(item.productId, existing);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue);
  }, [filteredEntries]);

  return (
    <div className="space-y-6">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500 uppercase">Today&apos;s Earnings</p>
          <p className="text-lg font-black text-emerald-700 mt-1">
            {formatRs(summaryBuckets.todayEarnings)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500 uppercase">Weekly Earnings</p>
          <p className="text-lg font-black text-slate-900 mt-1">
            {formatRs(summaryBuckets.weeklyEarnings)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500 uppercase">Monthly Earnings</p>
          <p className="text-lg font-black text-slate-900 mt-1">
            {formatRs(summaryBuckets.monthlyEarnings)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500 uppercase">Completed Sales</p>
          <p className="text-lg font-black text-slate-900 mt-1">
            {formatRs(summaryBuckets.totalCompletedSales)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500 uppercase">Delivered Orders</p>
          <p className="text-lg font-black text-slate-900 mt-1">
            {summaryBuckets.totalDeliveredOrders}
          </p>
        </div>
        <div className="bg-amber-50 p-4 rounded-2xl border border-amber-200">
          <p className="text-[11px] font-bold text-amber-800 uppercase">Net Payable</p>
          <p className="text-lg font-black text-amber-900 mt-1">
            {formatRs(shop.pendingPayout)}
          </p>
        </div>
      </div>

      {/* Date Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: 'week', label: 'This Week' },
              { id: 'month', label: 'This Month' },
              { id: 'custom', label: 'Custom Range' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setPreset(f.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                preset === f.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {preset === 'custom' && (
          <div className="flex items-center gap-2 text-xs">
            <Calendar size={14} className="text-slate-400" />
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 font-semibold"
            />
            <span className="text-slate-400">to</span>
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 font-semibold"
            />
          </div>
        )}
      </div>

      {/* Filtered Breakdown Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500">Range Total Sales</p>
          <p className="text-base font-black text-slate-900 mt-0.5">
            {formatRs(rangeTotals.sales)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500">Shop Earnings</p>
          <p className="text-base font-black text-emerald-700 mt-0.5">
            {formatRs(rangeTotals.earnings)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500">Gozi Commission</p>
          <p className="text-base font-black text-slate-800 mt-0.5">
            {formatRs(rangeTotals.commission)}
          </p>
        </div>
        <div className="bg-white p-4 rounded-2xl border border-slate-200">
          <p className="text-[11px] font-bold text-slate-500">Refunds & Adjustments</p>
          <p className="text-base font-black text-red-600 mt-0.5">
            {formatRs(rangeTotals.refunds)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Product-wise Sales */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
          <div className="flex items-center gap-2">
            <Package size={16} className="text-[#25A689]" />
            <h3 className="text-sm font-black text-slate-900">Product-wise Sales</h3>
          </div>
          {productWiseSales.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No delivered product sales in this date range.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {productWiseSales.map((p, idx) => (
                <div key={idx} className="py-2.5 flex items-center justify-between">
                  <div>
                    <p className="font-bold text-slate-900">{p.name}</p>
                    <p className="text-slate-500">{p.qty} units sold</p>
                  </div>
                  <span className="font-black text-slate-900">{formatRs(p.revenue)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Order-wise Earnings (From Trusted Ledger) */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
          <div className="flex items-center gap-2">
            <DollarSign size={16} className="text-[#F26A1B]" />
            <h3 className="text-sm font-black text-slate-900">
              Order-wise Ledger Earnings
            </h3>
          </div>
          {filteredEntries.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No delivered ledger records in this date range.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {filteredEntries.map((entry) => (
                <div key={entry.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-slate-900 flex items-center gap-1.5">
                      <CheckCircle size={13} className="text-emerald-600" />
                      #{entry.subOrderNumber}
                    </p>
                    <p className="text-slate-500">
                      {entry.deliveredDate} • Gross {formatRs(entry.grossSales)} • Fee{' '}
                      {formatRs(entry.commissionDeducted)}
                    </p>
                  </div>
                  <span className="font-black text-emerald-700 shrink-0">
                    +{formatRs(entry.netEarnings)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

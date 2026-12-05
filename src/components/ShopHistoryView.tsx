import React, { useMemo, useState } from 'react';
import { Search, Clock } from 'lucide-react';
import { formatRs } from '../lib/numberUtils';
import { SubOrder } from '../types';

interface ShopHistoryViewProps {
  subOrders: SubOrder[];
}

export const ShopHistoryView: React.FC<ShopHistoryViewProps> = ({ subOrders }) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DELIVERED' | 'REJECTED_CANCELLED'>('ALL');

  const historyOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return subOrders
      .filter((o) => {
        if (statusFilter === 'DELIVERED') return o.status === 'DELIVERED';
        if (statusFilter === 'REJECTED_CANCELLED') {
          return o.status === 'REJECTED' || o.status === 'CANCELLED' || o.status === 'FAILED';
        }
        return true;
      })
      .filter((o) => {
        if (!q) return true;
        return (
          o.subOrderNumber.toLowerCase().includes(q) ||
          o.parentOrderNumber.toLowerCase().includes(q) ||
          o.customerName.toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      );
  }, [subOrders, search, statusFilter]);

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {(
            [
              { id: 'ALL', label: 'All Orders' },
              { id: 'DELIVERED', label: 'Delivered' },
              { id: 'REJECTED_CANCELLED', label: 'Rejected / Cancelled' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                statusFilter === f.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Order ID or customer..."
            className="pl-8 pr-3 py-2 border border-slate-200 rounded-xl text-xs w-60"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500 uppercase text-[11px]">
              <th className="py-3 px-4">Order ID</th>
              <th className="py-3 px-4">Customer</th>
              <th className="py-3 px-4">Items</th>
              <th className="py-3 px-4">Total</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {historyOrders.map((o) => (
              <tr key={o.id} className="hover:bg-slate-50">
                <td className="py-3 px-4 font-black text-slate-900">
                  #{o.subOrderNumber}
                  <div className="text-[10px] font-semibold text-slate-400">
                    Parent #{o.parentOrderNumber}
                  </div>
                </td>
                <td className="py-3 px-4">
                  <p className="font-bold text-slate-800">{o.customerName}</p>
                  <p className="text-[11px] text-slate-500">{o.customerPhone}</p>
                </td>
                <td className="py-3 px-4 text-slate-600">
                  {o.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}
                </td>
                <td className="py-3 px-4 font-black text-slate-900">
                  {formatRs(o.subtotal)}
                </td>
                <td className="py-3 px-4">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      o.status === 'DELIVERED'
                        ? 'bg-emerald-100 text-emerald-700'
                        : o.status === 'REJECTED' || o.status === 'CANCELLED'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {o.status.replace(/_/g, ' ')}
                  </span>
                </td>
                <td className="py-3 px-4 text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <Clock size={12} />
                    {new Date(o.createdAt).toLocaleString()}
                  </span>
                </td>
              </tr>
            ))}
            {historyOrders.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-slate-500">
                  No matching order history records.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

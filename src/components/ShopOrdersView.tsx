import React, { useMemo, useState } from 'react';
import {
  CheckCircle,
  XCircle,
  Clock,
  Package,
  Bike,
  Phone,
  MapPin,
  FileText,
  X,
  CheckSquare,
} from 'lucide-react';
import { formatRs, toSafeNumber } from '../lib/numberUtils';
import {
  acceptSubOrderTx,
  rejectSubOrderTx,
  updateSubOrderPrepStatusTx,
  verifyShopPickupOtpTx,
} from '../services/shopService';
import { SubOrder, SubOrderStatus } from '../types';

type OrderTabKey =
  | 'NEW'
  | 'TO_PACK'
  | 'WITH_RIDER'
  | 'COMPLETED'
  | 'REJECTED';

const TABS: Array<{ key: OrderTabKey; label: string; statuses: SubOrderStatus[] }> = [
  { key: 'NEW', label: 'New Orders', statuses: ['PENDING_ACCEPTANCE'] },
  { key: 'TO_PACK', label: 'To Pack', statuses: ['ACCEPTED', 'PREPARING'] },
  {
    key: 'WITH_RIDER',
    label: 'Packed / With Rider',
    statuses: ['PACKED', 'ASSIGNED_TO_RIDER', 'PICKED_UP'],
  },
  { key: 'COMPLETED', label: 'Completed', statuses: ['DELIVERED'] },
  { key: 'REJECTED', label: 'Rejected/Cancelled', statuses: ['REJECTED', 'CANCELLED', 'FAILED'] },
];

const STATUS_BADGE: Record<SubOrderStatus, string> = {
  PENDING_ACCEPTANCE: 'bg-amber-100 text-amber-800 border-amber-300',
  ACCEPTED: 'bg-blue-100 text-blue-800 border-blue-300',
  PREPARING: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  PACKED: 'bg-purple-100 text-purple-800 border-purple-300',
  ASSIGNED_TO_RIDER: 'bg-cyan-100 text-cyan-800 border-cyan-300',
  PICKED_UP: 'bg-teal-100 text-teal-800 border-teal-300',
  DELIVERED: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  REJECTED: 'bg-red-100 text-red-800 border-red-300',
  CANCELLED: 'bg-red-100 text-red-800 border-red-300',
  FAILED: 'bg-red-100 text-red-800 border-red-300',
};

interface ShopOrdersViewProps {
  subOrders: SubOrder[];
  actorUid: string;
  onOrderActionSuccess?: (subOrderId: string) => void;
}

export const ShopOrdersView: React.FC<ShopOrdersViewProps> = ({
  subOrders,
  actorUid,
  onOrderActionSuccess,
}) => {
  const [activeTab, setActiveTab] = useState<OrderTabKey>('NEW');
  const [selectedOrder, setSelectedOrder] = useState<SubOrder | null>(null);
  const [rejectModalOrder, setRejectModalOrder] = useState<SubOrder | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [otpInputs, setOtpInputs] = useState<Record<string, string>>({});
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const handleVerifyPickupOtp = async (order: SubOrder) => {
    const code = otpInputs[order.id] || '';
    setProcessingId(order.id);
    setActionMsg(null);
    try {
      await verifyShopPickupOtpTx({ subOrderId: order.id, enteredOtp: code });
      setActionMsg(`Pickup OTP verified & handover confirmed for ${order.subOrderNumber}.`);
    } catch (err: any) {
      setActionMsg(err?.message || 'Pickup OTP verification failed.');
    } finally {
      setProcessingId(null);
    }
  };

  const tabCounts = useMemo(() => {
    const counts: Record<OrderTabKey, number> = {
      NEW: 0,
      TO_PACK: 0,
      WITH_RIDER: 0,
      COMPLETED: 0,
      REJECTED: 0,
    };
    for (const o of subOrders) {
      const tab = TABS.find((t) => t.statuses.includes(o.status));
      if (tab) counts[tab.key]++;
    }
    return counts;
  }, [subOrders]);

  const displayedOrders = useMemo(() => {
    const cfg = TABS.find((t) => t.key === activeTab)!;
    return subOrders
      .filter((o) => cfg.statuses.includes(o.status))
      .sort(
        (a, b) =>
          new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      );
  }, [subOrders, activeTab]);

  const handleAccept = async (order: SubOrder) => {
    setProcessingId(order.id);
    setActionMsg(null);
    try {
      await acceptSubOrderTx(order.id, actorUid);
      onOrderActionSuccess?.(order.id);
      if (selectedOrder?.id === order.id) {
        setSelectedOrder({ ...order, status: 'ACCEPTED' });
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to accept order');
    } finally {
      setProcessingId(null);
    }
  };

  const handlePrepTransition = async (order: SubOrder, next: 'PREPARING' | 'PACKED') => {
    setProcessingId(order.id);
    setActionMsg(null);
    try {
      await updateSubOrderPrepStatusTx(order.id, next);
      if (selectedOrder?.id === order.id) {
        setSelectedOrder({ ...order, status: next });
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to update order status');
    } finally {
      setProcessingId(null);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModalOrder || !rejectReason.trim()) return;
    setProcessingId(rejectModalOrder.id);
    try {
      const res = await rejectSubOrderTx(rejectModalOrder.id, rejectReason, actorUid);
      onOrderActionSuccess?.(rejectModalOrder.id);
      setRejectModalOrder(null);
      setRejectReason('');
      setSelectedOrder(null);
      if (res.reassignedToShopName) {
        setActionMsg(`Order rejected and reassigned to ${res.reassignedToShopName}.`);
      } else {
        setActionMsg('Order rejected and flagged for admin reassignment.');
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to reject order');
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="space-y-5">
      {actionMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 flex items-center justify-between">
          <span>{actionMsg}</span>
          <button onClick={() => setActionMsg(null)} className="text-emerald-600">
            <X size={14} />
          </button>
        </div>
      )}

      {/* 7 Order Tabs */}
      <div className="flex flex-wrap gap-2">
        {TABS.map((tab) => {
          const isActive = activeTab === tab.key;
          const count = tabCounts[tab.key];
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors ${
                isActive
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  isActive
                    ? 'bg-white text-slate-900'
                    : tab.key === 'NEW' && count > 0
                    ? 'bg-[#F26A1B] text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Orders Grid */}
      {displayedOrders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <Package size={32} className="mx-auto text-slate-300" />
          <p className="text-sm font-black text-slate-800">No orders in this tab</p>
          <p className="text-xs text-slate-500">
            Incoming orders assigned to your shop will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {displayedOrders.map((order) => {
            const isBusy = processingId === order.id;
            return (
              <div
                key={order.id}
                onClick={() => setSelectedOrder(order)}
                className="bg-white rounded-2xl border border-slate-200 p-5 hover:border-[#25A689] transition-all cursor-pointer space-y-4 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-black text-slate-900">
                        #{order.subOrderNumber}
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500">
                        Parent: #{order.parentOrderNumber}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1">
                      <Clock size={12} />
                      {new Date(order.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <span
                    className={`text-[10px] font-black px-2.5 py-1 rounded-full border ${
                      STATUS_BADGE[order.status]
                    }`}
                  >
                    {order.status.replace(/_/g, ' ')}
                  </span>
                </div>

                {/* Rider Handover Banner */}
                {order.status === 'PICKED_UP' && (
                  <div className="p-3 rounded-xl bg-teal-50 border border-teal-200 flex items-center gap-2 text-xs font-black text-teal-900">
                    <Bike size={16} className="text-teal-600 shrink-0" />
                    <span>Order handed over — On the way to customer.</span>
                  </div>
                )}

                {(order.status === 'ASSIGNED_TO_RIDER' || (order.riderName && order.status !== 'PICKED_UP' && order.status !== 'DELIVERED')) && order.riderName && (
                  <div className="p-2.5 rounded-xl bg-cyan-50 border border-cyan-200 flex items-center justify-between text-xs font-bold text-cyan-900">
                    <span className="flex items-center gap-1.5">
                      <Bike size={14} /> Rider Assigned: {order.riderName}
                    </span>
                    {order.riderPhone && <span>{order.riderPhone}</span>}
                  </div>
                )}

                {/* Customer Info */}
                <div className="text-xs text-slate-600 space-y-1">
                  <p className="font-bold text-slate-800">
                    {order.customerName} • {order.customerPhone}
                  </p>
                  <p className="flex items-start gap-1 text-slate-500 truncate">
                    <MapPin size={13} className="shrink-0 mt-0.5" />
                    <span className="truncate">{order.deliveryAddress?.fullAddress}</span>
                  </p>
                </div>

                {/* Items Preview */}
                <div className="bg-slate-50 rounded-xl p-3 space-y-2">
                  {order.items.map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center">
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              className="w-full h-full object-contain p-0.5"
                            />
                          ) : (
                            <Package size={14} className="text-slate-300" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 truncate">
                            {item.qty}x {item.name}
                          </p>
                          <p className="text-[11px] text-slate-500">{item.unit}</p>
                        </div>
                      </div>
                      <span className="font-bold text-slate-800 shrink-0">
                        {formatRs(toSafeNumber(item.subtotal, item.unitPrice * item.qty))}
                      </span>
                    </div>
                  ))}
                  <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs font-black text-slate-900">
                    <span>Shop Order Total</span>
                    <span>{formatRs(order.subtotal)}</span>
                  </div>
                </div>

                {order.specialInstructions && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-1.5">
                    <FileText size={14} className="shrink-0 mt-0.5" />
                    <span>
                      <strong>Note:</strong> {order.specialInstructions}
                    </span>
                  </div>
                )}

                {/* Action Buttons */}
                <div
                  className="flex flex-wrap gap-2 pt-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  {order.status === 'PENDING_ACCEPTANCE' && (
                    <>
                      <button
                        disabled={isBusy}
                        onClick={() => handleAccept(order)}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-[#25A689] hover:bg-[#1e8c73] text-white text-xs font-black inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                      >
                        <CheckCircle size={15} />
                        {isBusy ? 'Reserving...' : 'ACCEPT'}
                      </button>
                      <button
                        disabled={isBusy}
                        onClick={() => {
                          setRejectModalOrder(order);
                          setRejectReason('');
                        }}
                        className="py-2.5 px-4 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-black inline-flex items-center justify-center gap-1.5"
                      >
                        <XCircle size={15} />
                        REJECT
                      </button>
                    </>
                  )}

                  {(order.status === 'ACCEPTED' || order.status === 'PREPARING') && (
                    <button
                      disabled={isBusy}
                      onClick={() => handlePrepTransition(order, 'PACKED')}
                      className="flex-1 py-2.5 px-4 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                    >
                      <CheckSquare size={15} />
                      Mark as Packed
                    </button>
                  )}
                  {(order.status === 'PACKED' || order.status === 'ASSIGNED_TO_RIDER') && (
                    <div className="w-full flex items-center gap-2 mt-2">
                      <input
                        type="text"
                        maxLength={6}
                        placeholder="6-Digit Rider Pickup OTP"
                        value={otpInputs[order.id] || ''}
                        onChange={(e) =>
                          setOtpInputs((prev) => ({ ...prev, [order.id]: e.target.value }))
                        }
                        className="flex-1 px-3 py-2 text-xs font-bold border border-gray-300 rounded-xl"
                      />
                      <button
                        disabled={isBusy}
                        onClick={() => handleVerifyPickupOtp(order)}
                        className="py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black disabled:opacity-60"
                      >
                        Verify Handover
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Full Order Detail Modal */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-black text-slate-900">
                  Order #{selectedOrder.subOrderNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Parent Order: #{selectedOrder.parentOrderNumber} •{' '}
                  {new Date(selectedOrder.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                onClick={() => setSelectedOrder(null)}
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-500"
              >
                <X size={18} />
              </button>
            </div>

            {selectedOrder.status === 'PICKED_UP' && (
              <div className="p-3.5 rounded-2xl bg-teal-50 border border-teal-200 flex items-center gap-2 text-xs font-black text-teal-900">
                <Bike size={18} className="text-teal-600" />
                <span>Order handed over — On the way to customer.</span>
              </div>
            )}

            <div className="p-4 rounded-2xl bg-slate-50 space-y-1.5 text-xs">
              <p className="font-black text-slate-900">Customer Fulfilment Details</p>
              <p className="text-slate-700 font-semibold">{selectedOrder.customerName}</p>
              <p className="text-slate-600 flex items-center gap-1.5">
                <Phone size={13} /> {selectedOrder.customerPhone}
              </p>
              <p className="text-slate-600 flex items-start gap-1.5">
                <MapPin size={13} className="shrink-0 mt-0.5" />
                <span>{selectedOrder.deliveryAddress?.fullAddress}</span>
              </p>
              {selectedOrder.specialInstructions && (
                <p className="text-amber-800 font-semibold pt-1">
                  Instructions: {selectedOrder.specialInstructions}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <p className="text-xs font-black text-slate-900">Items ({selectedOrder.items.length})</p>
              {selectedOrder.items.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 text-xs"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-lg bg-white border border-slate-200 flex items-center justify-center overflow-hidden">
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          className="w-full h-full object-contain p-0.5"
                        />
                      ) : (
                        <Package size={16} className="text-slate-300" />
                      )}
                    </div>
                    <div>
                      <p className="font-bold text-slate-900">{item.name}</p>
                      <p className="text-slate-500">
                        {item.qty} × {formatRs(item.unitPrice)} ({item.unit})
                      </p>
                    </div>
                  </div>
                  <span className="font-black text-slate-900">
                    {formatRs(item.subtotal)}
                  </span>
                </div>
              ))}
            </div>

            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-sm font-black text-emerald-900">
              <span>Total Shop Order Amount</span>
              <span>{formatRs(selectedOrder.subtotal)}</span>
            </div>

            <p className="text-[11px] text-slate-400 text-center">
              Delivery confirmation is handled exclusively by the assigned Gozi Rider.
            </p>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleRejectSubmit}
            className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-black text-slate-900">
              Reject Order #{rejectModalOrder.subOrderNumber}
            </h3>
            <p className="text-xs text-slate-500">
              Provide a clear reason. Gozi will automatically search for another nearby partner shop to fulfill this order.
            </p>
            <textarea
              required
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Item just sold out at counter..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalOrder(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!rejectReason.trim() || processingId === rejectModalOrder.id}
                className="px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-bold disabled:opacity-60"
              >
                Confirm Reject
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import { Package, Search, Plus, Minus, AlertTriangle, Check } from 'lucide-react';
import { formatRs, toSafeNumber, toSafePositiveInt } from '../lib/numberUtils';
import { adjustShopStockTx } from '../services/shopService';
import { Product, Shop } from '../types';

interface ShopInventoryViewProps {
  shop: Shop;
  products: Product[];
  actorUid: string;
}

export const ShopInventoryView: React.FC<ShopInventoryViewProps> = ({
  shop,
  products,
  actorUid,
}) => {
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});

  // Show ONLY products assigned to this shop (via assignedCategories or assignedProductIds)
  const assignedProducts = useMemo(() => {
    const catSet = new Set(shop.assignedCategories || []);
    const prodSet = new Set(shop.assignedProductIds || []);
    const q = search.trim().toLowerCase();

    return products
      .filter((p) => catSet.has(p.categoryId) || prodSet.has(p.id))
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          (p.categoryName || '').toLowerCase().includes(q)
        );
      });
  }, [shop.assignedCategories, shop.assignedProductIds, products, search]);

  const handleAdjust = async (
    p: Product,
    mode: 'increment' | 'decrement' | 'set',
    value: number
  ) => {
    setBusyId(p.id);
    try {
      await adjustShopStockTx({
        shopId: shop.id,
        productId: p.id,
        productName: p.name,
        mode,
        value,
        actorUid,
      });
    } catch (err: any) {
      alert(err?.message || 'Failed to update stock');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white p-4 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black text-slate-900">
            Shop Inventory ({assignedProducts.length} Assigned Items)
          </h2>
          <p className="text-xs text-slate-500">
            Product assignment and categories are managed by Gozi Admin. Update your live stock counts below.
          </p>
        </div>

        <div className="relative">
          <Search size={14} className="absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search assigned items..."
            className="pl-8 pr-3 py-2 border border-slate-200 rounded-xl text-xs w-60"
          />
        </div>
      </div>

      {assignedProducts.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500">
          No assigned products match your search.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {assignedProducts.map((p) => {
            const entry = shop.shopStock?.[p.id] || {
              inStock: true,
              stockCount: 0,
              reservedCount: 0,
              priceOverride: null,
            };
            const totalStock = toSafePositiveInt(entry.stockCount, 0);
            const reservedStock = toSafePositiveInt(entry.reservedCount, 0);
            const availableStock = Math.max(0, totalStock - reservedStock);
            const effectivePrice =
              entry.priceOverride != null && toSafeNumber(entry.priceOverride, 0) > 0
                ? toSafeNumber(entry.priceOverride, 0)
                : toSafeNumber(p.sellingPrice, 0);
            const isLow = availableStock <= 5;
            const isBusy = busyId === p.id;
            const customVal = customInputs[p.id] ?? String(totalStock);

            return (
              <div
                key={p.id}
                className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-sm"
              >
                <div className="flex items-start gap-3">
                  <div className="w-16 h-16 rounded-xl border border-slate-200 bg-white overflow-hidden shrink-0 flex items-center justify-center">
                    {p.images?.[0] ? (
                      <img
                        src={p.images[0]}
                        alt={p.name}
                        className="w-full h-full object-contain p-1"
                      />
                    ) : (
                      <Package size={22} className="text-slate-300" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-black text-slate-900 truncate">{p.name}</p>
                    <p className="text-[11px] text-slate-500 font-medium">
                      {p.categoryName || 'General'} • {p.unit}
                    </p>
                    <p className="text-xs font-black text-[#25A689] mt-1">
                      {formatRs(effectivePrice)}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-2.5 rounded-xl">
                  <div>
                    <p className="text-[10px] font-bold text-slate-400 uppercase">Available</p>
                    <p
                      className={`text-sm font-black ${
                        availableStock === 0
                          ? 'text-red-600'
                          : isLow
                          ? 'text-amber-600'
                          : 'text-emerald-700'
                      }`}
                    >
                      {availableStock}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold text-slate-400 uppercase">Reserved</p>
                    <p className="text-sm font-black text-slate-700">{reservedStock}</p>
                  </div>
                </div>

                {isLow && (
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-700 bg-amber-50 px-2.5 py-1.5 rounded-lg border border-amber-200">
                    <AlertTriangle size={13} />
                    <span>
                      {availableStock === 0 ? 'Out of stock!' : 'Low stock warning'}
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-1">
                  <button
                    disabled={isBusy || totalStock <= reservedStock}
                    onClick={() => handleAdjust(p, 'decrement', 1)}
                    className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 disabled:opacity-40"
                    title="Decrease stock"
                  >
                    <Minus size={14} />
                  </button>
                  <button
                    disabled={isBusy}
                    onClick={() => handleAdjust(p, 'increment', 1)}
                    className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 disabled:opacity-40"
                    title="Increase stock"
                  >
                    <Plus size={14} />
                  </button>

                  <input
                    type="number"
                    min={reservedStock}
                    value={customVal}
                    onChange={(e) =>
                      setCustomInputs((prev) => ({ ...prev, [p.id]: e.target.value }))
                    }
                    className="w-20 px-2.5 py-1.5 border border-slate-200 rounded-xl text-xs font-bold text-center"
                  />
                  <button
                    disabled={isBusy}
                    onClick={() =>
                      handleAdjust(p, 'set', toSafePositiveInt(customVal, totalStock))
                    }
                    className="flex-1 py-1.5 px-3 rounded-xl bg-[#25A689] hover:bg-[#1e8c73] text-white text-xs font-bold inline-flex items-center justify-center gap-1 disabled:opacity-50"
                  >
                    <Check size={13} />
                    Set
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

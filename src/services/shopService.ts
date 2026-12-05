import {
  collection,
  doc,
  getDocs,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { toSafeNumber, toSafePositiveInt } from '../lib/numberUtils';
import { Product, Shop, SubOrder, SubOrderItem } from '../types';

function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export async function toggleAcceptingOrders(shopId: string, nextValue: boolean): Promise<void> {
  await updateDoc(doc(db, 'shops', shopId), {
    isAcceptingOrders: nextValue,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Accepts a sub-order atomically inside Firestore runTransaction:
 * - Reserves stock (reservedCount += qty)
 * - Prevents overselling (stockCount - reservedCount >= qty)
 */
export async function acceptSubOrderTx(subOrderId: string, actorUid: string): Promise<void> {
  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Order not found');
    const sub = { id: subSnap.id, ...(subSnap.data() as Omit<SubOrder, 'id'>) } as SubOrder;

    if (sub.status !== 'PENDING_ACCEPTANCE') {
      throw new Error(`Order is already ${sub.status}`);
    }

    const shopRef = doc(db, 'shops', sub.shopId);
    const shopSnap = await tx.get(shopRef);
    if (!shopSnap.exists()) throw new Error('Shop profile not found');
    const shop = shopSnap.data() as Shop;

    const now = new Date().toISOString();
    const nextStock = { ...(shop.shopStock || {}) };

    if (!sub.stockReserved) {
      for (const item of sub.items) {
        const entry = nextStock[item.productId] || {
          inStock: true,
          stockCount: 20,
          reservedCount: 0,
        };
        const total = toSafePositiveInt(entry.stockCount, 0);
        const reserved = toSafePositiveInt(entry.reservedCount, 0);
        const available = total - reserved;

        if (entry.inStock === false || available < item.qty) {
          throw new Error(
            `Insufficient stock for "${item.name}". Available: ${available}, Required: ${item.qty}.`
          );
        }

        nextStock[item.productId] = {
          ...entry,
          reservedCount: reserved + item.qty,
          updatedAt: now,
        };

        const logRef = doc(collection(db, 'stockLogs'));
        tx.set(logRef, {
          id: logRef.id,
          shopId: sub.shopId,
          productId: item.productId,
          productName: item.name,
          delta: -item.qty,
          previousStock: available,
          newStock: available - item.qty,
          reason: 'ORDER_ACCEPTED_RESERVE',
          actorUid,
          referenceId: sub.id,
          createdAt: now,
        });
      }
      tx.update(shopRef, { shopStock: nextStock, updatedAt: now });
    }

    tx.update(subRef, {
      status: 'ACCEPTED',
      stockReserved: true,
      acceptedAt: now,
      updatedAt: now,
    });
  });
}

/**
 * Transitions ACCEPTED -> PREPARING or PREPARING -> PACKED.
 * Shop owners are strictly blocked from marking PICKED_UP or DELIVERED.
 */
export async function updateSubOrderPrepStatusTx(
  subOrderId: string,
  nextStatus: 'PREPARING' | 'PACKED'
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Order not found');
    const sub = subSnap.data() as SubOrder;

    if (nextStatus === 'PREPARING' && sub.status !== 'ACCEPTED') {
      throw new Error('Order must be Accepted before starting preparation.');
    }
    if (nextStatus === 'PACKED' && sub.status !== 'PREPARING' && sub.status !== 'ACCEPTED') {
      throw new Error('Order must be Accepted or Preparing before marking Packed.');
    }

    const now = new Date().toISOString();
    tx.update(subRef, {
      status: nextStatus,
      ...(nextStatus === 'PREPARING' ? { preparingAt: now } : { packedAt: now }),
      updatedAt: now,
    });
  });
}

/**
 * Rejects a sub-order with a required reason, releases any stock reservation,
 * and attempts automatic fallback reassignment to another nearby eligible shop.
 */
export async function rejectSubOrderTx(
  subOrderId: string,
  rejectReason: string,
  actorUid: string
): Promise<{ reassignedToShopName?: string }> {
  const trimmedReason = rejectReason.trim();
  if (!trimmedReason) throw new Error('Please provide a reason for rejecting this order.');

  const [shopsSnap, productsSnap] = await Promise.all([
    getDocs(collection(db, 'shops')),
    getDocs(collection(db, 'products')),
  ]);
  const allShopIds = shopsSnap.docs.map((d) => d.id);
  const masterMap = new Map<string, Product>();
  productsSnap.docs.forEach((d) => {
    masterMap.set(d.id, { id: d.id, ...(d.data() as Omit<Product, 'id'>) } as Product);
  });

  let reassignedName: string | undefined;

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Order not found');
    const sub = { id: subSnap.id, ...(subSnap.data() as Omit<SubOrder, 'id'>) } as SubOrder;

    if (sub.status !== 'PENDING_ACCEPTANCE' && sub.status !== 'ACCEPTED') {
      throw new Error(`Cannot reject order in status ${sub.status}`);
    }

    const parentRef = doc(db, 'orders', sub.parentOrderId);
    const parentSnap = await tx.get(parentRef);
    const shopRef = doc(db, 'shops', sub.shopId);
    const shopSnap = await tx.get(shopRef);
    const otherShopSnaps = await Promise.all(
      allShopIds.filter((id) => id !== sub.shopId).map((id) => tx.get(doc(db, 'shops', id)))
    );

    const now = new Date().toISOString();

    if (sub.stockReserved && shopSnap.exists()) {
      const shop = shopSnap.data() as Shop;
      const nextStock = { ...(shop.shopStock || {}) };
      for (const item of sub.items) {
        const entry = nextStock[item.productId];
        if (entry) {
          const prevRes = toSafePositiveInt(entry.reservedCount, 0);
          nextStock[item.productId] = {
            ...entry,
            reservedCount: Math.max(0, prevRes - item.qty),
            updatedAt: now,
          };
          const logRef = doc(collection(db, 'stockLogs'));
          tx.set(logRef, {
            id: logRef.id,
            shopId: sub.shopId,
            productId: item.productId,
            productName: item.name,
            delta: item.qty,
            previousStock: Math.max(0, toSafePositiveInt(entry.stockCount, 0) - prevRes),
            newStock: Math.max(
              0,
              toSafePositiveInt(entry.stockCount, 0) - Math.max(0, prevRes - item.qty)
            ),
            reason: 'ORDER_RELEASE_RESERVATION',
            actorUid,
            referenceId: sub.id,
            createdAt: now,
          });
        }
      }
      tx.update(shopRef, { shopStock: nextStock, updatedAt: now });
    }

    tx.update(subRef, {
      status: 'REJECTED',
      rejectReason: trimmedReason,
      stockReserved: false,
      cancelledAt: now,
      updatedAt: now,
    });

    const candidateShops = otherShopSnaps
      .filter((s) => s.exists())
      .map((s) => ({ id: s.id, ...(s.data() as Omit<Shop, 'id'>) } as Shop))
      .filter(
        (s) =>
          s.isActive !== false &&
          s.isOpen !== false &&
          s.isAcceptingOrders !== false &&
          calculateDistanceKm(
            sub.deliveryAddress.lat,
            sub.deliveryAddress.lng,
            s.latitude,
            s.longitude
          ) <= 8
      )
      .sort(
        (a, b) =>
          calculateDistanceKm(
            sub.deliveryAddress.lat,
            sub.deliveryAddress.lng,
            a.latitude,
            a.longitude
          ) -
          calculateDistanceKm(
            sub.deliveryAddress.lat,
            sub.deliveryAddress.lng,
            b.latitude,
            b.longitude
          )
      );

    const fallbackShop = candidateShops.find((s) =>
      sub.items.every((item) => {
        const catMatch = (s.assignedCategories || []).includes(item.categoryId || '');
        const prodMatch = (s.assignedProductIds || []).includes(item.productId);
        if (!catMatch && !prodMatch) return false;
        const entry = s.shopStock?.[item.productId];
        if (!entry) return true;
        return (
          entry.inStock !== false &&
          toSafePositiveInt(entry.stockCount, 0) - toSafePositiveInt(entry.reservedCount, 0) >=
            item.qty
        );
      })
    );

    if (fallbackShop && parentSnap.exists()) {
      const parentData = parentSnap.data();
      const newSubRef = doc(collection(db, 'subOrders'));
      const feePercent = toSafeNumber(fallbackShop.platformFeePercent, 10);
      const feeFlat = toSafeNumber(fallbackShop.platformFeeFlat, 0);
      const newItems: SubOrderItem[] = sub.items.map((item) => {
        const prod = masterMap.get(item.productId);
        const entry = fallbackShop.shopStock?.[item.productId];
        const unitPrice =
          entry?.priceOverride && toSafeNumber(entry.priceOverride, 0) > 0
            ? toSafeNumber(entry.priceOverride, 0)
            : prod
            ? toSafeNumber(prod.sellingPrice, item.unitPrice)
            : item.unitPrice;
        return {
          ...item,
          unitPrice,
          subtotal: unitPrice * item.qty,
        };
      });
      const newSubtotal = newItems.reduce((acc, i) => acc + i.subtotal, 0);
      const newFee = Math.round((newSubtotal * feePercent) / 100 + feeFlat);

      tx.set(newSubRef, {
        ...sub,
        id: newSubRef.id,
        subOrderNumber: `${sub.parentOrderNumber}-R`,
        shopId: fallbackShop.id,
        shopName: fallbackShop.name,
        shopPhone: fallbackShop.phone,
        shopAddress: fallbackShop.address,
        shopLat: toSafeNumber(fallbackShop.latitude, 27.4287),
        shopLng: toSafeNumber(fallbackShop.longitude, 85.0331),
        items: newItems,
        subtotal: newSubtotal,
        platformFee: newFee,
        shopEarnings: Math.max(0, newSubtotal - newFee),
        status: 'PENDING_ACCEPTANCE',
        rejectReason: undefined,
        stockReserved: false,
        stockCommitted: false,
        createdAt: now,
        updatedAt: now,
      });

      tx.update(parentRef, {
        shopIds: Array.from(new Set([...(parentData.shopIds || []), fallbackShop.id])),
        subOrderIds: Array.from(new Set([...(parentData.subOrderIds || []), newSubRef.id])),
        updatedAt: now,
      });
      reassignedName = fallbackShop.name;
    } else if (parentSnap.exists()) {
      tx.update(parentRef, {
        status: 'needs_admin_intervention',
        failureReason: `Shop "${sub.shopName}" rejected (${trimmedReason}) and no fallback shop had stock.`,
        updatedAt: now,
      });
    }
  });

  return { reassignedToShopName: reassignedName };
}

/**
 * Manual stock adjustment by Shop Owner:
 * - Prevents negative stock (cannot go below currently reserved stock or 0)
 * - Logs every adjustment to `stockLogs`
 */
export async function adjustShopStockTx(params: {
  shopId: string;
  productId: string;
  productName: string;
  mode: 'increment' | 'decrement' | 'set';
  value: number;
  actorUid: string;
}): Promise<void> {
  await runTransaction(db, async (tx) => {
    const shopRef = doc(db, 'shops', params.shopId);
    const shopSnap = await tx.get(shopRef);
    if (!shopSnap.exists()) throw new Error('Shop not found');

    const shop = shopSnap.data() as Shop;
    const nextStock = { ...(shop.shopStock || {}) };
    const existing = nextStock[params.productId] || {
      inStock: true,
      stockCount: 0,
      reservedCount: 0,
    };

    const prevCount = toSafePositiveInt(existing.stockCount, 0);
    const reserved = toSafePositiveInt(existing.reservedCount, 0);
    let targetCount = prevCount;

    if (params.mode === 'increment') {
      targetCount = prevCount + toSafePositiveInt(params.value, 1);
    } else if (params.mode === 'decrement') {
      targetCount = Math.max(reserved, prevCount - toSafePositiveInt(params.value, 1));
    } else {
      targetCount = Math.max(reserved, toSafePositiveInt(params.value, 0));
    }

    const now = new Date().toISOString();
    nextStock[params.productId] = {
      ...existing,
      stockCount: targetCount,
      inStock: targetCount - reserved > 0,
      updatedAt: now,
    };

    tx.update(shopRef, { shopStock: nextStock, updatedAt: now });

    const logRef = doc(collection(db, 'stockLogs'));
    tx.set(logRef, {
      id: logRef.id,
      shopId: params.shopId,
      productId: params.productId,
      productName: params.productName,
      delta: targetCount - prevCount,
      previousStock: prevCount,
      newStock: targetCount,
      reason: 'MANUAL_ADJUSTMENT',
      actorUid: params.actorUid,
      createdAt: now,
    });
  });
}

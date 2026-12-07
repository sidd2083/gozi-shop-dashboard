import {
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { toSafeNumber, toSafePositiveInt } from '../lib/numberUtils';
import {
  assertValidSubOrderTransition,
  deriveParentOrderState,
  evaluateShopAvailability,
  stripUndefinedDeep,
} from '../lib/orderStateMachine';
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

async function syncParentOrderFromSubOrders(
  parentOrderId: string,
  extra?: {
    timelineEvent?: {
      status: string;
      stage?: string;
      title: string;
      description?: string;
      actor?: string;
      at: string;
    };
    acceptedAt?: string;
    preparingAt?: string;
    packedAt?: string;
    subOrderId?: string;
    attemptStatus?: 'ACCEPTED' | 'REJECTED' | 'INVALIDATED';
    attemptReason?: string;
  }
): Promise<void> {
  const siblingsSnap = await getDocs(
    query(collection(db, 'subOrders'), where('parentOrderId', '==', parentOrderId))
  );
  const siblings = siblingsSnap.docs.map(
    (d) => ({ id: d.id, ...(d.data() as Omit<SubOrder, 'id'>) } as SubOrder)
  );
  const derived = deriveParentOrderState(siblings);
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const parentRef = doc(db, 'orders', parentOrderId);
    const parentSnap = await tx.get(parentRef);
    if (!parentSnap.exists()) return;
    const parent = parentSnap.data() as any;

    if (parent.status === 'delivered' || parent.status === 'cancelled') {
      return;
    }

    const nextTimeline = Array.isArray(parent.timeline) ? [...parent.timeline] : [];
    if (extra?.timelineEvent) {
      nextTimeline.push(extra.timelineEvent);
    }

    const nextAttempts = Array.isArray(parent.assignmentAttempts)
      ? parent.assignmentAttempts.map((a: any) => {
          if (extra?.subOrderId && a.subOrderId === extra.subOrderId && extra.attemptStatus) {
            return {
              ...a,
              status: extra.attemptStatus,
              ...(extra.attemptReason ? { reason: extra.attemptReason } : {}),
              respondedAt: now,
            };
          }
          return a;
        })
      : [];

    const patch: Record<string, any> = {
      status: derived.status,
      fulfillmentStage: derived.fulfillmentStage,
      timeline: nextTimeline,
      assignmentAttempts: nextAttempts,
      updatedAt: now,
    };

    if (extra?.acceptedAt && !parent.acceptedAt) patch.acceptedAt = extra.acceptedAt;
    if (extra?.preparingAt && !parent.preparingAt) patch.preparingAt = extra.preparingAt;
    if (extra?.packedAt && derived.status === 'ready_to_deliver') patch.packedAt = extra.packedAt;

    tx.update(parentRef, stripUndefinedDeep(patch));
  });
}

/**
 * Accepts a sub-order atomically inside Firestore runTransaction:
 * - Verifies shop is still active & eligible before accepting
 * - Checks assignment timeout if configured
 * - Reserves stock if not already reserved at order placement
 * - Syncs parent order status & timeline so customer and admin update immediately
 */
export async function acceptSubOrderTx(subOrderId: string, actorUid: string): Promise<void> {
  let parentOrderId = '';
  let shopName = '';
  let subOrderNumber = '';
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Order not found');
    const sub = { id: subSnap.id, ...(subSnap.data() as Omit<SubOrder, 'id'>) } as SubOrder;

    assertValidSubOrderTransition(sub.status, 'ACCEPTED');
    if (sub.status !== 'PENDING_ACCEPTANCE') {
      throw new Error(`Order is already ${sub.status}`);
    }

    if (sub.acceptanceDeadlineAt && new Date(sub.acceptanceDeadlineAt).getTime() < Date.now()) {
      throw new Error('This order assignment has expired and is awaiting reassignment.');
    }

    const shopRef = doc(db, 'shops', sub.shopId);
    const shopSnap = await tx.get(shopRef);
    if (!shopSnap.exists()) throw new Error('Shop profile not found');
    const shop = { id: shopSnap.id, ...(shopSnap.data() as Omit<Shop, 'id'>) } as Shop;

    const avail = evaluateShopAvailability(shop);
    if (!avail.eligible) {
      throw new Error(`Cannot accept order while shop is unavailable: ${avail.reason}`);
    }

    parentOrderId = sub.parentOrderId;
    shopName = sub.shopName;
    subOrderNumber = sub.subOrderNumber;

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

  if (parentOrderId) {
    await syncParentOrderFromSubOrders(parentOrderId, {
      acceptedAt: now,
      subOrderId,
      attemptStatus: 'ACCEPTED',
      timelineEvent: {
        status: 'shop_accepted',
        stage: 'SHOP_ACCEPTED',
        title: 'Shop Accepted Order',
        description: `${shopName} accepted sub-order #${subOrderNumber}`,
        actor: shopName,
        at: now,
      },
    });

    // Automatically assign the closest available delivery rider right after acceptance
    try {
      await autoAssignRiderOnAccept(parentOrderId);
    } catch (err) {
      console.warn('Auto-rider assignment skipped/queued:', err);
    }
  }
}

/**
 * Automatically locks the closest available online rider to the parent order
 * and its active sub-orders immediately after shop acceptance.
 * If no rider is free, marks parent status as `queued_for_rider`.
 */
async function autoAssignRiderOnAccept(parentOrderId: string): Promise<void> {
  const [ridersSnap, subsSnap] = await Promise.all([
    getDocs(collection(db, 'riders')),
    getDocs(query(collection(db, 'subOrders'), where('parentOrderId', '==', parentOrderId))),
  ]);

  const candidateRiderIds = ridersSnap.docs
    .filter((d) => {
      const r = d.data();
      return r.isActive !== false && r.status === 'online' && !r.currentOrderId;
    })
    .map((d) => d.id);

  const subIds = subsSnap.docs.map((d) => d.id);
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const parentRef = doc(db, 'orders', parentOrderId);
    const parentSnap = await tx.get(parentRef);
    if (!parentSnap.exists()) return;
    const parent = parentSnap.data() as any;

    // Already has an assigned rider
    if (parent.riderId) return;

    const riderSnaps = await Promise.all(
      candidateRiderIds.map((rid) => tx.get(doc(db, 'riders', rid)))
    );

    const anchorLat = toSafeNumber(
      parent.pickupStops?.[0]?.lat ?? parent.deliveryAddress?.lat,
      27.4287
    );
    const anchorLng = toSafeNumber(
      parent.pickupStops?.[0]?.lng ?? parent.deliveryAddress?.lng,
      85.0331
    );

    const freeRiders = riderSnaps
      .filter((r) => r.exists())
      .map((r) => ({ id: r.id, ...(r.data() as any) }))
      .filter((r) => r.isActive !== false && r.status === 'online' && !r.currentOrderId)
      .sort((a, b) => {
        const dA = calculateDistanceKm(anchorLat, anchorLng, a.lat ?? 27.4212, a.lng ?? 85.0427);
        const dB = calculateDistanceKm(anchorLat, anchorLng, b.lat ?? 27.4212, b.lng ?? 85.0427);
        return dA - dB;
      });

    const chosen = freeRiders[0];
    const nextTimeline = Array.isArray(parent.timeline) ? [...parent.timeline] : [];

    if (!chosen) {
      nextTimeline.push({
        status: 'queued_for_rider',
        stage: 'RIDER_QUEUED',
        title: 'Waiting for Rider',
        description: 'Order accepted by shop; queued for the next available rider.',
        actor: 'System',
        at: now,
      });
      tx.update(parentRef, {
        status: 'queued_for_rider',
        timeline: nextTimeline,
        updatedAt: now,
      });
      return;
    }

    const assignmentRef = doc(collection(db, 'riderAssignments'));
    const ackDeadline = new Date(Date.now() + 120 * 1000).toISOString();
    const dropLat = toSafeNumber(parent.deliveryAddress?.lat, 27.4287);
    const dropLng = toSafeNumber(parent.deliveryAddress?.lng, 85.0331);
    const pickupLat = toSafeNumber(parent.pickupStops?.[0]?.lat, dropLat);
    const pickupLng = toSafeNumber(parent.pickupStops?.[0]?.lng, dropLng);
    const distanceKm = Math.max(0.5, Number(calculateDistanceKm(pickupLat, pickupLng, dropLat, dropLng).toFixed(2)));
    const riderType = chosen.riderType || 'PART_TIME';
    const hourNow = new Date().getHours();
    const isNightShift = hourNow >= 21;
    const baseRs = 15;
    const distanceRs = distanceKm <= 1 ? 0 : Math.min(16, Math.round((distanceKm - 1) * 4));
    const supplyBonus = freeRiders.length <= 1 ? 6 : freeRiders.length <= 3 ? 3 : 0;
    const rawPay = baseRs + distanceRs + supplyBonus + 4;
    const minFloor = isNightShift ? 30 : 20;
    const maxCap = isNightShift ? 60 : riderType === 'FULL_TIME' ? 35 : 50;
    const estimatedEarning = Math.max(minFloor, Math.min(maxCap, rawPay));

    tx.set(assignmentRef, {
      id: assignmentRef.id,
      orderId: parentOrderId,
      orderNumber: parent.orderNumber || parentOrderId,
      riderId: chosen.id,
      riderName: chosen.name,
      riderPhone: chosen.phone,
      riderType,
      zone: chosen.zone || 'Hetauda Central',
      shopNames: Array.isArray(parent.pickupStops) ? parent.pickupStops.map((p: any) => p.shopName) : [],
      pickupStops: parent.pickupStops || [],
      customerName: parent.customerName || 'Customer',
      customerPhone: parent.customerPhone || '',
      customerAddress: parent.deliveryAddress?.fullAddress || 'Hetauda',
      dropoffLat: dropLat,
      dropoffLng: dropLng,
      distanceKm,
      riderEstimatedEarning: estimatedEarning,
      paymentMethod: parent.paymentMethod || 'cod',
      codAmountToCollect: String(parent.paymentMethod || '').toLowerCase() === 'cod' ? toSafeNumber(parent.total, 0) : 0,
      status: 'PENDING_ACK',
      attemptNumber: 1,
      assignedAt: now,
      acknowledgementDeadlineAt: ackDeadline,
      isOvertime: false,
      isNightShift,
      createdAt: now,
      updatedAt: now,
    });

    tx.update(doc(db, 'riders', chosen.id), {
      status: 'busy',
      currentOrderId: parentOrderId,
      currentAssignmentId: assignmentRef.id,
      updatedAt: now,
    });

    nextTimeline.push({
      status: 'rider_assigned',
      stage: 'RIDER_ASSIGNED',
      title: 'Delivery Rider Assigned',
      description: `${chosen.name} (${chosen.phone}) assigned automatically for pickup.`,
      actor: 'System',
      at: now,
    });

    tx.update(parentRef, {
      riderId: chosen.id,
      riderName: chosen.name,
      riderPhone: chosen.phone,
      riderDetails: {
        id: chosen.riderNumber || chosen.id,
        name: chosen.name,
        phone: chosen.phone,
        vehicleNumber: chosen.vehicleNumber || '',
        lat: chosen.lat ?? 27.421278,
        lng: chosen.lng ?? 85.042722,
      },
      timeline: nextTimeline,
      updatedAt: now,
    });

    for (const sid of subIds) {
      const sRef = doc(db, 'subOrders', sid);
      const sSnap = await tx.get(sRef);
      if (!sSnap.exists()) continue;
      const sData = sSnap.data() as SubOrder;
      if (
        sData.status === 'ACCEPTED' ||
        sData.status === 'PREPARING' ||
        sData.status === 'PACKED' ||
        sData.status === 'PENDING_ACCEPTANCE'
      ) {
        tx.update(sRef, {
          riderId: chosen.id,
          riderName: chosen.name,
          riderPhone: chosen.phone,
          updatedAt: now,
        });
      }
    }
  });
}

/**
 * Transitions ACCEPTED -> PREPARING or ACCEPTED/PREPARING -> PACKED,
 * and syncs parent order status + timeline atomically.
 * Shop owners are strictly blocked from marking PICKED_UP or DELIVERED.
 */
export async function updateSubOrderPrepStatusTx(
  subOrderId: string,
  nextStatus: 'PREPARING' | 'PACKED'
): Promise<void> {
  let parentOrderId = '';
  let shopName = '';
  let subOrderNumber = '';
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Order not found');
    const sub = subSnap.data() as SubOrder;

    assertValidSubOrderTransition(sub.status, nextStatus);

    if (nextStatus === 'PREPARING' && sub.status !== 'ACCEPTED') {
      throw new Error('Order must be Accepted before starting preparation.');
    }
    if (nextStatus === 'PACKED' && sub.status !== 'PREPARING' && sub.status !== 'ACCEPTED') {
      throw new Error('Order must be Accepted or Preparing before marking Packed.');
    }

    parentOrderId = sub.parentOrderId;
    shopName = sub.shopName;
    subOrderNumber = sub.subOrderNumber;

    tx.update(subRef, {
      status: nextStatus,
      ...(nextStatus === 'PREPARING' ? { preparingAt: now } : { packedAt: now }),
      updatedAt: now,
    });
  });

  if (parentOrderId) {
    await syncParentOrderFromSubOrders(parentOrderId, {
      ...(nextStatus === 'PREPARING' ? { preparingAt: now } : { packedAt: now }),
      timelineEvent: {
        status: nextStatus === 'PREPARING' ? 'preparing' : 'ready_to_deliver',
        stage: nextStatus === 'PREPARING' ? 'PREPARING' : 'PACKED',
        title: nextStatus === 'PREPARING' ? 'Preparing Order' : 'Order Packed',
        description:
          nextStatus === 'PREPARING'
            ? `${shopName} started preparing #${subOrderNumber}`
            : `${shopName} packed #${subOrderNumber} and marked it ready for rider pickup`,
        actor: shopName,
        at: now,
      },
    });
  }
}

/**
 * Rejects a sub-order with a required reason:
 * - Releases any stock reservation atomically
 * - Excludes previously rejected shops to prevent bounce-back
 * - Searches for another eligible open shop (strict availability + operating hours + stock)
 * - Reserves stock on fallback shop & creates replacement sub-order, or flags parent order for admin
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
  let parentIdForSync = '';
  const now = new Date().toISOString();
  const nowDate = new Date();

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Order not found');
    const sub = { id: subSnap.id, ...(subSnap.data() as Omit<SubOrder, 'id'>) } as SubOrder;

    assertValidSubOrderTransition(sub.status, 'REJECTED');
    if (sub.status !== 'PENDING_ACCEPTANCE' && sub.status !== 'ACCEPTED') {
      throw new Error(`Cannot reject order in status ${sub.status}`);
    }

    parentIdForSync = sub.parentOrderId;
    const parentRef = doc(db, 'orders', sub.parentOrderId);
    const parentSnap = await tx.get(parentRef);
    const shopRef = doc(db, 'shops', sub.shopId);
    const shopSnap = await tx.get(shopRef);

    const parentData = parentSnap.exists() ? (parentSnap.data() as any) : null;
    const priorExcluded = new Set<string>([
      sub.shopId,
      ...(Array.isArray(parentData?.excludedShopIds) ? parentData.excludedShopIds : []),
      ...(sub.reassignmentHistory || []).map((r) => r.fromShopId),
    ]);

    const otherShopSnaps = await Promise.all(
      allShopIds.filter((id) => !priorExcluded.has(id)).map((id) => tx.get(doc(db, 'shops', id)))
    );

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
      .filter((s) => {
        const avail = evaluateShopAvailability(s, nowDate);
        if (!avail.eligible) return false;
        return (
          calculateDistanceKm(
            sub.deliveryAddress.lat,
            sub.deliveryAddress.lng,
            Number(s.latitude),
            Number(s.longitude)
          ) <= 8
        );
      })
      .sort(
        (a, b) =>
          calculateDistanceKm(
            sub.deliveryAddress.lat,
            sub.deliveryAddress.lng,
            Number(a.latitude),
            Number(a.longitude)
          ) -
          calculateDistanceKm(
            sub.deliveryAddress.lat,
            sub.deliveryAddress.lng,
            Number(b.latitude),
            Number(b.longitude)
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

    const nextTimeline = Array.isArray(parentData?.timeline) ? [...parentData.timeline] : [];
    nextTimeline.push({
      status: 'rejected',
      stage: 'FINDING_SHOPS',
      title: 'Shop Rejected Assignment',
      description: `${sub.shopName} rejected #${sub.subOrderNumber}: ${trimmedReason}`,
      actor: sub.shopName,
      at: now,
    });

    const nextAttempts = Array.isArray(parentData?.assignmentAttempts)
      ? parentData.assignmentAttempts.map((a: any) =>
          a.subOrderId === sub.id
            ? { ...a, status: 'REJECTED', reason: trimmedReason, respondedAt: now }
            : a
        )
      : [];

    if (fallbackShop && parentSnap.exists()) {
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
      const newEarnings = Math.max(0, newSubtotal - newFee);

      // Reserve stock on fallback shop atomically
      const fbStock = { ...(fallbackShop.shopStock || {}) };
      for (const item of newItems) {
        const entry = fbStock[item.productId] || {
          inStock: true,
          stockCount: 20,
          reservedCount: 0,
        };
        const total = toSafePositiveInt(entry.stockCount, 0);
        const reserved = toSafePositiveInt(entry.reservedCount, 0);
        fbStock[item.productId] = {
          ...entry,
          reservedCount: reserved + item.qty,
          updatedAt: now,
        };
        const logRef = doc(collection(db, 'stockLogs'));
        tx.set(logRef, {
          id: logRef.id,
          shopId: fallbackShop.id,
          productId: item.productId,
          productName: item.name,
          delta: -item.qty,
          previousStock: Math.max(0, total - reserved),
          newStock: Math.max(0, total - (reserved + item.qty)),
          reason: 'ORDER_ACCEPTED_RESERVE',
          actorUid,
          referenceId: newSubRef.id,
          createdAt: now,
        });
      }
      tx.update(doc(db, 'shops', fallbackShop.id), { shopStock: fbStock, updatedAt: now });

      const retryNum = (sub.reassignmentHistory?.length || 0) + 1;
      const replacementSub = stripUndefinedDeep({
        ...sub,
        id: newSubRef.id,
        subOrderNumber: `${sub.parentOrderNumber}-R${retryNum}`,
        shopId: fallbackShop.id,
        shopName: fallbackShop.name,
        shopPhone: fallbackShop.phone || '',
        shopAddress: fallbackShop.address || '',
        shopLat: toSafeNumber(fallbackShop.latitude, 27.4287),
        shopLng: toSafeNumber(fallbackShop.longitude, 85.0331),
        items: newItems,
        subtotal: newSubtotal,
        platformFee: newFee,
        shopEarnings: newEarnings,
        status: 'PENDING_ACCEPTANCE',
        rejectReason: null,
        stockReserved: true,
        stockCommitted: false,
        acceptanceDeadlineAt: new Date(Date.now() + 120 * 1000).toISOString(),
        reassignmentHistory: [
          ...(sub.reassignmentHistory || []),
          {
            fromShopId: sub.shopId,
            fromShopName: sub.shopName,
            toShopId: fallbackShop.id,
            toShopName: fallbackShop.name,
            reason: trimmedReason,
            at: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      });
      delete (replacementSub as any).rejectReason;
      delete (replacementSub as any).cancelledAt;

      tx.set(newSubRef, replacementSub);

      nextAttempts.push({
        shopId: fallbackShop.id,
        shopName: fallbackShop.name,
        subOrderId: newSubRef.id,
        status: 'PENDING',
        attemptedAt: now,
      });
      nextTimeline.push({
        status: 'pending',
        stage: 'WAITING_FOR_SHOP_ACCEPTANCE',
        title: 'Reassigned to Fallback Shop',
        description: `Routed to ${fallbackShop.name} (#${replacementSub.subOrderNumber})`,
        actor: 'system',
        at: now,
      });

      const updatedStops = Array.isArray(parentData.pickupStops)
        ? parentData.pickupStops.map((st: any) =>
            st.shopId === sub.shopId
              ? {
                  ...st,
                  shopId: fallbackShop.id,
                  shopName: fallbackShop.name,
                  address: fallbackShop.address || '',
                  lat: toSafeNumber(fallbackShop.latitude, 27.4287),
                  lng: toSafeNumber(fallbackShop.longitude, 85.0331),
                  phone: fallbackShop.phone || '',
                  subtotal: newSubtotal,
                  platformFee: newFee,
                  shopPayout: newEarnings,
                }
              : st
          )
        : [];

      tx.update(
        parentRef,
        stripUndefinedDeep({
          shopIds: Array.from(
            new Set([
              ...(parentData.shopIds || []).filter((id: string) => id !== sub.shopId),
              fallbackShop.id,
            ])
          ),
          excludedShopIds: Array.from(priorExcluded),
          subOrderIds: Array.from(new Set([...(parentData.subOrderIds || []), newSubRef.id])),
          pickupStops: updatedStops,
          assignmentAttempts: nextAttempts,
          timeline: nextTimeline,
          updatedAt: now,
        })
      );
      reassignedName = fallbackShop.name;
    } else if (parentSnap.exists()) {
      nextTimeline.push({
        status: 'needs_admin_intervention',
        stage: 'FAILED',
        title: 'No Fallback Shop Available',
        description: `Shop "${sub.shopName}" rejected (${trimmedReason}) and no eligible nearby fallback shop had stock.`,
        actor: 'system',
        at: now,
      });

      tx.update(
        parentRef,
        stripUndefinedDeep({
          status: 'needs_admin_intervention',
          fulfillmentStage: 'FAILED',
          excludedShopIds: Array.from(priorExcluded),
          assignmentAttempts: nextAttempts,
          timeline: nextTimeline,
          failureReason: `Shop "${sub.shopName}" rejected (${trimmedReason}) and no fallback shop had stock.`,
          updatedAt: now,
        })
      );
    }
  });

  if (parentIdForSync && reassignedName) {
    await syncParentOrderFromSubOrders(parentIdForSync);
  }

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

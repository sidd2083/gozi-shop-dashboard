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
import { Shop, SubOrder } from '../types';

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
    shopId?: string;
    attemptStatus?: 'ACCEPTED' | 'REJECTED' | 'INVALIDATED';
    attemptReason?: string;
    excludedShopId?: string;
    failureReason?: string;
  }
): Promise<void> {
  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const parentRef = doc(db, 'orders', parentOrderId);
    const parentSnap = await tx.get(parentRef);
    if (!parentSnap.exists()) return;
    const parent = parentSnap.data() as any;

    if (parent.status === 'delivered' || parent.status === 'cancelled') {
      return;
    }

    const subIds: string[] = Array.isArray(parent.subOrderIds)
      ? Array.from(new Set(parent.subOrderIds.filter((id: any) => typeof id === 'string' && id)))
      : [];

    let siblings: SubOrder[] = [];
    if (subIds.length > 0) {
      const siblingSnaps = await Promise.all(
        subIds.map((sid) => tx.get(doc(db, 'subOrders', sid)))
      );
      siblings = siblingSnaps
        .filter((s) => s.exists())
        .map((s) => ({ id: s.id, ...(s.data() as Omit<SubOrder, 'id'>) } as SubOrder));
    } else if (extra?.shopId) {
      const scopedSnap = await getDocs(
        query(
          collection(db, 'subOrders'),
          where('parentOrderId', '==', parentOrderId),
          where('shopId', '==', extra.shopId)
        )
      );
      siblings = scopedSnap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<SubOrder, 'id'>) } as SubOrder)
      );
    }

    const derived = deriveParentOrderState(siblings);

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

    const nextExcluded = Array.from(
      new Set([
        ...(Array.isArray(parent.excludedShopIds) ? parent.excludedShopIds : []),
        ...(extra?.excludedShopId ? [extra.excludedShopId] : []),
      ])
    );

    const patch: Record<string, any> = {
      status: derived.status,
      fulfillmentStage: derived.fulfillmentStage,
      timeline: nextTimeline,
      assignmentAttempts: nextAttempts,
      updatedAt: now,
    };

    if (extra?.excludedShopId) {
      patch.excludedShopIds = nextExcluded;
    }
    if (extra?.failureReason && derived.status === 'needs_admin_intervention') {
      patch.failureReason = extra.failureReason;
    }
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
  let acceptedShopId = '';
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
    acceptedShopId = sub.shopId;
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
      status: 'PACKED',
      stockReserved: true,
      acceptedAt: now,
      packedAt: now,
      updatedAt: now,
    });
  });

  if (parentOrderId) {
    await syncParentOrderFromSubOrders(parentOrderId, {
      acceptedAt: now,
      subOrderId,
      shopId: acceptedShopId,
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

  // One-Rider Rule: Wait until ALL active subOrders of this parentOrder are accepted before dispatching ONE rider
  const activeSubs = subsSnap.docs
    .map((d) => d.data() as SubOrder)
    .filter((s) => s.status !== 'REJECTED' && s.status !== 'CANCELLED' && s.status !== 'FAILED');
  if (activeSubs.some((s) => s.status === 'PENDING_ACCEPTANCE' || String(s.status) === 'AWAITING_ADMIN_CONTACT')) {
    return;
  }

  const candidateRiderIds = ridersSnap.docs
    .filter((d) => {
      const r = d.data();
      return r.isActive !== false && r.status === 'online' && !r.currentOrderId;
    })
    .map((d) => d.id);

  const now = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const parentRef = doc(db, 'orders', parentOrderId);
    const otpRef = doc(db, 'orderOtps', parentOrderId);
    const [parentSnap, riderConfigSnap, otpSnap] = await Promise.all([
      tx.get(parentRef),
      tx.get(doc(db, 'settings', 'riderConfig')),
      tx.get(otpRef),
    ]);
    if (!parentSnap.exists()) return;
    const parent = parentSnap.data() as any;
    const otpDoc = otpSnap.exists() ? (otpSnap.data() as any) : {};

    // Never assign rider before Admin approval or if already assigned
    if (parent.status === 'pending_admin_approval' || parent.riderId) return;

    const subIds: string[] = Array.isArray(parent.subOrderIds)
      ? Array.from(new Set(parent.subOrderIds.filter((id: any) => typeof id === 'string' && id)))
      : [];

    const [riderSnaps, subSnaps] = await Promise.all([
      Promise.all(candidateRiderIds.map((rid) => tx.get(doc(db, 'riders', rid)))),
      Promise.all(subIds.map((sid) => tx.get(doc(db, 'subOrders', sid)))),
    ]);

    const activeSubs = subSnaps
      .filter((s) => s.exists())
      .map((s) => ({ id: s.id, ...(s.data() as Omit<SubOrder, 'id'>) } as SubOrder))
      .filter((s) => s.status !== 'REJECTED' && s.status !== 'CANCELLED' && s.status !== 'FAILED');

    // Only assign rider once ALL active shop sub-orders are accepted
    if (activeSubs.length === 0 || activeSubs.some((s) => s.status === 'PENDING_ACCEPTANCE')) {
      return;
    }

    const anchorLat = toSafeNumber(
      activeSubs[0]?.shopLat ?? parent.pickupStops?.[0]?.lat ?? parent.deliveryAddress?.lat,
      27.4287
    );
    const anchorLng = toSafeNumber(
      activeSubs[0]?.shopLng ?? parent.pickupStops?.[0]?.lng ?? parent.deliveryAddress?.lng,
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
        status: 'waiting_for_rider',
        stage: 'WAITING_FOR_RIDER',
        title: 'Waiting for Rider',
        description: 'Order accepted by shop; queued for the next available rider.',
        actor: 'System',
        at: now,
      });
      tx.update(parentRef, {
        status: 'waiting_for_rider',
        fulfillmentStage: 'WAITING_FOR_RIDER',
        timeline: nextTimeline,
        updatedAt: now,
      });
      return;
    }

    const rCfg = riderConfigSnap.exists() ? (riderConfigSnap.data() as any) : {};
    const ackTimeoutSec = toSafePositiveInt(rCfg.assignmentAckTimeoutSeconds, 120);
    const assignmentRef = doc(collection(db, 'riderAssignments'));
    const ackDeadline = new Date(Date.now() + ackTimeoutSec * 1000).toISOString();
    const dropLat = toSafeNumber(parent.deliveryAddress?.lat, 27.4287);
    const dropLng = toSafeNumber(parent.deliveryAddress?.lng, 85.0331);
    const distanceKm = Math.max(0.5, Number(calculateDistanceKm(anchorLat, anchorLng, dropLat, dropLng).toFixed(2)));
    const riderType = chosen.riderType || 'PART_TIME';
    const hourNow = new Date().getHours();
    const isNightShift = hourNow >= 21;
    const baseRs = toSafeNumber(rCfg.payoutBaseRs, 15);
    const perKm = toSafeNumber(rCfg.payoutPerKmAfter1KmRs, 4);
    const maxDistBonus = toSafeNumber(rCfg.payoutMaxDistanceBonusRs, 16);
    const distanceRs = distanceKm <= 1 ? 0 : Math.min(maxDistBonus, Math.round((distanceKm - 1) * perKm));
    const supplyBonus = freeRiders.length <= 1 ? 6 : freeRiders.length <= 3 ? 3 : 0;
    const rawPay = baseRs + distanceRs + supplyBonus + 4;
    const minFloor = isNightShift
      ? toSafeNumber(rCfg.payoutNightMinRs, 30)
      : riderType === 'FULL_TIME'
        ? toSafeNumber(rCfg.payoutFullTimeMinRs, 20)
        : toSafeNumber(rCfg.payoutPartTimeMinRs, 20);
    const maxCap = isNightShift
      ? toSafeNumber(rCfg.payoutNightMaxRs, 60)
      : riderType === 'FULL_TIME'
        ? toSafeNumber(rCfg.payoutFullTimeMaxRs, 35)
        : toSafeNumber(rCfg.payoutPartTimeMaxRs, 50);
    const estimatedEarning = Math.max(minFloor, Math.min(maxCap, rawPay));
    const codAmount = String(parent.paymentMethod || 'cod').toLowerCase() === 'cod'
      ? toSafeNumber(parent.bill?.grandTotal ?? parent.total, 0)
      : 0;
    const itemsCount = Array.isArray(parent.items)
      ? parent.items.reduce((sum: number, it: any) => sum + toSafePositiveInt(it.qty, 1), 0)
      : 0;

    const sharedPickupOtp =
      String(otpDoc.pickupOtp || parent.parentPickupOtp || (activeSubs[0] as any)?.pickupOtp || '').trim() ||
      String(Math.floor(100000 + Math.random() * 900000));
    const pickupOtps: Record<string, { otp: string; verified: boolean }> = {};
    for (const sData of activeSubs) {
      pickupOtps[sData.shopId] = {
        otp: sharedPickupOtp,
        verified: Boolean((sData as any).pickupOtpVerified),
      };
    }

    tx.set(assignmentRef, {
      id: assignmentRef.id,
      orderId: parentOrderId,
      orderNumber: parent.orderNumber || parentOrderId,
      riderId: chosen.id,
      riderName: chosen.name,
      riderPhone: chosen.phone,
      riderType,
      zone: chosen.zone || 'Hetauda Central',
      shopNames: activeSubs.map((s) => s.shopName),
      pickupStops: activeSubs.map((s) => ({
        shopId: s.shopId,
        shopName: s.shopName,
        shopPhone: s.shopPhone || '',
        shopAddress: s.shopAddress || 'Hetauda',
        lat: toSafeNumber(s.shopLat, 27.4287),
        lng: toSafeNumber(s.shopLng, 85.0331),
        subOrderId: s.id,
        subOrderNumber: s.subOrderNumber,
        status: s.status,
      })),
      parentPickupOtp: sharedPickupOtp,
      pickupOtps,
      customerName: parent.customerName || 'Customer',
      customerPhone: parent.customerPhone || '',
      customerAddress: parent.deliveryAddress?.fullAddress || 'Hetauda',
      dropoffLat: dropLat,
      dropoffLng: dropLng,
      distanceKm,
      itemsCount,
      deliveryInstructions: parent.specialInstructions || '',
      riderEstimatedEarning: estimatedEarning,
      paymentMethod: String(parent.paymentMethod || 'cod').toLowerCase() === 'online' ? 'online' : 'cod',
      codAmountToCollect: codAmount,
      status: 'ASSIGNED',
      attemptNumber: 1,
      assignedAt: now,
      acknowledgementDeadlineAt: ackDeadline,
      isOvertime: false,
      isNightShift,
      createdAt: now,
      updatedAt: now,
    });

    tx.set(
      otpRef,
      {
        orderId: parentOrderId,
        pickupOtp: sharedPickupOtp,
        assignedRiderId: chosen.id,
        updatedAt: now,
      },
      { merge: true }
    );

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
      description: `${chosen.name} (${chosen.phone}) assigned for pickup.`,
      actor: 'System',
      at: now,
    });

    tx.update(parentRef, {
      status: 'rider_assigned',
      fulfillmentStage: 'RIDER_ASSIGNED',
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

    for (const sData of activeSubs) {
      if (
        sData.status === 'ACCEPTED' ||
        sData.status === 'PREPARING' ||
        sData.status === 'PACKED'
      ) {
        tx.update(doc(db, 'subOrders', sData.id), {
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
  let prepShopId = '';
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
    prepShopId = sub.shopId;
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
      shopId: prepShopId,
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
 * - Releases any stock reservation on this shop atomically
 * - Marks this shop's sub-order REJECTED without mutating any other shop's documents
 * - Records exclusion & rejection attempt on parent order and syncs state for Admin reassignment
 */
export async function rejectSubOrderTx(
  subOrderId: string,
  rejectReason: string,
  actorUid: string
): Promise<{ reassignedToShopName?: string }> {
  const trimmedReason = rejectReason.trim();
  if (!trimmedReason) throw new Error('Please provide a reason for rejecting this order.');

  let parentIdForSync = '';
  let rejectedShopId = '';
  let rejectedShopName = '';
  let rejectedSubNumber = '';
  const now = new Date().toISOString();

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
    rejectedShopId = sub.shopId;
    rejectedShopName = sub.shopName;
    rejectedSubNumber = sub.subOrderNumber;

    const shopRef = doc(db, 'shops', sub.shopId);
    const shopSnap = await tx.get(shopRef);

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
  });

  if (parentIdForSync) {
    await syncParentOrderFromSubOrders(parentIdForSync, {
      subOrderId,
      shopId: rejectedShopId,
      attemptStatus: 'REJECTED',
      attemptReason: trimmedReason,
      excludedShopId: rejectedShopId,
      failureReason: `Shop "${rejectedShopName}" rejected (${trimmedReason}).`,
      timelineEvent: {
        status: 'rejected',
        stage: 'FINDING_SHOPS',
        title: 'Shop Rejected Assignment',
        description: `${rejectedShopName} rejected #${rejectedSubNumber}: ${trimmedReason}`,
        actor: rejectedShopName,
        at: now,
      },
    });
  }

  return {};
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


/**
 * Verifies the rider's 6-digit Parent Pickup OTP independently for THIS shop's subOrder only.
 * Checking Shop A never verifies Shop B or C.
 */
export async function verifyShopPickupOtpTx(params: {
  subOrderId: string;
  enteredOtp: string;
}): Promise<void> {
  const cleanOtp = params.enteredOtp.trim();
  if (!cleanOtp || cleanOtp.length < 4) {
    throw new Error('Enter the 6-digit Pickup OTP shown by the rider.');
  }
  const nowIso = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const subRef = doc(db, 'subOrders', params.subOrderId);
    const subSnap = await tx.get(subRef);
    if (!subSnap.exists()) throw new Error('Sub-order not found.');
    const sub = { id: subSnap.id, ...(subSnap.data() as any) };

    if (sub.pickupOtpVerified) return;
    if (['REJECTED', 'CANCELLED', 'FAILED', 'PENDING_ACCEPTANCE', 'AWAITING_ADMIN_CONTACT'].includes(sub.status)) {
      throw new Error(`Order cannot be verified while status is ${sub.status}.`);
    }

    const attempts = toSafePositiveInt(sub.pickupOtpAttempts, 0);
    if (attempts >= 5) {
      throw new Error('Too many failed OTP attempts. Contact Gozi Admin to verify.');
    }

    const otpSnap = await tx.get(doc(db, 'orderOtps', sub.parentOrderId));
    const otpData = otpSnap.exists() ? (otpSnap.data() as any) : null;
    const expected = String(otpData?.pickupOtp || sub.pickupOtp || '').trim();
    if (!expected) {
      throw new Error('Pickup OTP has not been issued yet. Wait until a rider is dispatched.');
    }

    if (expected !== cleanOtp) {
      tx.update(subRef, { pickupOtpAttempts: attempts + 1, updatedAt: nowIso });
      throw new Error('Incorrect 6-digit Pickup OTP. Ask the rider to read the code from their app.');
    }

    const verificationEventId = `PVE_${sub.id}_${Date.now()}`;
    tx.update(subRef, {
      pickupOtpVerified: true,
      pickupOtpVerifiedAt: nowIso,
      pickupVerificationEventId: verificationEventId,
      pickupVerifiedShopId: sub.shopId,
      pickupVerifiedRiderId: sub.riderId || otpData?.assignedRiderId || '',
      status: 'PICKED_UP',
      pickedUpAt: nowIso,
      handoverAt: nowIso,
      updatedAt: nowIso,
    });
  });
}

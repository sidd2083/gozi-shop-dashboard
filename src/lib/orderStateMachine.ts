import { Shop, SubOrder, SubOrderStatus } from '../types';

export const ALLOWED_SUB_ORDER_TRANSITIONS: Record<SubOrderStatus, SubOrderStatus[]> = {
  PENDING_ACCEPTANCE: ['ACCEPTED', 'REJECTED', 'CANCELLED', 'FAILED'],
  ACCEPTED: ['PREPARING', 'PACKED', 'REJECTED', 'CANCELLED', 'FAILED'],
  PREPARING: ['PACKED', 'CANCELLED', 'FAILED'],
  PACKED: ['ASSIGNED_TO_RIDER', 'CANCELLED', 'FAILED'],
  ASSIGNED_TO_RIDER: ['PICKED_UP', 'CANCELLED', 'FAILED'],
  PICKED_UP: ['DELIVERED', 'FAILED'],
  DELIVERED: [],
  REJECTED: [],
  CANCELLED: [],
  FAILED: [],
};

export function assertValidSubOrderTransition(
  current: SubOrderStatus,
  next: SubOrderStatus
): void {
  if (current === next) return;
  const allowed = ALLOWED_SUB_ORDER_TRANSITIONS[current] || [];
  if (!allowed.includes(next)) {
    throw new Error(`Invalid transition from ${current} to ${next}`);
  }
}

export function deriveParentOrderState(subOrders: SubOrder[]): {
  status: string;
  fulfillmentStage: string;
} {
  if (!subOrders || subOrders.length === 0) {
    return { status: 'pending', fulfillmentStage: 'ORDER_PLACED' };
  }

  const active = subOrders.filter(
    (s) => s.status !== 'CANCELLED' && s.status !== 'REJECTED' && s.status !== 'FAILED'
  );

  if (active.length === 0) {
    const hasFailure = subOrders.some((s) => s.status === 'REJECTED' || s.status === 'FAILED');
    if (hasFailure) {
      return { status: 'needs_admin_intervention', fulfillmentStage: 'FAILED' };
    }
    return { status: 'cancelled', fulfillmentStage: 'CANCELLED' };
  }

  if (active.every((s) => s.status === 'DELIVERED')) {
    return { status: 'delivered', fulfillmentStage: 'DELIVERED' };
  }
  if (active.some((s) => s.status === 'PICKED_UP' || s.status === 'DELIVERED')) {
    return { status: 'out_for_delivery', fulfillmentStage: 'ON_THE_WAY' };
  }
  if (active.some((s) => s.status === 'ASSIGNED_TO_RIDER')) {
    return { status: 'rider_assigned', fulfillmentStage: 'RIDER_ASSIGNED' };
  }
  if (active.every((s) => s.status === 'PACKED')) {
    return { status: 'ready_to_deliver', fulfillmentStage: 'PACKED' };
  }
  if (active.some((s) => s.status === 'PREPARING' || s.status === 'PACKED')) {
    return { status: 'preparing', fulfillmentStage: 'PREPARING' };
  }
  if (active.some((s) => s.status === 'ACCEPTED')) {
    return { status: 'shop_accepted', fulfillmentStage: 'SHOP_ACCEPTED' };
  }

  return { status: 'pending_shop_acceptance', fulfillmentStage: 'WAITING_FOR_SHOP_ACCEPTANCE' };
}

export function getNepalMinutesNow(now = new Date()): number {
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (utcMinutes + 5 * 60 + 45) % (24 * 60);
}

export function parseTimeToMinutes(hhmm?: string): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

export function isWithinOperatingHours(
  openTime?: string,
  closeTime?: string,
  now = new Date()
): boolean {
  const openMin = parseTimeToMinutes(openTime);
  const closeMin = parseTimeToMinutes(closeTime);
  if (openMin === null || closeMin === null) return true;
  if (openMin === closeMin) return true;

  const currentMin = getNepalMinutesNow(now);
  if (openMin < closeMin) {
    return currentMin >= openMin && currentMin < closeMin;
  }
  return currentMin >= openMin || currentMin < closeMin;
}

export function evaluateShopAvailability(
  shop: Partial<Shop> | null | undefined,
  now = new Date()
): { eligible: boolean; reason?: string } {
  if (!shop) {
    return { eligible: false, reason: 'Shop record missing.' };
  }
  if (shop.isActive !== true) {
    return { eligible: false, reason: 'Shop account is suspended or inactive.' };
  }
  if (shop.isOpen !== true) {
    return { eligible: false, reason: 'Shop is marked closed.' };
  }
  if (shop.isTemporarilyClosed === true) {
    if (!shop.temporaryClosedUntil || new Date(shop.temporaryClosedUntil).getTime() > now.getTime()) {
      return {
        eligible: false,
        reason: shop.temporaryClosedReason || 'Shop is temporarily closed.',
      };
    }
  }
  if (shop.isAcceptingOrders === false || String(shop.isAcceptingOrders) === 'false') {
    return { eligible: false, reason: 'Shop has Accepting Orders turned OFF.' };
  }
  if (shop.operatingHoursEnabled === true && !isWithinOperatingHours(shop.openTime, shop.closeTime, now)) {
    return {
      eligible: false,
      reason: `Outside operating hours (${shop.openTime} - ${shop.closeTime}).`,
    };
  }
  const lat = Number(shop.latitude);
  const lng = Number(shop.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    return { eligible: false, reason: 'Shop coordinates are invalid.' };
  }
  return { eligible: true };
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

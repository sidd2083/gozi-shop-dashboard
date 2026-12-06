export type SubOrderStatus =
  | 'PENDING_ACCEPTANCE'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'PACKED'
  | 'ASSIGNED_TO_RIDER'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'FAILED';

export interface SubOrderItem {
  productId: string;
  name: string;
  imageUrl: string;
  unit: string;
  qty: number;
  unitPrice: number;
  subtotal: number;
  categoryId?: string;
  categoryName?: string;
}

export interface SubOrder {
  id: string;
  subOrderNumber: string;
  parentOrderId: string;
  parentOrderNumber: string;
  shopId: string;
  shopName: string;
  shopPhone?: string;
  shopAddress: string;
  shopLat: number;
  shopLng: number;
  stopOrder: number;
  customerName: string;
  customerPhone: string;
  deliveryAddress: {
    fullAddress: string;
    landmark?: string;
    lat: number;
    lng: number;
  };
  items: SubOrderItem[];
  subtotal: number;
  platformFee: number;
  shopEarnings: number;
  specialInstructions?: string;
  status: SubOrderStatus;
  rejectReason?: string;
  failureReason?: string;
  stockReserved?: boolean;
  stockCommitted?: boolean;
  acceptanceDeadlineAt?: string;
  riderId?: string | null;
  riderName?: string | null;
  riderPhone?: string | null;
  reassignmentHistory?: Array<{
    fromShopId: string;
    fromShopName: string;
    toShopId?: string;
    toShopName?: string;
    reason: string;
    at: string;
  }>;
  acceptedAt?: string;
  preparingAt?: string;
  packedAt?: string;
  pickedUpAt?: string;
  deliveredAt?: string;
  deliveredDate?: string;
  cancelledAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ShopStockEntry {
  inStock: boolean;
  stockCount: number;
  reservedCount?: number;
  priceOverride?: number | null;
  updatedAt?: string;
}

export interface Shop {
  id: string;
  shopNumber?: string;
  name: string;
  ownerName: string;
  phone: string;
  openTime: string;
  closeTime: string;
  operatingHoursEnabled?: boolean;
  isOpen: boolean;
  isAcceptingOrders?: boolean;
  isTemporarilyClosed?: boolean;
  temporaryClosedReason?: string;
  temporaryClosedUntil?: string | null;
  isActive: boolean;
  latitude: number;
  longitude: number;
  address: string;
  landmark?: string;
  operationalZone?: string;
  prepTimeMinutes?: number;
  loginId?: string;
  authUid?: string;
  assignedCategories: string[];
  assignedProductIds: string[];
  shopStock: Record<string, ShopStockEntry>;
  platformFeePercent: number;
  platformFeeFlat?: number;
  grossSales: number;
  completedOrders: number;
  cancelledOrders: number;
  platformFeesOwed: number;
  pendingPayout: number;
  totalPaidOut: number;
  createdAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  imageUrl?: string;
}

export interface Product {
  id: string;
  name: string;
  categoryId: string;
  categoryName?: string;
  unit: string;
  sellingPrice: number;
  images: string[];
  inStock: boolean;
}

export interface ShopLedgerEntry {
  id: string;
  shopId: string;
  subOrderId: string;
  subOrderNumber: string;
  parentOrderId: string;
  parentOrderNumber: string;
  type: 'ORDER_DELIVERED' | 'REFUND_ADJUSTMENT' | 'PAYOUT_SETTLED';
  grossSales: number;
  commissionDeducted: number;
  refundAdjustment: number;
  netEarnings: number;
  itemsSummary: Array<{
    productId: string;
    name: string;
    qty: number;
    revenue: number;
  }>;
  deliveredDate: string;
  createdAt: string;
}

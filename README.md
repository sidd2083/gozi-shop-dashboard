# Gozi Partner Shop Dashboard (`gozi-shop-dashboard`)

Dedicated Partner Shop Portal for Gozi Quick-Commerce. Connects directly to the existing Gozi Firebase project (`gozi-4d81e`) with Firebase Authentication and Firestore Security Rules enforcing strict shop-level data isolation.

## Features
- **Direct Shop Login:** Opens directly on Firebase Auth login using Admin-issued Shop Login ID and password (no public homepage).
- **Live Orders & 10-Second Buzzer:** Real-time `onSnapshot` listener for assigned sub-orders with duplicate-safe 10-second Web Audio buzzer, browser autoplay handling, and tabs for New Orders, Accepted, Preparing, Packed, Handed to Rider, Completed, and Rejected/Cancelled.
- **Transactional Inventory:** Displays only products assigned to the logged-in shop, with available/reserved stock, low-stock warnings, `+`/`-`/exact stock updates, and automatic stock reservation on accept / commit on rider pickup.
- **Trusted Finance Ledger:** Reads exclusively from immutable `shopLedger` records with date filters (Today, Yesterday, This Week, This Month, Custom Range), product-wise sales, and order-wise earnings.
- **Accepting Orders Toggle:** Shops can toggle Accepting Orders ON/OFF from the top bar; turning OFF excludes the shop from new assignments while existing accepted orders continue normally.

## Setup
1. Copy `.env.example` to `.env.local` and fill in your Firebase project values:
   ```bash
   cp .env.example .env.local
   ```
2. Install dependencies and start the dev server:
   ```bash
   npm install
   npm run dev
   ```
3. Build for production:
   ```bash
   npm run build
   ```

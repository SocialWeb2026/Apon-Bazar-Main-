import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateOrderCustomerInfo,
  buildOrderCustomerPrefill,
  mergeOrderDeliveryAddress
} from '../src/lib/orderCustomerValidation';
import { createBinaryTreeStore } from '../src/server/binaryTreeStore';
import { calculateCheckoutOrderTotals } from '../src/lib/pricing';
import { DEFAULT_SUPER_ADMIN_DELIVERY_CONFIG } from '../src/lib/deliveryWeightCalculator';
import { resolveZoneOrderRouting } from '../src/services/RiderAssignmentService';
import { getZoneByUpazila } from '../src/services/DeliveryZoneService';
import type { Product, ServiceAddress, UserProfile } from '../src/types';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function makeTempBinaryStore(): {
  store: ReturnType<typeof createBinaryTreeStore>;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aponbazar-guest-reg-test-'));
  const storeFile = path.join(tmpDir, 'binary-tree-store.json');
  const seedFile = path.resolve(process.cwd(), '.data/binary-tree-store.json');
  if (fs.existsSync(seedFile)) {
    fs.copyFileSync(seedFile, storeFile);
  }
  const store = createBinaryTreeStore(storeFile);
  return {
    store,
    cleanup: () => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  };
}

async function runTests() {
  console.log('Running Separate Guest Product Order & Customer Registration Tests...\n');

  const storefrontSrc = readSrc('src/components/shop/ECommerceStorefront.tsx');
  const checkoutSrc = readSrc('src/components/shop/CheckoutModal.tsx');
  const authModalSrc = readSrc('src/components/auth/CustomerAuthModal.tsx');
  const ecommerceCtxSrc = readSrc('src/context/ECommerceContext.tsx');
  const networkCtxSrc = readSrc('src/context/NetworkMarketingContext.tsx');
  const regFormSrc = readSrc('src/components/auth/CustomerRegistrationForm.tsx');
  const invoicePdfSrc = readSrc('src/lib/invoicePdfGenerator.ts');
  const riderDashSrc = readSrc('src/components/dashboards/DeliveryRiderDashboard.tsx');
  const vendorDashSrc = readSrc('src/components/dashboards/VendorDashboard.tsx');

  // -------------------------------------------------------------------------
  // 1. Guest orders with Name, Mobile, Address only
  // -------------------------------------------------------------------------
  {
    const guestInput = {
      customerName: 'মোঃ তানভীর হোসেন',
      mobileNumber: '01712345678',
      deliveryAddress: 'বাসা ২৪, রোড ৬, ধানমন্ডি, ঢাকা'
    };
    const val = validateOrderCustomerInfo(guestInput);
    assert.equal(val.isValid, true, 'Guest checkout with only Name, Mobile, Address must pass');
    assert.deepEqual(val.errors, {});
    assert.equal(val.sanitized?.customerName, guestInput.customerName);
    assert.equal(val.sanitized?.mobileNumber, guestInput.mobileNumber);
    assert.equal(val.sanitized?.deliveryAddress, guestInput.deliveryAddress);

    const baseAddr: ServiceAddress = {
      id: 'addr-guest-1',
      userId: 'guest',
      title: 'Guest Checkout',
      division: 'ঢাকা',
      district: 'ঢাকা',
      upazila: 'ধানমন্ডি',
      unionName: 'ধানমন্ডি আ/এ',
      area: '',
      postalCode: '1209',
      isMandatoryServiceAddress: true,
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z'
    };
    const merged = mergeOrderDeliveryAddress(baseAddr, val.sanitized!.deliveryAddress);
    assert.equal(merged.fullServiceAddress, guestInput.deliveryAddress);
    console.log('  PASS 1: Guest orders with Name, Mobile, Address only -> Accepted');
  }

  // -------------------------------------------------------------------------
  // 2. Guest orders without Login
  // -------------------------------------------------------------------------
  {
    assert.equal(
      storefrontSrc.includes('if (!isLoggedIn)'),
      false,
      'ECommerceStorefront.handleBuyNowDirect must not block guest Buy Now with !isLoggedIn gate'
    );
    assert.equal(
      storefrontSrc.includes('setIsAuthModalOpen(true)'),
      false,
      'ECommerceStorefront must not open mandatory CustomerAuthModal on Buy Now'
    );
    assert.ok(
      checkoutSrc.includes('Continue as Guest — Order Without Account'),
      'CheckoutModal must expose non-blocking Guest option label'
    );
    assert.ok(
      checkoutSrc.includes('Login to Customer Account'),
      'CheckoutModal must expose non-blocking Login option label'
    );
    assert.ok(
      checkoutSrc.includes('Create Customer Account — Join Binary Network'),
      'CheckoutModal must expose non-blocking Create Customer Account option label'
    );
    assert.ok(
      authModalSrc.includes("defaultTab?: 'signup' | 'login'"),
      'CustomerAuthModal must forward defaultTab so Login and Signup tabs open accurately when chosen'
    );
    console.log('  PASS 2: Guest orders without Login (zero forced auth gate, clear checkout options)');
  }

  // -------------------------------------------------------------------------
  // 3. Guest order does not create an account
  // -------------------------------------------------------------------------
  {
    assert.equal(
      checkoutSrc.includes('registerUser'),
      false,
      'CheckoutModal must never auto-create an account during order placement'
    );
    assert.equal(
      checkoutSrc.includes('registerCustomerWithServer'),
      false,
      'CheckoutModal must never register network customer during order placement'
    );
    assert.equal(
      ecommerceCtxSrc.includes('registerUser'),
      false,
      'ECommerceContext must not auto-create user accounts on order placement'
    );
    assert.equal(
      ecommerceCtxSrc.includes('isGuestOrder = !authenticatedUserId'),
      true,
      'ECommerceContext must explicitly mark unauthenticated checkout orders as isGuestOrder'
    );
    console.log('  PASS 3: Guest order does not create an account');
  }

  // -------------------------------------------------------------------------
  // 4. Guest order does not create an AB- Customer ID
  // -------------------------------------------------------------------------
  {
    assert.equal(
      ecommerceCtxSrc.includes('generateUniqueCustomerId'),
      false,
      'ECommerceContext must never generate an AB- Customer ID on guest order'
    );
    assert.equal(
      ecommerceCtxSrc.includes("customerId: authenticatedUserId ? `CUST-${authenticatedUserId.slice(-5)}` : undefined"),
      true,
      'Guest orders must have undefined customerId'
    );
    assert.ok(
      invoicePdfSrc.includes('GUEST ORDER'),
      'PDF invoice template must display GUEST ORDER instead of generating/rendering a Customer ID'
    );
    assert.ok(
      checkoutSrc.includes('Guest Order — একাউন্ট ছাড়াই অর্ডার সম্পন্ন হয়েছে'),
      'Checkout confirmation must mark guest order cleanly without AB- Customer ID'
    );
    console.log('  PASS 4: Guest order does not create an AB- Customer ID');
  }

  // -------------------------------------------------------------------------
  // 5. Guest order does not enter Binary Tree
  // -------------------------------------------------------------------------
  {
    assert.ok(
      ecommerceCtxSrc.includes("target.userId &&") &&
        ecommerceCtxSrc.includes("!target.isGuestOrder") &&
        ecommerceCtxSrc.includes("target.userId !== 'guest'"),
      'ECommerceContext must suppress ORDER_DELIVERED_AND_PAID for guest orders across delivery/OTP/COD steps'
    );
    assert.ok(
      networkCtxSrc.includes("if (!userId || userId === 'guest' || isGuestOrder) return;"),
      'NetworkMarketingContext handleOrderDelivered must ignore guest orders as defense-in-depth'
    );
    console.log('  PASS 5: Guest order does not enter Binary Tree');
  }

  // -------------------------------------------------------------------------
  // 6. Guest order does not receive automatic Referral/Placement IDs
  // -------------------------------------------------------------------------
  {
    const guestEmptyOpt = validateOrderCustomerInfo({
      customerName: 'নুসরাত সুলতানা',
      mobileNumber: '01812345678',
      deliveryAddress: 'মিরপুর ১০, ঢাকা',
      referenceName: '',
      referenceId: '',
      referralId: '',
      placementInfo: '',
      additionalMobile: '',
      email: ''
    });
    assert.equal(guestEmptyOpt.isValid, true);
    assert.equal(guestEmptyOpt.sanitized?.referralId, undefined);
    assert.equal(guestEmptyOpt.sanitized?.placementInfo, undefined);
    assert.equal(guestEmptyOpt.sanitized?.referenceId, undefined);
    assert.equal(guestEmptyOpt.sanitized?.referenceName, undefined);
    assert.equal(
      ecommerceCtxSrc.includes("target.userId || 'cust-1'"),
      false,
      'ECommerceContext must never silently attribute guest orders to cust-1'
    );
    console.log('  PASS 6: Guest order does not receive automatic Referral/Placement IDs');
  }

  // -------------------------------------------------------------------------
  // 7. Existing logged-in customer can still order
  // -------------------------------------------------------------------------
  {
    const loggedInCustomer: Partial<UserProfile> = {
      id: 'cust-logged-101',
      customerId: 'AB-1000000005',
      fullName: 'রাফি আহমেদ',
      mobileNumber: '01911223344',
      mandatoryAddress: {
        id: 'addr-101',
        userId: 'cust-logged-101',
        title: 'Home',
        division: 'ঢাকা',
        district: 'ঢাকা',
        upazila: 'ধানমন্ডি',
        unionName: 'ধানমন্ডি আ/এ',
        area: 'রোড ৮',
        postalCode: '1209',
        fullServiceAddress: 'রোড ৮, ধানমন্ডি, ঢাকা',
        isMandatoryServiceAddress: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    };
    const prefill = buildOrderCustomerPrefill(loggedInCustomer);
    assert.equal(prefill.customerName, 'রাফি আহমেদ');
    assert.equal(prefill.mobileNumber, '01911223344');
    assert.equal(prefill.deliveryAddress, 'রোড ৮, ধানমন্ডি, ঢাকা');

    const val = validateOrderCustomerInfo(prefill);
    assert.equal(val.isValid, true);
    assert.ok(
      checkoutSrc.includes('isCustomerAuthenticated && (') &&
        checkoutSrc.includes("setPaymentMethod('wallet')"),
      'Logged-in customers preserve Tomok Wallet and authenticated ordering support'
    );
    console.log('  PASS 7: Existing logged-in customer can still order');
  }

  // -------------------------------------------------------------------------
  // 8, 9, 10. Existing Customer Registration, Manual Placement & Auto BFS Placement
  // -------------------------------------------------------------------------
  const { store, cleanup } = makeTempBinaryStore();
  try {
    // Verify 10-field registration form preserves Referral, Placement, Password/Confirm, AB- commit
    assert.ok(regFormSrc.includes('validateAll10Fields'), 'CustomerRegistrationForm retains 10-field validation');
    assert.ok(regFormSrc.includes('registerCustomerWithServer'), 'CustomerRegistrationForm retains atomic server registration');
    assert.ok(regFormSrc.includes('AUTO_BFS') && regFormSrc.includes('MANUAL'), 'CustomerRegistrationForm retains Manual & Auto BFS placement modes');

    const beforeState = await store.getState();
    const seqBefore = beforeState.treeState.lastAbCustomerSeq || 1000000001;

    // Step 8 & 9: Inspect an open parent & register with Manual Placement
    const bfsFirst = await store.previewPlacementByReferral('AB-1000000001');
    assert.equal(bfsFirst.found, true, 'Root referral AB-1000000001 must have an open slot for placement');
    const manualParentId = bfsFirst.placementParentNode?.id;
    assert.ok(manualParentId, 'Expected valid placementParentNode.id');
    const manualLeg = bfsFirst.position; // 'LEFT' | 'RIGHT'

    const inspected = await store.inspectPlacementParent(manualParentId);
    assert.equal(inspected.inspection?.found, true);
    assert.equal(inspected.inspection?.eligible, true);

    const manualReg = await store.registerCustomerAtomically({
      referralId: 'AB-1000000001',
      fullName: 'ম্যানুয়াল টেস্ট গ্রাহক',
      mobile: '01798765401',
      email: 'manual.test@aponbazar.test',
      address: 'ধানমন্ডি ১৫, ঢাকা',
      nidNumber: '1995261299401',
      password: 'Password123',
      confirmPassword: 'Password123',
      registrationSource: 'checkout',
      placementMode: 'manual',
      placementMethod: 'MANUAL',
      placementId: manualParentId,
      placementPosition: manualLeg
    });

    assert.equal(manualReg.success, true, `Manual placement registration should succeed: ${manualReg.message}`);
    assert.ok(manualReg.customerId?.startsWith('AB-'), `Registered customer must receive AB- ID, got ${manualReg.customerId}`);
    assert.equal(manualReg.placementId, manualParentId);
    assert.equal(manualReg.placementPosition, manualLeg);
    assert.equal((await store.getState()).treeState.lastAbCustomerSeq, seqBefore + 1);
    console.log(`  PASS 8 & 9: Customer Registration & Manual Placement assigned ${manualReg.customerId} under ${manualParentId} (${manualLeg})`);

    // Step 10: Auto BFS Placement calculates next open slot & assigns AB- Customer ID
    const bfsSecond = await store.previewPlacementByReferral('AB-1000000001');
    assert.equal(bfsSecond.found, true, 'Auto BFS must locate next open placement slot');
    const bfsParentId = bfsSecond.placementParentNode?.id;
    assert.ok(bfsParentId, 'Expected valid next BFS placementParentNode.id');
    const bfsMustAdvance =
      bfsParentId !== manualParentId || bfsSecond.position !== manualLeg;
    assert.equal(bfsMustAdvance, true, 'Auto BFS must advance past newly occupied manual slot');

    const autoReg = await store.registerCustomerAtomically({
      referralId: 'AB-1000000001',
      fullName: 'বিএফএস টেস্ট গ্রাহক',
      mobile: '01898765402',
      email: 'bfs.test@aponbazar.test',
      address: 'উত্তরা ১১, ঢাকা',
      nidNumber: '1996261299402',
      password: 'Password123',
      confirmPassword: 'Password123',
      registrationSource: 'checkout',
      placementMode: 'auto_bfs',
      placementMethod: 'AUTO_BFS',
      placementId: bfsParentId,
      placementPosition: bfsSecond.position
    });

    assert.equal(autoReg.success, true, `Auto BFS registration should succeed: ${autoReg.message}`);
    assert.ok(autoReg.customerId?.startsWith('AB-'));
    assert.notEqual(autoReg.customerId, manualReg.customerId);
    assert.equal(autoReg.placementId, bfsParentId);
    assert.equal(autoReg.placementPosition, bfsSecond.position);
    assert.equal(autoReg.placementMethod, 'AUTO_BFS');
    console.log(`  PASS 10: Auto BFS Placement assigned ${autoReg.customerId} under ${bfsParentId} (${bfsSecond.position})`);
  } finally {
    cleanup();
  }

  // -------------------------------------------------------------------------
  // 11. Existing COD and Seller-wise Sub-order/routing/settlement logic intact
  // -------------------------------------------------------------------------
  {
    const guestShippingAddress: ServiceAddress = {
      id: 'addr-guest-route-1',
      userId: 'guest',
      title: 'Guest Delivery',
      division: 'ঢাকা',
      district: 'ঢাকা',
      upazila: 'ধানমন্ডি',
      unionName: 'ধানমন্ডি আ/এ',
      area: 'রোড ১০',
      postalCode: '1209',
      fullServiceAddress: 'বাসা ৭, রোড ১০, ধানমন্ডি, ঢাকা',
      latitude: 23.7461,
      longitude: 90.3742,
      isPaurashava: true,
      distanceKm: 2,
      isMandatoryServiceAddress: true,
      createdAt: '2026-12-17T00:00:00.000Z',
      updatedAt: '2026-12-17T00:00:00.000Z'
    };

    const sampleProduct = {
      id: 'prod-guest-test-1',
      title: 'Pure Mustard Oil 1L',
      titleBn: 'খাঁটি সরিষার তেল ১ লিটার',
      categoryId: 'cat-oil',
      categoryName: 'তেল',
      vendorId: 'seller-dhk-1',
      vendorName: 'আলিফ স্টোর',
      dealer_id: 'seller-dhk-1',
      dealer_name: 'আলিফ স্টোর',
      dealer_shop_name: 'আলিফ ডিলার পয়েন্ট',
      division: 'ঢাকা',
      district: 'ঢাকা',
      upazila: 'ধানমন্ডি',
      mrp: 350,
      sellingPrice: 350,
      discount: 0,
      dealerPrice: 280,
      pvValue: 4,
      cashbackPct: 0,
      stock: 20,
      images: ['/placeholder.png'],
      rating: 4.9,
      reviewsCount: 10
    } as unknown as Product;

    const dhanmondiZone = getZoneByUpazila('ধানমন্ডি', 'ঢাকা', 'ঢাকা');

    const sellerUser = {
      id: 'seller-dhk-1',
      fullName: 'আলিফ স্টোর',
      mobileNumber: '01710000001',
      email: 'seller@aponbazar.test',
      accountStatus: 'active',
      verificationStatus: 'verified',
      primaryRole: 'seller',
      roles: ['seller'],
      zoneId: dhanmondiZone.zone_id,
      mandatoryAddress: {
        ...guestShippingAddress,
        id: 'addr-seller-1',
        userId: 'seller-dhk-1'
      }
    } as unknown as UserProfile;

    const riderUser = {
      id: 'rider-dhk-1',
      fullName: 'রফিক রাইডার',
      mobileNumber: '01710000002',
      email: 'rider@aponbazar.test',
      accountStatus: 'active',
      verificationStatus: 'verified',
      primaryRole: 'delivery_rider',
      roles: ['delivery_rider'],
      zoneId: dhanmondiZone.zone_id,
      vehicleType: 'মোটরসাইকেল',
      latitude: 23.7461,
      longitude: 90.3742,
      mandatoryAddress: {
        ...guestShippingAddress,
        id: 'addr-rider-1',
        userId: 'rider-dhk-1',
        motorcycleModel: 'মোটরসাইকেল'
      }
    } as unknown as UserProfile;

    const routing = resolveZoneOrderRouting({
      customerAddress: guestShippingAddress,
      cartItems: [
        {
          id: 'ci-guest-1',
          productId: sampleProduct.id,
          product: sampleProduct,
          quantity: 2,
          unitPrice: 320
        }
      ],
      products: [sampleProduct],
      allUsers: [sellerUser, riderUser],
      warehouses: [],
      dealerPoints: [],
      activeOrders: [],
      deliveryConfig: DEFAULT_SUPER_ADMIN_DELIVERY_CONFIG,
      totalWeightKg: 2,
      deliveryMode: 'motorcycle'
    });

    assert.equal(routing.routingOutcome, 'SAME_ZONE_ASSIGNED', 'Guest order should route to same-zone seller & rider');
    assert.equal(routing.logistics.riderId, 'rider-dhk-1');
    assert.ok(routing.logistics.dealerId || routing.logistics.vendorId);

    const totals = calculateCheckoutOrderTotals({
      items: [{ product: sampleProduct, quantity: 2 }],
      shippingCharge: 50,
      paymentMethod: 'cod'
    });
    assert.equal(totals.sellingPriceTotal, 700);
    assert.equal(totals.paymentCharge, 0);
    assert.equal(totals.grandTotal, 750);

    // Ensure Rider & Seller dashboards display guest delivery address & contact phone
    assert.ok(
      riderDashSrc.includes('order.shippingAddress?.fullServiceAddress || order.shippingAddress?.area'),
      'DeliveryRiderDashboard must prioritize fullServiceAddress for guest orders'
    );
    assert.ok(
      vendorDashSrc.includes('order.customerPhone') &&
        vendorDashSrc.includes('order.shippingAddress?.fullServiceAddress'),
      'VendorDashboard must surface customerPhone and fullServiceAddress for Sellers'
    );
    console.log('  PASS 11: COD, Seller/Rider zone routing, and Seller/Rider guest address visibility verified');
  }

  console.log('\nAll Separate Guest Product Order & Customer Registration tests passed!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});

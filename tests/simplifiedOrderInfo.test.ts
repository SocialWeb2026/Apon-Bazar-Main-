import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateOrderCustomerInfo,
  buildOrderCustomerPrefill,
  mergeOrderDeliveryAddress,
  isValidBangladeshMobile
} from '../src/lib/orderCustomerValidation';
import type { ServiceAddress, UserProfile } from '../src/types';

console.log('Running Simplified Product Order Information Tests...\n');

// 1. Order with only Name, Mobile Number, and Address -> Accepted
{
  const res = validateOrderCustomerInfo({
    customerName: 'আরিফুল ইসলাম',
    mobileNumber: '01711223344',
    deliveryAddress: 'বাড়ি ১২, রোড ৫, ধানমন্ডি, ঢাকা'
  });
  assert.equal(res.isValid, true, 'Order with only Name, Mobile, Address must be accepted');
  assert.deepEqual(res.errors, {});
  assert.equal(res.sanitized?.customerName, 'আরিফুল ইসলাম');
  assert.equal(res.sanitized?.mobileNumber, '01711223344');
  assert.equal(res.sanitized?.deliveryAddress, 'বাড়ি ১২, রোড ৫, ধানমন্ডি, ঢাকা');

  // Also accepts +880 prefix and Bengali digits using existing BD normalization
  const intlRes = validateOrderCustomerInfo({
    customerName: 'Tariqul Hasan',
    mobileNumber: '+8801812-345678',
    deliveryAddress: 'House 4, Mirpur 10, Dhaka'
  });
  assert.equal(intlRes.isValid, true);
  assert.equal(intlRes.sanitized?.mobileNumber, '01812345678');

  const bnDigitRes = validateOrderCustomerInfo({
    customerName: 'নুসরাত জাহান',
    mobileNumber: '০১৯১১০০১১২০',
    deliveryAddress: 'উত্তরা সেক্টর ৭, ঢাকা'
  });
  assert.equal(bnDigitRes.isValid, true);
  assert.equal(bnDigitRes.sanitized?.mobileNumber, '01911001120');
  console.log('  PASS 1: Order with only Name, Mobile Number, and Address -> Accepted');
}

// 2. Order with all optional fields empty -> Accepted & no auto-assigned referral/placement
{
  const res = validateOrderCustomerInfo({
    customerName: 'সাব্বির আহমেদ',
    mobileNumber: '01612345678',
    deliveryAddress: 'কাজলা, রাজশাহী',
    referenceName: '   ',
    referenceId: '',
    placementInfo: '  ',
    referralId: '',
    additionalMobile: '',
    email: '   '
  });
  assert.equal(res.isValid, true, 'Order with all optional fields empty must be accepted');
  assert.equal(res.sanitized?.referenceName, undefined);
  assert.equal(res.sanitized?.referenceId, undefined);
  assert.equal(res.sanitized?.placementInfo, undefined);
  assert.equal(res.sanitized?.referralId, undefined);
  assert.equal(res.sanitized?.additionalMobile, undefined);
  assert.equal(res.sanitized?.email, undefined);
  console.log('  PASS 2: Order with all optional fields empty -> Accepted (no auto-created referral/placement)');
}

// 3. Order with Reference and Placement information -> Accepted
{
  const res = validateOrderCustomerInfo({
    customerName: 'মাহমুদুল হক',
    mobileNumber: '01511223344',
    deliveryAddress: 'আগ্রাবাদ, চট্টগ্রাম',
    referenceName: 'মোঃ রফিকুল ইসলাম',
    referenceId: 'REF-8842',
    placementInfo: 'AB-1000000045 (Left)',
    referralId: 'AB-1000000012',
    additionalMobile: '+8801711000099',
    email: 'mahmud@example.com'
  });
  assert.equal(res.isValid, true, 'Order with optional reference & placement info must be accepted');
  assert.equal(res.sanitized?.referenceName, 'মোঃ রফিকুল ইসলাম');
  assert.equal(res.sanitized?.referenceId, 'REF-8842');
  assert.equal(res.sanitized?.placementInfo, 'AB-1000000045 (Left)');
  assert.equal(res.sanitized?.referralId, 'AB-1000000012');
  assert.equal(res.sanitized?.additionalMobile, '01711000099');
  assert.equal(res.sanitized?.email, 'mahmud@example.com');
  console.log('  PASS 3: Order with Reference and Placement information -> Accepted');
}

// 4. Missing Name -> Rejected
{
  const resEmpty = validateOrderCustomerInfo({
    customerName: '',
    mobileNumber: '01711223344',
    deliveryAddress: 'ধানমন্ডি, ঢাকা'
  });
  assert.equal(resEmpty.isValid, false, 'Empty customer name must be rejected');
  assert.ok(resEmpty.errors.customerName);

  const resWhitespace = validateOrderCustomerInfo({
    customerName: '   ',
    mobileNumber: '01711223344',
    deliveryAddress: 'ধানমন্ডি, ঢাকা'
  });
  assert.equal(resWhitespace.isValid, false, 'Whitespace customer name must be rejected');
  assert.ok(resWhitespace.errors.customerName);
  console.log('  PASS 4: Missing Name -> Rejected');
}

// 5. Missing or invalid Mobile Number -> Rejected
{
  const resMissing = validateOrderCustomerInfo({
    customerName: 'কামরুল হাসান',
    mobileNumber: '',
    deliveryAddress: 'বনানী, ঢাকা'
  });
  assert.equal(resMissing.isValid, false, 'Missing mobile number must be rejected');
  assert.ok(resMissing.errors.mobileNumber);

  const invalidNumbers = ['01112345678', '0171234567', '02712345678', 'abc', '01299999999'];
  for (const invalid of invalidNumbers) {
    assert.equal(isValidBangladeshMobile(invalid), false, `Expected invalid BD mobile: ${invalid}`);
    const resInvalid = validateOrderCustomerInfo({
      customerName: 'কামরুল হাসান',
      mobileNumber: invalid,
      deliveryAddress: 'বনানী, ঢাকা'
    });
    assert.equal(resInvalid.isValid, false, `Invalid BD mobile (${invalid}) must be rejected`);
    assert.ok(resInvalid.errors.mobileNumber);
  }
  console.log('  PASS 5: Missing / invalid Mobile Number -> Rejected');
}

// 6. Missing Delivery Address -> Rejected
{
  const resMissing = validateOrderCustomerInfo({
    customerName: 'ফারজানা আক্তার',
    mobileNumber: '01811223344',
    deliveryAddress: ''
  });
  assert.equal(resMissing.isValid, false, 'Empty delivery address must be rejected');
  assert.ok(resMissing.errors.deliveryAddress);

  const resWhitespace = validateOrderCustomerInfo({
    customerName: 'ফারজানা আক্তার',
    mobileNumber: '01811223344',
    deliveryAddress: '   \n  '
  });
  assert.equal(resWhitespace.isValid, false, 'Whitespace delivery address must be rejected');
  assert.ok(resWhitespace.errors.deliveryAddress);
  console.log('  PASS 6: Missing Delivery Address -> Rejected');
}

// 7. Logged-in customer prefill & profile non-mutation check
{
  const profileAddress: ServiceAddress = {
    id: 'addr-prof-1',
    userId: 'cust-99',
    title: 'Profile Address',
    division: 'ঢাকা',
    district: 'ঢাকা',
    upazila: 'ধানমন্ডি',
    unionName: 'ধানমন্ডি আ/এ',
    area: 'রোড ২৭',
    postalCode: '1209',
    fullServiceAddress: 'রোড ২৭, ধানমন্ডি, ঢাকা',
    latitude: 23.75,
    longitude: 90.37,
    isMandatoryServiceAddress: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  };

  const loggedInProfile: Partial<UserProfile> = {
    id: 'cust-99',
    fullName: 'রাশেদুল করিম',
    mobileNumber: '01755667788',
    referralId: 'AB-1000000001',
    placementId: 'AB-1000000002',
    mandatoryAddress: profileAddress
  };

  const prefill = buildOrderCustomerPrefill(loggedInProfile);
  assert.equal(prefill.customerName, 'রাশেদুল করিম');
  assert.equal(prefill.mobileNumber, '01755667788');
  assert.equal(prefill.deliveryAddress, 'রোড ২৭, ধানমন্ডি, ঢাকা');

  // Updating delivery address for a single order must not mutate saved profile address
  const orderAddress = mergeOrderDeliveryAddress(
    profileAddress,
    'অফিস: গুলশান ২, ঢাকা'
  );
  assert.equal(orderAddress.fullServiceAddress, 'অফিস: গুলশান ২, ঢাকা');
  assert.equal(profileAddress.fullServiceAddress, 'রোড ২৭, ধানমন্ডি, ঢাকা');

  const guestPrefill = buildOrderCustomerPrefill(null);
  assert.deepEqual(guestPrefill, {
    customerName: '',
    mobileNumber: '',
    deliveryAddress: ''
  });
  console.log('  PASS 7: Logged-in prefill & profile non-overwrite verified');
}

// 8. Code integrity checks on CheckoutModal & ECommerceContext
{
  const checkoutSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/shop/CheckoutModal.tsx'),
    'utf8'
  );
  const ecommerceSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/context/ECommerceContext.tsx'),
    'utf8'
  );

  assert.equal(
    checkoutSource.includes('updateMandatoryAddress'),
    false,
    'CheckoutModal must not overwrite customer profile via updateMandatoryAddress'
  );
  assert.equal(
    checkoutSource.includes('<CustomerRegistrationForm'),
    false,
    'CheckoutModal must not force registration with referral/placement fields before ordering'
  );
  assert.equal(
    checkoutSource.includes('validateOrderCustomerInfo'),
    true,
    'CheckoutModal must use validateOrderCustomerInfo'
  );
  assert.equal(
    ecommerceSource.includes('validateOrderCustomerInfo'),
    true,
    'ECommerceContext.placeOrder must validate customer info via validateOrderCustomerInfo'
  );
  console.log('  PASS 8: CheckoutModal & ECommerceContext structural checks passed');
}

console.log('\nAll Simplified Product Order Information tests passed!');

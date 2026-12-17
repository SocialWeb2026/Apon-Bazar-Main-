/**
 * Simplified Product Order Customer Validation & Sanitization
 * Project: APON BAZAR (আপন বাজার)
 *
 * Mandatory fields (ONLY 3):
 *  1. Customer Name (non-empty)
 *  2. Mobile Number (valid Bangladesh mobile number: 01[3-9]XXXXXXXX)
 *  3. Delivery Address (non-empty)
 *
 * All other customer/order fields (referenceName, referenceId, placementInfo,
 * referralId, additionalMobile, email) are strictly optional and never auto-created
 * or required to place an order.
 */

import { ServiceAddress, UserProfile } from '../types';
import { normalizeBDMobileNumber } from './security';

export const BD_MOBILE_REGEX = /^01[3-9]\d{8}$/;

export interface OrderCustomerInfoInput {
  customerName: string;
  mobileNumber: string;
  deliveryAddress: string;
  referenceName?: string;
  referenceId?: string;
  placementInfo?: string;
  referralId?: string;
  additionalMobile?: string;
  email?: string;
}

export interface ValidatedOrderCustomerInfo {
  customerName: string;
  mobileNumber: string;
  deliveryAddress: string;
  referenceName?: string;
  referenceId?: string;
  placementInfo?: string;
  referralId?: string;
  additionalMobile?: string;
  email?: string;
}

export interface OrderCustomerValidationErrors {
  customerName?: string;
  mobileNumber?: string;
  deliveryAddress?: string;
}

export interface OrderCustomerValidationResult {
  isValid: boolean;
  errors: OrderCustomerValidationErrors;
  firstError?: string;
  sanitized?: ValidatedOrderCustomerInfo;
}

function cleanOptionalText(value?: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanOptionalMobile(value?: string): string | undefined {
  const trimmed = cleanOptionalText(value);
  if (!trimmed) return undefined;
  const normalized = normalizeBDMobileNumber(trimmed);
  if (BD_MOBILE_REGEX.test(normalized)) {
    return normalized;
  }
  return trimmed;
}

export function isValidBangladeshMobile(rawMobile?: string): boolean {
  if (typeof rawMobile !== 'string' || !rawMobile.trim()) return false;
  const normalized = normalizeBDMobileNumber(rawMobile);
  return BD_MOBILE_REGEX.test(normalized);
}

/**
 * Validates simplified order customer details.
 * Rejects ONLY when Customer Name, Mobile Number, or Delivery Address is missing/invalid.
 * Never rejects when optional fields are omitted or left empty.
 * Never auto-assigns referralId or placementInfo when left empty.
 */
export function validateOrderCustomerInfo(
  input: Partial<OrderCustomerInfoInput> | null | undefined
): OrderCustomerValidationResult {
  const errors: OrderCustomerValidationErrors = {};

  const customerName = typeof input?.customerName === 'string' ? input.customerName.trim() : '';
  const rawMobile = typeof input?.mobileNumber === 'string' ? input.mobileNumber.trim() : '';
  const normalizedMobile = normalizeBDMobileNumber(rawMobile);
  const deliveryAddress =
    typeof input?.deliveryAddress === 'string' ? input.deliveryAddress.trim() : '';

  if (!customerName) {
    errors.customerName = 'গ্রাহকের নাম আবশ্যক (Customer Name is required)।';
  }

  if (!rawMobile) {
    errors.mobileNumber = 'মোবাইল নম্বর আবশ্যক (Mobile Number is required)।';
  } else if (!BD_MOBILE_REGEX.test(normalizedMobile)) {
    errors.mobileNumber =
      'সঠিক বাংলাদেশি মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।';
  }

  if (!deliveryAddress) {
    errors.deliveryAddress = 'ডেলিভারি ঠিকানা আবশ্যক (Delivery Address is required)।';
  }

  const firstError =
    errors.customerName || errors.mobileNumber || errors.deliveryAddress;

  if (firstError) {
    return {
      isValid: false,
      errors,
      firstError
    };
  }

  return {
    isValid: true,
    errors: {},
    sanitized: {
      customerName,
      mobileNumber: normalizedMobile,
      deliveryAddress,
      referenceName: cleanOptionalText(input?.referenceName),
      referenceId: cleanOptionalText(input?.referenceId),
      placementInfo: cleanOptionalText(input?.placementInfo),
      referralId: cleanOptionalText(input?.referralId),
      additionalMobile: cleanOptionalMobile(input?.additionalMobile),
      email: cleanOptionalText(input?.email)
    }
  };
}

/**
 * Prefills ONLY the three mandatory fields from an authenticated customer profile
 * without altering the saved profile or auto-populating referral/placement info.
 */
export function buildOrderCustomerPrefill(
  user?: Partial<UserProfile> | null
): Pick<OrderCustomerInfoInput, 'customerName' | 'mobileNumber' | 'deliveryAddress'> {
  if (!user || !user.id || user.id === 'guest') {
    return {
      customerName: '',
      mobileNumber: '',
      deliveryAddress: ''
    };
  }

  const addr = user.mandatoryAddress;
  const derivedAddress =
    addr?.fullServiceAddress?.trim() ||
    [addr?.houseNo, addr?.roadNo, addr?.area, addr?.unionName, addr?.upazila, addr?.district]
      .filter((part): part is string => Boolean(part && part.trim()))
      .join(', ');

  return {
    customerName: (user.fullName || '').trim(),
    mobileNumber: (user.mobileNumber || '').trim(),
    deliveryAddress: derivedAddress.trim()
  };
}

/**
 * Merges customer-entered delivery address with optional zone/location metadata
 * without mutating any profile record.
 */
export function mergeOrderDeliveryAddress(
  baseAddress: ServiceAddress,
  deliveryAddressText: string
): ServiceAddress {
  const trimmed = deliveryAddressText.trim();
  return {
    ...baseAddress,
    area: baseAddress.area?.trim() ? baseAddress.area : trimmed,
    fullServiceAddress: trimmed,
    updatedAt: new Date().toISOString()
  };
}

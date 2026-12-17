/**
 * Complete Checkout & Order Placement Modal Component
 * Project: Apon Bazar / আপন বাজার
 */

import React, { useState, useMemo, useEffect } from 'react';
import { useECommerce } from '../../context/ECommerceContext';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { BrandLogo } from '../common/BrandLogo';
import { formatPV, formatTP } from '../../lib/ecommerce-data';
import {
  calculateProductPricing,
  calculatePaymentCharge,
  calculateCheckoutOrderTotals,
  formatPrice,
  getOrderAvailablePaymentMethods,
  getStoredPaymentCharges
} from '../../lib/pricing';
import { calculateCartDelivery } from '../../lib/deliveryWeightCalculator';
import { downloadInvoicePDF, printInvoiceView } from '../../lib/invoicePdfGenerator';
import {
  validateOrderCustomerInfo,
  buildOrderCustomerPrefill,
  mergeOrderDeliveryAddress,
  OrderCustomerValidationErrors
} from '../../lib/orderCustomerValidation';
import { ServiceAddress, PaymentMethod, Order } from '../../types';
import { BDAddressPicker, BDAddressFields } from '../common/BDAddressPicker';
import {
  getZoneByUpazila,
  getZoneForDealer,
  getZoneById,
  determineZoneDeliveryType,
  isSameZone,
  resolveValidatedCoordinatesForZone
} from '../../services/DeliveryZoneService';
import {
  getProductZoneDealer,
  resolveProductPrimaryZoneId
} from '../../services/DealerInventoryService';
import { resolveZoneOrderRouting } from '../../services/RiderAssignmentService';
import {
  X,
  CreditCard,
  Wallet,
  ShieldCheck,
  CheckCircle2,
  Printer,
  Download,
  ShoppingBag,
  Building2,
  DollarSign,
  Loader2,
  AlertCircle,
  Coins,
  QrCode,
  FileText,
  MapPin,
  Compass,
  ArrowRight,
  User,
  Phone,
  ChevronDown,
  ChevronUp,
  LogIn,
  UserPlus
} from 'lucide-react';
import { CustomerAuthModal } from '../auth/CustomerAuthModal';

interface CheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  directProductOrder?: {
    product: any;
    selectedVariant?: any;
    quantity: number;
  };
}

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  isOpen,
  onClose,
  directProductOrder
}) => {
  const { t } = useLanguage();
  const { currentUser, isLoggedIn, users } = useAuth();
  const isCustomerAuthenticated = Boolean(isLoggedIn && currentUser && currentUser.id !== 'guest');
  const {
    cart,
    products,
    warehouses,
    orders,
    couponDiscountAmount,
    placeOrder,
    calculateNearestLogistics,
    deliveryConfig
  } = useECommerce();

  // Simplified 3 Mandatory Customer Fields
  const initialPrefill = buildOrderCustomerPrefill(isCustomerAuthenticated ? currentUser : null);
  const [customerName, setCustomerName] = useState<string>(initialPrefill.customerName);
  const [mobileNumber, setMobileNumber] = useState<string>(initialPrefill.mobileNumber);
  const [deliveryAddress, setDeliveryAddress] = useState<string>(initialPrefill.deliveryAddress);

  // Strictly Optional Order Fields (never required, never auto-assigned)
  const [additionalMobile, setAdditionalMobile] = useState<string>('');
  const [customerEmail, setCustomerEmail] = useState<string>('');
  const [referenceName, setReferenceName] = useState<string>('');
  const [referenceId, setReferenceId] = useState<string>('');
  const [referralId, setReferralId] = useState<string>('');
  const [placementInfo, setPlacementInfo] = useState<string>('');
  const [showOptionalFields, setShowOptionalFields] = useState<boolean>(false);
  const [showZoneAddressPicker, setShowZoneAddressPicker] = useState<boolean>(false);
  const [fieldErrors, setFieldErrors] = useState<OrderCustomerValidationErrors>({});

  // Address Form State via BDAddressFields (optional zone refinement with zone-validated defaults)
  const initialDiv = currentUser?.mandatoryAddress?.division || 'ঢাকা';
  const initialDist = currentUser?.mandatoryAddress?.district || 'ঢাকা';
  const initialUpz = currentUser?.mandatoryAddress?.upazila || 'ধানমন্ডি';
  const initialValidatedCoords = resolveValidatedCoordinatesForZone(
    currentUser?.mandatoryAddress?.latitude,
    currentUser?.mandatoryAddress?.longitude,
    { division: initialDiv, district: initialDist, upazila: initialUpz }
  );

  const [addressData, setAddressData] = useState<BDAddressFields>({
    division: initialDiv,
    district: initialDist,
    upazila: initialUpz,
    unionName: currentUser?.mandatoryAddress?.unionName || 'ধানমন্ডি আ/এ',
    ward: currentUser?.mandatoryAddress?.ward || 'ওয়ার্ড ০১',
    area: currentUser?.mandatoryAddress?.area || '',
    marketBazar: currentUser?.mandatoryAddress?.marketBazar || '',
    postalCode: currentUser?.mandatoryAddress?.postalCode || '১২০৯',
    fullServiceAddress: initialPrefill.deliveryAddress,
    latitude: initialValidatedCoords.lat,
    longitude: initialValidatedCoords.lng
  });
  const [isPaurashava, setIsPaurashava] = useState<boolean>(currentUser?.mandatoryAddress?.isPaurashava !== undefined ? currentUser.mandatoryAddress.isPaurashava : true);
  const [distanceKm, setDistanceKm] = useState<number>(currentUser?.mandatoryAddress?.distanceKm !== undefined ? currentUser.mandatoryAddress.distanceKm : 1);

  // Delivery, Payment, Loading, Error
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cod');
  const [notes, setNotes] = useState('');
  const [confirmedOrder, setConfirmedOrder] = useState<Order | null>(null);
  const [isPlacingOrder, setIsPlacingOrder] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [authModalTab, setAuthModalTab] = useState<'login' | 'signup' | null>(null);

  // Prefill ONLY the 3 mandatory fields from logged-in profile on open (never overwrite profile)
  useEffect(() => {
    if (!isOpen) return;
    setConfirmedOrder(null);
    setErrorMessage(null);
    setFieldErrors({});

    const prefill = buildOrderCustomerPrefill(isCustomerAuthenticated ? currentUser : null);
    setCustomerName(prefill.customerName);
    setMobileNumber(prefill.mobileNumber);
    setDeliveryAddress(prefill.deliveryAddress);

    setAdditionalMobile('');
    setCustomerEmail('');
    setReferenceName('');
    setReferenceId('');
    setReferralId('');
    setPlacementInfo('');
    setAuthModalTab(null);
  }, [isOpen, isCustomerAuthenticated, currentUser?.id]);

  const baseAddress: ServiceAddress = {
    id: 'addr-checkout',
    userId: isCustomerAuthenticated && currentUser?.id ? currentUser.id : 'guest',
    title: 'চেকআউট ডেলিভারি ঠিকানা',
    division: addressData.division,
    district: addressData.district,
    upazila: addressData.upazila,
    unionName: addressData.unionName,
    ward: addressData.ward,
    area: addressData.area,
    marketBazar: addressData.marketBazar,
    postalCode: addressData.postalCode,
    fullServiceAddress: deliveryAddress.trim() || addressData.fullServiceAddress,
    latitude: addressData.latitude,
    longitude: addressData.longitude,
    isPaurashava,
    distanceKm,
    isMandatoryServiceAddress: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const currentAddress: ServiceAddress = mergeOrderDeliveryAddress(
    baseAddress,
    deliveryAddress || baseAddress.fullServiceAddress
  );

  const logistics = calculateNearestLogistics(currentAddress);

  // Dynamic Price & Order Summary Calculations from Cart / Product Data
  const checkoutItems = directProductOrder
    ? [
        (() => {
          const pricing = calculateProductPricing(
            directProductOrder.product,
            directProductOrder.quantity,
            directProductOrder.selectedVariant
          );
          return {
            title: directProductOrder.product.titleBn || directProductOrder.product.title,
            quantity: directProductOrder.quantity,
            mrp: pricing.mrp,
            sellingPrice: pricing.sellingPrice,
            discount: pricing.totalDiscount,
            itemTotal: pricing.totalSellingPrice,
            itemMrpTotal: pricing.totalMrp,
            pv: pricing.totalPv,
            cashback: Math.round((pricing.sellingPrice * (directProductOrder.product.cashbackPct || 0)) / 100) * directProductOrder.quantity
          };
        })()
      ]
    : cart.map((item) => {
        const pricing = calculateProductPricing(item.product, item.quantity, item.selectedVariant);
        return {
          title: item.productTitle || item.product?.titleBn || item.product?.title || 'পণ্য',
          quantity: item.quantity,
          mrp: pricing.mrp,
          sellingPrice: pricing.sellingPrice,
          discount: pricing.totalDiscount,
          itemTotal: pricing.totalSellingPrice,
          itemMrpTotal: pricing.totalMrp,
          pv: pricing.totalPv,
          cashback: Math.round((pricing.sellingPrice * (item.product?.cashbackPct || 0)) / 100) * item.quantity
        };
      });

  const totalMrp = checkoutItems.reduce((acc, item) => acc + item.itemMrpTotal, 0);
  const totalSellingPrice = checkoutItems.reduce((acc, item) => acc + item.itemTotal, 0);
  const totalDiscount = Math.max(0, totalMrp - totalSellingPrice);
  const totalPv = checkoutItems.reduce((acc, item) => acc + item.pv, 0);
  const couponDiscount = directProductOrder ? 0 : couponDiscountAmount;

  // Products involved in this checkout
  const orderProducts = useMemo(() => {
    if (directProductOrder) {
      return [directProductOrder.product];
    }
    return cart.map((i) => i.product || products.find((p) => p.id === i.productId)).filter(Boolean);
  }, [directProductOrder, cart, products]);

  // Determine allowed payment methods based on products in the order
  const availablePaymentOptions = useMemo(() => {
    return getOrderAvailablePaymentMethods(orderProducts);
  }, [orderProducts]);

  // Load configured payment charges (e.g. customized by Super Admin)
  const paymentChargesConfig = useMemo(() => {
    return getStoredPaymentCharges();
  }, []);

  // Gracefully fallback if selected payment method is not allowed by this order's products
  useEffect(() => {
    if (paymentMethod === 'cod' && !availablePaymentOptions.cod) {
      if (availablePaymentOptions.bkash) setPaymentMethod('online_bkash');
      else if (availablePaymentOptions.nagad) setPaymentMethod('online_nagad');
      else if (availablePaymentOptions.rocket) setPaymentMethod('online_rocket');
      else if (availablePaymentOptions.bank) setPaymentMethod('bank_transfer');
      else setPaymentMethod('wallet');
    } else if (paymentMethod === 'online_bkash' && !availablePaymentOptions.bkash) {
      if (availablePaymentOptions.cod) setPaymentMethod('cod');
      else if (availablePaymentOptions.nagad) setPaymentMethod('online_nagad');
      else if (availablePaymentOptions.rocket) setPaymentMethod('online_rocket');
      else if (availablePaymentOptions.bank) setPaymentMethod('bank_transfer');
      else setPaymentMethod('wallet');
    } else if (paymentMethod === 'online_nagad' && !availablePaymentOptions.nagad) {
      if (availablePaymentOptions.cod) setPaymentMethod('cod');
      else if (availablePaymentOptions.bkash) setPaymentMethod('online_bkash');
      else if (availablePaymentOptions.rocket) setPaymentMethod('online_rocket');
      else if (availablePaymentOptions.bank) setPaymentMethod('bank_transfer');
      else setPaymentMethod('wallet');
    } else if (paymentMethod === 'online_rocket' && !availablePaymentOptions.rocket) {
      if (availablePaymentOptions.cod) setPaymentMethod('cod');
      else if (availablePaymentOptions.bkash) setPaymentMethod('online_bkash');
      else if (availablePaymentOptions.nagad) setPaymentMethod('online_nagad');
      else if (availablePaymentOptions.bank) setPaymentMethod('bank_transfer');
      else setPaymentMethod('wallet');
    } else if (paymentMethod === 'bank_transfer' && !availablePaymentOptions.bank) {
      if (availablePaymentOptions.cod) setPaymentMethod('cod');
      else if (availablePaymentOptions.bkash) setPaymentMethod('online_bkash');
      else if (availablePaymentOptions.nagad) setPaymentMethod('online_nagad');
      else if (availablePaymentOptions.rocket) setPaymentMethod('online_rocket');
      else setPaymentMethod('wallet');
    }
  }, [availablePaymentOptions, paymentMethod]);

  // Guests cannot spend an authenticated wallet balance; fall back to COD if needed
  useEffect(() => {
    if (!isCustomerAuthenticated && paymentMethod === 'wallet') {
      setPaymentMethod(availablePaymentOptions.cod ? 'cod' : 'online_bkash');
    }
  }, [isCustomerAuthenticated, paymentMethod, availablePaymentOptions.cod]);

  // Delivery Zone Foundation (1 Upazila/Thana = 1 Delivery Zone)
  const customerZone = useMemo(() => {
    return getZoneByUpazila(addressData.upazila, addressData.district, addressData.division);
  }, [addressData.upazila, addressData.district, addressData.division]);

  const dealerZone = useMemo(() => {
    const firstProd = orderProducts[0];
    if (!firstProd) return customerZone;
    const sameZoneStock = getProductZoneDealer(firstProd, customerZone.zone_id);
    if (sameZoneStock?.zoneId) {
      return getZoneById(sameZoneStock.zoneId) || customerZone;
    }
    const primaryZoneId = resolveProductPrimaryZoneId(firstProd);
    if (primaryZoneId) {
      return (
        getZoneById(primaryZoneId) ||
        getZoneForDealer({ upazila: firstProd.upazila, district: firstProd.district })
      );
    }
    if (firstProd.upazila || firstProd.district) {
      return getZoneForDealer({ upazila: firstProd.upazila, district: firstProd.district });
    }
    return customerZone;
  }, [orderProducts, customerZone]);

  const zoneDecision = useMemo(() => {
    return determineZoneDeliveryType(dealerZone, customerZone);
  }, [dealerZone, customerZone]);

  const checkoutCartItemsInput = useMemo(() => {
    return directProductOrder
      ? [
          {
            product: directProductOrder.product,
            selectedVariant: directProductOrder.selectedVariant,
            quantity: directProductOrder.quantity
          }
        ]
      : cart
          .map((i) => ({
            product: (i.product || products.find((p) => p.id === i.productId))!,
            selectedVariant: i.selectedVariant,
            quantity: i.quantity
          }))
          .filter((i) => Boolean(i.product));
  }, [directProductOrder, cart, products]);

  // Unified Delivery Cost Calculation (1:1 parity with ECommerceContext.placeOrder)
  const isSameCustomerDealerZone = isSameZone(dealerZone.zone_id, customerZone.zone_id);

  const deliveryCalcResult = useMemo(() => {
    return calculateCartDelivery(
      checkoutCartItemsInput,
      currentAddress,
      products,
      products,
      distanceKm,
      deliveryConfig,
      undefined,
      { pricingCategoryOverride: isSameCustomerDealerZone ? 'WITHIN_ZONE' : 'OUT_OF_ZONE' }
    );
  }, [checkoutCartItemsInput, currentAddress, products, distanceKm, deliveryConfig, isSameCustomerDealerZone]);

  // Live Zone-Based Dealer & Rider Routing Preview
  const routingPreview = useMemo(() => {
    return resolveZoneOrderRouting({
      customerAddress: currentAddress,
      cartItems: checkoutCartItemsInput.map((ci, idx) => ({
        id: `preview-${idx}`,
        productId: ci.product.id,
        product: ci.product,
        selectedVariant: ci.selectedVariant,
        quantity: ci.quantity,
        unitPrice: ci.product.sellingPrice || ci.product.mrp || 0
      })),
      products,
      allUsers: users || [],
      warehouses: warehouses || [],
      dealerPoints: deliveryConfig?.dealerPoints || [],
      activeOrders: orders || [],
      deliveryConfig,
      totalWeightKg: deliveryCalcResult.totalWeightKg,
      deliveryMode: deliveryCalcResult.deliverySnapshot?.deliveryMode
    });
  }, [currentAddress, checkoutCartItemsInput, products, users, warehouses, deliveryConfig, orders, deliveryCalcResult]);

  const outOfZonePreviewCalc = useMemo(() => {
    if (routingPreview.routingOutcome !== 'OUT_OF_ZONE_APPROVAL_REQUIRED') return null;
    return calculateCartDelivery(
      checkoutCartItemsInput,
      currentAddress,
      products,
      products,
      distanceKm,
      deliveryConfig,
      undefined,
      { pricingCategoryOverride: 'OUT_OF_ZONE' }
    );
  }, [routingPreview.routingOutcome, checkoutCartItemsInput, currentAddress, products, distanceKm, deliveryConfig]);

  // Initial customer charge uses standard Within-Zone (or cross-zone rate if dealer is cross-zone);
  // Out-of-Zone rider extra charge is ONLY added after Officer Approval + Customer Consent.
  const shippingCharge =
    deliveryCalcResult.totalDeliveryCost !== undefined ? deliveryCalcResult.totalDeliveryCost : 50;

  // Unified Order Totals Calculation (1:1 parity with ECommerceContext.placeOrder, Invoice & all 6 payment methods)
  const checkoutTotals = useMemo(() => {
    return calculateCheckoutOrderTotals({
      items: checkoutCartItemsInput,
      shippingCharge,
      paymentMethod,
      couponDiscount,
      customPaymentCharges: paymentChargesConfig
    });
  }, [checkoutCartItemsInput, shippingCharge, paymentMethod, couponDiscount, paymentChargesConfig]);

  const taxAmount = checkoutTotals.totalVatTax;
  const hasExcludedVat = checkoutTotals.hasExcludedVat;
  const checkoutSubtotal = checkoutTotals.checkoutSubtotal;
  const paymentChargeResult = {
    rate: checkoutTotals.paymentChargeRate,
    percentText: checkoutTotals.paymentChargePercentText,
    charge: checkoutTotals.paymentCharge
  };
  const paymentCharge = checkoutTotals.paymentCharge;
  const totalPayable = checkoutTotals.grandTotal;

  const handleConfirmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});

    const customerInput = {
      customerName,
      mobileNumber,
      deliveryAddress,
      referenceName,
      referenceId,
      placementInfo,
      referralId,
      additionalMobile,
      email: customerEmail
    };

    const validation = validateOrderCustomerInfo(customerInput);
    if (!validation.isValid || !validation.sanitized) {
      setFieldErrors(validation.errors);
      setErrorMessage(
        validation.firstError ||
          'অনুগ্রহ করে গ্রাহকের নাম, সঠিক মোবাইল নম্বর এবং ডেলিভারি ঠিকানা প্রদান করুন।'
      );
      return;
    }

    if (!directProductOrder && (!cart || cart.length === 0)) {
      setErrorMessage('আপনার শপিং কার্ট খালি! অনুগ্রহ করে কোনো পণ্য কার্টে যোগ করে পুনরায় চেষ্টা করুন।');
      return;
    }

    setIsPlacingOrder(true);

    try {
      await new Promise((resolve) => setTimeout(resolve, 350));

      const orderShippingAddress = mergeOrderDeliveryAddress(
        currentAddress,
        validation.sanitized.deliveryAddress
      );

      const order = placeOrder(
        orderShippingAddress,
        paymentMethod,
        notes.trim() || undefined,
        directProductOrder,
        customerInput
      );

      if (order) {
        setConfirmedOrder(order);
      } else {
        setErrorMessage('অর্ডার প্লেস করা সম্ভব হয়নি! অনুগ্রহ করে তথ্য পরীক্ষা করে পুনরায় চেষ্টা করুন।');
      }
    } catch (err: any) {
      console.error('Order creation error:', err);
      setErrorMessage(
        err?.message || 'অর্ডার প্রসেস করার সময় সমস্যা দেখা দিয়েছে। অনুগ্রহ করে পুনরায় চেষ্টা করুন।'
      );
    } finally {
      setIsPlacingOrder(false);
    }
  };

  const handlePrintInvoice = () => {
    window.print();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl relative flex flex-col my-auto text-xs sm:text-sm">
        
        {/* Header */}
        <div className="p-4 sm:p-6 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between bg-neutral-50 dark:bg-neutral-800/60 sticky top-0 z-10">
          <div className="flex items-center gap-2.5">
            <BrandLogo size="xs" iconOnly={true} className="shrink-0" />
            <h2 className="font-black text-neutral-900 dark:text-white text-base">
              {confirmedOrder
                ? 'অর্ডার ইনভয়েস ও কনফার্মেশন'
                : 'অর্ডার চেকআউট ও ডেলিভারি তথ্য'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-500"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        {confirmedOrder ? (
          /* Printable Invoice Screen */
          <div className="p-6 space-y-6 print:p-0">
            <div className="p-6 bg-emerald-50 dark:bg-emerald-950/60 rounded-2xl border border-emerald-200 dark:border-emerald-800 text-center space-y-2">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 dark:text-emerald-400 mx-auto animate-bounce" />
              <h3 className="text-lg font-black text-emerald-900 dark:text-emerald-200">
                ধন্যবাদ! আপনার অর্ডার সফলভাবে গৃহীত হয়েছে।
              </h3>
              <p className="text-xs text-emerald-700 dark:text-emerald-300">
                অর্ডার নম্বর: <strong className="font-mono text-sm">{confirmedOrder.id}</strong>
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-200">
                <span>
                  অর্ডার স্ট্যাটাস: <span className="bg-emerald-200 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-100 px-2.5 py-0.5 rounded-md font-mono text-xs uppercase">Order Placed</span>
                </span>
                {confirmedOrder.isGuestOrder ? (
                  <span className="bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-200 px-2.5 py-0.5 rounded-md text-xs border border-amber-300 dark:border-amber-800">
                    Guest Order — একাউন্ট ছাড়াই অর্ডার সম্পন্ন হয়েছে
                  </span>
                ) : confirmedOrder.customerId ? (
                  <span className="bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 px-2.5 py-0.5 rounded-md font-mono text-xs border border-emerald-300">
                    {confirmedOrder.customerId}
                  </span>
                ) : null}
              </div>
              <div className="inline-block px-3 py-1 bg-white dark:bg-neutral-900 rounded-lg text-xs font-bold text-neutral-800 dark:text-neutral-200 border border-emerald-300">
                ডেলিভারি ওটিপি কোড: <strong className="text-rose-600 font-mono text-sm">{confirmedOrder.otpCode}</strong> (রাইডারকে দেখাবেন)
              </div>
            </div>

            {/* Invoice Breakdown */}
            <div id={`checkout-printable-invoice-${confirmedOrder.id}`} className="p-5 bg-neutral-50 dark:bg-neutral-800/40 rounded-2xl border border-neutral-200 dark:border-neutral-700 space-y-4">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-neutral-200 dark:border-neutral-700 pb-3">
                <div className="flex items-center gap-3">
                  <BrandLogo size="md" iconOnly={true} className="shrink-0" />
                  <div>
                    <h4 className="font-black text-neutral-900 dark:text-white text-base flex items-center gap-1.5">
                      <span className="text-emerald-700 dark:text-emerald-400">Apon</span>
                      <span className="text-orange-500">Bazar</span>
                      <span className="text-xs font-bold text-neutral-500">ইনভয়েস (Official Invoice)</span>
                    </h4>
                    <p className="text-[11px] text-neutral-500 font-mono mt-0.5">
                      Invoice No: <strong className="text-emerald-600 dark:text-emerald-400 font-bold">{confirmedOrder.invoiceNumber || `INV-${confirmedOrder.id}`}</strong> • তারিখ: {confirmedOrder.createdAt}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-auto">
                  <button
                    type="button"
                    onClick={() => downloadInvoicePDF(confirmedOrder, `checkout-printable-invoice-${confirmedOrder.id}`)}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 shadow-xs transition-all active:scale-98 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download PDF</span>
                  </button>

                  <button
                    type="button"
                    onClick={handlePrintInvoice}
                    className="px-3.5 py-2 bg-neutral-200 dark:bg-neutral-700 text-neutral-800 dark:text-neutral-200 rounded-xl font-bold text-xs flex items-center gap-1.5 hover:bg-neutral-300 transition-all cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    <span>প্রিন্ট</span>
                  </button>
                </div>
              </div>

              {/* Shipping Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="font-bold text-neutral-500 block text-[10px]">গ্রাহকের নাম ও ডেলিভারি ঠিকানা:</span>
                  <p className="font-bold text-neutral-900 dark:text-white">{confirmedOrder.customerName || 'গ্রাহক'}</p>
                  <p className="text-neutral-600 dark:text-neutral-300">মোবাইল: {confirmedOrder.customerPhone || 'N/A'}</p>
                  {confirmedOrder.additionalPhone && (
                    <p className="text-neutral-500 text-[11px]">অতিরিক্ত নম্বর: {confirmedOrder.additionalPhone}</p>
                  )}
                  {confirmedOrder.customerEmail && (
                    <p className="text-neutral-500 text-[11px]">ইমেইল: {confirmedOrder.customerEmail}</p>
                  )}
                  <p className="text-neutral-500 text-[11px]">
                    {confirmedOrder.shippingAddress?.fullServiceAddress ||
                      [
                        confirmedOrder.shippingAddress?.area,
                        confirmedOrder.shippingAddress?.unionName,
                        confirmedOrder.shippingAddress?.upazila,
                        confirmedOrder.shippingAddress?.district
                      ].filter(Boolean).join(', ') || 'ঠিকানা সংগৃহীত'}
                  </p>
                  {(confirmedOrder.referenceName || confirmedOrder.referenceId || confirmedOrder.referralId || confirmedOrder.placementInfo) && (
                    <div className="mt-1 pt-1 border-t border-neutral-200 dark:border-neutral-700 text-[10px] text-neutral-500 space-y-0.5">
                      {(confirmedOrder.referenceName || confirmedOrder.referenceId) && (
                        <p>রেফারেন্স: {[confirmedOrder.referenceName, confirmedOrder.referenceId].filter(Boolean).join(' · ')}</p>
                      )}
                      {confirmedOrder.referralId && <p>রেফারেল আইডি: {confirmedOrder.referralId}</p>}
                      {confirmedOrder.placementInfo && <p>প্লেসমেন্ট তথ্য: {confirmedOrder.placementInfo}</p>}
                    </div>
                  )}
                </div>

                <div>
                  <span className="font-bold text-neutral-500 block text-[10px]">অটো-অ্যাসাইন লজিস্টিকস হাব:</span>
                  <p className="font-bold text-emerald-600 dark:text-emerald-400">{confirmedOrder.logistics?.vendorShopName || 'কেন্দ্রীয় লজিস্টিকস হাব'}</p>
                  <p className="text-neutral-600 dark:text-neutral-300 text-[11px]">
                    নির্ধারিত রাইডার: {confirmedOrder.logistics?.riderName || 'রাইডার পাওয়া যায়নি'}
                    {confirmedOrder.logistics?.riderFound && confirmedOrder.logistics?.riderDistanceKm ? ` (${confirmedOrder.logistics.riderDistanceKm} km)` : ''}
                  </p>
                  <p className="text-neutral-500 text-[11px]">পেমেন্ট মেথড: {(confirmedOrder.paymentMethod || 'cod').toUpperCase()}</p>
                </div>
              </div>

              {/* Delivery Zone Foundation Snapshot on Invoice */}
              {confirmedOrder.zoneSnapshot && (
                <div className="p-3 bg-emerald-50/80 dark:bg-emerald-950/40 rounded-xl border border-emerald-200 dark:border-emerald-800 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-extrabold text-emerald-900 dark:text-emerald-300 flex items-center gap-1.5">
                      <Compass className="w-3.5 h-3.5 text-emerald-600" />
                      <span>ডেলিভারি জোন স্ন্যাপশট</span>
                    </span>
                    <div className="flex items-center gap-2 text-[11px] font-bold text-neutral-700 dark:text-neutral-200">
                      <span>
                        {confirmedOrder.deliveryCategory === 'OUT_OF_ZONE'
                          ? 'OUT OF ZONE (আন্তঃজোন)'
                          : 'WITHIN ZONE (একই জোন)'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{confirmedOrder.zoneSnapshot.deliveryTypeBn}</span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px] text-neutral-600 dark:text-neutral-300">
                    <div>
                      <span className="text-neutral-400 block text-[10px]">গ্রাহক জোন (Customer Zone):</span>
                      <strong>{confirmedOrder.zoneSnapshot.customerZone.zone_name_bn}</strong> ({confirmedOrder.zoneSnapshot.customerZone.division} → {confirmedOrder.zoneSnapshot.customerZone.district} → {confirmedOrder.zoneSnapshot.customerZone.upazila})
                    </div>
                    <div>
                      <span className="text-neutral-400 block text-[10px]">ডিলার জোন (Dealer Pickup Zone):</span>
                      <strong>{confirmedOrder.zoneSnapshot.dealerZone.zone_name_bn}</strong> ({confirmedOrder.zoneSnapshot.dealerZone.division} → {confirmedOrder.zoneSnapshot.dealerZone.district} → {confirmedOrder.zoneSnapshot.dealerZone.upazila})
                    </div>
                  </div>
                  {confirmedOrder.outOfZoneDeliveryRequest && (
                    <div className="pt-2 mt-1 border-t border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200 font-semibold">
                      {confirmedOrder.outOfZoneDeliveryRequest.status === 'pending_officer_approval'
                        ? 'আউট-অব-জোন রাইডার অনুরোধ তৈরি হয়েছে — অপারেশন অফিসারের অনুমোদন ও আপনার সম্মতি ব্যতীত অতিরিক্ত চার্জ যোগ হবে না।'
                        : confirmedOrder.outOfZoneDeliveryRequest.status === 'pending_no_rider'
                        ? 'বর্তমানে কোনো রাইডার ফ্রি না থাকায় অ্যাসাইনমেন্ট পেন্ডিং রয়েছে; অপারেশন অফিসার ও জোন এডমিনকে জানানো হয়েছে।'
                        : `আউট-অব-জোন স্ট্যাটাস: ${confirmedOrder.outOfZoneDeliveryRequest.status}`}
                    </div>
                  )}
                </div>
              )}

              {/* 1. Ordered Products List */}
              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-3 space-y-2">
                <span className="font-extrabold text-neutral-900 dark:text-white block text-xs uppercase tracking-wider">
                  ১. পণ্যের তালিকা (Ordered Products):
                </span>
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-700 overflow-hidden bg-white dark:bg-neutral-900">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 font-bold border-b border-neutral-200 dark:border-neutral-700">
                        <th className="p-2.5">Product Name</th>
                        <th className="p-2.5 text-center">Quantity</th>
                        <th className="p-2.5 text-right">MRP</th>
                        <th className="p-2.5 text-right">Item Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                      {(confirmedOrder.items || []).map((item, idx) => {
                        const itemTitle = item.productTitle || item.product?.titleBn || item.product?.title || 'পণ্য';
                        const qty = item.quantity || 1;
                        const itemMrp = item.product?.mrp || item.mrp || item.unitPrice || 0;
                        const lineTotal = itemMrp * qty;

                        return (
                          <tr key={idx} className="hover:bg-neutral-50 dark:hover:bg-neutral-800/50">
                            <td className="p-2.5 font-medium text-neutral-900 dark:text-white">{itemTitle}</td>
                            <td className="p-2.5 text-center font-bold font-mono text-neutral-800 dark:text-neutral-200">{qty}</td>
                            <td className="p-2.5 text-right font-bold font-mono text-neutral-700 dark:text-neutral-300">৳{itemMrp.toLocaleString()}</td>
                            <td className="p-2.5 text-right font-bold font-mono text-emerald-600 dark:text-emerald-400">৳{lineTotal.toLocaleString()}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Order Summary Calculation */}
              <div className="bg-neutral-50 dark:bg-neutral-800/60 p-3.5 rounded-xl border border-neutral-200 dark:border-neutral-700 space-y-2 text-xs">
                <span className="font-black text-neutral-900 dark:text-white block border-b border-neutral-200 dark:border-neutral-700 pb-1">
                  Order Summary
                </span>
                
                {(() => {
                  const confItems = confirmedOrder.items || [];
                  const mrpTot = confirmedOrder.mrpTotal || confItems.reduce((sum, ci) => sum + ((ci.product?.mrp || ci.mrp || ci.unitPrice || 0) * (ci.quantity || 1)), 0);
                  const sellingTot = confirmedOrder.subtotal ?? confItems.reduce((sum, ci) => sum + ((ci.unitPrice || 0) * (ci.quantity || 1)), 0);
                  const cpnDisc = confirmedOrder.couponDiscount || 0;
                  const del = confirmedOrder.shippingCharge ?? 50;
                  const vat = confirmedOrder.tax ?? confirmedOrder.totalVatTax ?? 0;
                  const isExcludedVat = confirmedOrder.taxMode === 'excluded';
                  const payCharge = confirmedOrder.paymentCharge || 0;
                  const totPv = confirmedOrder.pvEarned ?? confItems.reduce((sum, ci) => sum + (ci.pvPoint || ((ci.product?.pvValue || 0) * (ci.quantity || 1))), 0);
                  const baseSub = sellingTot + del + (isExcludedVat ? vat : 0);
                  const totPay = confirmedOrder.grandTotal ?? Number((baseSub + payCharge - cpnDisc).toFixed(2));
                  const payResult = calculatePaymentCharge(baseSub, confirmedOrder.paymentMethod);

                  return (
                    <div className="space-y-2 text-xs font-semibold tabular-nums">
                      {/* 1. Selling Price */}
                      <div className="flex justify-between items-center text-neutral-800 dark:text-neutral-200">
                        <span>Selling Price</span>
                        <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 text-sm">{formatPrice(sellingTot)}</span>
                      </div>

                      {/* 2. Delivery Cost & Zone Breakdown */}
                      <div className="space-y-1">
                        <div className="flex justify-between items-center text-neutral-700 dark:text-neutral-300">
                          <span>
                            Delivery Charge (
                            {confirmedOrder.deliveryCategory === 'OUT_OF_ZONE' ? 'Out of Zone' : 'Within Zone'}
                            {confirmedOrder.deliverySnapshot?.zoneNameBn ? ` · ${confirmedOrder.deliverySnapshot.zoneNameBn}` : ''})
                          </span>
                          <span className="font-mono font-bold text-neutral-900 dark:text-white text-sm">{formatPrice(del)}</span>
                        </div>
                        {confirmedOrder.deliverySnapshot?.rateBreakdown && (
                          <p className="text-[11px] font-normal text-neutral-500 dark:text-neutral-400">
                            {confirmedOrder.deliverySnapshot.deliveryModeLabel} · {confirmedOrder.deliverySnapshot.totalWeightDisplay} · {confirmedOrder.deliverySnapshot.rateBreakdown}
                          </p>
                        )}
                      </div>

                      {/* 3. VAT/Tax */}
                      <div className="flex justify-between items-center text-neutral-700 dark:text-neutral-300">
                        <span>VAT/Tax {isExcludedVat ? '(Excluded)' : '(Included)'}</span>
                        <span className="font-mono font-bold text-neutral-900 dark:text-white text-sm">{formatPrice(vat)}</span>
                      </div>

                      {/* 4. PV */}
                      <div className="flex justify-between items-center text-amber-700 dark:text-amber-400 bg-amber-50/70 dark:bg-amber-950/40 px-2 py-1 rounded-lg">
                        <span className="font-bold">PV</span>
                        <span className="font-mono font-bold text-sm">{formatPV(totPv)} PV</span>
                      </div>

                      {/* 5. Payment Charge */}
                      <div className="flex justify-between items-center text-neutral-700 dark:text-neutral-300">
                        <span>Payment Charge{payResult.rate > 0 ? ` (${payResult.percentText})` : ''}</span>
                        <span className="font-mono font-bold text-neutral-900 dark:text-white text-sm">{formatPrice(payCharge)}</span>
                      </div>

                      {cpnDisc > 0 && (
                        <div className="flex justify-between items-center text-emerald-600 dark:text-emerald-400">
                          <span>Coupon Discount</span>
                          <span className="font-mono font-bold text-sm">- {formatPrice(cpnDisc)}</span>
                        </div>
                      )}

                      {/* 6. Total Amount */}
                      <div className="border-t border-neutral-300 dark:border-neutral-700 pt-2 flex justify-between items-center text-sm font-black text-neutral-900 dark:text-white">
                        <span>Total Amount</span>
                        <span className="text-emerald-600 dark:text-emerald-400 font-mono text-base font-bold">{formatPrice(totPay)}</span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="flex justify-center">
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2.5 bg-neutral-900 text-white rounded-xl font-bold text-xs hover:bg-neutral-800"
              >
                ড্যাশবোর্ডে ফিরে যান
              </button>
            </div>
          </div>
        ) : (
          /* Simplified Mobile-Friendly Checkout Form */
          <form onSubmit={handleConfirmOrder} noValidate className="p-4 sm:p-6 space-y-5">

            {/* Non-Blocking Guest vs Optional Account Actions */}
            {!isCustomerAuthenticated && (
              <div className="p-4 bg-emerald-50/70 dark:bg-emerald-950/30 rounded-2xl border border-emerald-200 dark:border-emerald-800/80 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs sm:text-sm font-black text-emerald-950 dark:text-emerald-200">
                      একাউন্ট ছাড়াই গেস্ট অর্ডার করুন অথবা চাইলে লগইন/রেজিস্ট্রেশন করুন
                    </h3>
                    <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                      পণ্য কিনতে কোনো একাউন্ট, Customer ID বা রেফারেল বাধ্যতামূলক নয় — নিচে নাম, মোবাইল ও ঠিকানা দিলেই অর্ডার হবে।
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const nameEl = document.getElementById('checkout-customer-name');
                      nameEl?.focus();
                    }}
                    className="py-2.5 px-3 rounded-xl bg-emerald-600 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 text-center cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Continue as Guest — Order Without Account</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAuthModalTab('login')}
                    className="py-2.5 px-3 rounded-xl bg-white dark:bg-neutral-900 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-800 dark:text-neutral-200 border border-neutral-300 dark:border-neutral-700 font-bold text-xs flex items-center justify-center gap-1.5 text-center cursor-pointer transition-colors"
                  >
                    <LogIn className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Login to Customer Account</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAuthModalTab('signup')}
                    className="py-2.5 px-3 rounded-xl bg-white dark:bg-neutral-900 hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-800 dark:text-neutral-200 border border-neutral-300 dark:border-neutral-700 font-bold text-xs flex items-center justify-center gap-1.5 text-center cursor-pointer transition-colors"
                  >
                    <UserPlus className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>Create Customer Account — Join Binary Network</span>
                  </button>
                </div>
              </div>
            )}
            
            {/* 1. Simplified Mandatory Customer Info (ONLY 3 Required Fields) */}
            <div className="p-4 sm:p-5 bg-white dark:bg-neutral-900 rounded-2xl border border-neutral-200 dark:border-neutral-800 space-y-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 dark:border-neutral-800 pb-3">
                <div>
                  <h3 className="text-sm font-black text-neutral-900 dark:text-white flex items-center gap-2">
                    <User className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>১. গ্রাহকের তথ্য ও ডেলিভারি ঠিকানা</span>
                  </h3>
                  <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                    অর্ডার সম্পন্ন করতে শুধু নিচের ৩টি আবশ্যক তথ্য দিন
                  </p>
                </div>
                <span className="text-[10px] font-bold px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  ৩টি তথ্য আবশ্যক (*)
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Required 1: Customer Name */}
                <div className="space-y-1">
                  <label
                    htmlFor="checkout-customer-name"
                    className="block text-xs font-bold text-neutral-800 dark:text-neutral-200"
                  >
                    গ্রাহকের নাম (Customer Name) <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="checkout-customer-name"
                      name="customerName"
                      type="text"
                      value={customerName}
                      onChange={(e) => {
                        setCustomerName(e.target.value);
                        if (fieldErrors.customerName) {
                          setFieldErrors((prev) => ({ ...prev, customerName: undefined }));
                        }
                      }}
                      placeholder="আপনার সম্পূর্ণ নাম লিখুন"
                      className={`w-full pl-9 pr-3 py-2.5 text-sm bg-neutral-50 dark:bg-neutral-800 border rounded-xl text-neutral-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500 ${
                        fieldErrors.customerName
                          ? 'border-rose-500 ring-1 ring-rose-500'
                          : 'border-neutral-300 dark:border-neutral-700'
                      }`}
                      required
                    />
                  </div>
                  {fieldErrors.customerName && (
                    <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                      {fieldErrors.customerName}
                    </p>
                  )}
                </div>

                {/* Required 2: Mobile Number */}
                <div className="space-y-1">
                  <label
                    htmlFor="checkout-mobile-number"
                    className="block text-xs font-bold text-neutral-800 dark:text-neutral-200"
                  >
                    মোবাইল নম্বর (Mobile Number) <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="checkout-mobile-number"
                      name="mobileNumber"
                      type="tel"
                      inputMode="tel"
                      value={mobileNumber}
                      onChange={(e) => {
                        setMobileNumber(e.target.value);
                        if (fieldErrors.mobileNumber) {
                          setFieldErrors((prev) => ({ ...prev, mobileNumber: undefined }));
                        }
                      }}
                      placeholder="017XXXXXXXX"
                      className={`w-full pl-9 pr-3 py-2.5 text-sm font-mono bg-neutral-50 dark:bg-neutral-800 border rounded-xl text-neutral-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500 ${
                        fieldErrors.mobileNumber
                          ? 'border-rose-500 ring-1 ring-rose-500'
                          : 'border-neutral-300 dark:border-neutral-700'
                      }`}
                      required
                    />
                  </div>
                  {fieldErrors.mobileNumber ? (
                    <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                      {fieldErrors.mobileNumber}
                    </p>
                  ) : (
                    <p className="text-[10px] text-neutral-500 dark:text-neutral-400">
                      বাংলাদেশি ১১ ডিজিটের মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)
                    </p>
                  )}
                </div>
              </div>

              {/* Required 3: Delivery Address */}
              <div className="space-y-1">
                <label
                  htmlFor="checkout-delivery-address"
                  className="block text-xs font-bold text-neutral-800 dark:text-neutral-200"
                >
                  ডেলিভারি ঠিকানা (Delivery Address) <span className="text-rose-600">*</span>
                </label>
                <div className="relative">
                  <MapPin className="w-4 h-4 text-neutral-400 absolute left-3 top-3 pointer-events-none" />
                  <textarea
                    id="checkout-delivery-address"
                    name="deliveryAddress"
                    rows={2}
                    value={deliveryAddress}
                    onChange={(e) => {
                      setDeliveryAddress(e.target.value);
                      if (fieldErrors.deliveryAddress) {
                        setFieldErrors((prev) => ({ ...prev, deliveryAddress: undefined }));
                      }
                    }}
                    placeholder="বাড়ি নং, রোড নং, এলাকা, থানা/উপজেলা, জেলা লিখুন"
                    className={`w-full pl-9 pr-3 py-2.5 text-sm bg-neutral-50 dark:bg-neutral-800 border rounded-xl text-neutral-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500 ${
                      fieldErrors.deliveryAddress
                        ? 'border-rose-500 ring-1 ring-rose-500'
                        : 'border-neutral-300 dark:border-neutral-700'
                    }`}
                    required
                  />
                </div>
                {fieldErrors.deliveryAddress && (
                  <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                    {fieldErrors.deliveryAddress}
                  </p>
                )}
              </div>

              {/* Optional Customer & Reference Fields (Collapsible, Always Optional) */}
              <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800">
                <button
                  type="button"
                  onClick={() => setShowOptionalFields((prev) => !prev)}
                  className="w-full flex items-center justify-between py-2 px-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/70 hover:bg-neutral-100 dark:hover:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-700 dark:text-neutral-200 transition-colors cursor-pointer"
                >
                  <span>ঐচ্ছিক তথ্য যোগ করুন — রেফারেন্স, প্লেসমেন্ট, ইমেইল, অতিরিক্ত নম্বর (Optional)</span>
                  {showOptionalFields ? (
                    <ChevronUp className="w-4 h-4 text-neutral-500 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-neutral-500 shrink-0" />
                  )}
                </button>

                {showOptionalFields && (
                  <div className="mt-3 p-3.5 rounded-xl bg-neutral-50/70 dark:bg-neutral-800/40 border border-neutral-200 dark:border-neutral-700/80 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                        অতিরিক্ত যোগাযোগ নম্বর (Additional Contact) <span className="text-[10px] font-normal text-neutral-400">(ঐচ্ছিক)</span>
                      </label>
                      <input
                        type="tel"
                        inputMode="tel"
                        value={additionalMobile}
                        onChange={(e) => setAdditionalMobile(e.target.value)}
                        placeholder="বিকল্প মোবাইল নম্বর (ঐচ্ছিক)"
                        className="w-full px-3 py-2 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-xl text-neutral-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                        ইমেইল ঠিকানা (Email Address) <span className="text-[10px] font-normal text-neutral-400">(ঐচ্ছিক)</span>
                      </label>
                      <input
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="name@example.com (ঐচ্ছিক)"
                        className="w-full px-3 py-2 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-xl text-neutral-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                        রেফারেন্সের নাম (Reference Name) <span className="text-[10px] font-normal text-neutral-400">(ঐচ্ছিক)</span>
                      </label>
                      <input
                        type="text"
                        value={referenceName}
                        onChange={(e) => setReferenceName(e.target.value)}
                        placeholder="রেফারেন্সের নাম (ঐচ্ছিক)"
                        className="w-full px-3 py-2 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-xl text-neutral-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                        রেফারেন্স আইডি (Reference ID) <span className="text-[10px] font-normal text-neutral-400">(ঐচ্ছিক)</span>
                      </label>
                      <input
                        type="text"
                        value={referenceId}
                        onChange={(e) => setReferenceId(e.target.value)}
                        placeholder="রেফারেন্স আইডি (ঐচ্ছিক)"
                        className="w-full px-3 py-2 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-xl text-neutral-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                        রেফারেল আইডি (Referral ID) <span className="text-[10px] font-normal text-neutral-400">(ঐচ্ছিক)</span>
                      </label>
                      <input
                        type="text"
                        value={referralId}
                        onChange={(e) => setReferralId(e.target.value)}
                        placeholder="রেফারেল আইডি (ঐচ্ছিক)"
                        className="w-full px-3 py-2 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-xl text-neutral-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-neutral-600 dark:text-neutral-300 mb-1">
                        প্লেসমেন্ট তথ্য (Placement Information) <span className="text-[10px] font-normal text-neutral-400">(ঐচ্ছিক)</span>
                      </label>
                      <input
                        type="text"
                        value={placementInfo}
                        onChange={(e) => setPlacementInfo(e.target.value)}
                        placeholder="প্লেসমেন্ট আইডি / পজিশন (ঐচ্ছিক)"
                        className="w-full px-3 py-2 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 rounded-xl text-neutral-900 dark:text-white"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Optional Administrative Zone Selection (Collapsible, Never Blocks Order) */}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowZoneAddressPicker((prev) => !prev)}
                  className="w-full flex items-center justify-between py-2 px-3 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/30 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800/70 text-xs font-bold text-emerald-800 dark:text-emerald-300 transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Compass className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>ডেলিভারি জোন ও বিস্তারিত এলাকা নির্বাচন ({customerZone.zone_name_bn}) — ঐচ্ছিক</span>
                  </span>
                  {showZoneAddressPicker ? (
                    <ChevronUp className="w-4 h-4 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 shrink-0" />
                  )}
                </button>

                <div className={showZoneAddressPicker ? 'mt-3' : 'hidden'}>
                  <BDAddressPicker
                    initialAddress={addressData}
                    onChange={(data) => {
                      setAddressData(data);
                    }}
                    lang="bn"
                    required={false}
                    title="বিস্তারিত জোন ও প্রশাসনিক ঠিকানা (ঐচ্ছিক)"
                    subtitle="ডেলিভারি চার্জ ও নিকটস্থ জোন হাব সমন্বয়ের জন্য ঐচ্ছিকভাবে ব্যবহার করতে পারেন"
                  />
                </div>
              </div>
            </div>

            {/* Delivery Zone Decision & Location Foundation */}
            <div className="space-y-3">
              <div className="p-4 bg-neutral-50 dark:bg-neutral-800/50 rounded-2xl border border-neutral-200 dark:border-neutral-700 space-y-3.5 text-xs">
                
                {/* Header: Zone Architecture Notice */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 dark:border-neutral-700 pb-2.5">
                  <div className="flex items-center gap-2 font-black text-neutral-900 dark:text-white">
                    <Compass className="w-4 h-4 text-emerald-600" />
                    <span>১ উপজেলা = ১ ডেলিভারি জোন</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-bold tabular-nums">
                    <span className={zoneDecision.isSameZone ? 'text-emerald-700 dark:text-emerald-400' : 'text-indigo-700 dark:text-indigo-400'}>
                      {zoneDecision.isSameZone ? 'WITHIN ZONE (একই জোন)' : 'OUT OF ZONE (আন্তঃজোন)'}
                    </span>
                    <span aria-hidden="true" className="text-neutral-400">·</span>
                    <span className="font-mono text-neutral-600 dark:text-neutral-300">
                      {deliveryCalcResult.deliverySnapshot?.distanceKm ?? distanceKm} km
                    </span>
                  </div>
                </div>

                {/* 2 Zones Comparison Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Customer Zone */}
                  <div className="p-3 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className="font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                        <MapPin className="w-3 h-3" /> গ্রাহক ডেলিভারি জোন
                      </span>
                      <span className="font-mono font-bold tabular-nums">ID: {customerZone.zone_id}</span>
                    </div>
                    <h4 className="font-extrabold text-sm text-neutral-900 dark:text-white">
                      {customerZone.zone_name_bn}
                    </h4>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {customerZone.division_name} বিভাগ · {customerZone.district_name} জেলা · {customerZone.upazila_name}
                    </p>
                  </div>

                  {/* Dealer Zone */}
                  <div className="p-3 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className="font-bold text-indigo-700 dark:text-indigo-400 flex items-center gap-1">
                        <Building2 className="w-3 h-3" /> ডিলার পিকআপ জোন
                      </span>
                      <span className="font-mono font-bold tabular-nums">ID: {dealerZone.zone_id}</span>
                    </div>
                    <h4 className="font-extrabold text-sm text-neutral-900 dark:text-white">
                      {dealerZone.zone_name_bn}
                    </h4>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {dealerZone.division_name} বিভাগ · {dealerZone.district_name} জেলা · {dealerZone.upazila_name}
                    </p>
                  </div>
                </div>

                {/* Delivery Decision & Cost Explanation */}
                <div className="p-3 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="font-bold text-neutral-900 dark:text-white flex items-center gap-2">
                      <span>ডেলিভারি ধরন:</span>
                      <strong className={zoneDecision.isSameZone ? 'text-emerald-600' : 'text-indigo-600'}>
                        {deliveryCalcResult.deliveryCategory === 'WITHIN_ZONE' ? 'Within-Zone Delivery' : 'Out-of-Zone Delivery'}
                      </strong>
                    </div>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                      {deliveryCalcResult.deliverySnapshot?.rateBreakdown || zoneDecision.appliedReason}
                    </p>
                  </div>
                  <div className="sm:text-right shrink-0">
                    <span className="text-[10px] text-neutral-400 block font-sans">নির্ধারিত ডেলিভারি চার্জ:</span>
                    <span className="font-mono font-black text-sm text-emerald-600 dark:text-emerald-400 tabular-nums">
                      ৳ {shippingCharge}
                    </span>
                    <span className="text-[10px] text-neutral-500 block font-mono tabular-nums">
                      সড়ক দূরত্ব: {deliveryCalcResult.deliverySnapshot?.effectiveDistanceKm ?? distanceKm} km
                    </span>
                  </div>
                </div>

                {/* Out-of-Zone Rider Fallback Warning (No Silent Extra Fee) */}
                {routingPreview.routingOutcome === 'OUT_OF_ZONE_APPROVAL_REQUIRED' && (
                  <div className="p-3 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 rounded-xl text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>আপনার জোনে বর্তমানে ফ্রি রাইডার নেই — আউট-অব-জোন ব্যাকআপ প্রযোজ্য হতে পারে</span>
                    </div>
                    <p>
                      যদি নিজ জোনে ফ্রি রাইডার না থাকে তবে অপারেশন অফিসারের অনুমোদন ও আপনার সম্মতি ছাড়া কোনো অতিরিক্ত চার্জ যোগ হবে না।
                      {outOfZonePreviewCalc && outOfZonePreviewCalc.totalDeliveryCost > shippingCharge && (
                        <span className="font-mono font-bold tabular-nums ml-1">
                          (সম্ভাব্য আউট-অব-জোন রেট: ৳{outOfZonePreviewCalc.totalDeliveryCost})
                        </span>
                      )}
                    </p>
                  </div>
                )}

                {routingPreview.routingOutcome === 'PENDING_NO_RIDER' && (
                  <div className="p-3 bg-neutral-100 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 rounded-xl text-[11px] text-neutral-700 dark:text-neutral-300">
                    বর্তমানে নিকটস্থ রাইডার ব্যস্ত রয়েছেন; অর্ডার প্লেস করলে অপারেশন অফিস দ্রুত রাইডার অ্যাসাইন করে দেবে।
                  </div>
                )}

                {/* Refinements: Paurashava & Distance */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-neutral-200/60 dark:border-neutral-700/60">
                  {/* Paurashava status toggle */}
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-neutral-600 dark:text-neutral-300 block">
                      এলাকার ধরন (পৌরসভা / ইউনিয়ন):
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setIsPaurashava(true)}
                        className={`py-1.5 px-3 rounded-xl font-bold text-xs border text-center transition-all whitespace-nowrap shrink-0 ${
                          isPaurashava
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                            : 'bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300 border-neutral-300 dark:border-neutral-700 hover:bg-neutral-50'
                        }`}
                      >
                        পৌরসভা / সিটি
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsPaurashava(false)}
                        className={`py-1.5 px-3 rounded-xl font-bold text-xs border text-center transition-all whitespace-nowrap shrink-0 ${
                          !isPaurashava
                            ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                            : 'bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-300 border-neutral-300 dark:border-neutral-700 hover:bg-neutral-50'
                        }`}
                      >
                        ইউনিয়ন / গ্রামীণ
                      </button>
                    </div>
                  </div>

                  {/* Distance (KM) */}
                  <div className="space-y-1">
                    <div className="flex justify-between items-center text-[11px]">
                      <label className="font-semibold text-neutral-600 dark:text-neutral-300">
                        নিকটস্থ ডিলার হাব হতে দূরত্ব:
                      </label>
                      <span className="font-mono font-bold text-neutral-900 dark:text-white tabular-nums">
                        {distanceKm} কিমি
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="0.5"
                        max="30"
                        step="0.5"
                        value={distanceKm}
                        onChange={(e) => setDistanceKm(Math.max(0.5, Number(e.target.value) || 0.5))}
                        className="w-full accent-emerald-600 cursor-pointer"
                      />
                      <input
                        type="number"
                        min="0.5"
                        max="50"
                        step="0.5"
                        value={distanceKm}
                        onChange={(e) => setDistanceKm(Math.max(0.5, Number(e.target.value) || 0.5))}
                        className="w-16 p-1.5 text-center font-mono font-bold border border-neutral-300 dark:border-neutral-700 rounded-xl bg-white dark:bg-neutral-900 text-xs text-neutral-900 dark:text-white tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                {deliveryCalcResult.deliverySnapshot?.deliveryModeLabel && (
                  <div className="flex items-center justify-between text-xs text-emerald-800 dark:text-emerald-300 bg-white dark:bg-neutral-900 p-2.5 rounded-xl border border-neutral-200 dark:border-neutral-700">
                    <span className="font-semibold">ডেলিভারি মোড: {deliveryCalcResult.deliverySnapshot.deliveryModeLabel}</span>
                    <span className="font-mono font-bold tabular-nums">মোট ওজন: {deliveryCalcResult.deliverySnapshot.totalWeightDisplay || `${deliveryCalcResult.deliverySnapshot.totalWeightKg} kg`}</span>
                  </div>
                )}
              </div>
            </div>

            {/* 2. Auto Nearest Logistics Engine */}
            <div className="p-4 bg-neutral-50 dark:bg-neutral-800/60 rounded-2xl border border-neutral-200 dark:border-neutral-700 space-y-2 text-xs">
              <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400 font-bold">
                <Building2 className="w-4 h-4" />
                <span>২. জোন-ভিত্তিক ডিলার ও রাইডার রাউটিং স্ট্যাটাস</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                <div className="p-2.5 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800">
                  <span className="text-neutral-400 block text-[10px]">জোন ডিলার শপ:</span>
                  <span className="font-bold text-neutral-900 dark:text-white block truncate">{routingPreview.logistics.vendorShopName || logistics.vendorShopName}</span>
                  <span className="text-emerald-600 font-mono tabular-nums">দূরত্ব: {routingPreview.logistics.vendorDistanceKm ?? logistics.vendorDistanceKm} km</span>
                </div>

                <div className="p-2.5 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800">
                  <span className="text-neutral-400 block text-[10px]">অপারেশন হাব:</span>
                  <span className="font-bold text-neutral-900 dark:text-white block font-mono">{routingPreview.logistics.hubCode || logistics.hubCode}</span>
                  <span className="text-emerald-600 font-mono tabular-nums">দূরত্ব: {routingPreview.logistics.hubDistanceKm ?? logistics.hubDistanceKm} km</span>
                </div>

                <div className="p-2.5 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800">
                  <span className="text-neutral-400 block text-[10px]">রাইডার প্রাপ্যতা:</span>
                  {routingPreview.routingOutcome === 'SAME_ZONE_ASSIGNED' && routingPreview.logistics.riderFound ? (
                    <>
                      <span className="font-bold block truncate text-emerald-700 dark:text-emerald-400">
                        {routingPreview.logistics.riderName}
                      </span>
                      <span className="text-neutral-500 font-mono text-[10px] block tabular-nums">
                        নিজ জোন · দূরত্ব: {routingPreview.logistics.riderDistanceKm} km
                      </span>
                    </>
                  ) : routingPreview.routingOutcome === 'OUT_OF_ZONE_APPROVAL_REQUIRED' ? (
                    <>
                      <span className="font-bold block truncate text-amber-700 dark:text-amber-400">
                        আউট-অব-জোন অনুমোদন প্রয়োজন
                      </span>
                      <span className="text-neutral-500 text-[10px] block">
                        ক্যান্ডিডেট: {routingPreview.candidateOutOfZoneRider?.matchedZoneName}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-bold block truncate text-rose-600">
                        অপেক্ষমাণ (Pending)
                      </span>
                      <span className="text-neutral-400 text-[10px] block">বর্তমানে কোনো available rider নেই</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* 3. Ordered Products List Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-neutral-200 dark:border-neutral-800 pb-2">
                <div className="flex items-center gap-2 text-neutral-900 dark:text-white font-bold text-sm">
                  <ShoppingBag className="w-4 h-4 text-emerald-600" />
                  <h3>৩. পণ্যের তালিকা (Ordered Products)</h3>
                </div>
                <span className="text-xs text-neutral-500 font-medium">মোট পণ্য: {checkoutItems.length} টি</span>
              </div>

              <div className="rounded-2xl border border-neutral-200 dark:border-neutral-700 overflow-hidden bg-white dark:bg-neutral-900 shadow-2xs">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 font-bold border-b border-neutral-200 dark:border-neutral-700">
                      <th className="p-3">Product Name</th>
                      <th className="p-3 text-center">Quantity</th>
                      <th className="p-3 text-right">MRP</th>
                      <th className="p-3 text-right">Item Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                    {checkoutItems.map((item, idx) => (
                      <tr key={idx} className="hover:bg-neutral-50/80 dark:hover:bg-neutral-800/50">
                        <td className="p-3 font-semibold text-neutral-900 dark:text-white">{item.title}</td>
                        <td className="p-3 text-center font-bold font-mono text-neutral-800 dark:text-neutral-200">{item.quantity}</td>
                        <td className="p-3 text-right font-bold font-mono text-neutral-700 dark:text-neutral-300">৳{item.mrp.toLocaleString()}</td>
                        <td className="p-3 text-right font-bold font-mono text-emerald-600 dark:text-emerald-400">৳{item.itemTotal.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 4. Payment Method Options */}
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-neutral-100 dark:border-neutral-800 pb-2">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-bold">
                  <CreditCard className="w-5 h-5" />
                  <h3>৪. পেমেন্ট পদ্ধতি নির্বাচন করুন</h3>
                </div>
                <span className="text-[11px] text-neutral-500 font-medium">
                  পণ্যভিত্তিক অনুমোদিত গেটওয়ে
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                {/* 1. Cash on Delivery (COD) */}
                {availablePaymentOptions.cod && (
                  <label
                    onClick={() => setPaymentMethod('cod')}
                    className={`p-3 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-2 transition-all ${
                      paymentMethod === 'cod'
                        ? 'border-emerald-600 bg-emerald-50/60 dark:bg-emerald-950/40 shadow-sm ring-1 ring-emerald-500'
                        : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <ShieldCheck className="w-5 h-5 text-emerald-600" />
                      <span className="font-bold text-[10px] bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 px-1.5 py-0.5 rounded">
                        চার্জ ৳০
                      </span>
                    </div>
                    <div>
                      <span className="font-bold text-xs text-neutral-900 dark:text-white block">ক্যাশ অন ডেলিভারি</span>
                      <span className="text-[10px] text-neutral-500">পণ্য হাতে পেয়ে পেমেন্ট (COD)</span>
                    </div>
                  </label>
                )}

                {/* 2. bKash */}
                {availablePaymentOptions.bkash && (
                  <label
                    onClick={() => setPaymentMethod('online_bkash')}
                    className={`p-3 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-2 transition-all ${
                      paymentMethod === 'online_bkash'
                        ? 'border-pink-600 bg-pink-50/60 dark:bg-pink-950/40 shadow-sm ring-1 ring-pink-500'
                        : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-black text-xs text-pink-600 font-mono tracking-tight">bKash</span>
                      <span className="font-bold text-[10px] bg-pink-100 dark:bg-pink-950 text-pink-800 dark:text-pink-300 px-1.5 py-0.5 rounded">
                        {paymentChargesConfig.bkashRate > 0 ? `${paymentChargesConfig.bkashRate}% চার্জ` : 'চার্জ ৳০'}
                      </span>
                    </div>
                    <div>
                      <span className="font-bold text-xs text-neutral-900 dark:text-white block">বিকাশ (bKash)</span>
                      <span className="text-[10px] text-neutral-500">অনলাইন পেমেন্ট গেটওয়ে</span>
                    </div>
                  </label>
                )}

                {/* 3. Nagad */}
                {availablePaymentOptions.nagad && (
                  <label
                    onClick={() => setPaymentMethod('online_nagad')}
                    className={`p-3 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-2 transition-all ${
                      paymentMethod === 'online_nagad'
                        ? 'border-orange-600 bg-orange-50/60 dark:bg-orange-950/40 shadow-sm ring-1 ring-orange-500'
                        : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-black text-xs text-orange-600 font-mono tracking-tight">Nagad</span>
                      <span className="font-bold text-[10px] bg-orange-100 dark:bg-orange-950 text-orange-800 dark:text-orange-300 px-1.5 py-0.5 rounded">
                        {paymentChargesConfig.nagadRate > 0 ? `${paymentChargesConfig.nagadRate}% চার্জ` : 'চার্জ ৳০'}
                      </span>
                    </div>
                    <div>
                      <span className="font-bold text-xs text-neutral-900 dark:text-white block">নগদ (Nagad)</span>
                      <span className="text-[10px] text-neutral-500">অনলাইন পেমেন্ট গেটওয়ে</span>
                    </div>
                  </label>
                )}

                {/* 4. Rocket */}
                {availablePaymentOptions.rocket && (
                  <label
                    onClick={() => setPaymentMethod('online_rocket')}
                    className={`p-3 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-2 transition-all ${
                      paymentMethod === 'online_rocket'
                        ? 'border-purple-600 bg-purple-50/60 dark:bg-purple-950/40 shadow-sm ring-1 ring-purple-500'
                        : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-black text-xs text-purple-600 font-mono tracking-tight">Rocket</span>
                      <span className="font-bold text-[10px] bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 px-1.5 py-0.5 rounded">
                        {paymentChargesConfig.rocketRate > 0 ? `${paymentChargesConfig.rocketRate}% চার্জ` : 'চার্জ ৳০'}
                      </span>
                    </div>
                    <div>
                      <span className="font-bold text-xs text-neutral-900 dark:text-white block">রকেট (Rocket)</span>
                      <span className="text-[10px] text-neutral-500">অনলাইন পেমেন্ট গেটওয়ে</span>
                    </div>
                  </label>
                )}

                {/* 5. Bank Payment */}
                {availablePaymentOptions.bank && (
                  <label
                    onClick={() => setPaymentMethod('bank_transfer')}
                    className={`p-3 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-2 transition-all ${
                      paymentMethod === 'bank_transfer'
                        ? 'border-blue-600 bg-blue-50/60 dark:bg-blue-950/40 shadow-sm ring-1 ring-blue-500'
                        : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Building2 className="w-5 h-5 text-blue-600" />
                      <span className="font-bold text-[10px] bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 px-1.5 py-0.5 rounded">
                        {paymentChargesConfig.bankRate > 0 ? `${paymentChargesConfig.bankRate}% চার্জ` : 'চার্জ ৳০'}
                      </span>
                    </div>
                    <div>
                      <span className="font-bold text-xs text-neutral-900 dark:text-white block">ব্যাংক ট্রান্সফার</span>
                      <span className="text-[10px] text-neutral-500">সরাসরি ব্যাংক ডিপোজিট</span>
                    </div>
                  </label>
                )}

                {/* 6. Tomok Wallet (Authenticated accounts only) */}
                {isCustomerAuthenticated && (
                  <label
                    onClick={() => setPaymentMethod('wallet')}
                    className={`p-3 rounded-2xl border-2 cursor-pointer flex flex-col justify-between space-y-2 transition-all ${
                      paymentMethod === 'wallet'
                        ? 'border-amber-600 bg-amber-50/60 dark:bg-amber-950/40 shadow-sm ring-1 ring-amber-500'
                        : 'border-neutral-200 dark:border-neutral-800 hover:border-neutral-300'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Wallet className="w-5 h-5 text-amber-500" />
                      <span className="font-bold text-[10px] bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 px-1.5 py-0.5 rounded">চার্জ ৳০</span>
                    </div>
                    <div>
                      <span className="font-bold text-xs text-neutral-900 dark:text-white block">টমক ওয়ালেট</span>
                      <span className="text-[10px] text-neutral-500">ইনস্ট্যান্ট ব্যালেন্স কর্তন</span>
                    </div>
                  </label>
                )}
              </div>
            </div>

            {/* 5. Special Instructions */}
            <div className="space-y-1 text-xs">
              <label className="font-semibold text-neutral-700 dark:text-neutral-300">বিশেষ ডেলিভারি নির্দেশিকা (ঐচ্ছিক):</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="যেমন: গেটে দিয়ে কল দিন..."
                className="w-full bg-neutral-50 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 rounded-xl p-2.5 text-neutral-900 dark:text-white"
              />
            </div>

            {/* Error Message display */}
            {errorMessage && (
              <div className="p-3 bg-rose-50 dark:bg-rose-950/80 border border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200 rounded-xl font-bold text-xs flex items-center gap-2 shadow-xs">
                <AlertCircle className="w-5 h-5 text-rose-500 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* 6. Customer Final Checkout Summary Section */}
            <div className="p-4 bg-neutral-50 dark:bg-neutral-800/80 rounded-2xl border border-neutral-200 dark:border-neutral-700 space-y-3">
              <div className="flex justify-between items-center border-b border-neutral-200 dark:border-neutral-700 pb-2 gap-2">
                <span className="font-black text-neutral-900 dark:text-white text-sm">Customer Final Checkout Summary</span>
                <span className={`text-[11px] font-bold whitespace-nowrap shrink-0 ${
                  paymentChargeResult.rate === 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-purple-700 dark:text-purple-400'
                }`}>
                  {paymentChargeResult.rate === 0
                    ? `${paymentMethod === 'cod' ? 'COD' : paymentMethod === 'bank_transfer' ? 'Bank' : 'TOMOK Wallet'}: Charge ৳0`
                    : `${paymentMethod === 'online_bkash'
                        ? 'bKash'
                        : paymentMethod === 'online_nagad'
                        ? 'Nagad'
                        : paymentMethod === 'online_rocket'
                        ? 'Rocket'
                        : 'Gateway'}: ${paymentChargeResult.percentText} Charge`}
                </span>
              </div>

              <div className="space-y-2 text-xs font-semibold tabular-nums">
                {/* 1. Selling Price */}
                <div className="flex justify-between items-center text-neutral-800 dark:text-neutral-200">
                  <span>Selling Price</span>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 text-sm whitespace-nowrap shrink-0">
                    {formatPrice(checkoutTotals.sellingPriceTotal)}
                  </span>
                </div>

                {/* 2. Delivery Charge & Zone Classification Breakdown */}
                {(() => {
                  const snap = deliveryCalcResult.deliverySnapshot;
                  const baseRateVal = snap?.baseDeliveryCharge ?? shippingCharge;
                  const weightSurchargeVal = snap?.weightSurcharge ?? 0;
                  const extraDistVal = snap?.extraDistanceCharge ?? 0;
                  const specialHandlingVal = (snap?.handlingCharge || 0) + (snap?.paurashavaSurcharge || 0) + (snap?.specialCharge || 0);
                  const displayZoneLabel =
                    deliveryCalcResult.deliveryCategory === 'WITHIN_ZONE'
                      ? `${customerZone.zone_name_bn} (${customerZone.zone_id})`
                      : `${deliveryCalcResult.zoneNameBn} (${customerZone.zone_id})`;

                  return (
                    <div className="p-3 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-700 space-y-1.5 text-[11px]">
                      <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                        <span className="font-bold text-neutral-800 dark:text-neutral-200">Delivery Zone</span>
                        <span className="font-bold text-neutral-900 dark:text-white text-right">
                          {displayZoneLabel} · {isPaurashava ? 'পৌরসভা' : 'গ্রামীণ'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                        <span>Delivery Type</span>
                        <span className={`font-bold ${deliveryCalcResult.deliveryCategory === 'WITHIN_ZONE' ? 'text-emerald-700 dark:text-emerald-400' : 'text-indigo-700 dark:text-indigo-400'}`}>
                          {deliveryCalcResult.deliveryCategory === 'WITHIN_ZONE' ? 'Within Zone' : 'Out of Zone'}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                        <span>Delivery Mode</span>
                        <span className="font-medium text-neutral-800 dark:text-neutral-200 text-right">
                          {snap?.deliveryModeLabel || deliveryCalcResult.deliveryModeLabel}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                        <span>Weight & Distance</span>
                        <span className="font-mono font-semibold text-neutral-800 dark:text-neutral-200 whitespace-nowrap shrink-0">
                          {deliveryCalcResult.totalWeightDisplay} · {snap?.effectiveDistanceKm ?? distanceKm} KM
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300 border-t border-neutral-100 dark:border-neutral-800 pt-1.5">
                        <span>Base Rate</span>
                        <span className="font-mono font-semibold text-neutral-900 dark:text-white whitespace-nowrap shrink-0">
                          {formatPrice(baseRateVal)}
                        </span>
                      </div>
                      {weightSurchargeVal > 0 && (
                        <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                          <span>Weight Surcharge</span>
                          <span className="font-mono font-semibold text-neutral-900 dark:text-white whitespace-nowrap shrink-0">
                            {formatPrice(weightSurchargeVal)}
                          </span>
                        </div>
                      )}
                      {extraDistVal > 0 && (
                        <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                          <span>Authorized Distance Surcharge</span>
                          <span className="font-mono font-semibold text-neutral-900 dark:text-white whitespace-nowrap shrink-0">
                            {formatPrice(extraDistVal)}
                          </span>
                        </div>
                      )}
                      {specialHandlingVal > 0 && (
                        <div className="flex justify-between items-center gap-2 text-neutral-700 dark:text-neutral-300">
                          <span>Authorized Handling / Special Charge</span>
                          <span className="font-mono font-semibold text-neutral-900 dark:text-white whitespace-nowrap shrink-0">
                            {formatPrice(specialHandlingVal)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between items-center gap-2 pt-1.5 border-t border-neutral-200 dark:border-neutral-700 text-xs font-extrabold text-neutral-900 dark:text-white">
                        <span>Final Delivery Charge</span>
                        <span className="font-mono text-sm text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                          {formatPrice(shippingCharge)}
                        </span>
                      </div>
                      {snap?.rateBreakdown && (
                        <p className="text-[10px] text-neutral-500 dark:text-neutral-400 font-normal">
                          {snap.rateBreakdown}
                        </p>
                      )}
                    </div>
                  );
                })()}

                {/* 3. VAT/Tax */}
                <div className="flex justify-between items-center text-neutral-700 dark:text-neutral-300">
                  <span>VAT/Tax {hasExcludedVat ? '(Excluded)' : '(Included in Selling Price)'}</span>
                  <span className="font-mono font-bold text-neutral-900 dark:text-white text-sm whitespace-nowrap shrink-0">
                    {formatPrice(taxAmount)}
                  </span>
                </div>

                {/* 4. PV */}
                <div className="flex justify-between items-center text-amber-700 dark:text-amber-400 bg-amber-50/70 dark:bg-amber-950/40 px-2.5 py-1.5 rounded-xl border border-amber-200 dark:border-amber-800">
                  <span className="font-bold">PV</span>
                  <span className="font-mono font-extrabold text-sm whitespace-nowrap shrink-0">
                    {formatPV(checkoutTotals.totalPv)} PV
                  </span>
                </div>

                {/* 5. Payment Charge */}
                <div className={`flex justify-between items-center ${
                  paymentChargeResult.rate > 0 
                    ? 'text-rose-600 dark:text-rose-400 bg-rose-50/80 dark:bg-rose-950/50 p-2 rounded-xl border border-rose-200 dark:border-rose-900' 
                    : 'text-neutral-700 dark:text-neutral-300'
                }`}>
                  <span className="font-semibold">
                    Payment Charge{paymentChargeResult.rate > 0 ? ` (${paymentChargeResult.percentText})` : ''}
                  </span>
                  <span className="font-mono font-bold text-sm whitespace-nowrap shrink-0">
                    {formatPrice(paymentCharge)}
                  </span>
                </div>

                {/* Optional Coupon Discount (if applied) */}
                {couponDiscount > 0 && (
                  <div className="flex justify-between items-center text-emerald-600 dark:text-emerald-400">
                    <span>Coupon Discount</span>
                    <span className="font-mono font-bold text-sm whitespace-nowrap shrink-0">- {formatPrice(couponDiscount)}</span>
                  </div>
                )}

                {/* Divider Line */}
                <div className="border-t border-neutral-300 dark:border-neutral-700 my-2" />

                {/* 6. Total Amount */}
                <div className="pt-1 flex justify-between items-center text-sm font-black text-neutral-900 dark:text-white">
                  <span className="text-sm sm:text-base">Total Amount</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-mono text-lg sm:text-xl font-black whitespace-nowrap shrink-0">
                    {formatPrice(totalPayable)}
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={isPlacingOrder}
                className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold rounded-2xl shadow-xl flex items-center justify-center gap-2 text-sm transition-transform active:scale-98 cursor-pointer mt-3"
              >
                {isPlacingOrder ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>অর্ডার তৈরি হচ্ছে...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-5 h-5" />
                    <span>অর্ডার নিশ্চিত করুন ({formatPrice(totalPayable)})</span>
                  </>
                )}
              </button>
            </div>

          </form>
        )}

      </div>

      {/* Optional Login / Registration Modal triggered only by explicit user action */}
      <CustomerAuthModal
        isOpen={authModalTab !== null}
        defaultTab={authModalTab || 'login'}
        onClose={() => setAuthModalTab(null)}
        onSuccess={() => setAuthModalTab(null)}
        pendingProductName={directProductOrder?.product?.titleBn}
        pendingQuantity={directProductOrder?.quantity}
      />
    </div>
  );
};

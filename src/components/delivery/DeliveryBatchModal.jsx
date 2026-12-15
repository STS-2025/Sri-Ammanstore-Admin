import React, { useEffect, useState, useMemo } from 'react';
import { X, Package, Truck, ArrowUpDown, ChevronUp, ChevronDown, CheckCircle, AlertTriangle, MapPin, Scale, Clock } from 'lucide-react';
import { useBusinessSettings } from '../../hooks/useBusinessSettings';
import { getAllProducts } from '../../firebase/productService';
import { getOrderCoordinates } from '../../firebase/orderService';

const parseWeightKg = (value, unit = '') => {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const normalizedUnit = String(unit).trim().toLowerCase().replace(/\s+/g, '');
  if (['kg', 'kgs', 'kilogram', 'kilograms'].includes(normalizedUnit)) return amount;
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(normalizedUnit)) return amount / 1000;
  if (['mg', 'milligram', 'milligrams'].includes(normalizedUnit)) return amount / 1000000;
  // For products catalogued by liquid volume, use the standard 1 ml ~= 1 g estimate.
  if (['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'].includes(normalizedUnit)) return amount / 1000;
  if (['l', 'lt', 'liter', 'liters', 'litre', 'litres'].includes(normalizedUnit)) return amount;
  return null;
};

const parseWeightFromName = (value) => {
  const match = String(value || '').match(/(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|g|gm|gms|grams?|mg|milligrams?|ml|millilit(?:er|re)s?|l|lt|lit(?:er|re)s?)/i);
  return match ? parseWeightKg(match[1], match[2]) : null;
};

const parseEmbeddedWeight = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const normalized = String(value).trim();
  const compactMatch = normalized.match(/(-?\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|g|gm|gms|grams?|mg|milligrams?|ml|millilit(?:er|re)s?|l|lt|lit(?:er|re)s?)/i);
  if (!compactMatch) return null;
  return parseWeightKg(compactMatch[1], compactMatch[2]);
};

const getOrderPhone = (order) => {
  const address = order.deliveryAddress || order.shippingAddress || order.address || {};
  const directPhone = order.customerPhone || order.phone || order.customerMobile || order.phoneNumber || order.mobileNumber ||
    order.customer?.phone || order.customer?.mobile || order.customer?.phoneNumber || order.customer?.mobileNumber ||
    order.userProfile?.phone || order.userProfile?.mobile || order.userProfile?.mobileNumber ||
    address.phone || address.mobile || address.phoneNumber || address.mobileNumber;
  return String(directPhone || '').trim();
};

const getOrderAmount = (order) => {
  const amount = [order.balanceDue, order.amountPayable, order.payableAmount, order.grandTotal, order.totalAmount, order.total, order.orderTotal, order.billAmount]
    .map(Number)
    .find((value) => Number.isFinite(value) && value > 0);
  return amount ?? 0;
};

const getOrderWeight = (order, products) => {
  const recordedTotal = Number(order.totalWeightKg ?? order.weightKg);
  const productById = new Map(products.map((product) => [String(product.id), product]));
  const items = order.items?.length ? order.items : order.cartItems || [];
  if (!items.length) {
    return Number.isFinite(recordedTotal) && recordedTotal > 0
      ? { weightKg: recordedTotal, complete: true }
      : { weightKg: 0, complete: false };
  }

  let weightKg = 0;
  let missingWeightCount = 0;
  const weightBreakdown = [];

  items.forEach((item) => {
    const quantity = Number(item.quantity ?? item.qty ?? 1);
    const productId = item.productId || item.productID || item.productDocId || item.product?.id || item.productDetails?.id;
    const productName = item.productName || item.productTitle || item.name || item.product?.name || item.productDetails?.name;
    const product = (productId && productById.get(String(productId))) ||
      products.find((candidate) => candidate.name?.trim().toLowerCase() === String(productName || '').trim().toLowerCase());
    const variants = product?.variants || [];
    const variantId = item.variantId || item.variantID || item.productVariantId || item.variant?.id || item.variantDetails?.id;
    const sku = item.sku || item.variantSku || item.variant?.sku || item.variantDetails?.sku;
    const barcode = item.barcode || item.variantBarcode || item.variant?.barcode || item.variantDetails?.barcode;
    const variantName = item.variantName || item.packSize || item.weightName || item.variant?.name || item.variantDetails?.name || '';
    const matchedVariant = variants.find((candidate) =>
      (variantId && String(candidate.id) === String(variantId)) ||
      (sku && candidate.sku === sku) ||
      (barcode && candidate.barcode === barcode) ||
      (variantName && candidate.name?.trim().toLowerCase() === String(variantName).trim().toLowerCase())
    );
    const variant = matchedVariant || (variants.length === 1 ? variants[0] : null);

    const unitWeightKg =
      parseWeightKg(item.weightKg, item.weightUnit || 'kg') ??
      parseWeightKg(item.weight, item.weightUnit || item.unit) ??
      parseWeightKg(item.unitSize, item.unit || item.weightUnit) ??
      parseWeightKg(variant?.weight, variant?.weightUnit || variant?.unit) ??
      parseWeightKg(item.variant?.weight ?? item.variantDetails?.weight, item.variant?.weightUnit || item.variant?.unit || item.variantDetails?.weightUnit || item.variantDetails?.unit) ??
      parseEmbeddedWeight(item.variantName) ??
      parseEmbeddedWeight(item.packSize) ??
      parseEmbeddedWeight(item.weightName) ??
      parseEmbeddedWeight(item.variant?.name) ??
      parseEmbeddedWeight(item.variantDetails?.name) ??
      parseEmbeddedWeight(variant?.name) ??
      parseEmbeddedWeight(variant?.unit) ??
      parseEmbeddedWeight(variant?.unitSize) ??
      parseWeightFromName(variantName) ??
      parseWeightFromName(variant?.name) ??
      parseWeightFromName(item.productName || item.productTitle || item.name || product?.name) ??
      parseWeightFromName(item.variant?.name || item.variantDetails?.name || item.weightName || item.weight);
    const lineWeightKg = Number(item.totalWeightKg) > 0
      ? Number(item.totalWeightKg)
      : unitWeightKg === null ? null : unitWeightKg * quantity;

    if (!Number.isFinite(lineWeightKg) || lineWeightKg <= 0) {
      missingWeightCount += 1;
      return;
    }

    weightKg += lineWeightKg;
    weightBreakdown.push({
      productName: productName || product?.name || 'Product',
      variantName: variantName || variant?.name || '',
      quantity,
      weightKg: Number(lineWeightKg.toFixed(3))
    });
  });

  if (missingWeightCount > 0 && Number.isFinite(recordedTotal) && recordedTotal > 0) {
    return { weightKg: recordedTotal, complete: true, weightBreakdown };
  }

  return {
    weightKg: Number(weightKg.toFixed(3)),
    complete: missingWeightCount === 0,
    missingWeightCount,
    weightBreakdown
  };
};

const createDeliveryStop = (order, orderWeight) => {
  const customerPhone = getOrderPhone(order);
  const paymentMethod = String(order.paymentMethod || order.paymentMode || order.paymentType || 'COD').toUpperCase();
  const address = order.deliveryAddress || order.shippingAddress || order.address || {};
  const orderCoordinates = getOrderCoordinates(order);
  const latitude = orderCoordinates?.latitude ?? null;
  const longitude = orderCoordinates?.longitude ?? null;
  const addressLine = address.addressLine ||
    address.fullAddress ||
    address.address ||
    [
      address.flatNo,
      address.houseNo,
      address.houseNumber,
      address.doorNo,
      address.street,
      address.addressLine1,
      address.addressLine2
    ].filter(Boolean).join(', ');
  const locality = address.locality || address.area || '';
  const city = address.city || '';
  const district = address.district || '';
  const state = address.state || '';
  const pincode = address.pincode || address.pinCode || address.zipCode || '';
  const fullAddress = [...new Set([
    addressLine,
    address.landmark,
    locality,
    city,
    district,
    state,
    pincode
  ].filter(Boolean).map((part) => String(part).trim()))].join(', ');

  return {
    orderId: order.id,
    customerName: order.customerName,
    phone: customerPhone,
    phoneComplete: Boolean(customerPhone),
    address: fullAddress,
    fullAddress,
    locality: locality || city || district,
    landmark: address.landmark || '',
    city,
    district,
    state,
    pincode,
    lat: latitude,
    lng: longitude,
    latitude,
    longitude,
    location: latitude !== null && longitude !== null
      ? { lat: latitude, lng: longitude }
      : null,
    paymentMethod,
    codAmount: paymentMethod === 'COD' ? getOrderAmount(order) : 0,
    weightKg: orderWeight.weightKg,
    weightComplete: orderWeight.complete,
    weightBreakdown: orderWeight.weightBreakdown || [],
    status: 'pending'
  };
};

export const DeliveryBatchModal = ({
  isOpen,
  onClose,
  onSave,
  availableOrders = [],
  agents = [],
  batches = [],
  initialOrderId = null
}) => {
  const businessSettings = useBusinessSettings();
  const [products, setProducts] = useState([]);
  const [loadingProductWeights, setLoadingProductWeights] = useState(false);
  const [hasLoadedProductWeights, setHasLoadedProductWeights] = useState(false);
  const [productWeightLoadError, setProductWeightLoadError] = useState('');
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [assignedAgentId, setAssignedAgentId] = useState('');
  const [clusterLocality, setClusterLocality] = useState('');
  const [maxOrdersCapacity, setMaxOrdersCapacity] = useState(20);
  const [maxWeightCapacityKg, setMaxWeightCapacityKg] = useState(50);
  const [orderedStops, setOrderedStops] = useState([]);

  useEffect(() => {
    if (!isOpen) {
      setSelectedOrderIds([]);
      setAssignedAgentId('');
      setClusterLocality('');
      setOrderedStops([]);
      setHasLoadedProductWeights(false);
      return undefined;
    }
    let active = true;
    setLoadingProductWeights(true);
    setHasLoadedProductWeights(false);
    setProductWeightLoadError('');
    getAllProducts()
      .then((loadedProducts) => {
        if (active) {
          setProducts(loadedProducts || []);
          setHasLoadedProductWeights(true);
        }
      })
      .catch((error) => {
        if (active) setProductWeightLoadError(error.message || 'Product weights could not be loaded.');
      })
      .finally(() => {
        if (active) setLoadingProductWeights(false);
      });
    return () => { active = false; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const configuredMaxOrders = Number(businessSettings.defaultTwoWheelerMaxOrders);
    const configuredMaxWeight = Number(businessSettings.defaultTwoWheelerMaxWeightKg);
    if (Number.isFinite(configuredMaxOrders) && configuredMaxOrders > 0) setMaxOrdersCapacity(configuredMaxOrders);
    if (Number.isFinite(configuredMaxWeight) && configuredMaxWeight > 0) setMaxWeightCapacityKg(configuredMaxWeight);
  }, [isOpen, businessSettings.defaultTwoWheelerMaxOrders, businessSettings.defaultTwoWheelerMaxWeightKg]);

  // Collect all order IDs that have already been assigned to any active/existing batch
  const alreadyAssignedOrderIds = useMemo(() => {
    const ids = new Set();
    (batches || []).forEach(b => {
      (b.orderIds || []).forEach(id => ids.add(id));
      (b.stops || []).forEach(s => ids.add(s.orderId));
    });
    return ids;
  }, [batches]);

  // Filter available orders (status 'packed', 'confirmed', 'ready', or 'picking' AND not already assigned to any batch or rider)
  const dispatchableOrders = useMemo(() => {
    return availableOrders.filter(o => {
      const isDispatchableStatus = initialOrderId
        ? o.id === initialOrderId && o.status === 'packed'
        : o.status === 'packed' ||
          o.status === 'confirmed' ||
          o.status === 'ready' ||
          o.status === 'picking';
      const isAlreadyAssigned = 
        alreadyAssignedOrderIds.has(o.id) || 
        alreadyAssignedOrderIds.has(o.orderNumber) ||
        o.status === 'out_for_delivery' ||
        o.status === 'delivered' ||
        o.status === 'cancelled';
      return isDispatchableStatus && !isAlreadyAssigned;
    });
  }, [availableOrders, alreadyAssignedOrderIds, initialOrderId]);

  // Selected orders list
  const selectedOrders = useMemo(() => {
    return dispatchableOrders.filter(o => selectedOrderIds.includes(o.id));
  }, [dispatchableOrders, selectedOrderIds]);
  const orderWeights = useMemo(() => new Map(
    dispatchableOrders.map((order) => [order.id, getOrderWeight(order, products)])
  ), [dispatchableOrders, products]);
  const assignedAgent = agents.find((agent) => agent.id === assignedAgentId);

  useEffect(() => {
    if (!isOpen || !initialOrderId || !hasLoadedProductWeights || productWeightLoadError) return;
    const order = dispatchableOrders.find((candidate) => candidate.id === initialOrderId);
    if (!order) return;

    const orderWeight = orderWeights.get(order.id) || getOrderWeight(order, products);
    setSelectedOrderIds([order.id]);
    setOrderedStops([createDeliveryStop(order, orderWeight)]);
  }, [
    isOpen,
    initialOrderId,
    hasLoadedProductWeights,
    productWeightLoadError,
    dispatchableOrders,
    orderWeights,
    products
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const capacitySetting = assignedAgent?.vehicleType === 'cargo_auto'
      ? businessSettings.defaultCargoAutoMaxWeightKg
      : businessSettings.defaultTwoWheelerMaxWeightKg;
    const configuredMaxWeight = Number(capacitySetting);
    if (Number.isFinite(configuredMaxWeight) && configuredMaxWeight > 0) {
      setMaxWeightCapacityKg(configuredMaxWeight);
    }
  }, [isOpen, assignedAgent?.vehicleType, businessSettings.defaultCargoAutoMaxWeightKg, businessSettings.defaultTwoWheelerMaxWeightKg]);

  // Sync orderedStops with selectedOrders when selections change
  const handleToggleOrder = (order) => {
    let nextIds;
    if (selectedOrderIds.includes(order.id)) {
      nextIds = selectedOrderIds.filter(id => id !== order.id);
      setOrderedStops(prev => prev.filter(s => s.orderId !== order.id));
    } else {
      nextIds = [...selectedOrderIds, order.id];
      const orderWeight = orderWeights.get(order.id) || getOrderWeight(order, products);
      setOrderedStops(prev => [...prev, createDeliveryStop(order, orderWeight)]);
    }
    setSelectedOrderIds(nextIds);
  };

  // Reorder stops (Move up/down)
  const moveStop = (index, direction) => {
    const targetIdx = direction === 'up' ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= orderedStops.length) return;
    const updated = [...orderedStops];
    const temp = updated[index];
    updated[index] = updated[targetIdx];
    updated[targetIdx] = temp;
    setOrderedStops(updated);
  };

  // Calculate batch metrics & capacity checks
  const capacityCheck = useMemo(() => {
    const totalOrders = orderedStops.length;
    const totalWeight = orderedStops.reduce((sum, s) => sum + Number(s.weightKg || 0), 0);
    const weightComplete = orderedStops.every((stop) => stop.weightComplete);
    const phoneComplete = orderedStops.every((stop) => stop.phoneComplete);
    const totalCod = orderedStops.reduce((sum, s) => sum + (s.codAmount || 0), 0);
    // Estimated route: ~2.5km per stop + 12 mins per stop
    const estimatedDistanceKm = Number((totalOrders * 2.2 + 2.5).toFixed(1));
    const estimatedMinutes = totalOrders * 12 + 10;

    const errors = [];
    if (totalOrders > maxOrdersCapacity) {
      errors.push(`Selected count (${totalOrders}) exceeds limit of ${maxOrdersCapacity} orders.`);
    }
    if (totalWeight > maxWeightCapacityKg) {
      errors.push(`Total weight (${totalWeight.toFixed(1)} kg) exceeds capacity limit of ${maxWeightCapacityKg} kg.`);
    }
    if (!weightComplete) {
      errors.push('Some selected products do not have a usable weight in their order or product variant data. Add a weight and unit to each product variant before dispatching.');
    }
    if (!phoneComplete) {
      errors.push('A customer phone number is missing for one or more selected orders. Add the customer number before dispatching.');
    }

    return {
      totalOrders,
      totalWeight: Number(totalWeight.toFixed(3)),
      weightComplete,
      totalCod: Number(totalCod.toFixed(2)),
      estimatedDistanceKm,
      estimatedMinutes,
      errors,
      isValid: errors.length === 0 && totalOrders > 0
    };
  }, [orderedStops, maxOrdersCapacity, maxWeightCapacityKg]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!capacityCheck.isValid) return;
    if (!assignedAgentId) {
      alert('Please select an available delivery fleet rider for this batch.');
      return;
    }

    const batchPayload = {
      agentId: assignedAgentId,
      agentName: assignedAgent ? assignedAgent.name : 'Unassigned Rider',
      agentEmail: assignedAgent ? (assignedAgent.email || assignedAgent.emailAddress || assignedAgent.userEmail || '') : '',
      status: 'assigned',
      orderIds: orderedStops.map(s => s.orderId),
      totalOrders: capacityCheck.totalOrders,
      totalWeightKg: capacityCheck.totalWeight,
      maxWeightCapacityKg,
      totalCodExpected: capacityCheck.totalCod,
      totalCodCollected: 0,
      clusterLocality,
      estimatedDistanceKm: capacityCheck.estimatedDistanceKm,
      estimatedMinutes: capacityCheck.estimatedMinutes,
      stops: orderedStops
    };

    onSave(batchPayload);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/20 text-cyan-400 flex items-center justify-center border border-cyan-500/30">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold">
                {initialOrderId ? 'Assign Rider & Dispatch Order' : 'Create Delivery Dispatch Batch'}
              </h3>
              <p className="text-xs text-slate-400">
                {initialOrderId
                  ? 'Assign a fleet rider to this packed order and send it out for delivery.'
                  : 'Cluster 5–20 orders, enforce capacity & sequence delivery stops'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {/* Capacity Config Bar */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Cluster Locality / Zone
              </label>
              <input
                type="text"
                value={clusterLocality}
                onChange={(e) => setClusterLocality(e.target.value)}
                placeholder={businessSettings.deliveryZones || 'Enter the delivery zone'}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 focus:ring-1 focus:ring-emerald-500 outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Assign Fleet Rider *
              </label>
              <select
                value={assignedAgentId}
                onChange={(e) => setAssignedAgentId(e.target.value)}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 focus:ring-1 focus:ring-emerald-500 outline-none bg-white font-medium"
              >
                <option value="">-- Choose Available Rider --</option>
                {agents.map(ag => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name} ({ag.vehicleNumber}) — {ag.status.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Max Orders Allowed
              </label>
              <select
                value={maxOrdersCapacity}
                onChange={(e) => setMaxOrdersCapacity(Number(e.target.value))}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 focus:ring-1 focus:ring-emerald-500 outline-none bg-white"
              >
                <option value={5}>Heavy Orders: Max 5</option>
                <option value={10}>Standard: Max 10</option>
                <option value={15}>Express Run: Max 15</option>
                <option value={20}>Light / Small Orders: Max 20</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Max Vehicle Weight
              </label>
              <select
                value={maxWeightCapacityKg}
                onChange={(e) => setMaxWeightCapacityKg(Number(e.target.value))}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 focus:ring-1 focus:ring-emerald-500 outline-none bg-white"
              >
                <option value={30}>30 kg (Electric Bike)</option>
                <option value={50}>50 kg (Scooter with Box)</option>
                <option value={80}>80 kg (Heavy Motorcycle)</option>
                <option value={150}>150 kg (Cargo Auto 3-Wheeler)</option>
              </select>
            </div>
          </div>

          {/* Realtime Metrics Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
              <span className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wide">Selected Orders</span>
              <p className="text-xl font-bold text-emerald-950 mt-0.5">
                {capacityCheck.totalOrders} <span className="text-xs font-normal text-emerald-700">/ {maxOrdersCapacity}</span>
              </p>
            </div>

            <div className={`rounded-xl p-3 border ${capacityCheck.totalWeight > maxWeightCapacityKg ? 'bg-rose-50 border-rose-200' : 'bg-blue-50 border-blue-200'}`}>
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">Estimated Total Weight</span>
              <p className={`text-xl font-bold mt-0.5 ${capacityCheck.totalWeight > maxWeightCapacityKg ? 'text-rose-700' : 'text-blue-950'}`}>
                {capacityCheck.weightComplete ? capacityCheck.totalWeight.toFixed(2) : 'Incomplete'}
                {capacityCheck.weightComplete && <span className="text-xs font-normal"> kg</span>}
              </p>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
              <span className="text-[11px] font-semibold text-amber-800 uppercase tracking-wide">Total COD Cash</span>
              <p className="text-xl font-bold text-amber-950 mt-0.5">₹{capacityCheck.totalCod.toLocaleString('en-IN')}</p>
            </div>

            <div className="bg-purple-50 border border-purple-200 rounded-xl p-3">
              <span className="text-[11px] font-semibold text-purple-800 uppercase tracking-wide">Est. Distance</span>
              <p className="text-xl font-bold text-purple-950 mt-0.5">{capacityCheck.estimatedDistanceKm} <span className="text-xs font-normal">km</span></p>
            </div>

            <div className="bg-cyan-50 border border-cyan-200 rounded-xl p-3">
              <span className="text-[11px] font-semibold text-cyan-800 uppercase tracking-wide">Promised Route ETA</span>
              <p className="text-xl font-bold text-cyan-950 mt-0.5">~{capacityCheck.estimatedMinutes} <span className="text-xs font-normal">mins</span></p>
            </div>
          </div>

          {/* Validation Warnings */}
          {capacityCheck.errors.length > 0 && (
            <div className="bg-rose-50 border border-rose-300 rounded-xl p-3.5 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-bold text-rose-900">Batch requirements need attention:</p>
                <ul className="text-xs text-rose-700 list-disc list-inside mt-0.5">
                  {capacityCheck.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* Two-Column Workstation: Select Orders (Left) vs Sequenced Stops (Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Left Column: Dispatchable Orders */}
            <div className="border border-slate-200 rounded-xl p-4 bg-white flex flex-col h-[340px]">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                  Available Orders ({dispatchableOrders.length})
                </span>
                <span className="text-xs text-slate-500">
                  {initialOrderId ? 'Packed order selected' : 'Click to select (5–20 recommended)'}
                </span>
              </div>

              {loadingProductWeights && <p className="py-2 text-center text-[11px] text-slate-500">Loading product weights from the catalog...</p>}
              {productWeightLoadError && (
                <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
                  Could not load product weights: {productWeightLoadError}
                </p>
              )}
              <div className="overflow-y-auto space-y-2 pt-3 flex-1 pr-1">
                {dispatchableOrders.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-10">No packed orders currently awaiting dispatch.</p>
                ) : (
                  dispatchableOrders.map(order => {
                    const isSelected = selectedOrderIds.includes(order.id);
                    const orderWeight = orderWeights.get(order.id);
                    return (
                      <div
                        key={order.id}
                        onClick={() => !loadingProductWeights && !productWeightLoadError && handleToggleOrder(order)}
                        className={`p-3 rounded-lg border transition-all flex items-center justify-between ${loadingProductWeights || productWeightLoadError ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-50/70 shadow-xs'
                            : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                            className="w-4 h-4 text-emerald-600 rounded border-slate-300 pointer-events-none"
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-slate-900">{order.orderNumber || order.id}</span>
                              <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${order.paymentMethod === 'COD' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                                {order.paymentMethod} (₹{order.totalAmount})
                              </span>
                            </div>
                            <p className="text-xs text-slate-600 font-medium">{order.customerName}</p>
                            <p className={`text-[11px] ${getOrderPhone(order) ? 'text-slate-500' : 'text-rose-600'}`}>
                              {getOrderPhone(order) || 'Customer phone missing'}
                            </p>
                            <p className="text-[11px] text-slate-400 truncate max-w-[220px]">
                              {order.deliveryAddress?.locality || order.deliveryAddress?.city || order.deliveryAddress?.district || order.deliveryAddress?.addressLine || 'Address not provided'}
                            </p>
                          </div>
                        </div>
                        <span className="text-xs font-semibold text-slate-600 bg-slate-100 px-2 py-1 rounded">
                          {loadingProductWeights
                            ? 'Loading...'
                            : orderWeight?.complete
                              ? `~${orderWeight.weightKg.toFixed(2)} kg`
                              : `Weight missing${orderWeight?.missingWeightCount ? ` (${orderWeight.missingWeightCount} items)` : ''}`}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right Column: Sequenced Route Stops */}
            <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/50 flex flex-col h-[340px]">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                  Delivery Route Stops ({orderedStops.length})
                </span>
                <span className="text-xs text-slate-500">Reorder stops manually</span>
              </div>

              {/* Fixed Store Origin Node */}
              <div className="pt-2">
                <div className="px-3 py-2 bg-slate-900 text-white rounded-lg flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-emerald-500 text-slate-900 font-bold flex items-center justify-center text-[10px]">
                      H
                    </span>
                    <span className="font-semibold">{businessSettings.storeName || 'Store'} Hub{businessSettings.storeAddress ? ` — ${businessSettings.storeAddress}` : ''}</span>
                  </div>
                  <span className="text-slate-400 text-[10px]">Dispatch Origin</span>
                </div>
              </div>

              {/* Reorderable Stops List */}
              <div className="overflow-y-auto space-y-2 pt-2 flex-1 pr-1">
                {orderedStops.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-8">Select orders from the left to build the delivery run.</p>
                ) : (
                  orderedStops.map((stop, index) => (
                    <div
                      key={stop.orderId}
                      className="bg-white p-2.5 rounded-lg border border-slate-200 flex items-center justify-between shadow-xs"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 font-bold text-xs flex items-center justify-center shrink-0">
                          {index + 1}
                        </span>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-900">{stop.orderId}</span>
                            <span className="text-[10px] text-slate-500">({stop.paymentMethod})</span>
                          </div>
                          <p className="text-xs font-medium text-slate-700">{stop.customerName}</p>
                          <p className={`text-[11px] ${stop.phoneComplete ? 'text-slate-600' : 'text-rose-600'}`}>
                            {stop.phone || 'Customer phone missing'}
                          </p>
                          <p className="text-[11px] text-slate-400 truncate max-w-[190px]">{stop.locality}</p>
                          <p className={`text-[10px] font-bold ${stop.weightComplete ? 'text-emerald-700' : 'text-rose-600'}`}>
                            {stop.weightComplete ? `~${stop.weightKg.toFixed(2)} kg` : 'Product weight missing'}
                          </p>
                        </div>
                      </div>

                      {/* Manual Move Up / Down Buttons */}
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveStop(index, 'up')}
                          disabled={index === 0}
                          className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-20 transition-colors"
                          title="Move earlier in route"
                        >
                          <ChevronUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStop(index, 'down')}
                          disabled={index === orderedStops.length - 1}
                          className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-20 transition-colors"
                          title="Move later in route"
                        >
                          <ChevronDown className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <div className="text-xs text-slate-600">
            Route Sequencing: <span className="font-semibold text-slate-800">Store Hub ➔ {orderedStops.map((_, i) => `Stop ${i+1}`).join(' ➔ ') || 'No stops'}</span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!capacityCheck.isValid || !assignedAgentId}
              className="px-5 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-sm transition-colors flex items-center gap-2"
            >
              <CheckCircle className="w-4 h-4" />
              Dispatch Delivery Batch
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

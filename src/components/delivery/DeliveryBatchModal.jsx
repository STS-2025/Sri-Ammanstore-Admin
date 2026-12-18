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
  initialOrderId = null,
  initialOrderIds = null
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
  const [dispatchMode, setDispatchMode] = useState('create');
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const requestedOrderIds = useMemo(() => (
    initialOrderIds?.length ? initialOrderIds : initialOrderId ? [initialOrderId] : []
  ), [initialOrderId, initialOrderIds]);
  const hasTargetedDispatch = requestedOrderIds.length > 0;

  useEffect(() => {
    if (!isOpen) {
      setSelectedOrderIds([]);
      setAssignedAgentId('');
      setClusterLocality('');
      setOrderedStops([]);
      setDispatchMode('create');
      setSelectedBatchId('');
      setIsSaving(false);
      setSubmitError('');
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
      const isDispatchableStatus = hasTargetedDispatch
        ? requestedOrderIds.includes(o.id) && o.status === 'packed'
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
  }, [availableOrders, alreadyAssignedOrderIds, hasTargetedDispatch, requestedOrderIds]);

  // Selected orders list
  const selectedOrders = useMemo(() => {
    return dispatchableOrders.filter(o => selectedOrderIds.includes(o.id));
  }, [dispatchableOrders, selectedOrderIds]);
  const orderWeights = useMemo(() => new Map(
    dispatchableOrders.map((order) => [order.id, getOrderWeight(order, products)])
  ), [dispatchableOrders, products]);
  const assignedAgent = agents.find((agent) => agent.id === assignedAgentId);
  const activeAgentBatches = useMemo(() => {
    if (!assignedAgentId) return [];
    const activeStatuses = new Set(['assigned', 'in_transit', 'on_delivery', 'out_for_delivery']);
    return (batches || []).filter((batch) => {
      const sameRider = batch.agentId === assignedAgentId;
      const alreadyContainsOrder = requestedOrderIds.some((orderId) => {
        const orderNumber = dispatchableOrders.find((order) => order.id === orderId)?.orderNumber;
        return (batch.orderIds || []).some((id) => id === orderId || id === orderNumber) ||
          (batch.stops || []).some((stop) => stop.orderId === orderId || stop.orderId === orderNumber);
      });
      return sameRider && activeStatuses.has(String(batch.status || '').toLowerCase()) && !alreadyContainsOrder;
    });
  }, [assignedAgentId, batches, requestedOrderIds, dispatchableOrders]);
  const selectedActiveBatch = activeAgentBatches.find((batch) => batch.id === selectedBatchId);
  const dispatchOrder = initialOrderId
    ? dispatchableOrders.find((order) => order.id === initialOrderId)
    : null;
  const dispatchOrderWeight = dispatchOrder
    ? orderWeights.get(dispatchOrder.id) || getOrderWeight(dispatchOrder, products)
    : null;
  const dispatchStop = dispatchOrder && dispatchOrderWeight
    ? createDeliveryStop(dispatchOrder, dispatchOrderWeight)
    : null;

  useEffect(() => {
    if (!hasTargetedDispatch || !assignedAgentId) {
      setDispatchMode('create');
      setSelectedBatchId('');
      return;
    }
    if (!activeAgentBatches.length) {
      setDispatchMode('create');
      setSelectedBatchId('');
      return;
    }
    setDispatchMode('append');
    const preferredBatch = activeAgentBatches.find((batch) => batch.id === assignedAgent?.currentBatchId) || activeAgentBatches[0];
    setSelectedBatchId((current) =>
      activeAgentBatches.some((batch) => batch.id === current) ? current : preferredBatch.id
    );
  }, [hasTargetedDispatch, assignedAgentId, assignedAgent?.currentBatchId, activeAgentBatches]);

  useEffect(() => {
    if (!isOpen || !requestedOrderIds.length || !hasLoadedProductWeights || productWeightLoadError) return;
    const orders = requestedOrderIds
      .map((orderId) => dispatchableOrders.find((candidate) => candidate.id === orderId))
      .filter(Boolean);
    if (!orders.length) return;

    setSelectedOrderIds(orders.map((order) => order.id));
    setOrderedStops(orders.map((order) => {
      const orderWeight = orderWeights.get(order.id) || getOrderWeight(order, products);
      return createDeliveryStop(order, orderWeight);
    }));
  }, [
    isOpen,
    requestedOrderIds,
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

  const appendCapacityCheck = useMemo(() => {
    if (!selectedActiveBatch || !orderedStops.length) {
      return { errors: ['Select a rider with an active batch to add this order.'], totalOrders: 0, totalWeight: 0, maxWeight: 0, isValid: false };
    }
    const stops = selectedActiveBatch.stops || [];
    const existingOrders = Math.max(Number(selectedActiveBatch.totalOrders) || 0, stops.length);
    const storedWeight = Number(selectedActiveBatch.totalWeightKg);
    const hasStoredWeight = Number.isFinite(storedWeight) && storedWeight >= 0 && (!stops.length || storedWeight > 0);
    const hasIncompleteExistingWeight = stops.some((stop) => !Number.isFinite(Number(stop.weightKg)) || Number(stop.weightKg) <= 0);
    const existingStopsWeight = stops.reduce((sum, stop) => {
      const weight = Number(stop.weightKg);
      return Number.isFinite(weight) && weight > 0 ? sum + weight : sum;
    }, 0);
    const existingWeight = Math.max(existingStopsWeight, hasStoredWeight ? storedWeight : 0);
    const configuredOrderLimit = Number(selectedActiveBatch.maxOrdersCapacity);
    const maxOrders = Number.isFinite(configuredOrderLimit) && configuredOrderLimit > 0
      ? Math.min(20, configuredOrderLimit)
      : 20;
    const batchVehicleType = selectedActiveBatch.vehicleType || assignedAgent?.vehicleType;
    const configuredMaxWeight = Number(
      selectedActiveBatch.maxWeightCapacityKg ||
      selectedActiveBatch.capacity?.maxWeightCapacityKg ||
      (batchVehicleType === 'cargo_auto' ? 150 : 50)
    );
    const maxWeight = Number.isFinite(configuredMaxWeight) && configuredMaxWeight > 0
      ? configuredMaxWeight
      : batchVehicleType === 'cargo_auto' ? 150 : 50;
    const totalOrders = existingOrders + orderedStops.length;
    const incomingWeight = orderedStops.reduce((sum, stop) => sum + Number(stop.weightKg || 0), 0);
    const totalWeight = Number((existingWeight + incomingWeight).toFixed(3));
    const errors = [];
    if (totalOrders > maxOrders) errors.push(`This batch is at its ${maxOrders}-order limit (maximum 20). Create a new batch instead.`);
    if (!hasStoredWeight && hasIncompleteExistingWeight) errors.push('The existing batch weight cannot be verified. Refresh the batch data before adding another order.');
    if (orderedStops.some((stop) => !stop.weightComplete)) errors.push('Product weight is missing for one or more orders. Update the product weights before dispatching.');
    if (orderedStops.some((stop) => !stop.phoneComplete)) errors.push('Customer phone number is missing for one or more orders. Add the customer numbers before dispatching.');
    if (totalWeight > maxWeight) {
      errors.push(`Adding these orders would exceed this batch’s ${maxWeight} kg capacity (${totalWeight.toFixed(2)} kg total). Create a new batch instead.`);
    }
    return { errors, totalOrders, totalWeight, maxWeight, maxOrders, isValid: errors.length === 0 };
  }, [selectedActiveBatch, orderedStops, assignedAgent?.vehicleType]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitError('');
    const isAppend = Boolean(hasTargetedDispatch && dispatchMode === 'append');
    const singleOrderReady = !initialOrderId || (
      Boolean(dispatchOrder) &&
      Boolean(assignedAgentId) &&
      hasLoadedProductWeights &&
      !loadingProductWeights &&
      !productWeightLoadError
    );
    const canSubmit = initialOrderId
      ? singleOrderReady && (isAppend ? appendCapacityCheck.isValid : capacityCheck.isValid)
      : hasTargetedDispatch && isAppend
        ? appendCapacityCheck.isValid
        : capacityCheck.isValid;
    if (!canSubmit || isSaving) return;
    if (!assignedAgentId) {
      if (hasTargetedDispatch) setSubmitError('Please select a delivery rider before dispatching these orders.');
      else alert('Please select an available delivery fleet rider for this batch.');
      return;
    }

    setIsSaving(true);
    try {
      if (isAppend) {
        if (initialOrderId) {
          await onSave({
            operation: 'append',
            batchId: selectedActiveBatch.id,
            expectedAgentId: assignedAgentId,
            orderId: dispatchStop.orderId,
            stop: dispatchStop
          });
        } else {
          await onSave({
            operation: 'append-multiple',
            batchId: selectedActiveBatch.id,
            expectedAgentId: assignedAgentId,
            orderStops: orderedStops
          });
        }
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
      maxOrdersCapacity,
      maxWeightCapacityKg,
      totalCodExpected: capacityCheck.totalCod,
      totalCodCollected: 0,
      clusterLocality,
      estimatedDistanceKm: capacityCheck.estimatedDistanceKm,
      estimatedMinutes: capacityCheck.estimatedMinutes,
      stops: orderedStops
    };

      await onSave(batchPayload);
    } catch (error) {
      setSubmitError(error.message || 'The dispatch could not be completed. Refresh and try again.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 overflow-y-auto bg-slate-900/60 backdrop-blur-sm sm:p-4">
      <div className={`bg-white rounded-2xl shadow-2xl ${hasTargetedDispatch ? 'max-w-3xl' : 'max-w-4xl'} w-full max-h-[calc(100dvh-1rem)] flex min-h-0 flex-col overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-200 sm:max-h-[calc(100dvh-2rem)]`}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 text-white bg-slate-900 shrink-0 sm:px-6 sm:py-4">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-10 h-10 border rounded-xl bg-cyan-500/20 text-cyan-400 border-cyan-500/30">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold">
                {initialOrderId
                  ? 'Assign Rider & Dispatch Order'
                  : requestedOrderIds.length > 1
                    ? 'Assign Rider & Dispatch Orders'
                    : 'Create Delivery Dispatch Batch'}
              </h3>
              <p className="text-xs text-slate-400">
                {initialOrderId
                  ? 'Assign a fleet rider to this packed order and send it out for delivery.'
                  : requestedOrderIds.length > 1
                    ? 'Assign a fleet rider to the selected packed orders and send them out for delivery.'
                  : 'Cluster 5–20 orders, enforce capacity & sequence delivery stops'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            aria-label="Close dispatch dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${hasTargetedDispatch ? 'p-3 sm:p-5 space-y-4' : 'p-4 sm:p-6 space-y-6'}`}>
          {/* Capacity Config Bar */}
          <div className={`bg-slate-50 border border-slate-200 rounded-xl ${hasTargetedDispatch ? 'p-3 sm:p-4 gap-3' : 'p-4 gap-4'} grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4`}>
            <div>
              <label className="block mb-1 text-xs font-semibold text-slate-600">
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
              <label className="block mb-1 text-xs font-semibold text-slate-600">
                Assign Fleet Rider *
              </label>
              <select
                value={assignedAgentId}
                onChange={(e) => {
                  setAssignedAgentId(e.target.value);
                  setSubmitError('');
                }}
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
              <label className="block mb-1 text-xs font-semibold text-slate-600">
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
              <label className="block mb-1 text-xs font-semibold text-slate-600">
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

          {hasTargetedDispatch && assignedAgentId && activeAgentBatches.length > 0 && (
            <section className="p-4 bg-white border shadow-sm rounded-xl border-slate-200">
              <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">Dispatch option</h4>
                  <p className="mt-1 text-xs text-slate-600">
                    Choose whether {requestedOrderIds.length > 1 ? 'these packed orders join' : 'this packed order joins'} the rider’s active route or starts a separate run.
                  </p>
                </div>
                {activeAgentBatches.length > 0 && (
                  <span className="rounded-md bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-800">
                    Existing batch available
                  </span>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={dispatchMode === 'append'}
                  disabled={!assignedAgentId || !activeAgentBatches.length}
                  onClick={() => {
                    setDispatchMode('append');
                    setSubmitError('');
                  }}
                  className={`rounded-lg border px-3 py-3 text-left transition focus:outline-none focus:ring-2 focus:ring-blue-300 disabled:cursor-not-allowed disabled:opacity-50 ${
                    dispatchMode === 'append'
                      ? 'border-blue-700 bg-blue-50 ring-1 ring-blue-700'
                      : 'border-slate-200 bg-white hover:border-slate-400'
                  }`}
                >
                  <span className="block text-xs font-bold text-slate-900">Add to existing batch</span>
                  <span className="mt-1 block text-[11px] text-slate-600">
                    {activeAgentBatches.length
                      ? `${activeAgentBatches.length} active batch${activeAgentBatches.length === 1 ? '' : 'es'} for this rider`
                      : assignedAgentId ? 'No active batch for this rider' : 'Select a rider to check active batches'}
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={dispatchMode === 'create'}
                  onClick={() => {
                    setDispatchMode('create');
                    setSubmitError('');
                  }}
                  className={`rounded-lg border px-3 py-3 text-left transition focus:outline-none focus:ring-2 focus:ring-emerald-300 ${
                    dispatchMode === 'create'
                      ? 'border-emerald-700 bg-emerald-50 ring-1 ring-emerald-700'
                      : 'border-slate-200 bg-white hover:border-slate-400'
                  }`}
                >
                  <span className="block text-xs font-bold text-slate-900">Create a new batch</span>
                  <span className="mt-1 block text-[11px] text-slate-600">
                    Start a separate route for {requestedOrderIds.length > 1 ? 'these orders' : 'this order'}
                  </span>
                </button>
              </div>

              {dispatchMode === 'append' && selectedActiveBatch && (
                <div className="p-3 mt-3 border border-blue-100 rounded-lg bg-slate-50">
                  <label htmlFor="dispatch-active-batch" className="mb-1.5 block text-xs font-semibold text-slate-700">
                    {activeAgentBatches.length > 1 ? 'Select the active batch' : 'Selected active batch'}
                  </label>
                  <select
                    id="dispatch-active-batch"
                    value={selectedBatchId}
                    onChange={(event) => {
                      setSelectedBatchId(event.target.value);
                      setSubmitError('');
                    }}
                    className="w-full px-3 py-2 text-xs font-semibold bg-white border rounded-lg outline-none border-slate-300 text-slate-900 focus:border-blue-700 focus:ring-1 focus:ring-blue-500"
                  >
                    {activeAgentBatches.map((batch) => (
                      <option key={batch.id} value={batch.id}>
                        {batch.batchNumber || batch.id} — {String(batch.status).replaceAll('_', ' ')} — {Math.max(Number(batch.totalOrders) || 0, (batch.stops || []).length)} orders
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2 mt-3 text-xs sm:grid-cols-3">
                    <div className="rounded-md bg-white px-2.5 py-2">
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Batch status</span>
                      <span className="block mt-1 font-semibold capitalize text-slate-900">{String(selectedActiveBatch.status).replaceAll('_', ' ')}</span>
                    </div>
                    <div className="rounded-md bg-white px-2.5 py-2">
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Orders / limit</span>
                      <span className="block mt-1 font-semibold text-slate-900">{appendCapacityCheck.totalOrders} / {appendCapacityCheck.maxOrders}</span>
                    </div>
                    <div className="col-span-2 rounded-md bg-white px-2.5 py-2 sm:col-span-1">
                      <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Load after append</span>
                      <span className={`mt-1 block font-semibold ${appendCapacityCheck.totalWeight > appendCapacityCheck.maxWeight ? 'text-rose-700' : 'text-slate-900'}`}>
                        {appendCapacityCheck.totalWeight.toFixed(2)} / {appendCapacityCheck.maxWeight} kg
                      </span>
                    </div>
                  </div>
                  {appendCapacityCheck.errors.length > 0 && (
                    <div role="alert" className="px-3 py-2 mt-3 text-xs border rounded-lg border-rose-300 bg-rose-50 text-rose-900">
                      <p className="font-bold">Cannot add to this batch</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {appendCapacityCheck.errors.map((error) => <li key={error}>{error}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              )}

            </section>
          )}

          {/* Realtime Metrics Summary */}
          <div className={`grid grid-cols-2 ${hasTargetedDispatch ? 'gap-2 sm:grid-cols-3 lg:grid-cols-5 sm:gap-3' : 'sm:grid-cols-5 gap-3'}`}>
            <div className="p-3 border bg-emerald-50 border-emerald-200 rounded-xl">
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

            <div className="p-3 border bg-amber-50 border-amber-200 rounded-xl">
              <span className="text-[11px] font-semibold text-amber-800 uppercase tracking-wide">Total COD Cash</span>
              <p className="text-xl font-bold text-amber-950 mt-0.5">₹{capacityCheck.totalCod.toLocaleString('en-IN')}</p>
            </div>

            <div className="p-3 border border-purple-200 bg-purple-50 rounded-xl">
              <span className="text-[11px] font-semibold text-purple-800 uppercase tracking-wide">Est. Distance</span>
              <p className="text-xl font-bold text-purple-950 mt-0.5">{capacityCheck.estimatedDistanceKm} <span className="text-xs font-normal">km</span></p>
            </div>

            <div className="p-3 border bg-cyan-50 border-cyan-200 rounded-xl">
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
          <div className={`grid grid-cols-1 ${hasTargetedDispatch ? 'md:grid-cols-2' : 'lg:grid-cols-2'} gap-6`}>
            {/* Left Column: Dispatchable Orders */}
            <div className={`border border-slate-200 rounded-xl p-4 bg-white flex flex-col ${hasTargetedDispatch ? 'h-[260px]' : 'h-[340px]'}`}>
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <span className="text-xs font-bold tracking-wider uppercase text-slate-800">
                  Available Orders ({dispatchableOrders.length})
                </span>
                <span className="text-xs text-slate-500">
                  {hasTargetedDispatch
                    ? requestedOrderIds.length > 1 ? 'Packed orders selected' : 'Packed order selected'
                    : 'Click to select (5–20 recommended)'}
                </span>
              </div>

              {loadingProductWeights && <p className="py-2 text-center text-[11px] text-slate-500">Loading product weights from the catalog...</p>}
              {productWeightLoadError && (
                <p className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
                  Could not load product weights: {productWeightLoadError}
                </p>
              )}
              <div className="flex-1 pt-3 pr-1 space-y-2 overflow-y-auto">
                {dispatchableOrders.length === 0 ? (
                  <p className="py-10 text-xs text-center text-slate-400">No packed orders currently awaiting dispatch.</p>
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
                            className="w-4 h-4 rounded pointer-events-none text-emerald-600 border-slate-300"
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-slate-900">{order.orderNumber || order.id}</span>
                              <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${order.paymentMethod === 'COD' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                                {order.paymentMethod} (₹{order.totalAmount})
                              </span>
                            </div>
                            <p className="text-xs font-medium text-slate-600">{order.customerName}</p>
                            <p className={`text-[11px] ${getOrderPhone(order) ? 'text-slate-500' : 'text-rose-600'}`}>
                              {getOrderPhone(order) || 'Customer phone missing'}
                            </p>
                            <p className="text-[11px] text-slate-400 truncate max-w-[220px]">
                              {order.deliveryAddress?.locality || order.deliveryAddress?.city || order.deliveryAddress?.district || order.deliveryAddress?.addressLine || 'Address not provided'}
                            </p>
                          </div>
                        </div>
                        <span className="px-2 py-1 text-xs font-semibold rounded text-slate-600 bg-slate-100">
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
            <div className={`border border-slate-200 rounded-xl p-4 bg-slate-50/50 flex flex-col ${hasTargetedDispatch ? 'h-[260px]' : 'h-[340px]'}`}>
              <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                <span className="text-xs font-bold tracking-wider uppercase text-slate-800">
                  Delivery Route Stops ({orderedStops.length})
                </span>
                <span className="text-xs text-slate-500">Reorder stops manually</span>
              </div>

              {/* Fixed Store Origin Node */}
              <div className="pt-2">
                <div className="flex items-center justify-between px-3 py-2 text-xs text-white rounded-lg bg-slate-900">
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
              <div className="flex-1 pt-2 pr-1 space-y-2 overflow-y-auto">
                {orderedStops.length === 0 ? (
                  <p className="py-8 text-xs text-center text-slate-400">Select orders from the left to build the delivery run.</p>
                ) : (
                  orderedStops.map((stop, index) => (
                    <div
                      key={stop.orderId}
                      className="bg-white p-2.5 rounded-lg border border-slate-200 flex items-center justify-between shadow-xs"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="flex items-center justify-center w-6 h-6 text-xs font-bold rounded-full bg-emerald-100 text-emerald-800 shrink-0">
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
                          className="p-1 transition-colors rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-20"
                          title="Move earlier in route"
                        >
                          <ChevronUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStop(index, 'down')}
                          disabled={index === orderedStops.length - 1}
                          className="p-1 transition-colors rounded text-slate-500 hover:text-slate-800 hover:bg-slate-100 disabled:opacity-20"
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
          {hasTargetedDispatch && submitError && (
            <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-900">
              <span className="font-bold">Dispatch failed: </span>{submitError}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex flex-col gap-3 px-4 py-3 border-t shrink-0 border-slate-200 bg-slate-50 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-4">
          <div className="text-xs text-slate-600">
            Route Sequencing: <span className="font-semibold text-slate-800">
              {hasTargetedDispatch && dispatchMode === 'append' && selectedActiveBatch
                ? `Store Hub → ${Math.max(Number(selectedActiveBatch.totalOrders) || 0, (selectedActiveBatch.stops || []).length)} existing stops → Stop ${appendCapacityCheck.totalOrders}`
                : `Store Hub → ${orderedStops.map((_, i) => `Stop ${i + 1}`).join(' → ') || 'No stops'}`}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 text-sm font-medium transition-colors rounded-lg text-slate-700 hover:bg-slate-200"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={
                initialOrderId
                  ? !hasLoadedProductWeights || loadingProductWeights || Boolean(productWeightLoadError) ||
                    !assignedAgentId || (dispatchMode === 'append' ? !appendCapacityCheck.isValid : !capacityCheck.isValid) || isSaving
                  : hasTargetedDispatch && dispatchMode === 'append'
                    ? !hasLoadedProductWeights || loadingProductWeights || Boolean(productWeightLoadError) ||
                      !assignedAgentId || !appendCapacityCheck.isValid || isSaving
                  : !capacityCheck.isValid || !assignedAgentId || isSaving
              }
              className={`px-5 py-2 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed rounded-lg shadow-sm transition-colors flex items-center gap-2 ${
                hasTargetedDispatch && dispatchMode === 'append'
                  ? 'bg-blue-700 hover:bg-blue-800'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {isSaving ? <Clock className="w-4 h-4 animate-pulse" /> : <CheckCircle className="w-4 h-4" />}
              {isSaving
                ? 'Saving Dispatch…'
                : initialOrderId
                  ? dispatchMode === 'append' ? 'Add to batch' : 'Create batch & dispatch'
                  : requestedOrderIds.length > 1
                    ? dispatchMode === 'append' ? 'Add orders to batch' : 'Dispatch Orders'
                    : dispatchMode === 'append' ? 'Add to batch' : 'Dispatch Delivery Batch'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

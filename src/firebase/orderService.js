import { collection, doc, getDocs, getDoc, onSnapshot, setDoc, updateDoc, addDoc, serverTimestamp, query, where } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './config';
import { COLLECTIONS } from './collections';
import { INITIAL_ORDERS, INITIAL_RETURNS } from '../data/customerAndOrderSeedData';
import { logActivity } from './auditLogger';

const ORDERS_STORAGE_KEY = 'grocery_admin_orders_v3';
const RETURNS_STORAGE_KEY = 'grocery_admin_returns_v3';

const readCoordinatePair = (latitudeValue, longitudeValue) => {
  if (latitudeValue === '' || longitudeValue === '' || latitudeValue == null || longitudeValue == null) return null;
  const latitude = Number(latitudeValue);
  const longitude = Number(longitudeValue);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 ||
      (latitude === 0 && longitude === 0)) return null;
  return { latitude, longitude };
};

const firstCoordinateValue = (...values) => values.find(value => value !== '' && value != null);

const readCoordinateText = (value, allowInteger = false) => {
  if (typeof value !== 'string') return null;
  const namedLatitude = value.match(/\blat(?:itude)?\s*[:=]\s*(-?\d{1,2}(?:\.\d+)?)/i);
  const namedLongitude = value.match(/\blon(?:gitude)?\s*[:=]\s*(-?\d{1,3}(?:\.\d+)?)/i);
  if (namedLatitude && namedLongitude) {
    const namedPair = readCoordinatePair(namedLatitude[1], namedLongitude[1]);
    if (namedPair) return namedPair;
  }
  const numberPattern = allowInteger ? '-?\\d{1,3}(?:\\.\\d+)?' : '-?\\d{1,3}\\.\\d+';
  const pair = value.match(new RegExp(`(${numberPattern})\\s*[,/]\\s*(${numberPattern})`));
  return pair ? readCoordinatePair(pair[1], pair[2]) : null;
};

export const getOrderCoordinates = (order) => {
  if (!order) return null;
  const addressCandidates = [order.deliveryAddress, order.shippingAddress, order.address]
    .filter(address => address && typeof address === 'object' && !Array.isArray(address));

  for (const address of addressCandidates) {
    const directPair = readCoordinatePair(
      firstCoordinateValue(address.lat, address.latitude, address._latitude),
      firstCoordinateValue(address.lng, address.lon, address.longitude, address._longitude)
    );
    if (directPair) return directPair;

    for (const location of [address.location, address.geoPoint, address.geopoint, address.position]) {
      if (location && typeof location === 'object' && !Array.isArray(location)) {
        const locationPair = readCoordinatePair(
          firstCoordinateValue(location.lat, location.latitude, location._latitude),
          firstCoordinateValue(location.lng, location.lon, location.longitude, location._longitude)
        );
        if (locationPair) return locationPair;
      }
      if (Array.isArray(location) && location.length >= 2) {
        const locationPair = readCoordinatePair(location[0], location[1]);
        if (locationPair) return locationPair;
      }
    }

    if (Array.isArray(address.coordinates) && address.coordinates.length >= 2) {
      const coordinatePair = readCoordinatePair(address.coordinates[0], address.coordinates[1]);
      if (coordinatePair) return coordinatePair;
    }
    const geometryCoordinates = address.geometry?.coordinates;
    if (Array.isArray(geometryCoordinates) && geometryCoordinates.length >= 2) {
      const geometryPair = readCoordinatePair(geometryCoordinates[1], geometryCoordinates[0]);
      if (geometryPair) return geometryPair;
    }

    for (const text of [address.coordinates, address.coordinate, address.latLong, address.locationText, address.location]) {
      const textPair = readCoordinateText(text, true);
      if (textPair) return textPair;
    }
  }

  const orderPair = readCoordinatePair(
    order.lat ?? order.latitude,
    order.lng ?? order.lon ?? order.longitude
  );
  if (orderPair) return orderPair;

  for (const address of addressCandidates) {
    for (const text of [address.landmark, address.addressLine, address.address, address.street]) {
      const textPair = readCoordinateText(text);
      if (textPair) return textPair;
    }
  }

  return null;
};

export const normalizeOrder = (data) => {
  if (!data) return data;

  const orderNumber = data.orderNumber || data.orderId || data.id || 'ORD-000000';

  const customerName = (
    data.customerName ||
    data.customer?.fullName ||
    data.customer?.name ||
    data.userProfile?.fullName ||
    data.userProfile?.name ||
    data.user?.fullName ||
    data.user?.name ||
    data.shippingAddress?.fullName ||
    data.shippingAddress?.name ||
    data.shippingAddress?.recipientName ||
    data.address?.fullName ||
    data.address?.name ||
    data.address?.recipientName ||
    'Customer'
  );

  const rawAddr = Object.assign({}, ...[data.address, data.shippingAddress, data.deliveryAddress]
    .filter(address => address && typeof address === 'object' && !Array.isArray(address)));
  const orderCoordinates = getOrderCoordinates({ ...data, deliveryAddress: rawAddr });
  const customerPhone = (
    data.customerPhone ||
    data.phone ||
    data.customerMobile ||
    data.phoneNumber ||
    data.mobileNumber ||
    data.customer?.phone ||
    data.customer?.mobile ||
    data.customer?.phoneNumber ||
    data.customer?.mobileNumber ||
    data.verifiedPhoneNumber ||
    data.userProfile?.number ||
    data.userProfile?.phone ||
    data.userProfile?.mobile ||
    data.userProfile?.mobileNumber ||
    data.userProfile?.phoneNumber ||
    data.user?.phone ||
    data.user?.mobile ||
    rawAddr.mobile ||
    rawAddr.phone ||
    rawAddr.phoneNumber ||
    rawAddr.mobileNumber ||
    ''
  );

  const deliveryAddress = {
    ...rawAddr,
    addressLine: rawAddr.addressLine || [rawAddr.flatNo, rawAddr.street, rawAddr.addressLine1, rawAddr.addressLine2].filter(Boolean).join(', ') || rawAddr.address || '',
    landmark: rawAddr.landmark || '',
    locality: rawAddr.locality || rawAddr.city || rawAddr.district || '',
    pincode: rawAddr.pincode || rawAddr.zipCode || rawAddr.pinCode || '',
    lat: orderCoordinates?.latitude,
    lng: orderCoordinates?.longitude
  };

  const rawItems = data.items || data.cartItems || [];
  const items = rawItems.map((item, idx) => {
    const productName = item.productName || item.name || item.title || 'Grocery Item';
    const variantName = item.variantName || item.packSize || item.weight || item.unit || '';
    const unitPrice = Number(item.unitPrice || item.price || item.sellingPrice || 0);
    const quantity = Number(item.quantity || item.qty || 1);
    const totalPrice = Number(item.totalPrice || (unitPrice * quantity) || 0);
    const pickStatus = item.pickStatus || 'pending';
    const sku = item.sku || `SKU-${idx + 1}`;

    return {
      ...item,
      id: item.id || `item-${idx}`,
      productName,
      variantName,
      unitPrice,
      quantity,
      totalPrice,
      pickStatus,
      sku
    };
  });

  const itemsCount = typeof data.itemsCount !== 'undefined' ? data.itemsCount : items.length;

  const subtotal = Number(data.subtotal || 0);
  const deliveryFee = Number(data.deliveryFee || data.deliveryCharge || 0);
  const amountCandidates = [data.balanceDue, data.amountPayable, data.payableAmount, data.totalPayable, data.grandTotal, data.totalAmount, data.total, data.orderTotal, data.orderAmount, data.billAmount, data.amount];
  const itemSubtotal = items.reduce((sum, item) => sum + Number(item.totalPrice || (Number(item.unitPrice || item.price || 0) * Number(item.quantity || item.qty || 1))), 0);
  const totalAmount = Number(amountCandidates.find((value) => Number(value) > 0) ?? (subtotal + deliveryFee + Number(data.gstAmount || data.taxAmount || 0) - Number(data.discountAmount || data.discount || 0) || itemSubtotal));
  const paymentMethod = (data.paymentMethod || data.paymentMode || data.paymentType || 'COD').toUpperCase();
  const paymentStatus = data.paymentStatus || 'pending';
  const status = data.status || 'Pending';

  const deliverySlot = data.deliverySlot || (data.deliveryMethod === 'express' ? 'Express 60 min' : 'Standard 24 hrs');
  const distanceKm = data.distanceKm || '2.5';
  const createdAt = typeof data.createdAt?.toDate === 'function'
    ? data.createdAt.toDate().toISOString()
    : data.createdAt instanceof Date
      ? data.createdAt.toISOString()
      : data.createdAt;

  return {
    ...data,
    createdAt,
    orderNumber,
    customerName,
    customerPhone,
    deliveryAddress,
    items,
    itemsCount,
    subtotal,
    deliveryFee,
    totalAmount,
    total: totalAmount,
    paymentMethod,
    paymentStatus,
    status,
    deliverySlot,
    distanceKm
  };
};

const getStoredOrders = () => {
  try {
    const raw = localStorage.getItem(ORDERS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(normalizeOrder) : [];
  } catch (e) {
    return [];
  }
};

const saveStoredOrders = (orders) => {
  try {
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(orders));
  } catch (e) {
    console.error('Failed to store orders locally', e);
  }
};

const getStoredReturns = () => {
  try {
    const raw = localStorage.getItem(RETURNS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
};

const saveStoredReturns = (ret) => {
  try {
    localStorage.setItem(RETURNS_STORAGE_KEY, JSON.stringify(ret));
  } catch (e) {
    console.error('Failed to store returns locally', e);
  }
};

/**
 * Fetch all grocery orders
 */
export const getAllOrders = async ({ manualOnly = false } = {}) => {
  if (!isFirebaseConfigured) {
    const stored = getStoredOrders();
    return manualOnly ? stored.filter((order) => order.orderSource === 'manual') : stored;
  }

  try {
    const ordersRef = collection(db, COLLECTIONS.ORDERS);
    const orderQuery = manualOnly ? query(ordersRef, where('orderSource', '==', 'manual')) : ordersRef;
    const snap = await getDocs(orderQuery);
    if (snap.empty) return [];
    const list = [];
    snap.forEach((d) => list.push(normalizeOrder({ ...d.data(), id: d.id })));
    return list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } catch (e) {
    const stored = getStoredOrders();
    return manualOnly ? stored.filter((order) => order.orderSource === 'manual') : stored;
  }
};

export const subscribeToOrders = (onOrdersUpdated, onError) => {
  if (!isFirebaseConfigured) {
    getAllOrders().then(onOrdersUpdated).catch(onError);
    return () => {};
  }

  return onSnapshot(
    collection(db, COLLECTIONS.ORDERS),
    (snapshot) => {
      const orders = snapshot.docs
        .map((orderDoc) => normalizeOrder({ ...orderDoc.data(), id: orderDoc.id }))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      saveStoredOrders(orders);
      onOrdersUpdated(orders);
    },
    onError
  );
};

/** Retrieve status-history records for one online order. */
export const getOrderAuditHistory = async (orderId) => {
  if (!orderId) return [];
  if (!isFirebaseConfigured) {
    const order = getStoredOrders().find((item) => item.id === orderId || item.orderNumber === orderId);
    return Array.isArray(order?.orderStatusHistory) ? order.orderStatusHistory : [];
  }

  const historyRef = collection(db, COLLECTIONS.ORDER_STATUS_HISTORY);
  const historyQuery = query(historyRef, where('orderId', '==', orderId));
  const snap = await getDocs(historyQuery);
  return snap.docs
    .map((historyDoc) => ({ id: historyDoc.id, ...historyDoc.data() }))
    .sort((a, b) => new Date(a.timestamp?.toDate ? a.timestamp.toDate() : a.timestamp) - new Date(b.timestamp?.toDate ? b.timestamp.toDate() : b.timestamp));
};

/** Fetch only orders currently assigned to a packing staff member. */
export const getOrdersAssignedToPicker = async (pickerId) => {
  if (!pickerId) return [];
  const matchesPicker = (order) =>
    order.assignedPickerId === pickerId &&
    ['picking', 'picked'].includes(order.status) &&
    order.orderSource !== 'manual';

  if (!isFirebaseConfigured) {
    return getStoredOrders().filter(matchesPicker);
  }

  try {
    const ordersRef = collection(db, COLLECTIONS.ORDERS);
    const assignedQuery = query(ordersRef, where('assignedPickerId', '==', pickerId));
    const snap = await getDocs(assignedQuery);
    return snap.docs
      .map((orderDoc) => normalizeOrder({ ...orderDoc.data(), id: orderDoc.id }))
      .filter((order) => ['picking', 'picked'].includes(order.status) && order.orderSource !== 'manual')
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  } catch (error) {
    return getStoredOrders().filter(matchesPicker);
  }
};

/** Mark the order and its items picked after the assigned picker completes the checklist. */
export const markAssignedOrderPicked = async (orderId, pickedItemIds, user) => {
  let order;
  if (isFirebaseConfigured) {
    const snapshot = await getDoc(doc(db, COLLECTIONS.ORDERS, orderId));
    if (!snapshot.exists()) throw new Error(`Order ${orderId} not found`);
    order = normalizeOrder({ ...snapshot.data(), id: snapshot.id });
  } else {
    order = getStoredOrders().find((entry) => entry.id === orderId || entry.orderNumber === orderId);
  }
  if (!order) throw new Error(`Order ${orderId} not found`);
  if (order.status !== 'picking' || order.assignedPickerId !== user?.uid) {
    throw new Error('You can only complete an order assigned to you.');
  }

  const itemIds = order.items.map((item, index) => String(item.id || `item-${index}`));
  const checkedItemIds = new Set(pickedItemIds.map(String));
  if (!itemIds.length || checkedItemIds.size !== itemIds.length || itemIds.some((id) => !checkedItemIds.has(id))) {
    throw new Error('Check every product in this order before completing picking.');
  }

  const pickedItems = order.items.map((item) => ({ ...item, pickStatus: 'picked' }));
  const pickedAt = new Date().toISOString();
  const pickedActor = {
    uid: user?.uid || null,
    name: user?.displayName || user?.name || '',
    email: user?.email || '',
    role: user?.role || ''
  };
  const pickedTimelineEntry = {
    status: 'picked',
    label: 'Order Picked by Fulfillment Staff',
    timestamp: pickedAt,
    actor: pickedActor.name || pickedActor.email || 'Not recorded',
    actorUid: pickedActor.uid,
    actorName: pickedActor.name,
    actorEmail: pickedActor.email,
    actorRole: pickedActor.role
  };

  if (isFirebaseConfigured) {
    await updateDoc(doc(db, COLLECTIONS.ORDERS, order.id), {
      status: 'picked',
      items: pickedItems,
      pickedAt,
      timeline: [...(order.timeline || []), pickedTimelineEntry]
    });
    try {
      await addDoc(collection(db, COLLECTIONS.ORDER_STATUS_HISTORY), {
        orderId: order.id,
        oldStatus: 'picking',
        newStatus: 'picked',
        reason: 'Assigned fulfillment staff completed the picking checklist.',
        actor: user?.displayName || user?.email || 'Not recorded',
        actorUid: user?.uid || null,
        actorName: user?.displayName || user?.name || '',
        actorEmail: user?.email || '',
        actorRole: user?.role || '',
        timestamp: serverTimestamp()
      });
    } catch (error) {
      console.warn('[Firestore] Could not write picking status history:', error);
    }
  }

  const updatedOrder = {
    ...order,
    status: 'picked',
    items: pickedItems,
    pickedAt,
    timeline: [...(order.timeline || []), pickedTimelineEntry],
    orderStatusHistory: [
      ...(order.orderStatusHistory || []),
      {
        id: `local-${Date.now()}`,
        orderId: order.id,
        oldStatus: 'picking',
        newStatus: 'picked',
        reason: 'Assigned fulfillment staff completed the picking checklist.',
        actor: pickedTimelineEntry.actor,
        actorUid: pickedActor.uid,
        actorName: pickedActor.name,
        actorEmail: pickedActor.email,
        actorRole: pickedActor.role,
        timestamp: pickedAt
      }
    ]
  };
  const storedOrders = getStoredOrders();
  const orderIndex = storedOrders.findIndex((entry) => entry.id === order.id || entry.orderNumber === order.orderNumber);
  if (orderIndex >= 0) storedOrders[orderIndex] = updatedOrder;
  else storedOrders.unshift(updatedOrder);
  saveStoredOrders(storedOrders);
  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'ORDER_PICKING_COMPLETED',
    module: 'Orders',
    targetId: order.id,
    targetType: 'order',
    reason: `Picking completed for ${order.orderNumber}`,
    previousState: { status: 'picking' },
    newState: { status: 'picked' }
  });
  return updatedOrder;
};

/**
 * Fetch order by ID
 */
export const getOrderById = async (id) => {
  const orders = await getAllOrders();
  return orders.find((o) => o.id === id || o.orderNumber === id) || null;
};

export const subscribeToOrder = (orderId, onOrderUpdated, onError) => {
  if (!isFirebaseConfigured || !orderId) return () => {};
  return onSnapshot(
    doc(db, COLLECTIONS.ORDERS, orderId),
    (snapshot) => {
      if (snapshot.exists()) onOrderUpdated(normalizeOrder({ ...snapshot.data(), id: snapshot.id }));
    },
    onError
  );
};

/**
 * Transition Order Status and record immutable Timeline & History
 */
export const updateOrderStatus = async (orderId, newStatus, reason = '', user, assignedPicker = null) => {
  if (newStatus === 'picking' && (
    !assignedPicker?.uid || !['packing_staff', 'store_manager', 'super_admin'].includes(assignedPicker.role) || assignedPicker.status !== 'active'
  )) {
    throw new Error('Assign active Packing & Fulfillment staff or an administrator before starting picking.');
  }

  let order;
  if (newStatus === 'packed' && user?.role === 'packing_staff' && isFirebaseConfigured) {
    const orderSnapshot = await getDoc(doc(db, COLLECTIONS.ORDERS, orderId));
    if (orderSnapshot.exists()) {
      order = normalizeOrder({ ...orderSnapshot.data(), id: orderSnapshot.id });
    }
  }
  if (!order) {
    const orders = await getAllOrders();
    const match = orders.find((o) => o.id === orderId || o.orderNumber === orderId || o.orderId === orderId);
    if (!match) throw new Error(`Order ${orderId} not found`);
    order = { ...match };
  }
  if (newStatus === 'packed' && user?.role === 'packing_staff') {
    if (order.status !== 'picking' || order.assignedPickerId !== user.uid) {
      throw new Error('You can only complete an order assigned to you.');
    }
    const items = order.items || [];
    if (!items.length || items.some((item) => !['picked', 'packed'].includes(item.pickStatus))) {
      throw new Error('Pick every item before completing this order.');
    }
  }
  const targetDocId = order.id || orderId;
  const oldStatus = order.status;

  const STATUS_LABELS = {
    confirmed: 'Order Confirmed by Store',
    picking: 'Picking In Progress',
    picked: 'Order Picked by Fulfillment Staff',
    packed: 'Order Packed & Label Printed',
    ready: 'Ready at Dispatch Bay',
    out_for_delivery: 'Out for Delivery with Fleet Rider',
    delivered: 'Delivered to Customer Doorstep',
    cancelled: 'Order Cancelled',
    returned: 'Order Returned'
  };

  const timelineEntry = {
    status: newStatus,
    label: STATUS_LABELS[newStatus] || `Status updated to ${newStatus}`,
    timestamp: new Date().toISOString(),
    actor: user?.displayName || user?.email || 'Not recorded',
    actorUid: user?.uid || null,
    actorName: user?.displayName || user?.name || '',
    actorEmail: user?.email || '',
    actorRole: user?.role || '',
    ...(newStatus === 'picking' && assignedPicker ? {
      assignedActor: {
        uid: assignedPicker.uid,
        name: assignedPicker.displayName || assignedPicker.name || assignedPicker.email || 'Packing Staff',
        email: assignedPicker.email || '',
        role: assignedPicker.role || ''
      }
    } : {}),
    ...(reason ? { reason } : {})
  };

  order.status = newStatus;
  order.timeline = [...(order.timeline || []), timelineEntry];

  if (newStatus === 'picking' && assignedPicker) {
    order.assignedPickerId = assignedPicker.uid;
    order.assignedPickerName = assignedPicker.displayName || assignedPicker.email || 'Packing Staff';
    order.assignedPickerEmail = assignedPicker.email || '';
    order.assignedPickerRole = assignedPicker.role;
    order.assignedPickerAt = new Date().toISOString();
  }

  if (newStatus === 'packed') {
    order.packedAt = new Date().toISOString();
    order.packedBy = user?.displayName || user?.email || 'Packing Staff';
    delete order.deliveryAgentId;
    delete order.deliveryAgentName;
    order.items = (order.items || []).map((item) => ({ ...item, pickStatus: 'packed' }));
  }

  if (newStatus === 'delivered') {
    order.deliveredAt = new Date().toISOString();
    if (order.paymentMethod === 'COD') {
      order.paymentStatus = 'paid';
      order.codCollected = order.totalAmount;
    }

    if (!isFirebaseConfigured || !order.orderStatusHistory) {
      order.orderStatusHistory = [
        ...(order.orderStatusHistory || []),
        {
          id: `local-${Date.now()}`,
          orderId: targetDocId,
          oldStatus,
          newStatus,
          reason: reason || '',
          actor: timelineEntry.actor,
          actorUid: timelineEntry.actorUid,
          actorName: timelineEntry.actorName,
          actorEmail: timelineEntry.actorEmail,
          actorRole: timelineEntry.actorRole,
          ...(timelineEntry.assignedActor ? { assignedActor: timelineEntry.assignedActor } : {}),
          timestamp: timelineEntry.timestamp
        }
      ];
    }
  }

  // Firestore update
  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.ORDERS, targetDocId), {
        ...order,
        status: newStatus,
        timeline: order.timeline,
        updatedAt: serverTimestamp()
      }, { merge: true });

      await addDoc(collection(db, COLLECTIONS.ORDER_STATUS_HISTORY), {
        orderId: targetDocId,
        oldStatus,
        newStatus,
        reason,
        actor: timelineEntry.actor,
        actorUid: timelineEntry.actorUid,
        actorName: timelineEntry.actorName,
        actorEmail: timelineEntry.actorEmail,
        actorRole: timelineEntry.actorRole,
        ...(newStatus === 'picking' && assignedPicker ? { assignedActor: timelineEntry.assignedActor } : {}),
        timestamp: serverTimestamp()
      });
    } catch (e) {
      console.error('[Firestore] Order status write failed:', e);
      throw e;
    }
  }

  // Update the local cache only after the remote write succeeds.
  const stored = getStoredOrders();
  const sIdx = stored.findIndex((o) => o.id === targetDocId || o.orderNumber === order.orderNumber);
  if (sIdx !== -1) { stored[sIdx] = order; } else { stored.unshift(order); }
  saveStoredOrders(stored);

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: `ORDER_STATUS_${newStatus.toUpperCase()}`,
    module: 'Orders',
    targetId: targetDocId,
    targetType: 'order',
    previousState: { status: oldStatus },
    newState: { status: newStatus },
    reason: reason || `Transitioned order to ${newStatus}`
  });

  return order;
};

export const updateManualOrderPaymentStatus = async (orderId, paymentStatus, user) => {
  const normalizedStatus = String(paymentStatus || '').toLowerCase();
  if (!['paid', 'unpaid'].includes(normalizedStatus)) {
    throw new Error('Manual order payment status must be paid or unpaid.');
  }

  const orders = await getAllOrders({ manualOnly: true });
  const order = orders.find(
    (item) =>
      item.orderSource === 'manual' &&
      (item.id === orderId || item.orderNumber === orderId || item.orderId === orderId)
  );
  if (!order) throw new Error(`Manual order ${orderId} not found`);

  const targetDocId = order.id || orderId;
  const totalAmount = Number(order.totalAmount ?? order.total ?? 0);
  const updatedOrder = {
    ...order,
    paymentStatus: normalizedStatus,
    amountPaid: normalizedStatus === 'paid' ? totalAmount : 0,
    balanceDue: normalizedStatus === 'paid' ? 0 : totalAmount,
    updatedAt: new Date().toISOString()
  };

  if (isFirebaseConfigured) {
    await setDoc(
      doc(db, COLLECTIONS.ORDERS, targetDocId),
      {
        paymentStatus: updatedOrder.paymentStatus,
        amountPaid: updatedOrder.amountPaid,
        balanceDue: updatedOrder.balanceDue,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }

  const stored = getStoredOrders();
  const storedIndex = stored.findIndex(
    (item) => item.id === targetDocId || item.orderNumber === order.orderNumber
  );
  if (storedIndex !== -1) {
    stored[storedIndex] = updatedOrder;
    saveStoredOrders(stored);
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: `MANUAL_ORDER_PAYMENT_${normalizedStatus.toUpperCase()}`,
    module: 'Manual Orders',
    targetId: targetDocId,
    targetType: 'order',
    previousState: { paymentStatus: order.paymentStatus },
    newState: { paymentStatus: normalizedStatus },
    reason: `Manual order payment marked ${normalizedStatus}`
  });

  return updatedOrder;
};

export const applyManualOrderPaymentAllocations = async (allocations, user) => {
  const orders = await getAllOrders({ manualOnly: true });
  const stored = getStoredOrders();
  const updatedOrders = [];

  for (const allocation of allocations) {
    const order = orders.find((item) => item.id === allocation.orderId || item.orderNumber === allocation.orderId);
    if (!order) throw new Error(`Manual order ${allocation.orderId} not found`);

    const totalAmount = Number(order.totalAmount ?? order.total ?? 0);
    const amountPaid = Number(order.amountPaid ?? 0);
    const balanceDue = Number(order.balanceDue ?? Math.max(0, totalAmount - amountPaid));
    const paymentAmount = Math.min(balanceDue, Math.max(0, Number(allocation.amount || 0)));
    if (!paymentAmount) continue;

    const nextAmountPaid = Math.round((amountPaid + paymentAmount) * 100) / 100;
    const nextBalanceDue = Math.max(0, Math.round((balanceDue - paymentAmount) * 100) / 100);
    const updatedOrder = {
      ...order,
      amountPaid: nextAmountPaid,
      balanceDue: nextBalanceDue,
      paymentStatus: nextBalanceDue === 0 ? 'paid' : 'unpaid',
      updatedAt: new Date().toISOString()
    };

    if (isFirebaseConfigured) {
      await setDoc(doc(db, COLLECTIONS.ORDERS, order.id), {
        amountPaid: nextAmountPaid,
        balanceDue: nextBalanceDue,
        paymentStatus: updatedOrder.paymentStatus,
        updatedAt: serverTimestamp()
      }, { merge: true });
    }

    const storedIndex = stored.findIndex((item) => item.id === order.id || item.orderNumber === order.orderNumber);
    if (storedIndex !== -1) stored[storedIndex] = updatedOrder;
    updatedOrders.push(updatedOrder);

    await logActivity({
      userId: user?.uid,
      userEmail: user?.email,
      userRole: user?.role,
      action: `MANUAL_ORDER_PAYMENT_ALLOCATED_${updatedOrder.paymentStatus.toUpperCase()}`,
      module: 'Manual Orders',
      targetId: order.id || order.orderNumber,
      targetType: 'order',
      previousState: { amountPaid, balanceDue, paymentStatus: order.paymentStatus },
      newState: { amountPaid: nextAmountPaid, balanceDue: nextBalanceDue, paymentStatus: updatedOrder.paymentStatus },
      reason: `Customer payment allocated to manual order #${order.orderNumber}`
    });
  }

  saveStoredOrders(stored);
  return updatedOrders;
};

/**
 * Update single item pick status in packing workstation
 */
export const updateItemPickStatus = async (orderId, itemId, newPickStatus, user) => {
  let existingOrder;
  if (isFirebaseConfigured) {
    const orderSnapshot = await getDoc(doc(db, COLLECTIONS.ORDERS, orderId));
    if (orderSnapshot.exists()) {
      existingOrder = normalizeOrder({ ...orderSnapshot.data(), id: orderSnapshot.id });
    }
  }
  if (!existingOrder) {
    const stored = getStoredOrders();
    existingOrder = stored.find((order) => order.id === orderId || order.orderNumber === orderId || order.orderId === orderId);
  }
  if (!existingOrder) throw new Error(`Order ${orderId} not found`);
  if (!['picking', 'picked'].includes(existingOrder.status) || !existingOrder.assignedPickerId) {
    throw new Error('Assign a packing and fulfillment staff member before starting work on this order.');
  }
  if (user?.uid !== existingOrder.assignedPickerId && !['store_manager', 'super_admin'].includes(user?.role)) {
    throw new Error('This order is assigned to another packing staff member.');
  }
  if (!['pending', 'picked', 'packed'].includes(newPickStatus)) {
    throw new Error(`Invalid item pick status: ${newPickStatus}`);
  }

  const order = { ...existingOrder };
  const targetDocId = order.id || orderId;

  const rawItems = Array.isArray(order.items) && order.items.length > 0 ? order.items : (Array.isArray(order.cartItems) ? order.cartItems : []);
  const items = rawItems.map((i, idx) => ({
    ...i,
    id: i.id || `item-${idx}`,
    productName: i.productName || i.name || 'Grocery Item',
    variantName: i.variantName || i.packSize || '',
    unitPrice: Number(i.unitPrice || i.price || 0),
    quantity: Number(i.quantity || i.qty || 1),
    totalPrice: Number(i.totalPrice || (i.price || 0) * (i.quantity || 1)),
    pickStatus: i.pickStatus || 'pending',
    sku: i.sku || `SKU-${idx + 1}`,
    barcode: i.barcode || ''
  }));

  let itemIndex = items.findIndex((i, idx) => i.id === itemId || i.sku === itemId || `item-${idx}` === itemId || String(idx) === String(itemId) || i.productName === itemId);
  if (itemIndex === -1) throw new Error('Item not found in order');

  items[itemIndex] = {
    ...items[itemIndex],
    pickStatus: newPickStatus
  };

  order.items = items;

  const allItemsResolved = items.length > 0 &&
    items.every((item) => ['packed', 'replaced', 'unavailable'].includes(item.pickStatus));
  order.timeline = order.timeline || [];

  const hasPackedItems = items.some((item) => ['packed', 'replaced'].includes(item.pickStatus));
  if (allItemsResolved && hasPackedItems && ['picking', 'picked'].includes(order.status)) {
    order.status = 'packed';
    order.packedAt = new Date().toISOString();
    order.packedBy = user?.displayName || user?.email || 'Packing Staff';
    order.timeline.push({
      status: 'packed',
      label: 'All Items Packed or Resolved',
      timestamp: new Date().toISOString(),
      actor: user?.displayName || user?.email || 'Not recorded',
      actorUid: user?.uid || null,
      actorName: user?.displayName || user?.name || '',
      actorEmail: user?.email || '',
      actorRole: user?.role || ''
    });
    order.orderStatusHistory = [
      ...(order.orderStatusHistory || []),
      {
        id: `local-${Date.now()}`,
        orderId: targetDocId,
        oldStatus: existingOrder.status,
        newStatus: 'packed',
        reason: 'All items packed or resolved at the packing workstation.',
        actor: order.packedBy,
        actorUid: user?.uid || null,
        actorName: user?.displayName || user?.name || '',
        actorEmail: user?.email || '',
        actorRole: user?.role || '',
        timestamp: order.packedAt
      }
    ];
  }

  // Update Firestore
  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.ORDERS, targetDocId), {
        ...order,
        items,
        status: order.status,
        packedAt: order.packedAt || null,
        packedBy: order.packedBy || null,
        timeline: order.timeline || [],
        updatedAt: serverTimestamp()
      }, { merge: true });
      if (order.status === 'packed') {
        await addDoc(collection(db, COLLECTIONS.ORDER_STATUS_HISTORY), {
          orderId: targetDocId,
          oldStatus: existingOrder.status,
          newStatus: 'packed',
          reason: 'All items packed or resolved at the packing workstation.',
          actor: order.packedBy,
          actorUid: user?.uid || null,
          actorName: user?.displayName || user?.name || '',
          actorEmail: user?.email || '',
          actorRole: user?.role || '',
          timestamp: serverTimestamp()
        });
      }
    } catch (e) {
      console.error('[Firestore] updateItemPickStatus setDoc failed:', e);
      throw e;
    }
  }

  const stored = getStoredOrders();
  const sIdx = stored.findIndex((o) => o.id === targetDocId || o.orderNumber === order.orderNumber);
  if (sIdx !== -1) { stored[sIdx] = order; } else { stored.unshift(order); }
  saveStoredOrders(stored);

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: `ORDER_ITEM_PICK_${newPickStatus.toUpperCase()}`,
    module: 'Orders',
    targetId: `${targetDocId}/${itemId}`,
    targetType: 'order_item',
    reason: `Marked item pickStatus as ${newPickStatus}`
  });

  return order;
};

/**
 * Unavailable Product Workflow:
 * Options: Replace with another variant, Partial fulfillment, Cancel item, or Refund.
 */
export const handleUnavailableProduct = async ({
  orderId,
  itemId,
  action,
  replacementVariant = null,
  partialQty = 0,
  reason = '',
  user
}) => {
  const orders = await getAllOrders();
  const index = orders.findIndex((o) => o.id === orderId || o.orderNumber === orderId || o.orderId === orderId);
  if (index === -1) throw new Error(`Order ${orderId} not found`);
  const existingOrder = orders[index];
  if (existingOrder.status !== 'picking' || !existingOrder.assignedPickerId) {
    throw new Error('Assign a packing and fulfillment staff member before resolving order items.');
  }
  if (user?.uid !== existingOrder.assignedPickerId && !['store_manager', 'super_admin'].includes(user?.role)) {
    throw new Error('This order is assigned to another packing staff member.');
  }
  if (!['replace', 'partial_fulfill', 'cancel_item'].includes(action)) {
    throw new Error(`Invalid unavailable-item action: ${action}`);
  }
  if (!String(reason || '').trim()) throw new Error('A reason is required to resolve an unavailable item.');
  if (action === 'replace' && (!replacementVariant || !replacementVariant.variantId)) {
    throw new Error('Select an available replacement item before continuing.');
  }
  if (action === 'partial_fulfill' &&
    (!Number.isInteger(Number(partialQty)) || Number(partialQty) < 1)) {
    throw new Error('Enter a valid quantity for partial fulfillment.');
  }

  const order = { ...orders[index] };
  const targetDocId = order.id || orderId;

  const rawItems = Array.isArray(order.items) && order.items.length > 0 ? order.items : (Array.isArray(order.cartItems) ? order.cartItems : []);
  const items = rawItems.map((i, idx) => ({
    ...i,
    id: i.id || `item-${idx}`,
    productName: i.productName || i.name || 'Grocery Item',
    variantName: i.variantName || i.packSize || '',
    unitPrice: Number(i.unitPrice || i.price || 0),
    quantity: Number(i.quantity || i.qty || 1),
    totalPrice: Number(i.totalPrice || (i.price || 0) * (i.quantity || 1)),
    pickStatus: i.pickStatus || 'pending',
    sku: i.sku || `SKU-${idx + 1}`,
    barcode: i.barcode || ''
  }));

  let itemIndex = items.findIndex((i, idx) => i.id === itemId || i.sku === itemId || `item-${idx}` === itemId || String(idx) === String(itemId));
  if (itemIndex === -1) throw new Error('Item not found in order');

  const targetItem = items[itemIndex];
  const oldItemTotal = targetItem.totalPrice;

  order.timeline = order.timeline || [];

  if (action === 'replace' && replacementVariant) {
    targetItem.productName = replacementVariant.productName;
    targetItem.variantName = replacementVariant.variantName;
    targetItem.sku = replacementVariant.sku;
    targetItem.barcode = replacementVariant.barcode;
    targetItem.unitPrice = replacementVariant.sellingPrice;
    targetItem.totalPrice = replacementVariant.sellingPrice * targetItem.quantity;
    targetItem.pickStatus = 'picked';
    targetItem.replacementNote = `Replaced with ${replacementVariant.productName} (${replacementVariant.variantName})`;

    order.timeline.push({
      status: 'item_replaced',
      label: `Item Replaced: ${targetItem.productName}`,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || user?.email || 'Packing Staff',
      reason
    });
  } else if (action === 'cancel_item') {
    targetItem.pickStatus = 'unavailable';
    targetItem.totalPrice = 0;
    targetItem.cancellationReason = reason || 'Out of stock during warehouse picking';

    order.timeline.push({
      status: 'item_cancelled',
      label: `Item Cancelled: ${targetItem.productName} (${targetItem.variantName})`,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || user?.email || 'Packing Staff',
      reason
    });
  } else if (action === 'partial_fulfill') {
    if (Number(partialQty) > targetItem.quantity) {
      throw new Error(`Partial quantity cannot exceed the ordered quantity (${targetItem.quantity}).`);
    }
    targetItem.quantity = Number(partialQty);
    targetItem.totalPrice = targetItem.unitPrice * targetItem.quantity;
    targetItem.pickStatus = 'picked';
    targetItem.partialNote = `Partially packed: ${partialQty} units`;

    order.timeline.push({
      status: 'item_partial',
      label: `Partially Packed: ${targetItem.productName} (${partialQty} units)`,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || user?.email || 'Packing Staff',
      reason
    });
  }

  order.items = items;
  const newSubtotal = items.reduce((acc, i) => acc + (i.pickStatus !== 'unavailable' ? i.totalPrice : 0), 0);
  order.subtotal = newSubtotal;
  order.gstAmount = Math.round(newSubtotal * 0.05);
  order.totalAmount = Math.max(0, newSubtotal + order.gstAmount + (order.deliveryFee || 0) - (order.discountAmount || 0));

  const allItemsResolved = items.length > 0 &&
    items.every((item) => ['packed', 'replaced', 'unavailable'].includes(item.pickStatus));
  const hasPackedItems = items.some((item) => ['packed', 'replaced'].includes(item.pickStatus));
  if (allItemsResolved && hasPackedItems && order.status === 'picking') {
    order.status = 'packed';
    order.packedAt = new Date().toISOString();
    order.packedBy = user?.displayName || user?.email || 'Packing Staff';
    order.timeline.push({
      status: 'packed',
      label: 'All Items Packed or Resolved',
      timestamp: new Date().toISOString(),
      actor: user?.displayName || user?.email || 'Packing Staff'
    });
  }

  // Firestore update
  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.ORDERS, targetDocId), {
        ...order,
        items,
        subtotal: order.subtotal,
        gstAmount: order.gstAmount,
        totalAmount: order.totalAmount,
        timeline: order.timeline,
        updatedAt: serverTimestamp()
      }, { merge: true });
    } catch (e) {
      console.error('[Firestore] handleUnavailableProduct setDoc failed:', e);
      throw e;
    }
  }

  const stored = getStoredOrders();
  const sIdx = stored.findIndex((o) => o.id === targetDocId || o.orderNumber === order.orderNumber);
  if (sIdx !== -1) { stored[sIdx] = order; } else { stored.unshift(order); }
  saveStoredOrders(stored);

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: `UNAVAILABLE_ITEM_${action.toUpperCase()}`,
    module: 'Orders',
    targetId: `${targetDocId}/${itemId}`,
    targetType: 'order_item',
    previousState: { itemTotal: oldItemTotal },
    newState: { action, newTotal: order.totalAmount },
    reason: reason || `Processed unavailable item workflow: ${action}`
  });

  return order;
};

/**
 * Returns & Refunds Management
 */
export const getAllReturns = async () => {
  return getStoredReturns();
};

export const processRefund = async ({ returnId, orderId, refundAmount, refundMethod, reason, user }) => {
  if (!reason || !reason.trim()) {
    throw new Error('Mandatory audit reason required for financial refund approval.');
  }

  const returns = getStoredReturns();
  const ret = returns.find((r) => r.id === returnId);
  if (ret) {
    ret.status = 'refunded';
    ret.refundedAt = new Date().toISOString();
    ret.refundMethod = refundMethod;
    saveStoredReturns(returns);
  }

  // Update order status if applicable
  const orders = getStoredOrders();
  const order = orders.find((o) => o.id === orderId);
  if (order) {
    order.status = 'refunded';
    order.paymentStatus = 'refunded';
    order.timeline.push({
      status: 'refunded',
      label: `Refund of ${refundAmount} Processed via ${refundMethod}`,
      timestamp: new Date().toISOString(),
      actor: user?.displayName || 'Accounts Staff',
      reason
    });
    saveStoredOrders(orders);
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'PROCESS_FINANCIAL_REFUND',
    module: 'Financials & Refunds',
    targetId: returnId || orderId,
    targetType: 'refund',
    reason,
    metadata: { refundAmount, refundMethod, orderId }
  });

  return { success: true, refundAmount };
};

/**
 * Create a new Packed Demo Order for testing Delivery Manager dispatch workflow
 */
export const createDemoOrder = async (user) => {
  const orders = getStoredOrders();
  const nextNum = 9840 + orders.length + 1;
  const newOrderNumber = `ORD-${nextNum}`;
  const newId = `ord-demo-${Date.now()}`;

  const newOrder = {
    id: newId,
    orderNumber: newOrderNumber,
    customerName: 'Aravind Swamy',
    customerPhone: '+91 98765 43210',
    deliveryAddress: {
      locality: 'Gandhipuram',
      addressLine: 'Door 45, Cross Cut Road, Gandhipuram, Coimbatore - 641012'
    },
    deliverySlot: 'Morning (08:00 AM - 11:00 AM)',
    distanceKm: '3.5',
    priority: 'Normal',
    itemsCount: 2,
    status: 'packed',
    paymentMethod: 'COD',
    paymentStatus: 'pending',
    subtotal: 450,
    gstAmount: 23,
    deliveryFee: 30,
    discountAmount: 0,
    totalAmount: 503,
    createdAt: new Date().toISOString(),
    packedAt: new Date().toISOString(),
    packedBy: user?.displayName || 'Packing Staff',
    items: [
      {
        id: `item-${Date.now()}-1`,
        productName: 'Sri Amman Parboiled Rice',
        variantName: '5 kg',
        sku: 'RICE-PAR-05',
        quantity: 1,
        unitPrice: 350,
        totalPrice: 350,
        pickStatus: 'packed'
      },
      {
        id: `item-${Date.now()}-2`,
        productName: 'Aachi Turmeric Powder',
        variantName: '100g',
        sku: 'SPICE-TUR-100',
        quantity: 2,
        unitPrice: 50,
        totalPrice: 100,
        pickStatus: 'packed'
      }
    ],
    timeline: [
      {
        status: 'confirmed',
        label: 'Order Confirmed by Store',
        timestamp: new Date().toISOString(),
        actor: 'Customer Web App'
      },
      {
        status: 'packed',
        label: 'Order Packed & Label Printed',
        timestamp: new Date().toISOString(),
        actor: user?.displayName || 'Packing Staff'
      }
    ]
  };

  orders.unshift(newOrder);
  saveStoredOrders(orders);

  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.ORDERS, newId), newOrder);
    } catch (e) {
      console.error('[Firestore] createDemoOrder setDoc error:', e);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'CREATE_DEMO_PACKED_ORDER',
    module: 'Orders',
    targetId: newId,
    targetType: 'order',
    reason: 'Created demo packed order for delivery dispatch testing'
  });

  return newOrder;
};

/**
 * Delete a specific order
 */
export const deleteOrder = async (orderId, user) => {
  const orders = getStoredOrders();
  const existing = orders.find(o => o.id === orderId || o.orderNumber === orderId);
  const targetId = existing?.id || orderId;
  const filtered = orders.filter(o => o.id !== targetId && o.orderNumber !== orderId);
  saveStoredOrders(filtered);

  if (isFirebaseConfigured) {
    try {
      const { deleteDoc, doc } = await import('firebase/firestore');
      await deleteDoc(doc(db, COLLECTIONS.ORDERS, targetId));
    } catch (e) {
      console.warn('Firestore delete order failed:', e);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'DELETE_ORDER',
    module: 'Orders',
    targetId,
    targetType: 'order',
    reason: `Deleted order ${existing?.orderNumber || orderId}`
  });

  return true;
};

/**
 * Reset order sequence counter to 0 for live launch
 */
export const resetOrderSequenceCounter = async () => {
  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, 'meta', 'orderSequence'), { current: 0 }, { merge: true });
      console.log('[Firestore] Reset order sequence counter to 0');
    } catch (e) {
      console.warn('[Firestore] Reset order sequence failed:', e);
    }
  }
};

/**
 * Clear all test orders and reset sequence counter to 0
 */
export const clearAllOrdersAndResetSequence = async (user) => {
  localStorage.removeItem(ORDERS_STORAGE_KEY);

  if (isFirebaseConfigured) {
    try {
      const { deleteDoc, doc, getDocs, collection, setDoc } = await import('firebase/firestore');
      const snap = await getDocs(collection(db, COLLECTIONS.ORDERS));
      for (const d of snap.docs) {
        await deleteDoc(doc(db, COLLECTIONS.ORDERS, d.id));
      }
      await setDoc(doc(db, 'meta', 'orderSequence'), { current: 0 }, { merge: true });
    } catch (e) {
      console.warn('[Firestore] Clear all orders and reset failed:', e);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'CLEAR_ALL_TEST_ORDERS',
    module: 'Orders',
    reason: 'Cleared all test orders and reset order sequence counter to 0 for production launch'
  });

  return true;
};
// Delete a manual order from the source of truth first. A Firestore failure must
// not be swallowed, otherwise the order reappears after the next refresh.
export const deleteManualOrder = async (orderId, user) => {
  const orders = await getAllOrders({ manualOnly: true });
  const existing = orders.find((order) =>
    order.id === orderId || order.orderNumber === orderId || order.orderId === orderId
  );
  if (!existing) throw new Error(`Manual order ${orderId} not found.`);

  const targetId = existing.id || orderId;
  if (isFirebaseConfigured) {
    const { deleteDoc } = await import('firebase/firestore');
    await deleteDoc(doc(db, COLLECTIONS.ORDERS, targetId));
  }

  const storedOrders = getStoredOrders().filter((order) =>
    order.id !== targetId && order.orderNumber !== existing.orderNumber
  );
  saveStoredOrders(storedOrders);

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'DELETE_MANUAL_ORDER',
    module: 'Manual Orders',
    targetId,
    targetType: 'order',
    previousState: existing,
    reason: `Deleted manual order ${existing.orderNumber || targetId}`
  });
  return true;
};

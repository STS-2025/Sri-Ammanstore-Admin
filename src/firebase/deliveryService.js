import { collection, doc, getDocs, getDoc, query, where, limit, setDoc, updateDoc, addDoc, deleteDoc, serverTimestamp, writeBatch, increment, runTransaction, arrayUnion } from 'firebase/firestore';
import { db, functions, isFirebaseConfigured } from './config';
import { COLLECTIONS } from './collections';
import { INITIAL_DELIVERY_AGENTS, INITIAL_DELIVERY_BATCHES } from '../data/deliveryAndMarketingSeedData';
import { logActivity } from './auditLogger';
import { httpsCallable } from 'firebase/functions';

const AGENTS_STORAGE_KEY = 'grocery_admin_delivery_agents_v4';
const BATCHES_STORAGE_KEY = 'grocery_admin_delivery_batches_v4';
const COD_STORAGE_KEY = 'grocery_admin_cod_collections_v4';

const geocodeDispatchAddress = async (address) => {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!apiKey || !String(address || '').trim()) return null;

  try {
    const response = await fetch(
      `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${encodeURIComponent(apiKey)}`
    );
    if (!response.ok) return null;
    const data = await response.json();
    if (data.status !== 'OK' || !data.results?.[0]) return null;
    const location = data.results[0].geometry?.location;
    const latitude = Number(location?.lat);
    const longitude = Number(location?.lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return { latitude, longitude, address: data.results[0].formatted_address || address };
  } catch (error) {
    console.warn('[Delivery] Could not geocode dispatch address:', error);
    return null;
  }
};

export const prepareDeliveryOtpChallenge = async (batchId, orderId) => {
  if (!isFirebaseConfigured) {
    throw new Error('Secure delivery OTP requires a configured Firebase project.');
  }
  const prepareChallenge = httpsCallable(functions, 'prepareDeliveryOtpChallenge');
  return prepareChallenge({ batchId, orderId });
};

export const verifyDeliveryOtp = async ({ batchId, orderId, customerAuthToken, codCollectedAmount, codCollectionMethod, proofPhotoUrl }) => {
  if (!isFirebaseConfigured) {
    throw new Error('Secure delivery OTP requires a configured Firebase project.');
  }
  const verifyOtp = httpsCallable(functions, 'verifyDeliveryOtp');
  return verifyOtp({ batchId, orderId, customerAuthToken, codCollectedAmount, codCollectionMethod, proofPhotoUrl });
};

export const markDeliveryStopReached = async (batchId, orderId) => {
  if (!isFirebaseConfigured) {
    throw new Error('Delivery stop updates require a configured Firebase project.');
  }
  const markReached = httpsCallable(functions, 'markDeliveryStopReached');
  return markReached({ batchId, orderId });
};

export const markDeliveryStopFailed = async (batchId, orderId, failureReason, failureNotes) => {
  if (!isFirebaseConfigured) {
    throw new Error('Delivery stop updates require a configured Firebase project.');
  }
  const markFailed = httpsCallable(functions, 'markDeliveryStopFailed');
  return markFailed({ batchId, orderId, failureReason, failureNotes });
};

const normalizeDeliveryAgent = (agent) => ({
  ...agent,
  email: agent.email || agent.emailAddress || agent.userEmail || '',
  phone: agent.phone || agent.mobile || agent.mobileNumber || agent.phoneNumber || ''
});

const getStoredAgents = () => {
  try {
    const raw = localStorage.getItem(AGENTS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
};

const saveStoredAgents = (agents) => {
  try {
    localStorage.setItem(AGENTS_STORAGE_KEY, JSON.stringify(agents));
  } catch (e) {
    console.error('Error storing agents locally', e);
  }
};

const getStoredBatches = () => {
  try {
    const raw = localStorage.getItem(BATCHES_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const batches = JSON.parse(raw);
    return batches;
  } catch (e) {
    return [];
  }
};

const saveStoredBatches = (batches) => {
  try {
    localStorage.setItem(BATCHES_STORAGE_KEY, JSON.stringify(batches));
  } catch (e) {
    console.error('Error storing batches locally', e);
  }
};

/**
 * Fetch all delivery agents
 */
export const getAllDeliveryAgents = async () => {
  if (!isFirebaseConfigured) {
    return getStoredAgents().map(normalizeDeliveryAgent);
  }

  try {
    const snap = await getDocs(collection(db, COLLECTIONS.DELIVERY_AGENTS));
    if (snap.empty) {
      return [];
    }
    return snap.docs.map(d => normalizeDeliveryAgent({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('Firestore agents fetch failed, falling back to local storage:', err);
    return getStoredAgents().map(normalizeDeliveryAgent);
  }
};

/**
 * Save / Add new delivery agent
 */
export const createDeliveryAgent = async (agentData, user) => {
  const newAgent = {
    ...agentData,
    email: agentData.email || agentData.emailAddress || agentData.userEmail || '',
    phone: agentData.phone || agentData.mobile || agentData.mobileNumber || agentData.phoneNumber || '',
    id: agentData.id || `agent-${Date.now().toString().slice(-4)}`,
    status: agentData.status || 'available',
    assignedOrdersCount: 0,
    completedToday: 0,
    failedToday: 0,
    codCollectedToday: 0,
    codDepositedToday: 0,
    currentBatchId: null,
    createdAt: new Date().toISOString()
  };

  const agents = getStoredAgents();
  agents.unshift(newAgent);
  saveStoredAgents(agents);

  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.DELIVERY_AGENTS, newAgent.id), {
        ...newAgent,
        createdAt: serverTimestamp()
      });
    } catch (err) {
      console.warn('Firestore agent create failed, saved locally:', err);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.agent_create',
    module: 'Delivery',
    targetId: newAgent.id,
    targetType: 'delivery_agent',
    reason: `Added delivery fleet agent ${newAgent.name} (${newAgent.vehicleNumber})`,
    metadata: { agent: newAgent }
  });

  return newAgent;
};

/**
 * Ensures newly registered or logged in delivery agents are synced into the fleet roster
 */
export const ensureDeliveryAgentRegistered = async (user) => {
  if (!user || user.role !== 'delivery_agent') return;
  const agents = getStoredAgents();
  const agentId = user.uid || user.id || `agent-${(user.email || 'rider').replace(/[^a-zA-Z0-9]/g, '')}`;
  const userEmail = (user.email || '').trim().toLowerCase();

  const existingIndex = agents.findIndex(a => 
    a.id === agentId || 
    (a.email && userEmail && a.email.trim().toLowerCase() === userEmail)
  );

  if (existingIndex >= 0) {
    agents[existingIndex] = {
      ...agents[existingIndex],
      id: agentId,
      name: user.displayName || user.name || agents[existingIndex].name,
      email: user.email || agents[existingIndex].email || agents[existingIndex].emailAddress || '',
      phone: user.phone || agents[existingIndex].phone,
      vehicleNumber: user.vehicleNumber || agents[existingIndex].vehicleNumber
    };
    saveStoredAgents(agents);
    return agents[existingIndex];
  } else {
    const newAgent = {
      id: agentId,
      name: user.displayName || user.name || 'New Delivery Agent',
      email: user.email || user.emailAddress || '',
      phone: user.phone || '',
      status: 'available',
      vehicleType: user.vehicleType || 'two_wheeler',
      vehicleNumber: user.vehicleNumber || '',
      zone: user.zone || '',
      assignedOrdersCount: 0,
      completedToday: 0,
      failedToday: 0,
      codCollectedToday: 0,
      codDepositedToday: 0,
      currentBatchId: null,
      createdAt: new Date().toISOString()
    };
    agents.unshift(newAgent);
    saveStoredAgents(agents);

    if (isFirebaseConfigured) {
      try {
        await setDoc(doc(db, COLLECTIONS.DELIVERY_AGENTS, newAgent.id), {
          ...newAgent,
          createdAt: serverTimestamp()
        });
      } catch (e) {
        console.warn('Firestore auto agent sync failed:', e);
      }
    }
    return newAgent;
  }
};

/**
 * Update delivery agent profile
 */
export const updateDeliveryAgent = async (agentId, updates, user) => {
  const agents = getStoredAgents();
  const index = agents.findIndex(a => a.id === agentId);
  if (index === -1) throw new Error('Delivery agent not found');

  const updated = { ...agents[index], ...updates, updatedAt: new Date().toISOString() };
  agents[index] = updated;
  saveStoredAgents(agents);

  if (isFirebaseConfigured) {
    try {
      await updateDoc(doc(db, COLLECTIONS.DELIVERY_AGENTS, agentId), {
        ...updates,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      console.warn('Firestore agent update failed:', err);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.agent_update',
    module: 'Delivery',
    targetId: agentId,
    targetType: 'delivery_agent',
    reason: `Updated agent ${updated.name} profile / vehicle details`,
    metadata: { updates }
  });

  return updated;
};

/**
 * Update agent status (available / on_delivery / off_duty)
 */
export const setAgentDutyStatus = async (agentId, status, user) => {
  return updateDeliveryAgent(agentId, { status }, user);
};

/**
 * Fetch all delivery batches
 */
export const getAllDeliveryBatches = async () => {
  if (!isFirebaseConfigured) {
    return getStoredBatches();
  }

  try {
    const snap = await getDocs(collection(db, COLLECTIONS.DELIVERY_BATCHES));
    if (snap.empty) {
      return [];
    }
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('Firestore batches fetch failed, falling back to local storage:', err);
    return getStoredBatches();
  }
};

/**
 * Capacity validation check for batches
 * Standard capacity rules:
 * - Max orders per batch: 20
 * - Min orders per batch: 1 (recommended 5-20)
 * - Max weight: 50.0 kg for 2-wheelers, 150 kg for cargo autos
 */
export const validateBatchCapacity = (orders, agentVehicle = 'two_wheeler', customMaxOrders = 20, customMaxWeight = 50) => {
  const totalOrders = orders.length;
  const totalWeight = orders.reduce((sum, ord) => sum + Number(ord.totalWeightKg ?? ord.weightKg ?? 0), 0);
  const totalCod = orders.reduce((sum, ord) => ord.paymentMethod === 'COD' ? sum + Number(ord.totalAmount || 0) : sum, 0);

  const errors = [];
  if (totalOrders > customMaxOrders) {
    errors.push(`Order count (${totalOrders}) exceeds vehicle maximum limit of ${customMaxOrders} orders.`);
  }
  if (totalWeight > customMaxWeight) {
    errors.push(`Total load weight (${totalWeight.toFixed(1)} kg) exceeds capacity of ${customMaxWeight} kg.`);
  }

  return {
    isValid: errors.length === 0,
    errors,
    totalOrders,
    totalWeight: Number(totalWeight.toFixed(2)),
    totalCod: Number(totalCod.toFixed(2))
  };
};

/**
 * Create a new delivery batch
 */
export const createDeliveryBatch = async (batchData, user) => {
  const stops = await Promise.all((batchData.stops || []).map(async (stop) => {
    const latitude = Number(stop.lat ?? stop.latitude ?? stop.location?.lat);
    const longitude = Number(stop.lng ?? stop.longitude ?? stop.location?.lng);
    const hasCoordinates = Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
      Number.isFinite(longitude) && longitude >= -180 && longitude <= 180 &&
      !(latitude === 0 && longitude === 0);

    if (hasCoordinates) {
      return {
        ...stop,
        lat: latitude,
        lng: longitude,
        latitude,
        longitude,
        location: { lat: latitude, lng: longitude }
      };
    }

    const geocoded = await geocodeDispatchAddress(stop.fullAddress || stop.address);
    if (!geocoded) return stop;

    return {
      ...stop,
      address: geocoded.address,
      fullAddress: geocoded.address,
      lat: geocoded.latitude,
      lng: geocoded.longitude,
      latitude: geocoded.latitude,
      longitude: geocoded.longitude,
      location: { lat: geocoded.latitude, lng: geocoded.longitude }
    };
  }));
  const invalidWeightStop = stops.find((stop) =>
    stop.weightComplete === false || !Number.isFinite(Number(stop.weightKg)) || Number(stop.weightKg) <= 0
  );
  if (invalidWeightStop) {
    throw new Error(`Product weight is missing for order ${invalidWeightStop.orderId}. Update the order's product weight data before dispatching.`);
  }
  const missingPhoneStop = stops.find((stop) => !String(stop.phone || '').trim());
  if (missingPhoneStop) {
    throw new Error(`Customer phone number is missing for order ${missingPhoneStop.orderId}. Add the customer's number before dispatching.`);
  }
  const totalWeightKg = Number(stops.reduce((sum, stop) => sum + Number(stop.weightKg), 0).toFixed(3));
  const totalCodExpected = Number(stops.reduce((sum, stop) =>
    sum + (String(stop.paymentMethod || '').toUpperCase() === 'COD' ? Number(stop.codAmount || 0) : 0), 0
  ).toFixed(2));

  const newBatch = {
    ...batchData,
    totalWeightKg,
    totalCodExpected,
    agentEmail: batchData.agentEmail || batchData.agent?.email || batchData.agent?.emailAddress || '',
    id: batchData.id || `batch-cbe-${Date.now().toString().slice(-4)}`,
    batchNumber: batchData.batchNumber || `BATCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`,
    status: batchData.status || 'assigned', // 'draft' | 'assigned' | 'in_transit' | 'completed'
    createdAt: new Date().toISOString(),
    stops: stops.map((stop, idx) => ({
      ...stop,
      sequenceNumber: idx + 1,
      status: stop.status || 'pending',
      otpVerified: stop.otpVerified || false,
      deliveredAt: stop.deliveredAt || null
    }))
  };
  const assignedAt = new Date().toISOString();
  const assigningActor = {
    uid: user?.uid || null,
    name: user?.displayName || user?.name || '',
    email: user?.email || '',
    role: user?.role || ''
  };
  const assignedRider = {
    uid: newBatch.agentId || null,
    name: newBatch.agentName || '',
    email: newBatch.agentEmail || '',
    role: 'delivery_agent'
  };

  const batches = getStoredBatches();
  batches.unshift(newBatch);
  saveStoredBatches(batches);

  // If assigned to agent, update agent's active load
  if (newBatch.agentId || newBatch.agentEmail || newBatch.agentName) {
    const agents = getStoredAgents();
    const userEmail = (newBatch.agentEmail || '').trim().toLowerCase();
    const userName = (newBatch.agentName || '').trim().toLowerCase();

    const agIndex = agents.findIndex(a => 
      (newBatch.agentId && a.id === newBatch.agentId) ||
      (a.email && userEmail && a.email.trim().toLowerCase() === userEmail) ||
      (a.name && userName && userName !== 'unassigned rider' && a.name.trim().toLowerCase() === userName)
    );
    if (agIndex !== -1) {
      agents[agIndex].status = 'on_delivery';
      agents[agIndex].currentBatchId = newBatch.id;
      agents[agIndex].assignedOrdersCount = (agents[agIndex].assignedOrdersCount || 0) + newBatch.totalOrders;
      saveStoredAgents(agents);
    }
  }

  if (isFirebaseConfigured) {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, COLLECTIONS.DELIVERY_BATCHES, newBatch.id), {
        ...newBatch,
        createdAt: serverTimestamp()
      });
      newBatch.stops.forEach((stop) => {
        const dispatchEvent = {
          status: 'out_for_delivery',
          label: 'Delivery Assigned / Dispatched',
          timestamp: assignedAt,
          actor: assigningActor.name || assigningActor.email || 'Not recorded',
          actorUid: assigningActor.uid,
          actorName: assigningActor.name,
          actorEmail: assigningActor.email,
          actorRole: assigningActor.role,
          assignedRider
        };
        const stopLatitude = Number(stop.latitude ?? stop.lat);
        const stopLongitude = Number(stop.longitude ?? stop.lng);
        const hasStopCoordinates = Number.isFinite(stopLatitude) && Number.isFinite(stopLongitude);
        batch.update(doc(db, COLLECTIONS.ORDERS, stop.orderId), {
          status: 'out_for_delivery',
          ...(newBatch.agentId ? { deliveryAgentId: newBatch.agentId } : {}),
          ...(newBatch.agentName ? { deliveryAgentName: newBatch.agentName } : {}),
          deliveryAssignedAt: assignedAt,
          deliveryAssignedByUid: assigningActor.uid,
          ...(hasStopCoordinates ? {
            deliveryLatitude: stopLatitude,
            deliveryLongitude: stopLongitude,
            deliveryLocation: { lat: stopLatitude, lng: stopLongitude },
            'deliveryAddress.lat': stopLatitude,
            'deliveryAddress.lng': stopLongitude,
            'deliveryAddress.latitude': stopLatitude,
            'deliveryAddress.longitude': stopLongitude,
            'deliveryAddress.location': { lat: stopLatitude, lng: stopLongitude }
          } : {}),
          timeline: arrayUnion(dispatchEvent),
          updatedAt: serverTimestamp()
        });
        batch.set(doc(collection(db, COLLECTIONS.ORDER_STATUS_HISTORY)), {
          orderId: stop.orderId,
          oldStatus: 'packed',
          newStatus: 'out_for_delivery',
          reason: `Assigned to rider ${assignedRider.name || 'Not recorded'} for batch ${newBatch.batchNumber}`,
          actor: dispatchEvent.actor,
          actorUid: assigningActor.uid,
          actorName: assigningActor.name,
          actorEmail: assigningActor.email,
          actorRole: assigningActor.role,
          assignedRider,
          batchId: newBatch.id,
          batchNumber: newBatch.batchNumber,
          timestamp: serverTimestamp()
        });
      });
      if (newBatch.agentId) {
        batch.set(doc(db, COLLECTIONS.DELIVERY_AGENTS, newBatch.agentId), {
          status: 'on_delivery',
          currentBatchId: newBatch.id,
          assignedOrdersCount: increment(newBatch.totalOrders || newBatch.stops.length),
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
      await batch.commit();
    } catch (err) {
      console.error('Firestore dispatch batch/order update failed:', err);
      throw err;
    }
  }

  // Update the order cache after Firestore succeeds (or immediately in local-only mode).
  try {
    const rawOrders = localStorage.getItem('grocery_admin_orders_v3');
    if (rawOrders) {
      const ordersList = JSON.parse(rawOrders);
      let updated = false;
      const targetIds = new Set(newBatch.stops.map(s => s.orderId));
      ordersList.forEach(o => {
        if (targetIds.has(o.id) || targetIds.has(o.orderNumber)) {
          const oldStatus = o.status;
          const stop = newBatch.stops.find((candidate) =>
            candidate.orderId === o.id || candidate.orderId === o.orderNumber
          );
          const stopLatitude = Number(stop?.latitude ?? stop?.lat);
          const stopLongitude = Number(stop?.longitude ?? stop?.lng);
          const hasStopCoordinates = Number.isFinite(stopLatitude) && Number.isFinite(stopLongitude);
          o.status = 'out_for_delivery';
          o.deliveryAgentId = newBatch.agentId;
          o.deliveryAgentName = newBatch.agentName;
          o.deliveryAssignedAt = assignedAt;
          if (hasStopCoordinates) {
            o.deliveryLatitude = stopLatitude;
            o.deliveryLongitude = stopLongitude;
            o.deliveryLocation = { lat: stopLatitude, lng: stopLongitude };
            o.deliveryAddress = {
              ...(o.deliveryAddress && typeof o.deliveryAddress === 'object' ? o.deliveryAddress : {}),
              lat: stopLatitude,
              lng: stopLongitude,
              latitude: stopLatitude,
              longitude: stopLongitude,
              location: { lat: stopLatitude, lng: stopLongitude }
            };
          }
          o.timeline = [
            ...(o.timeline || []),
            {
              status: 'out_for_delivery',
              label: 'Delivery Assigned / Dispatched',
              timestamp: assignedAt,
              actor: assigningActor.name || assigningActor.email || 'Not recorded',
              actorUid: assigningActor.uid,
              actorName: assigningActor.name,
              actorEmail: assigningActor.email,
              actorRole: assigningActor.role,
              assignedRider
            }
          ];
          o.orderStatusHistory = [
            ...(o.orderStatusHistory || []),
            {
              id: `local-${Date.now()}-${o.id}`,
              orderId: o.id,
              oldStatus,
              newStatus: 'out_for_delivery',
              reason: `Assigned to rider ${assignedRider.name || 'Not recorded'}`,
              actor: assigningActor.name || assigningActor.email || 'Not recorded',
              actorUid: assigningActor.uid,
              actorName: assigningActor.name,
              actorEmail: assigningActor.email,
              actorRole: assigningActor.role,
              assignedRider,
              timestamp: assignedAt
            }
          ];
          updated = true;
        }
      });
      if (updated) {
        localStorage.setItem('grocery_admin_orders_v3', JSON.stringify(ordersList));
      }
    }
  } catch (e) {
    console.error('Error updating order status cache after batch creation:', e);
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.batch_create',
    module: 'Delivery',
    targetId: newBatch.id,
    targetType: 'delivery_batch',
    reason: `Created dispatch batch ${newBatch.batchNumber} with ${newBatch.totalOrders} orders for agent ${newBatch.agentName || 'Unassigned'}`,
    metadata: { batch: newBatch }
  });

  return newBatch;
};

/**
 * Append one packed order to an existing active rider batch.
 */
export const appendOrderToDeliveryBatch = async (batchId, orderId, incomingStop, user, expectedAgentId) => {
  const stop = { ...incomingStop, orderId };
  const latitude = Number(stop.lat ?? stop.latitude ?? stop.location?.lat);
  const longitude = Number(stop.lng ?? stop.longitude ?? stop.location?.lng);
  const hasCoordinates = Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
    Number.isFinite(longitude) && longitude >= -180 && longitude <= 180 &&
    !(latitude === 0 && longitude === 0);
  if (hasCoordinates) {
    Object.assign(stop, { lat: latitude, lng: longitude, latitude, longitude, location: { lat: latitude, lng: longitude } });
  } else {
    const geocoded = await geocodeDispatchAddress(stop.fullAddress || stop.address);
    if (geocoded) {
      Object.assign(stop, {
        address: geocoded.address,
        fullAddress: geocoded.address,
        lat: geocoded.latitude,
        lng: geocoded.longitude,
        latitude: geocoded.latitude,
        longitude: geocoded.longitude,
        location: { lat: geocoded.latitude, lng: geocoded.longitude }
      });
    }
  }
  if (stop.weightComplete === false || !Number.isFinite(Number(stop.weightKg)) || Number(stop.weightKg) <= 0) {
    throw new Error(`Product weight is missing for order ${orderId}. Update the order's product weight data before dispatching.`);
  }
  if (!String(stop.phone || '').trim()) {
    throw new Error(`Customer phone number is missing for order ${orderId}. Add the customer's number before dispatching.`);
  }

  const actor = {
    uid: user?.uid || null,
    name: user?.displayName || user?.name || '',
    email: user?.email || '',
    role: user?.role || ''
  };
  const assignedAt = new Date().toISOString();
  const activeStatuses = new Set(['assigned', 'in_transit', 'on_delivery', 'out_for_delivery']);
  let updatedBatch;

  if (isFirebaseConfigured) {
    const batchRef = doc(db, COLLECTIONS.DELIVERY_BATCHES, batchId);
    const orderRef = doc(db, COLLECTIONS.ORDERS, orderId);
    const historyRef = doc(collection(db, COLLECTIONS.ORDER_STATUS_HISTORY));
    await runTransaction(db, async (transaction) => {
      const [batchSnapshot, orderSnapshot] = await Promise.all([
        transaction.get(batchRef),
        transaction.get(orderRef)
      ]);
      if (!batchSnapshot.exists()) throw new Error('The selected delivery batch no longer exists.');
      if (!orderSnapshot.exists()) throw new Error(`Order ${orderId} could not be found.`);

      const currentBatch = { id: batchSnapshot.id, ...batchSnapshot.data() };
      const order = orderSnapshot.data();
      if (!activeStatuses.has(String(currentBatch.status || '').toLowerCase())) {
        throw new Error('This delivery batch is no longer active. Refresh the rider batches and try again.');
      }
      if (String(order.status || '').toLowerCase() !== 'packed') {
        throw new Error('This order is no longer packed and eligible for dispatch. Refresh the order and try again.');
      }
      const existingStops = currentBatch.stops || [];
      if (
        existingStops.some((existingStop) => existingStop.orderId === orderId || existingStop.orderId === order.orderNumber) ||
        (currentBatch.orderIds || []).some((id) => id === orderId || id === order.orderNumber) ||
        (order.deliveryBatchId && order.deliveryBatchId !== batchId) ||
        (order.currentBatchId && order.currentBatchId !== batchId)
      ) {
        throw new Error('This order is already assigned to a delivery batch.');
      }
      if (expectedAgentId && currentBatch.agentId !== expectedAgentId) {
        throw new Error('The selected batch is no longer assigned to this rider. Refresh and try again.');
      }
      const currentAgentSnapshot = currentBatch.agentId
        ? await transaction.get(doc(db, COLLECTIONS.DELIVERY_AGENTS, currentBatch.agentId))
        : null;
      const configuredOrderLimit = Number(currentBatch.maxOrdersCapacity);
      const orderLimit = Number.isFinite(configuredOrderLimit) && configuredOrderLimit > 0
        ? Math.min(20, configuredOrderLimit)
        : 20;
      const existingOrderCount = Math.max(Number(currentBatch.totalOrders) || 0, existingStops.length);
      if (existingOrderCount + 1 > orderLimit) {
        throw new Error(`This batch has reached its limit of ${orderLimit} orders (maximum 20).`);
      }

      const appendedStop = {
        ...stop,
        sequenceNumber: Math.max(0, ...existingStops.map((item) => Number(item.sequenceNumber) || 0)) + 1,
        status: 'pending',
        otpVerified: false,
        deliveredAt: null
      };
      const nextStops = [...existingStops, appendedStop];
      const storedWeight = Number(currentBatch.totalWeightKg);
      const hasStoredWeight = Number.isFinite(storedWeight) && storedWeight >= 0 && (!existingStops.length || storedWeight > 0);
      const hasIncompleteExistingWeight = existingStops.some((item) => !Number.isFinite(Number(item.weightKg)) || Number(item.weightKg) <= 0);
      if (!hasStoredWeight && hasIncompleteExistingWeight) {
        throw new Error('The existing batch weight cannot be verified. Refresh the batch data before adding another order.');
      }
      const currentStopsWeight = existingStops.reduce((sum, item) => {
        const weight = Number(item.weightKg);
        return Number.isFinite(weight) && weight > 0 ? sum + weight : sum;
      }, 0);
      const totalWeightKg = Number((Math.max(currentStopsWeight, hasStoredWeight ? storedWeight : 0) + Number(appendedStop.weightKg)).toFixed(3));
      const agentVehicleType = currentAgentSnapshot?.exists() ? currentAgentSnapshot.data().vehicleType : '';
      const configuredMaxWeight = Number(
        currentBatch.maxWeightCapacityKg ||
        currentBatch.capacity?.maxWeightCapacityKg ||
        ((currentBatch.vehicleType || agentVehicleType) === 'cargo_auto' ? 150 : 50)
      );
      const maxWeightCapacityKg = Number.isFinite(configuredMaxWeight) && configuredMaxWeight > 0 ? configuredMaxWeight : 50;
      if (totalWeightKg > maxWeightCapacityKg) {
        throw new Error(`Adding this order would exceed the batch weight capacity of ${maxWeightCapacityKg} kg.`);
      }
      const totalCodExpected = Number(nextStops.reduce((sum, item) =>
        sum + (String(item.paymentMethod || '').toUpperCase() === 'COD' ? Number(item.codAmount || 0) : 0), 0
      ).toFixed(2));
      const assignedRider = {
        uid: currentBatch.agentId || null,
        name: currentBatch.agentName || '',
        email: currentBatch.agentEmail || '',
        role: 'delivery_agent'
      };
      const event = {
        status: 'out_for_delivery',
        label: 'Delivery Assigned / Dispatched',
        timestamp: assignedAt,
        actor: actor.name || actor.email || 'Not recorded',
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role,
        assignedRider
      };
      const stopLatitude = Number(appendedStop.latitude ?? appendedStop.lat);
      const stopLongitude = Number(appendedStop.longitude ?? appendedStop.lng);
      const hasStopCoordinates = Number.isFinite(stopLatitude) && Number.isFinite(stopLongitude);

      updatedBatch = {
        ...currentBatch,
        stops: nextStops,
        orderIds: [...new Set([...(currentBatch.orderIds || []), ...existingStops.map((item) => item.orderId), orderId])],
        totalOrders: existingOrderCount + 1,
        totalWeightKg,
        totalCodExpected,
        estimatedDistanceKm: Number(((existingOrderCount + 1) * 2.2 + 2.5).toFixed(1)),
        estimatedMinutes: (existingOrderCount + 1) * 12 + 10
      };
      transaction.update(batchRef, {
        stops: updatedBatch.stops,
        orderIds: updatedBatch.orderIds,
        totalOrders: updatedBatch.totalOrders,
        totalWeightKg,
        totalCodExpected,
        estimatedDistanceKm: updatedBatch.estimatedDistanceKm,
        estimatedMinutes: updatedBatch.estimatedMinutes,
        updatedAt: serverTimestamp()
      });
      transaction.update(orderRef, {
        status: 'out_for_delivery',
        deliveryAgentId: currentBatch.agentId,
        deliveryAgentName: currentBatch.agentName,
        deliveryBatchId: batchId,
        deliveryAssignedAt: assignedAt,
        deliveryAssignedByUid: actor.uid,
        ...(hasStopCoordinates ? {
          deliveryLatitude: stopLatitude,
          deliveryLongitude: stopLongitude,
          deliveryLocation: { lat: stopLatitude, lng: stopLongitude },
          'deliveryAddress.lat': stopLatitude,
          'deliveryAddress.lng': stopLongitude,
          'deliveryAddress.latitude': stopLatitude,
          'deliveryAddress.longitude': stopLongitude,
          'deliveryAddress.location': { lat: stopLatitude, lng: stopLongitude }
        } : {}),
        timeline: arrayUnion(event),
        updatedAt: serverTimestamp()
      });
      if (currentBatch.agentId) {
        transaction.set(doc(db, COLLECTIONS.DELIVERY_AGENTS, currentBatch.agentId), {
          assignedOrdersCount: increment(1),
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
      transaction.set(historyRef, {
        orderId,
        oldStatus: order.status,
        newStatus: 'out_for_delivery',
        reason: `Added to rider ${assignedRider.name || 'Not recorded'}'s batch ${currentBatch.batchNumber}`,
        actor: event.actor,
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role,
        assignedRider,
        batchId,
        batchNumber: currentBatch.batchNumber,
        timestamp: serverTimestamp()
      });
    });
  } else {
    const batches = getStoredBatches();
    const batchIndex = batches.findIndex((item) => item.id === batchId);
    if (batchIndex === -1) throw new Error('The selected delivery batch no longer exists.');
    const currentBatch = batches[batchIndex];
    const orders = JSON.parse(localStorage.getItem('grocery_admin_orders_v3') || '[]');
    const order = orders.find((item) => item.id === orderId || item.orderNumber === orderId);
    if (!order) throw new Error(`Order ${orderId} could not be found in the local order cache.`);
    if (!activeStatuses.has(String(currentBatch.status || '').toLowerCase())) {
      throw new Error('This delivery batch is no longer active. Refresh the rider batches and try again.');
    }
    if (String(order.status || '').toLowerCase() !== 'packed') {
      throw new Error('This order is no longer packed and eligible for dispatch. Refresh the order and try again.');
    }
    const existingStops = currentBatch.stops || [];
    if (
      existingStops.some((item) => item.orderId === orderId || item.orderId === order.orderNumber) ||
      (currentBatch.orderIds || []).some((id) => id === orderId || id === order.orderNumber) ||
      (order.deliveryBatchId && order.deliveryBatchId !== batchId) ||
      (order.currentBatchId && order.currentBatchId !== batchId)
    ) {
      throw new Error('This order is already assigned to a delivery batch.');
    }
    if (expectedAgentId && currentBatch.agentId !== expectedAgentId) {
      throw new Error('The selected batch is no longer assigned to this rider. Refresh and try again.');
    }
    const configuredOrderLimit = Number(currentBatch.maxOrdersCapacity);
    const orderLimit = Number.isFinite(configuredOrderLimit) && configuredOrderLimit > 0
      ? Math.min(20, configuredOrderLimit)
      : 20;
    const existingOrderCount = Math.max(Number(currentBatch.totalOrders) || 0, existingStops.length);
    if (existingOrderCount + 1 > orderLimit) {
      throw new Error(`This batch has reached its limit of ${orderLimit} orders (maximum 20).`);
    }
    const appendedStop = {
      ...stop,
      sequenceNumber: Math.max(0, ...existingStops.map((item) => Number(item.sequenceNumber) || 0)) + 1,
      status: 'pending',
      otpVerified: false,
      deliveredAt: null
    };
    const nextStops = [...existingStops, appendedStop];
    const storedWeight = Number(currentBatch.totalWeightKg);
    const hasStoredWeight = Number.isFinite(storedWeight) && storedWeight >= 0 && (!existingStops.length || storedWeight > 0);
    const hasIncompleteExistingWeight = existingStops.some((item) => !Number.isFinite(Number(item.weightKg)) || Number(item.weightKg) <= 0);
    if (!hasStoredWeight && hasIncompleteExistingWeight) {
      throw new Error('The existing batch weight cannot be verified. Refresh the batch data before adding another order.');
    }
    const currentStopsWeight = existingStops.reduce((sum, item) => {
      const weight = Number(item.weightKg);
      return Number.isFinite(weight) && weight > 0 ? sum + weight : sum;
    }, 0);
    const totalWeightKg = Number((Math.max(currentStopsWeight, hasStoredWeight ? storedWeight : 0) + Number(appendedStop.weightKg)).toFixed(3));
    const localAgentVehicleType = getStoredAgents().find((item) => item.id === currentBatch.agentId)?.vehicleType;
    const configuredMaxWeight = Number(currentBatch.maxWeightCapacityKg || currentBatch.capacity?.maxWeightCapacityKg || ((currentBatch.vehicleType || localAgentVehicleType) === 'cargo_auto' ? 150 : 50));
    const maxWeightCapacityKg = Number.isFinite(configuredMaxWeight) && configuredMaxWeight > 0 ? configuredMaxWeight : 50;
    if (totalWeightKg > maxWeightCapacityKg) {
      throw new Error(`Adding this order would exceed the batch weight capacity of ${maxWeightCapacityKg} kg.`);
    }
    const totalCodExpected = Number(nextStops.reduce((sum, item) =>
      sum + (String(item.paymentMethod || '').toUpperCase() === 'COD' ? Number(item.codAmount || 0) : 0), 0
    ).toFixed(2));
    updatedBatch = {
      ...currentBatch,
      stops: nextStops,
      orderIds: [...new Set([...(currentBatch.orderIds || []), ...existingStops.map((item) => item.orderId), orderId])],
      totalOrders: existingOrderCount + 1,
      totalWeightKg,
      totalCodExpected,
      estimatedDistanceKm: Number(((existingOrderCount + 1) * 2.2 + 2.5).toFixed(1)),
      estimatedMinutes: (existingOrderCount + 1) * 12 + 10
    };
    batches[batchIndex] = updatedBatch;
    saveStoredBatches(batches);
    order.status = 'out_for_delivery';
    order.deliveryAgentId = currentBatch.agentId;
    order.deliveryAgentName = currentBatch.agentName;
    order.deliveryBatchId = batchId;
    order.deliveryAssignedAt = assignedAt;
    order.deliveryAssignedByUid = actor.uid;
    const stopLatitude = Number(appendedStop.latitude ?? appendedStop.lat);
    const stopLongitude = Number(appendedStop.longitude ?? appendedStop.lng);
    if (Number.isFinite(stopLatitude) && Number.isFinite(stopLongitude)) {
      order.deliveryLatitude = stopLatitude;
      order.deliveryLongitude = stopLongitude;
      order.deliveryLocation = { lat: stopLatitude, lng: stopLongitude };
      order.deliveryAddress = {
        ...(order.deliveryAddress && typeof order.deliveryAddress === 'object' ? order.deliveryAddress : {}),
        lat: stopLatitude,
        lng: stopLongitude,
        latitude: stopLatitude,
        longitude: stopLongitude,
        location: { lat: stopLatitude, lng: stopLongitude }
      };
    }
    order.timeline = [
      ...(order.timeline || []),
      {
        status: 'out_for_delivery',
        label: 'Delivery Assigned / Dispatched',
        timestamp: assignedAt,
        actor: actor.name || actor.email || 'Not recorded',
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role,
        assignedRider: { uid: currentBatch.agentId || null, name: currentBatch.agentName || '', email: currentBatch.agentEmail || '', role: 'delivery_agent' }
      }
    ];
    order.orderStatusHistory = [
      ...(order.orderStatusHistory || []),
      {
        id: `local-${Date.now()}-${orderId}`,
        orderId,
        oldStatus: 'packed',
        newStatus: 'out_for_delivery',
        reason: `Added to rider ${currentBatch.agentName || 'Not recorded'}'s batch ${currentBatch.batchNumber}`,
        actor: actor.name || actor.email || 'Not recorded',
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: assignedAt
      }
    ];
    localStorage.setItem('grocery_admin_orders_v3', JSON.stringify(orders));
  }

  if (isFirebaseConfigured) {
    const batches = getStoredBatches();
    const batchIndex = batches.findIndex((item) => item.id === batchId);
    if (batchIndex === -1) batches.unshift(updatedBatch);
    else batches[batchIndex] = updatedBatch;
    saveStoredBatches(batches);
    try {
      const orders = JSON.parse(localStorage.getItem('grocery_admin_orders_v3') || '[]');
      const orderIndex = orders.findIndex((item) => item.id === orderId || item.orderNumber === orderId);
      if (orderIndex !== -1) {
        const order = orders[orderIndex];
        const oldStatus = order.status;
        order.status = 'out_for_delivery';
        order.deliveryAgentId = updatedBatch.agentId;
        order.deliveryAgentName = updatedBatch.agentName;
        order.deliveryBatchId = batchId;
        order.deliveryAssignedAt = assignedAt;
        order.deliveryAssignedByUid = actor.uid;
        const stop = updatedBatch.stops.find((candidate) => candidate.orderId === orderId);
        const stopLatitude = Number(stop?.latitude ?? stop?.lat);
        const stopLongitude = Number(stop?.longitude ?? stop?.lng);
        if (Number.isFinite(stopLatitude) && Number.isFinite(stopLongitude)) {
          order.deliveryLatitude = stopLatitude;
          order.deliveryLongitude = stopLongitude;
          order.deliveryLocation = { lat: stopLatitude, lng: stopLongitude };
          order.deliveryAddress = {
            ...(order.deliveryAddress && typeof order.deliveryAddress === 'object' ? order.deliveryAddress : {}),
            lat: stopLatitude,
            lng: stopLongitude,
            latitude: stopLatitude,
            longitude: stopLongitude,
            location: { lat: stopLatitude, lng: stopLongitude }
          };
        }
        order.timeline = [...(order.timeline || []), {
          status: 'out_for_delivery',
          label: 'Delivery Assigned / Dispatched',
          timestamp: assignedAt,
          actor: actor.name || actor.email || 'Not recorded',
          actorUid: actor.uid,
          actorName: actor.name,
          actorEmail: actor.email,
          actorRole: actor.role,
          assignedRider: { uid: updatedBatch.agentId || null, name: updatedBatch.agentName || '', email: updatedBatch.agentEmail || '', role: 'delivery_agent' }
        }];
        order.orderStatusHistory = [...(order.orderStatusHistory || []), {
          id: `local-${Date.now()}-${orderId}`,
          orderId,
          oldStatus,
          newStatus: 'out_for_delivery',
          reason: `Added to rider ${updatedBatch.agentName || 'Not recorded'}'s batch ${updatedBatch.batchNumber}`,
          actor: actor.name || actor.email || 'Not recorded',
          actorUid: actor.uid,
          actorName: actor.name,
          actorEmail: actor.email,
          actorRole: actor.role,
          timestamp: assignedAt
        }];
        orders[orderIndex] = order;
        localStorage.setItem('grocery_admin_orders_v3', JSON.stringify(orders));
      }
    } catch (error) {
      console.warn('Could not update local order cache after appending to a delivery batch:', error);
    }
  }

  const agents = getStoredAgents();
  const agentIndex = agents.findIndex((item) => item.id === updatedBatch.agentId);
  if (agentIndex !== -1) {
    agents[agentIndex].assignedOrdersCount = Number(agents[agentIndex].assignedOrdersCount || 0) + 1;
    saveStoredAgents(agents);
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.batch_append',
    module: 'Delivery',
    targetId: batchId,
    targetType: 'delivery_batch',
    reason: `Added order ${orderId} to dispatch batch ${updatedBatch.batchNumber}`,
    metadata: { batchId, orderId, batch: updatedBatch }
  });
  return updatedBatch;
};

/**
 * Manually reorder stops in a batch
 */
export const reorderBatchStops = async (batchId, newOrderedStops, user) => {
  const batches = getStoredBatches();
  const idx = batches.findIndex(b => b.id === batchId);
  if (idx === -1) throw new Error('Batch not found');

  const updatedStops = newOrderedStops.map((stop, i) => ({
    ...stop,
    sequenceNumber: i + 1
  }));

  batches[idx].stops = updatedStops;
  batches[idx].updatedAt = new Date().toISOString();
  saveStoredBatches(batches);

  if (isFirebaseConfigured) {
    try {
      await updateDoc(doc(db, COLLECTIONS.DELIVERY_BATCHES, batchId), {
        stops: updatedStops,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      console.warn('Firestore stops reorder failed:', err);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.route_reorder',
    module: 'Delivery',
    targetId: batchId,
    targetType: 'delivery_batch',
    reason: `Reordered delivery stops sequence for batch ${batches[idx].batchNumber}`
  });

  return batches[idx];
};

/**
 * Delivery Agent Action: Update stop status (reached, delivered, failed)
 */
export const updateStopDeliveryStatus = async (batchId, orderId, { status, failureReason, failureNotes, otpCode, proofPhotoUrl, codCollectedAmount, codCollectionMethod }, user) => {
  const batches = getStoredBatches();
  let bIndex = batches.findIndex(b => b.id === batchId);
  let batch = bIndex >= 0 ? batches[bIndex] : null;
  let firestoreDocumentId = batchId;

  // Firestore is the source of truth when configured. The browser's local
  // cache may be empty (for example after clearing site data or on another device).
  if (isFirebaseConfigured) {
    try {
      let batchSnapshot = await getDoc(doc(db, COLLECTIONS.DELIVERY_BATCHES, batchId));
      if (!batchSnapshot.exists()) {
        const matchingBatches = await getDocs(query(
          collection(db, COLLECTIONS.DELIVERY_BATCHES),
          where('id', '==', batchId),
          limit(1)
        ));
        batchSnapshot = matchingBatches.docs[0] || batchSnapshot;
      }
      if (batchSnapshot.exists()) {
        firestoreDocumentId = batchSnapshot.id;
        const firestoreBatch = batchSnapshot.data();
        batch = {
          ...firestoreBatch,
          id: batchSnapshot.id,
          createdAt: typeof firestoreBatch.createdAt?.toDate === 'function'
            ? firestoreBatch.createdAt.toDate().toISOString()
            : firestoreBatch.createdAt
        };
        bIndex = batches.findIndex((storedBatch) => storedBatch.id === batchId);
        if (bIndex === -1) {
          bIndex = batches.length;
          batches.push(batch);
        } else {
          batches[bIndex] = batch;
        }
      }
    } catch (err) {
      if (bIndex === -1) {
        throw new Error(`Could not load delivery batch "${batchId}": ${err.message}`);
      }
      console.warn('Firestore batch fetch failed, using the locally stored batch:', err);
    }
  }

  if (bIndex === -1 || !batch) throw new Error('Batch not found');
  const stopIndex = batch.stops.findIndex(s => s.orderId === orderId);
  if (stopIndex === -1) throw new Error('Order stop not found in this batch');

  const stop = batch.stops[stopIndex];
  stop.status = status; // 'pending' | 'reached' | 'delivered' | 'failed'

  if (status === 'delivered') {
    stop.deliveredAt = new Date().toISOString();
    stop.otpVerified = true;
    stop.proofPhotoUrl = proofPhotoUrl || null;
    stop.failureReason = null;
    if (stop.paymentMethod === 'COD') {
      stop.codAmountCollected = codCollectedAmount !== undefined ? codCollectedAmount : stop.codAmount;
      stop.codCollectionMethod = codCollectionMethod === 'UPI' ? 'UPI' : 'CASH';
      if (stop.codCollectionMethod === 'CASH') {
        batch.totalCodCollected = (batch.totalCodCollected || 0) + (stop.codAmountCollected || 0);
      } else {
        batch.totalCodUpiCollected = (batch.totalCodUpiCollected || 0) + (stop.codAmountCollected || 0);
      }
    }
  } else if (status === 'failed') {
    stop.failedAt = new Date().toISOString();
    stop.failureReason = failureReason || 'Customer unavailable';
    stop.failureNotes = failureNotes || '';
  }

  // Check if all stops in batch are finalized
  const pendingStops = batch.stops.filter(s => s.status === 'pending' || s.status === 'reached');
  if (pendingStops.length === 0) {
    batch.status = 'completed';
    batch.completedAt = new Date().toISOString();
  } else {
    batch.status = 'in_transit';
  }

  batches[bIndex] = batch;
  saveStoredBatches(batches);

  // Update Agent daily counters
  if (batch.agentId) {
    const agents = getStoredAgents();
    const agIndex = agents.findIndex(a => a.id === batch.agentId);
    if (agIndex !== -1) {
      if (status === 'delivered') {
        agents[agIndex].completedToday += 1;
        if (stop.paymentMethod === 'COD') {
          if (stop.codCollectionMethod === 'UPI') {
            agents[agIndex].codUpiCollectedToday = Number(agents[agIndex].codUpiCollectedToday || 0)
              + Number(stop.codAmountCollected || stop.codAmount || 0);
          } else {
            agents[agIndex].codCollectedToday += Number(stop.codAmountCollected || stop.codAmount || 0);
          }
        }
      } else if (status === 'failed') {
        agents[agIndex].failedToday += 1;
      }

      if (batch.status === 'completed') {
        agents[agIndex].status = 'available';
        agents[agIndex].currentBatchId = null;
        agents[agIndex].assignedOrdersCount = Math.max(0, agents[agIndex].assignedOrdersCount - batch.totalOrders);
      }
      saveStoredAgents(agents);
    }
  }

  const lifecycleAt = status === 'delivered'
    ? (stop.deliveredAt || new Date().toISOString())
    : status === 'failed'
      ? (stop.failedAt || new Date().toISOString())
      : new Date().toISOString();
  const lifecycleActor = {
    uid: user?.uid || null,
    name: user?.displayName || user?.name || '',
    email: user?.email || '',
    role: user?.role || 'delivery_agent'
  };
  try {
    const rawOrders = localStorage.getItem('grocery_admin_orders_v3');
    if (rawOrders) {
      const orderList = JSON.parse(rawOrders);
      let changed = false;
      orderList.forEach((order) => {
        if (order.id !== orderId && order.orderNumber !== orderId) return;
        const oldStatus = order.status;
        const label = status === 'delivered'
          ? 'Delivered to Customer'
          : status === 'failed'
            ? 'Delivery Attempt Failed'
            : 'Delivery Stop Reached';
        const timelineEntry = {
          status,
          label,
          timestamp: lifecycleAt,
          ...(status === 'failed' ? { reason: stop.failureReason, failureNotes: stop.failureNotes } : {}),
          actor: lifecycleActor.name || lifecycleActor.email || 'Not recorded',
          actorUid: lifecycleActor.uid,
          actorName: lifecycleActor.name,
          actorEmail: lifecycleActor.email,
          actorRole: lifecycleActor.role
        };
        if (status === 'delivered') {
          order.status = 'delivered';
          if (stop.paymentMethod === 'COD') {
            const collected = Number(stop.codAmountCollected || stop.codAmount || 0);
            order.codAmountCollected = collected;
            order.codCollected = collected;
            order.codCollectionMethod = stop.codCollectionMethod || 'CASH';
            order.codCashCollected = stop.codCollectionMethod === 'UPI' ? 0 : collected;
            order.codUpiCollected = stop.codCollectionMethod === 'UPI' ? collected : 0;
          }
        }
        order.timeline = [...(order.timeline || []), timelineEntry];
        order.orderStatusHistory = [
          ...(order.orderStatusHistory || []),
          {
            id: `local-${Date.now()}-${orderId}`,
            orderId,
            oldStatus,
            newStatus: status,
            reason: status === 'failed' ? stop.failureReason : status === 'delivered' ? 'OTP-verified delivery completed.' : 'Delivery agent reached the stop.',
            failureNotes: status === 'failed' ? stop.failureNotes : undefined,
            actor: timelineEntry.actor,
            actorUid: lifecycleActor.uid,
            actorName: lifecycleActor.name,
            actorEmail: lifecycleActor.email,
            actorRole: lifecycleActor.role,
            timestamp: lifecycleAt
          }
        ];
        changed = true;
      });
      if (changed) localStorage.setItem('grocery_admin_orders_v3', JSON.stringify(orderList));
    }
  } catch (err) {
    console.warn('Could not update local order lifecycle cache:', err);
  }

  if (isFirebaseConfigured) {
    try {
      await updateDoc(doc(db, COLLECTIONS.DELIVERY_BATCHES, firestoreDocumentId), {
        stops: batch.stops,
        status: batch.status,
        totalCodCollected: batch.totalCodCollected || 0,
        totalCodUpiCollected: batch.totalCodUpiCollected || 0,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      console.warn('Firestore stop status update failed:', err);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: status === 'delivered' ? 'delivery.order_delivered' : 'delivery.order_failed',
    module: 'Delivery',
    targetId: batchId,
    targetType: 'delivery_batch',
    reason: `Order ${orderId} marked as ${status.toUpperCase()}${status === 'failed' ? ` (Reason: ${failureReason})` : ''}`,
    metadata: { orderId, status, failureReason, failureNotes }
  });

  return batch;
};

/**
 * Accounts Staff: Reconcile COD cash deposit from delivery agent
 */
export const reconcileAgentCodDeposit = async (agentId, depositAmount, paymentMode = 'Cash', referenceNote = '', user) => {
  const amount = Number(depositAmount);
  if (!agentId) throw new Error('Select a delivery agent before reconciling COD.');
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter a valid deposit amount greater than zero.');

  let agent;
  let reconciliationRecord;

  if (isFirebaseConfigured) {
    const agentRef = doc(db, COLLECTIONS.DELIVERY_AGENTS, agentId);
    const reconciliationRef = doc(collection(db, COLLECTIONS.COD_COLLECTIONS));

    await runTransaction(db, async (transaction) => {
      const agentSnapshot = await transaction.get(agentRef);
      if (!agentSnapshot.exists()) throw new Error('Delivery agent not found in Firestore. Refresh the page and try again.');

      const storedAgent = normalizeDeliveryAgent({ id: agentSnapshot.id, ...agentSnapshot.data() });
      const collected = Number(storedAgent.codCollectedToday) || 0;
      const deposited = Number(storedAgent.codDepositedToday) || 0;
      const pendingBefore = Math.max(0, collected - deposited);
      if (amount > pendingBefore) throw new Error(`Deposit exceeds pending COD of ₹${pendingBefore.toFixed(2)}.`);

      agent = { ...storedAgent, codDepositedToday: deposited + amount };
      reconciliationRecord = {
        id: reconciliationRef.id,
        agentId,
        agentName: agent.name,
        amount,
        paymentMode,
        referenceNote,
        reconciledBy: user?.name || 'Accounts Staff',
        reconciledAt: new Date().toISOString(),
        status: 'settled'
      };

      transaction.update(agentRef, {
        codDepositedToday: agent.codDepositedToday,
        updatedAt: serverTimestamp()
      });
      transaction.set(reconciliationRef, {
        ...reconciliationRecord,
        createdAt: serverTimestamp()
      });
    });

    try {
      const agents = getStoredAgents().filter((stored) => stored.id !== agentId);
      agents.unshift(agent);
      saveStoredAgents(agents);
      const recs = JSON.parse(localStorage.getItem(COD_STORAGE_KEY) || '[]');
      recs.unshift(reconciliationRecord);
      localStorage.setItem(COD_STORAGE_KEY, JSON.stringify(recs));
    } catch (e) {
      console.warn('Could not update local COD cache:', e);
    }
  } else {
    const agents = getStoredAgents();
    const agIndex = agents.findIndex((stored) => stored.id === agentId);
    if (agIndex === -1) throw new Error('Agent not found');

    agent = normalizeDeliveryAgent(agents[agIndex]);
    const collected = Number(agent.codCollectedToday) || 0;
    const deposited = Number(agent.codDepositedToday) || 0;
    const pendingBefore = Math.max(0, collected - deposited);
    if (amount > pendingBefore) throw new Error(`Deposit exceeds pending COD of ₹${pendingBefore.toFixed(2)}.`);

    agent = { ...agent, codDepositedToday: deposited + amount };
    agents[agIndex] = agent;
    saveStoredAgents(agents);
    reconciliationRecord = {
      id: `cod-rec-${Date.now()}`,
      agentId,
      agentName: agent.name,
      amount,
      paymentMode,
      referenceNote,
      reconciledBy: user?.name || 'Accounts Staff',
      reconciledAt: new Date().toISOString(),
      status: 'settled'
    };
    try {
      const recs = JSON.parse(localStorage.getItem(COD_STORAGE_KEY) || '[]');
      recs.unshift(reconciliationRecord);
      localStorage.setItem(COD_STORAGE_KEY, JSON.stringify(recs));
    } catch (e) {
      console.error('Error saving COD record locally', e);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'financials.cod_settlement',
    module: 'Delivery',
    targetId: reconciliationRecord.id,
    targetType: 'cod_collection',
    reason: `Settled ₹${amount} COD cash collected by ${agent.name}. Remaining pending: ₹${Math.max(0, (Number(agent.codCollectedToday) || 0) - (Number(agent.codDepositedToday) || 0))}`,
    metadata: { agentId, depositAmount: amount, paymentMode, referenceNote }
  });

  return { agent, record: reconciliationRecord };
};

export const getCodReconciliationHistory = () => {
  try {
    const raw = localStorage.getItem(COD_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
};

/**
 * Reassign an active delivery batch to a different fleet rider
 */
export const reassignBatchRider = async (batchId, newAgentId, user) => {
  const batches = getStoredBatches();
  const batchIndex = batches.findIndex(b => b.id === batchId);
  if (batchIndex === -1) throw new Error('Batch not found');

  const oldBatch = batches[batchIndex];
  const oldAgentId = oldBatch.agentId;
  const agents = getStoredAgents();
  const newAgent = agents.find(a => a.id === newAgentId || a.uid === newAgentId);
  if (!newAgent) throw new Error('Selected replacement rider not found');
  const activeStops = (oldBatch.stops || []).filter((stop) => ['pending', 'reached'].includes(stop.status));
  if (!activeStops.length) throw new Error('This delivery batch has no active stops to reassign.');

  const reassignedAt = new Date().toISOString();
  const reassignmentActor = {
    uid: user?.uid || null,
    name: user?.displayName || user?.name || '',
    email: user?.email || '',
    role: user?.role || ''
  };
  const assignedRider = {
    uid: newAgent.id,
    name: newAgent.name || '',
    email: newAgent.email || '',
    role: 'delivery_agent'
  };
  const reassignedBatch = {
    ...oldBatch,
    agentId: newAgent.id,
    agentName: newAgent.name,
    agentEmail: newAgent.email || ''
  };

  if (isFirebaseConfigured) {
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, COLLECTIONS.DELIVERY_BATCHES, batchId), {
        agentId: newAgent.id,
        agentName: newAgent.name,
        agentEmail: newAgent.email || '',
        updatedAt: serverTimestamp()
      });
      activeStops.forEach((stop) => {
        const orderRef = doc(db, COLLECTIONS.ORDERS, stop.orderId);
        const historyRef = doc(collection(db, COLLECTIONS.ORDER_STATUS_HISTORY));
        const event = {
          status: 'delivery_reassigned',
          label: 'Delivery Rider Reassigned',
          timestamp: reassignedAt,
          actor: reassignmentActor.name || reassignmentActor.email || 'Not recorded',
          actorUid: reassignmentActor.uid,
          actorName: reassignmentActor.name,
          actorEmail: reassignmentActor.email,
          actorRole: reassignmentActor.role,
          assignedRider
        };
        batch.update(orderRef, {
          deliveryAgentId: newAgent.id,
          deliveryAgentName: newAgent.name,
          deliveryAssignedAt: reassignedAt,
          deliveryAssignedByUid: reassignmentActor.uid,
          timeline: arrayUnion(event),
          updatedAt: serverTimestamp()
        });
        batch.set(historyRef, {
          orderId: stop.orderId,
          oldStatus: 'out_for_delivery',
          newStatus: 'delivery_reassigned',
          reason: `Reassigned to rider ${assignedRider.name || 'Not recorded'}`,
          actor: event.actor,
          actorUid: reassignmentActor.uid,
          actorName: reassignmentActor.name,
          actorEmail: reassignmentActor.email,
          actorRole: reassignmentActor.role,
          assignedRider,
          batchId,
          batchNumber: oldBatch.batchNumber,
          timestamp: serverTimestamp()
        });
      });
      await batch.commit();
    } catch (error) {
      console.error('Firestore batch reassign failed:', error);
      throw error;
    }
  }

  batches[batchIndex] = reassignedBatch;
  saveStoredBatches(batches);

  // 2. Revert old rider status if no other active batches assigned
  if (oldAgentId) {
    const hasOtherActiveBatches = batches.some(b => b.id !== batchId && b.agentId === oldAgentId && b.status !== 'completed');
    if (!hasOtherActiveBatches) {
      const oldAgIndex = agents.findIndex(a => a.id === oldAgentId);
      if (oldAgIndex !== -1) {
        agents[oldAgIndex].status = 'available';
        agents[oldAgIndex].currentBatchId = null;
      }
    }
  }

  // 3. Update new rider status to on_delivery
  const newAgIndex = agents.findIndex(a => a.id === newAgent.id);
  if (newAgIndex !== -1) {
    agents[newAgIndex].status = 'on_delivery';
    agents[newAgIndex].currentBatchId = batchId;
  }
  saveStoredAgents(agents);

  // 4. Update order storage so orders reflect new rider details
  try {
    const rawOrders = localStorage.getItem('grocery_admin_orders_v3');
    if (rawOrders) {
      const ordersList = JSON.parse(rawOrders);
      let updated = false;
      const targetIds = new Set(activeStops.map(s => s.orderId));
      ordersList.forEach(o => {
        if (targetIds.has(o.id) || targetIds.has(o.orderNumber)) {
          o.deliveryAgentId = newAgent.id;
          o.deliveryAgentName = newAgent.name;
          o.deliveryAssignedAt = reassignedAt;
          o.deliveryAssignedByUid = reassignmentActor.uid;
          const event = {
            status: 'delivery_reassigned',
            label: 'Delivery Rider Reassigned',
            timestamp: reassignedAt,
            actor: reassignmentActor.name || reassignmentActor.email || 'Not recorded',
            actorUid: reassignmentActor.uid,
            actorName: reassignmentActor.name,
            actorEmail: reassignmentActor.email,
            actorRole: reassignmentActor.role,
            assignedRider
          };
          o.timeline = [...(o.timeline || []), event];
          o.orderStatusHistory = [
            ...(o.orderStatusHistory || []),
            {
              id: `local-${Date.now()}-${o.id}`,
              orderId: o.id,
              oldStatus: 'out_for_delivery',
              newStatus: 'delivery_reassigned',
              reason: `Reassigned to rider ${assignedRider.name || 'Not recorded'}`,
              actor: event.actor,
              actorUid: reassignmentActor.uid,
              actorName: reassignmentActor.name,
              actorEmail: reassignmentActor.email,
              actorRole: reassignmentActor.role,
              assignedRider,
              timestamp: reassignedAt
            }
          ];
          updated = true;
        }
      });
      if (updated) {
        localStorage.setItem('grocery_admin_orders_v3', JSON.stringify(ordersList));
      }
    }
  } catch (e) {
    console.error('Error updating orders on rider reassign:', e);
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.batch_reassign',
    module: 'Delivery',
    targetId: batchId,
    targetType: 'delivery_batch',
    reason: `Reassigned delivery batch ${oldBatch.batchNumber} to rider ${newAgent.name}`,
    metadata: { oldAgentId, newAgentId: newAgent.id }
  });

  return reassignedBatch;
};

/**
 * Delete a single delivery batch by ID
 */
export const deleteDeliveryBatch = async (batchId, user) => {
  const batches = getStoredBatches();
  const target = batches.find(b => b.id === batchId);
  const updatedBatches = batches.filter(b => b.id !== batchId);
  saveStoredBatches(updatedBatches);

  // If batch was assigned to an agent, free the agent status
  if (target?.agentId) {
    const agents = getStoredAgents();
    const agIndex = agents.findIndex(a => a.id === target.agentId);
    if (agIndex !== -1) {
      agents[agIndex].status = 'available';
      agents[agIndex].currentBatchId = null;
      saveStoredAgents(agents);
    }
  }

  if (isFirebaseConfigured) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.DELIVERY_BATCHES, batchId));
    } catch (err) {
      console.warn('Firestore batch deletion failed:', err);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.batch_delete',
    module: 'Delivery',
    targetId: batchId,
    targetType: 'delivery_batch',
    reason: `Deleted delivery batch ${target?.batchNumber || batchId}`
  });

  return true;
};

/**
 * Clear all delivery batches (e.g. dummy test batches)
 */
export const clearAllDeliveryBatches = async (user) => {
  saveStoredBatches([]);

  // Free all agents
  const agents = getStoredAgents();
  const updatedAgents = agents.map(a => ({
    ...a,
    status: 'available',
    currentBatchId: null,
    assignedOrdersCount: 0,
    completedToday: 0,
    failedToday: 0,
    codCollectedToday: 0,
    codDepositedToday: 0
  }));
  saveStoredAgents(updatedAgents);

  if (isFirebaseConfigured) {
    try {
      const snap = await getDocs(collection(db, COLLECTIONS.DELIVERY_BATCHES));
      const deletePromises = snap.docs.map(d => deleteDoc(d.ref));
      await Promise.all(deletePromises);
    } catch (err) {
      console.warn('Firestore clear batches failed:', err);
    }
  }

  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'delivery.clear_all_batches',
    module: 'Delivery',
    targetId: 'all',
    targetType: 'delivery_batch',
    reason: 'Cleared all test delivery batches'
  });

  return true;
};

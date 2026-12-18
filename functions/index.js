const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const crypto = require('node:crypto');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');

initializeApp();
setGlobalOptions({ region: 'asia-south1' });

const db = getFirestore();
const staffRoles = new Set([
  'super_admin',
  'store_manager',
  'inventory_staff',
  'packing_staff',
  'delivery_manager',
  'delivery_agent',
  'marketing_staff',
  'accounts_staff',
  'manual_staff'
]);

const syncClaimsFromProfile = async (uid) => {
  let authUser;
  try {
    authUser = await getAuth().getUser(uid);
  } catch (error) {
    if (error.code === 'auth/user-not-found') return;
    throw error;
  }

  const profileSnapshot = await db.collection('users').doc(uid).get();
  const profile = profileSnapshot.exists ? profileSnapshot.data() : null;
  const activeRole = profile?.status === 'active' && staffRoles.has(profile.role)
    ? profile.role
    : null;
  const claims = { ...authUser.customClaims };
  delete claims.role;
  delete claims.staffActive;

  if (activeRole) {
    claims.role = activeRole;
    claims.staffActive = true;
  }

  await getAuth().setCustomUserClaims(uid, claims);
  return { role: activeRole, staffActive: Boolean(activeRole) };
};

exports.resolveMyStaffProfile = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in before loading a staff profile.');
  }

  const uid = request.auth.uid;
  const users = db.collection('users');
  const currentSnapshot = await users.doc(uid).get();
  if (currentSnapshot.exists) {
    return { ...currentSnapshot.data(), uid };
  }

  const email = request.auth.token.email;
  if (!email || request.auth.token.email_verified !== true) {
    throw new HttpsError(
      'failed-precondition',
      'No staff profile is linked to this account. Verify its email or ask the Super Admin to provision the staff profile.'
    );
  }

  const normalizedEmail = email.trim().toLowerCase();
  const matchesSnapshot = await users.get();
  const matches = matchesSnapshot.docs.filter((staffDoc) => {
    const profileEmail = staffDoc.data().email;
    return typeof profileEmail === 'string' &&
      profileEmail.trim().toLowerCase() === normalizedEmail;
  });

  if (matches.length !== 1) {
    const profileAfterLookup = await users.doc(uid).get();
    if (profileAfterLookup.exists) {
      return { ...profileAfterLookup.data(), uid };
    }
    throw new HttpsError(
      'failed-precondition',
      matches.length > 1
        ? 'Multiple staff profiles use this email. Ask the Super Admin to resolve the duplicate profiles.'
        : 'No staff profile is linked to this account. Ask the Super Admin to provision your staff profile.'
    );
  }

  const profileRef = users.doc(uid);
  const legacyRef = matches[0].ref;
  return db.runTransaction(async (transaction) => {
    const currentProfile = await transaction.get(profileRef);
    if (currentProfile.exists) {
      return { ...currentProfile.data(), uid };
    }

    const legacySnapshot = await transaction.get(legacyRef);
    if (!legacySnapshot.exists) {
      throw new HttpsError(
        'failed-precondition',
        'No staff profile is linked to this account. Ask the Super Admin to provision your staff profile.'
      );
    }

    const legacyProfile = legacySnapshot.data();
    if (legacyProfile.status !== 'active' || !staffRoles.has(legacyProfile.role)) {
      throw new HttpsError(
        'permission-denied',
        'This account is not assigned an active staff role. Ask the Super Admin to check its role and status.'
      );
    }

    const migratedProfile = { ...legacyProfile, uid };
    transaction.create(profileRef, migratedProfile);
    if (legacyRef.path !== profileRef.path) {
      transaction.delete(legacyRef);
    }
    return migratedProfile;
  });
});

exports.createDeliveryAgentAccount = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in before creating a delivery rider account.');
  }

  const actorSnapshot = await db.collection('users').doc(request.auth.uid).get();
  const actor = actorSnapshot.exists ? actorSnapshot.data() : null;
  if (!actor || actor.status !== 'active' || !['super_admin', 'delivery_manager'].includes(actor.role)) {
    throw new HttpsError('permission-denied', 'Only an active delivery manager or Super Admin can create rider accounts.');
  }

  const { email, password, displayName, phone, vehicle, vehicleNumber, licenseNumber, address, activeLocation } = request.data || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim();
  const cleanPhone = String(phone || '').trim();
  if (!cleanEmail || !cleanName || !cleanPhone || typeof password !== 'string' || password.length < 6) {
    throw new HttpsError('invalid-argument', 'Name, email, phone, and a password of at least 6 characters are required.');
  }

  let authUser;
  try {
    authUser = await getAuth().createUser({
      email: cleanEmail,
      password,
      displayName: cleanName
    });

    const timestamp = new Date();
    const vehicleType = String(vehicle || '').toLowerCase().includes('cargo auto') ? 'cargo_auto' : 'two_wheeler';
    const profile = {
      uid: authUser.uid,
      email: cleanEmail,
      displayName: cleanName,
      phone: cleanPhone,
      role: 'delivery_agent',
      status: 'active',
      delegatedPermissions: [],
      createdAt: timestamp,
      updatedAt: timestamp
    };
    const agent = {
      id: authUser.uid,
      uid: authUser.uid,
      name: cleanName,
      displayName: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      mobile: cleanPhone,
      vehicle: String(vehicle || ''),
      vehicleType,
      vehicleNumber: String(vehicleNumber || '').trim(),
      licenseNumber: String(licenseNumber || '').trim(),
      address: String(address || '').trim(),
      activeLocation: String(activeLocation || '').trim(),
      status: 'available',
      assignedOrdersCount: 0,
      completedToday: 0,
      failedToday: 0,
      codCollectedToday: 0,
      codDepositedToday: 0,
      currentBatchId: null,
      createdAt: timestamp
    };

    const batch = db.batch();
    batch.create(db.collection('users').doc(authUser.uid), profile);
    batch.create(db.collection('deliveryAgents').doc(authUser.uid), agent);
    await batch.commit();

    return { uid: authUser.uid, profile, agent };
  } catch (error) {
    if (authUser) {
      try {
        await getAuth().deleteUser(authUser.uid);
      } catch (cleanupError) {
        console.error('Failed to remove Auth account after rider provisioning error:', cleanupError);
      }
    }
    if (error instanceof HttpsError) throw error;
    if (error.code === 'auth/email-already-exists') {
      throw new HttpsError('already-exists', 'An account already exists for this email address.');
    }
    console.error('Delivery rider account provisioning failed:', error);
    throw new HttpsError('internal', 'Could not create the rider account. Please try again.');
  }
});

const getAssignedDeliveryBatch = async (batchId, agentUid) => {
  let batchRef = db.collection('deliveryBatches').doc(batchId);
  let batchSnapshot = await batchRef.get();
  if (!batchSnapshot.exists) {
    const match = await db.collection('deliveryBatches').where('id', '==', batchId).limit(1).get();
    if (!match.empty) {
      batchSnapshot = match.docs[0];
      batchRef = batchSnapshot.ref;
    }
  }
  if (!batchSnapshot.exists || batchSnapshot.data().agentId !== agentUid) {
    throw new HttpsError('permission-denied', 'This delivery batch is not assigned to your account.');
  }
  return { batchRef, batch: batchSnapshot.data() };
};

const requireDeliveryAgent = async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in as the assigned delivery agent.');
  const profileSnapshot = await db.collection('users').doc(request.auth.uid).get();
  const profile = profileSnapshot.exists ? profileSnapshot.data() : null;
  if (profile?.status !== 'active' || profile.role !== 'delivery_agent') {
    throw new HttpsError('permission-denied', 'Only an active delivery agent can use delivery OTPs.');
  }
  return {
    uid: request.auth.uid,
    name: profile.displayName || profile.name || profile.email || 'Delivery Agent',
    email: profile.email || '',
    role: 'delivery_agent'
  };
};

const getDeliveryOtpRef = (orderId) => {
  const otpDocumentId = crypto.createHash('sha256').update(String(orderId)).digest('hex');
  return db.collection('deliveryOtps').doc(otpDocumentId);
};

const normalizePhoneNumber = (value) => {
  const raw = String(value || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.startsWith('91') && digits.length === 12) return `+${digits}`;
  return `+${digits}`;
};

const getDeliveryPhoneProofRef = (uid, authTime) => {
  const proofId = crypto.createHash('sha256').update(`${uid}:${authTime}`).digest('hex');
  return db.collection('deliveryPhoneProofs').doc(proofId);
};

exports.markDeliveryStopReached = onCall(async (request) => {
  const actor = await requireDeliveryAgent(request);
  const agentUid = actor.uid;
  const batchId = String(request.data?.batchId || '').trim();
  const orderId = String(request.data?.orderId || '').trim();
  if (!batchId || !orderId) throw new HttpsError('invalid-argument', 'A batch and order are required.');
  const { batchRef } = await getAssignedDeliveryBatch(batchId, agentUid);
  await db.runTransaction(async (transaction) => {
    const orderRef = db.collection('orders').doc(orderId);
    const [snapshot, orderSnapshot] = await Promise.all([transaction.get(batchRef), transaction.get(orderRef)]);
    if (!snapshot.exists) throw new HttpsError('not-found', 'Delivery batch not found.');
    const batch = snapshot.data();
    const stops = Array.isArray(batch.stops) ? [...batch.stops] : [];
    const stopIndex = stops.findIndex((item) => String(item.orderId) === orderId);
    if (stopIndex < 0) throw new HttpsError('not-found', 'This order is not part of the assigned batch.');
    if (['delivered', 'failed'].includes(stops[stopIndex].status)) {
      throw new HttpsError('failed-precondition', 'This delivery stop is already finalized.');
    }
    stops[stopIndex] = { ...stops[stopIndex], status: 'reached', reachedAt: new Date().toISOString() };
    transaction.update(batchRef, { stops, status: 'in_transit', updatedAt: new Date() });
    if (orderSnapshot.exists) {
      const reachedAt = stops[stopIndex].reachedAt;
      const order = orderSnapshot.data();
      const timelineEntry = {
        status: 'reached',
        label: 'Delivery Stop Reached',
        timestamp: reachedAt,
        actor: actor.name,
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role
      };
      transaction.set(orderRef, { timeline: [...(order.timeline || []), timelineEntry], updatedAt: new Date(reachedAt) }, { merge: true });
      const historyRef = db.collection('orderStatusHistory').doc();
      transaction.create(historyRef, {
        orderId,
        oldStatus: order.status || 'out_for_delivery',
        newStatus: 'reached',
        reason: 'Delivery agent reached the delivery stop.',
        actor: actor.name,
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: new Date(reachedAt)
      });
    }
  });
  return { reached: true };
});

exports.markDeliveryStopFailed = onCall(async (request) => {
  const actor = await requireDeliveryAgent(request);
  const agentUid = actor.uid;
  const batchId = String(request.data?.batchId || '').trim();
  const orderId = String(request.data?.orderId || '').trim();
  const failureReason = String(request.data?.failureReason || 'Customer unavailable').trim();
  const failureNotes = String(request.data?.failureNotes || '').trim().slice(0, 1000);
  if (!batchId || !orderId) throw new HttpsError('invalid-argument', 'A batch and order are required.');
  const { batchRef } = await getAssignedDeliveryBatch(batchId, agentUid);
  const agentRef = db.collection('deliveryAgents').doc(agentUid);
  await db.runTransaction(async (transaction) => {
    const orderRef = db.collection('orders').doc(orderId);
    const [batchSnapshot, agentSnapshot, orderSnapshot] = await Promise.all([
      transaction.get(batchRef), transaction.get(agentRef), transaction.get(orderRef)
    ]);
    if (!batchSnapshot.exists) throw new HttpsError('not-found', 'Delivery batch not found.');
    const batch = batchSnapshot.data();
    const stops = Array.isArray(batch.stops) ? [...batch.stops] : [];
    const stopIndex = stops.findIndex((item) => String(item.orderId) === orderId);
    if (stopIndex < 0) throw new HttpsError('not-found', 'This order is not part of the assigned batch.');
    if (['delivered', 'failed'].includes(stops[stopIndex].status)) {
      throw new HttpsError('failed-precondition', 'This delivery stop is already finalized.');
    }

    const failedAt = new Date().toISOString();
    stops[stopIndex] = { ...stops[stopIndex], status: 'failed', failedAt, failureReason, failureNotes };
    const hasPending = stops.some((item) => item.status === 'pending' || item.status === 'reached');
    transaction.update(batchRef, {
      stops,
      status: hasPending ? 'in_transit' : 'completed',
      ...(!hasPending ? { completedAt: failedAt } : {}),
      updatedAt: new Date(failedAt)
    });
    if (agentSnapshot.exists) {
      const agent = agentSnapshot.data();
      transaction.update(agentRef, {
        failedToday: Number(agent.failedToday || 0) + 1,
        ...(!hasPending && agent.currentBatchId === batchId
          ? {
              status: 'available',
              currentBatchId: null,
              assignedOrdersCount: Math.max(0, Number(agent.assignedOrdersCount || 0) - Number(batch.totalOrders || stops.length))
            }
          : {}),
        updatedAt: new Date(failedAt)
      });
    }
    if (orderSnapshot.exists) {
      const order = orderSnapshot.data();
      const timelineEntry = {
        status: 'failed',
        label: 'Delivery Attempt Failed',
        timestamp: failedAt,
        reason: failureReason,
        failureNotes,
        actor: actor.name,
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role
      };
      transaction.set(orderRef, {
        failedAt,
        deliveryFailureReason: failureReason,
        timeline: [...(order.timeline || []), timelineEntry],
        updatedAt: new Date(failedAt)
      }, { merge: true });
      const historyRef = db.collection('orderStatusHistory').doc();
      transaction.create(historyRef, {
        orderId,
        oldStatus: order.status || 'out_for_delivery',
        newStatus: 'failed',
        reason: failureReason,
        failureNotes,
        actor: actor.name,
        actorUid: actor.uid,
        actorName: actor.name,
        actorEmail: actor.email,
        actorRole: actor.role,
        timestamp: new Date(failedAt)
      });
    }
  });
  return { failed: true };
});

exports.prepareDeliveryOtpChallenge = onCall(async (request) => {
  const actor = await requireDeliveryAgent(request);
  const agentUid = actor.uid;
  const batchId = String(request.data?.batchId || '').trim();
  const orderId = String(request.data?.orderId || '').trim();
  if (!batchId || !orderId) throw new HttpsError('invalid-argument', 'A batch and order are required.');

  const { batch } = await getAssignedDeliveryBatch(batchId, agentUid);
  const stop = (batch.stops || []).find((item) => String(item.orderId) === orderId);
  if (!stop) throw new HttpsError('not-found', 'This order is not part of the assigned batch.');
  if (['delivered', 'failed'].includes(stop.status)) {
    throw new HttpsError('failed-precondition', 'This delivery stop is already finalized.');
  }
  if (!stop.phone || String(stop.phone).replace(/\D/g, '').length < 10) {
    throw new HttpsError('failed-precondition', 'A valid customer phone number is required to send the delivery OTP.');
  }

  const now = Date.now();
  await getDeliveryOtpRef(orderId).set({
    batchId,
    orderId,
    agentUid,
    sentAtMs: now,
    expiresAtMs: now + 10 * 60_000,
    status: 'pending'
  });
  return { expiresInSeconds: 600 };
});
exports.verifyDeliveryOtp = onCall(async (request) => {
  const actor = await requireDeliveryAgent(request);
  const agentUid = actor.uid;
  const batchId = String(request.data?.batchId || '').trim();
  const orderId = String(request.data?.orderId || '').trim();
  const customerAuthToken = String(request.data?.customerAuthToken || '').trim();
  const codCollectedAmount = Number(request.data?.codCollectedAmount || 0);
  const codCollectionMethod = String(request.data?.codCollectionMethod || '').trim().toUpperCase();
  if (!batchId || !orderId || !customerAuthToken) {
    throw new HttpsError('invalid-argument', 'Confirm the customer phone OTP before completing this delivery.');
  }
  if (!Number.isFinite(codCollectedAmount) || codCollectedAmount < 0) {
    throw new HttpsError('invalid-argument', 'The COD collection amount is invalid.');
  }

  let customerIdentity;
  try {
    customerIdentity = await getAuth().verifyIdToken(customerAuthToken, true);
  } catch (error) {
    throw new HttpsError('permission-denied', 'Firebase could not verify the customer phone confirmation. Request a new OTP.');
  }
  const now = Date.now();
  const authTimeMs = Number(customerIdentity.auth_time || 0) * 1000;
  if (!customerIdentity.phone_number || now - authTimeMs > 5 * 60_000 || authTimeMs > now + 60_000) {
    throw new HttpsError('permission-denied', 'The customer phone confirmation has expired. Request a new OTP.');
  }

  const { batchRef } = await getAssignedDeliveryBatch(batchId, agentUid);
  const orderRef = db.collection('orders').doc(orderId);
  const agentRef = db.collection('deliveryAgents').doc(agentUid);
  const otpRef = getDeliveryOtpRef(orderId);
  const phoneProofRef = getDeliveryPhoneProofRef(customerIdentity.uid, customerIdentity.auth_time);
  const result = await db.runTransaction(async (transaction) => {
    const [batchSnapshot, orderSnapshot, otpSnapshot, phoneProofSnapshot, agentSnapshot] = await Promise.all([
      transaction.get(batchRef),
      transaction.get(orderRef),
      transaction.get(otpRef),
      transaction.get(phoneProofRef),
      transaction.get(agentRef)
    ]);
    if (!batchSnapshot.exists || !orderSnapshot.exists || !otpSnapshot.exists) {
      return { error: 'Send a new OTP before completing this delivery.' };
    }

    const batch = batchSnapshot.data();
    const stops = Array.isArray(batch.stops) ? [...batch.stops] : [];
    const stopIndex = stops.findIndex((item) => String(item.orderId) === orderId);
    const otpChallenge = otpSnapshot.data();
    if (stopIndex < 0 || otpChallenge.batchId !== batchId || otpChallenge.agentUid !== agentUid) {
      return { error: 'The phone confirmation does not belong to this assigned delivery.' };
    }
    if (stops[stopIndex].status === 'delivered') return { alreadyDelivered: true };
    if (stops[stopIndex].status === 'failed') return { error: 'This delivery stop has been marked failed.' };
    if (otpChallenge.status !== 'pending' || now > Number(otpChallenge.expiresAtMs || 0)) {
      return { error: 'This phone confirmation has expired. Send a new OTP to the customer.' };
    }
    if (phoneProofSnapshot.exists) {
      return { error: 'This customer phone confirmation has already been used. Request a new OTP.' };
    }

    const stop = stops[stopIndex];
    if (normalizePhoneNumber(customerIdentity.phone_number) !== normalizePhoneNumber(stop.phone)) {
      return { error: 'The verified phone number does not match this order’s customer phone.' };
    }
    if (stop.paymentMethod === 'COD' && codCollectedAmount <= 0) {
      return { error: 'Enter the COD amount collected before completing this delivery.' };
    }
    if (stop.paymentMethod === 'COD' && !['CASH', 'UPI'].includes(codCollectionMethod)) {
      return { error: 'Select Cash or UPI for this COD collection.' };
    }
    if (stop.paymentMethod !== 'COD' && codCollectionMethod) {
      return { error: 'Collection method is only applicable to COD orders.' };
    }

    const deliveredAt = new Date(now).toISOString();
    const updatedStop = {
      ...stop,
      status: 'delivered',
      deliveredAt,
      otpVerified: true,
      ...(stop.paymentMethod === 'COD' ? {
        codAmountCollected: codCollectedAmount,
        codCollectionMethod
      } : {}),
      ...(request.data?.proofPhotoUrl ? { proofPhotoUrl: String(request.data.proofPhotoUrl) } : {})
    };
    stops[stopIndex] = updatedStop;
    const orderSnapshotData = orderSnapshot.data();
    const codIsCash = stop.paymentMethod === 'COD' && codCollectionMethod === 'CASH';
    const codIsUpi = stop.paymentMethod === 'COD' && codCollectionMethod === 'UPI';
    const deliveredTimelineEntry = {
      status: 'delivered',
      label: 'Delivered to Customer',
      timestamp: deliveredAt,
      actor: actor.name,
      actorUid: actor.uid,
      actorName: actor.name,
      actorEmail: actor.email,
      actorRole: actor.role,
      otpVerified: true,
      ...(stop.paymentMethod === 'COD' ? {
        codCollectionMethod,
        codCollectedAmount,
        codCashCollected: codIsCash ? codCollectedAmount : 0,
        codUpiCollected: codIsUpi ? codCollectedAmount : 0
      } : {})
    };

    const hasPending = stops.some((item) => item.status === 'pending' || item.status === 'reached');
    const totalCodCollected = Number(batch.totalCodCollected || 0) +
      (codIsCash ? codCollectedAmount : 0);
    const totalCodUpiCollected = Number(batch.totalCodUpiCollected || 0) +
      (codIsUpi ? codCollectedAmount : 0);
    transaction.update(batchRef, {
      stops,
      status: hasPending ? 'in_transit' : 'completed',
      ...(!hasPending ? { completedAt: deliveredAt } : {}),
      totalCodCollected,
      totalCodUpiCollected,
      updatedAt: new Date(now)
    });
    transaction.set(orderRef, {
      status: 'delivered',
      deliveredAt,
      deliveryOtpVerified: true,
      timeline: [...(orderSnapshotData.timeline || []), deliveredTimelineEntry],
      ...(stop.paymentMethod === 'COD' ? {
        codAmountCollected: codCollectedAmount,
        codCollected: codCollectedAmount,
        codCollectionMethod,
        codCashCollected: codIsCash ? codCollectedAmount : 0,
        codUpiCollected: codIsUpi ? codCollectedAmount : 0,
        paymentStatus: codCollectedAmount >= Number(stop.codAmount || orderSnapshotData.totalAmount || codCollectedAmount)
          ? 'paid'
          : 'partial',
        amountPaid: codCollectedAmount,
        balanceDue: Math.max(
          0,
          Number(stop.codAmount || orderSnapshotData.totalAmount || codCollectedAmount) - codCollectedAmount
        )
      } : {}),
      ...(request.data?.proofPhotoUrl ? { proofOfDeliveryUrl: String(request.data.proofPhotoUrl) } : {}),
      updatedAt: new Date(now)
    }, { merge: true });
    const deliveredHistoryRef = db.collection('orderStatusHistory').doc();
    transaction.create(deliveredHistoryRef, {
      orderId,
      oldStatus: orderSnapshotData.status || 'out_for_delivery',
      newStatus: 'delivered',
      reason: 'Customer phone confirmation verified; delivery completed.',
      actor: actor.name,
      actorUid: actor.uid,
      actorName: actor.name,
      actorEmail: actor.email,
      actorRole: actor.role,
      otpVerified: true,
      ...(stop.paymentMethod === 'COD' ? {
        codCollectionMethod,
        codCollectedAmount,
        codCashCollected: codIsCash ? codCollectedAmount : 0,
        codUpiCollected: codIsUpi ? codCollectedAmount : 0
      } : {}),
      timestamp: new Date(deliveredAt)
    });
    transaction.update(otpRef, { status: 'used', usedAtMs: now });
    transaction.create(phoneProofRef, {
      orderId,
      batchId,
      deliveryAgentUid: agentUid,
      customerUid: customerIdentity.uid,
      authTime: customerIdentity.auth_time,
      usedAtMs: now
    });
    if (agentSnapshot.exists) {
      const agent = agentSnapshot.data();
      transaction.update(agentRef, {
        completedToday: Number(agent.completedToday || 0) + 1,
        ...(stop.paymentMethod === 'COD'
        ? {
            codCollectedToday: Number(agent.codCollectedToday || 0) + (codIsCash ? codCollectedAmount : 0),
            codUpiCollectedToday: Number(agent.codUpiCollectedToday || 0) + (codIsUpi ? codCollectedAmount : 0)
          }
          : {}),
        ...(hasPending || agent.currentBatchId !== batchId
          ? {}
          : {
              status: 'available',
              currentBatchId: null,
              assignedOrdersCount: Math.max(0, Number(agent.assignedOrdersCount || 0) - Number(batch.totalOrders || stops.length))
            }),
        updatedAt: new Date(now)
      });
    }
    return { delivered: true };
  });

  if (result.error) throw new HttpsError('failed-precondition', result.error);
  return result;
});
exports.syncStaffRoleClaims = onDocumentWritten('users/{userId}', async (event) => {
  await syncClaimsFromProfile(event.params.userId);
});

const normalizeOrderStatus = (status) => String(status || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const toPositiveQuantity = (value) => {
  const quantity = Number(value);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
};

exports.syncOrderInventory = onDocumentWritten(
  { document: 'orders/{orderId}', retry: true },
  async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after) return;

    const wasCancelled = normalizeOrderStatus(before?.status) === 'cancelled';
    const isCancelled = normalizeOrderStatus(after.status) === 'cancelled';
    const isNewOrder = !before;
    if ((!isNewOrder && (wasCancelled || !isCancelled)) || (isNewOrder && isCancelled)) return;

    const orderRef = event.data.after.ref;
    const orderId = event.params.orderId;

    await db.runTransaction(async (transaction) => {
      const orderSnapshot = await transaction.get(orderRef);
      if (!orderSnapshot.exists) return;

      const order = orderSnapshot.data();
      const orderIsCancelled = normalizeOrderStatus(order.status) === 'cancelled';
      const isManualOrder = order.orderSource === 'manual';
      const shouldDeduct = !isManualOrder &&
        isNewOrder &&
        !orderIsCancelled &&
        !order.inventoryStockDeductedAt;
      const shouldRestore = !isNewOrder &&
        !isManualOrder &&
        isCancelled &&
        orderIsCancelled &&
        Boolean(order.inventoryStockDeductedAt) &&
        !order.inventoryStockRestoredAt;
      if (!shouldDeduct && !shouldRestore) return;

      const items = Array.isArray(order.items)
        ? [...order.items]
        : Array.isArray(order.cartItems)
          ? [...order.cartItems]
          : [];
      const stockDeductions = { ...(order.inventoryStockDeductions || {}) };
      const productSnapshots = await transaction.get(db.collection('products'));
      const productsById = new Map(productSnapshots.docs.map((snapshot) => [snapshot.id, {
        id: snapshot.id,
        ref: snapshot.ref,
        data: snapshot.data()
      }]));
      const productsBySku = new Map();
      const addProductSkus = (product) => {
        for (const variant of product.data.variants || product.data.options || []) {
          const sku = variant.sku || variant.barcode;
          if (sku) productsBySku.set(String(sku).trim().toLowerCase(), product);
        }
        if (product.data.sku || product.data.barcode) {
          productsBySku.set(String(product.data.sku || product.data.barcode).trim().toLowerCase(), product);
        }
      };
      for (const product of productsById.values()) {
        addProductSkus(product);
      }

      const hasUnmatchedProduct = items.some((item) => {
        const productId = item?.productId || item?.productID || item?.productDocId || item?.product?.id;
        const sku = String(item?.sku || item?.barcode || '').trim().toLowerCase();
        return !(productId && productsById.has(String(productId))) && !(sku && productsBySku.has(sku));
      });
      if (hasUnmatchedProduct) {
        const nestedProducts = await transaction.get(db.collectionGroup('items'));
        nestedProducts.forEach((snapshot) => {
          const path = snapshot.ref.path.split('/');
          if (path.length !== 4 || path[0] !== 'products' || path[2] !== 'items' || productsById.has(snapshot.id)) return;
          const data = snapshot.data();
          const product = {
            id: snapshot.id,
            ref: db.collection('products').doc(snapshot.id),
            mirrorRef: snapshot.ref,
            data: { ...data, categoryName: data.categoryName || data.category || path[1] }
          };
          productsById.set(product.id, product);
          addProductSkus(product);
        });
      }

      const stockUpdates = new Map();
      const productUpdates = new Map();
      const errors = [];
      const movementWrites = [];

      items.forEach((item, index) => {
        const itemData = item || {};
        const previousDeduction = stockDeductions[String(index)] || {};
        const explicitProductId = previousDeduction.productId ||
          itemData.productId ||
          itemData.productID ||
          itemData.productDocId ||
          itemData.product?.id ||
          (productsById.has(String(itemData.id)) ? itemData.id : null);
        const sku = String(previousDeduction.sku || itemData.sku || itemData.barcode || '').trim().toLowerCase();
        const product = (explicitProductId && productsById.get(String(explicitProductId))) ||
          (sku && productsBySku.get(sku));
        if (!product) {
          errors.push(`Item ${itemData.productName || itemData.name || index + 1}: product not found`);
          if (shouldDeduct) itemData.inventoryDeductedQuantity = 0;
          return;
        }

        let productUpdate = productUpdates.get(product.id);
        if (!productUpdate) {
          const variantsField = Array.isArray(product.data.variants) && product.data.variants.length > 0
            ? 'variants'
            : Array.isArray(product.data.options) && product.data.options.length > 0
              ? 'options'
              : null;
          productUpdate = {
            product,
            variantsField,
            variants: variantsField ? [...product.data[variantsField]] : []
          };
          productUpdates.set(product.id, productUpdate);
        }
        const variants = productUpdate.variants;
        const requestedVariantId = previousDeduction.variantId ||
          itemData.variantId ||
          itemData.productVariantId ||
          itemData.variant?.id;
        const requestedVariantName = String(
          previousDeduction.variantName ||
          itemData.variantName ||
          itemData.packSize ||
          itemData.weight ||
          itemData.unit ||
          ''
        ).trim().toLowerCase();
        const requestedVariantSku = String(previousDeduction.sku || itemData.sku || itemData.barcode || '').trim().toLowerCase();
        let variantIndex = variants.findIndex((variant) =>
          (requestedVariantId && String(variant.id) === String(requestedVariantId)) ||
          (requestedVariantSku && [variant.sku, variant.barcode]
            .some((value) => value && String(value).trim().toLowerCase() === requestedVariantSku)) ||
          (requestedVariantName && [variant.name, variant.unit, variant.weight]
            .some((value) => value && String(value).trim().toLowerCase() === requestedVariantName))
        );
        if (variantIndex === -1 && variants.length === 1) variantIndex = 0;
        if (variants.length > 0 && variantIndex === -1) {
          errors.push(`Item ${itemData.productName || itemData.name || index + 1}: variant not found`);
          if (shouldDeduct) itemData.inventoryDeductedQuantity = 0;
          return;
        }

        const variant = variantIndex === -1 ? null : variants[variantIndex];
        const variantId = String(variant?.id || product.id);
        const variantName = String(variant?.name || product.data.unit || '');
        const stockKey = `${product.id}/${variantId}`;
        let update = stockUpdates.get(stockKey);
        if (!update) {
          const currentStock = Number(variant?.stock ?? product.data.stock ?? 0);
          update = {
            product,
            productUpdate,
            variantIndex,
            variantId,
            variantName,
            sku: variant?.sku || itemData.sku || product.data.sku || '',
            stock: Number.isFinite(currentStock) ? Math.max(0, currentStock) : 0
          };
          stockUpdates.set(stockKey, update);
        }

        const requestedQuantity = toPositiveQuantity(itemData.quantity ?? itemData.qty ?? 1);
        const changedQuantity = shouldDeduct
          ? -Math.min(update.stock, requestedQuantity)
          : toPositiveQuantity(previousDeduction.quantity ?? itemData.inventoryDeductedQuantity);
        if (shouldDeduct && Math.abs(changedQuantity) < requestedQuantity) {
          errors.push(`Item ${itemData.productName || itemData.name || index + 1}: insufficient stock`);
        }
        if (shouldDeduct) {
          itemData.inventoryDeductedQuantity = Math.abs(changedQuantity);
          stockDeductions[String(index)] = {
            productId: product.id,
            variantId: update.variantId,
            variantName: update.variantName,
            sku: update.sku,
            quantity: Math.abs(changedQuantity)
          };
        }
        update.stock += changedQuantity;
        movementWrites.push({
          index,
          product: update.product,
          variantId: update.variantId,
          variantName: update.variantName,
          sku: update.sku,
          previousQuantity: update.stock - changedQuantity,
          changedQuantity
        });
      });

      for (const update of stockUpdates.values()) {
        if (update.productUpdate.variantsField) {
          update.productUpdate.variants[update.variantIndex] = {
            ...update.productUpdate.variants[update.variantIndex],
            stock: update.stock
          };
        }
      }

      const productWrites = Array.from(productUpdates.values()).map((update) => {
        const primaryVariantStock = Number(update.variants[0]?.stock);
        const defaultStock = stockUpdates.get(`${update.product.id}/${update.product.id}`)?.stock;
        return {
          ...update,
          productData: {
            ...(update.variantsField ? { [update.variantsField]: update.variants } : {}),
            stock: update.variantsField
              ? (Number.isFinite(primaryVariantStock) ? primaryVariantStock : Number(update.product.data.stock ?? 0))
              : defaultStock ?? Number(update.product.data.stock ?? 0),
            updatedAt: new Date().toISOString()
          },
          categoryRef: update.product.mirrorRef || (() => {
            const categoryPath = update.product.data.categoryName ||
              update.product.data.categoryId ||
              update.product.data.category;
            return categoryPath ? db.doc(`products/${categoryPath}/items/${update.product.id}`) : null;
          })()
        };
      });
      const categorySnapshots = await Promise.all(
        productWrites.map(({ categoryRef }) => categoryRef ? transaction.get(categoryRef) : Promise.resolve(null))
      );

      productWrites.forEach((write, index) => {
        transaction.set(write.product.ref, write.productData, { merge: true });
        if (write.categoryRef && categorySnapshots[index]?.exists) {
          transaction.set(write.categoryRef, write.productData, { merge: true });
        }
      });

      for (const movement of movementWrites) {
        if (movement.changedQuantity === 0) continue;
        const movementId = `${orderId}_${movement.index}_${shouldDeduct ? 'sale' : 'sale-reversal'}`;
        transaction.set(db.collection('stockMovements').doc(movementId), {
          orderId,
          productId: movement.product.id,
          productName: movement.product.data.name || movement.product.data.productName || 'Grocery Item',
          variantId: movement.variantId,
          variantName: movement.variantName,
          sku: movement.sku,
          previousQuantity: movement.previousQuantity,
          changedQuantity: movement.changedQuantity,
          newQuantity: movement.previousQuantity + movement.changedQuantity,
          movementType: shouldDeduct ? 'Sale' : 'Sale Reversal',
          reason: shouldDeduct
            ? `Stock deducted for order ${order.orderNumber || orderId}`
            : `Stock restored after cancellation of order ${order.orderNumber || orderId}`,
          createdAt: new Date().toISOString(),
          source: 'order'
        });
      }

      const updatedOrder = {
        ...(Array.isArray(order.items) || !Array.isArray(order.cartItems) ? { items } : { cartItems: items }),
        inventoryStockStatus: errors.length ? 'needs_review' : shouldDeduct ? 'deducted' : 'restored',
        inventoryStockDeductions: stockDeductions,
        inventoryStockErrors: errors,
        inventoryStockUpdatedAt: new Date().toISOString(),
        ...(shouldDeduct ? { inventoryStockDeductedAt: new Date().toISOString() } : {}),
        ...(shouldRestore ? { inventoryStockRestoredAt: new Date().toISOString() } : {})
      };
      transaction.set(orderRef, updatedOrder, { merge: true });

      if (errors.length) {
        console.error(`Inventory sync needs review for order ${orderId}: ${errors.join('; ')}`);
      }
    });
  }
);

exports.syncMyStaffRoleClaims = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in before synchronizing staff access.');
  }

  return syncClaimsFromProfile(request.auth.uid);
});

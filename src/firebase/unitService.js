import { collection, doc, getDocs, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './config';
import { COLLECTIONS } from './collections';
import { logActivity } from './auditLogger';

const LOCAL_STORAGE_KEY = 'grocery_admin_units_v1';

export const DEFAULT_UNITS = [
  { id: 'unit-gram', name: 'Gram', symbol: 'g', quickAddSizes: [100, 250, 500], isActive: true },
  { id: 'unit-kilogram', name: 'Kilogram', symbol: 'kg', quickAddSizes: [1, 2, 5], isActive: true },
  { id: 'unit-milliliter', name: 'Milliliter', symbol: 'ml', quickAddSizes: [100, 250, 500], isActive: true },
  { id: 'unit-liter', name: 'Litre', symbol: 'L', quickAddSizes: [1, 2, 5], isActive: true },
  { id: 'unit-piece', name: 'Piece', symbol: 'pcs', quickAddSizes: [1, 2, 5], isActive: true },
  { id: 'unit-pack', name: 'Pack', symbol: 'pack', quickAddSizes: [1, 2, 5], isActive: true }
];

const getStoredUnits = () => {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (error) {
    console.warn('[Storage] Failed to read units:', error);
    return [];
  }
};

const saveStoredUnits = (units) => {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(units));
  } catch (error) {
    console.warn('[Storage] Failed to cache units:', error);
  }
};

const sortUnits = (units) => [...units].sort((a, b) => a.name.localeCompare(b.name));

export const getAllUnits = async () => {
  if (!isFirebaseConfigured) {
    const stored = getStoredUnits();
    return sortUnits(stored.length ? stored : DEFAULT_UNITS);
  }

  try {
    const snapshot = await getDocs(collection(db, COLLECTIONS.UNITS));
    if (snapshot.empty) {
      await Promise.all(DEFAULT_UNITS.map((unit) =>
        setDoc(doc(db, COLLECTIONS.UNITS, unit.id), {
          ...unit,
          serverTimestamp: serverTimestamp()
        })
      ));
      saveStoredUnits(DEFAULT_UNITS);
      return sortUnits(DEFAULT_UNITS);
    }

    const unitsById = new Map(DEFAULT_UNITS.map((unit) => [unit.id, unit]));
    snapshot.docs.forEach((unitDoc) => {
      unitsById.set(unitDoc.id, { id: unitDoc.id, ...unitDoc.data() });
    });
    const units = Array.from(unitsById.values());
    saveStoredUnits(units);
    return sortUnits(units);
  } catch (error) {
    console.warn('[Firestore] Failed to load units; using cached defaults:', error);
    const stored = getStoredUnits();
    return sortUnits(stored.length ? stored : DEFAULT_UNITS);
  }
};

export const createUnit = async (unitData, user) => {
  const id = `unit-${Date.now().toString(36)}`;
  const record = {
    ...unitData,
    id,
    isActive: true,
    createdAt: new Date().toISOString()
  };

  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.UNITS, id), {
        ...record,
        serverTimestamp: serverTimestamp()
      });
    } catch (error) {
      console.error('[Firestore] Unit creation failed:', error);
      throw error;
    }
  }

  const storedUnits = getStoredUnits();
  const existingUnits = storedUnits.length ? storedUnits : DEFAULT_UNITS;
  saveStoredUnits([...existingUnits.filter((unit) => unit.id !== id), record]);
  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'CREATE_UNIT',
    module: 'Units',
    targetId: id,
    targetType: 'unit',
    reason: `Added unit ${record.name} (${record.symbol})`
  });
  return record;
};

export const updateUnit = async (id, unitData, user) => {
  const existingUnits = await getAllUnits();
  const existing = existingUnits.find((unit) => unit.id === id) || {};
  const record = { ...existing, ...unitData, id, updatedAt: new Date().toISOString() };

  if (isFirebaseConfigured) {
    try {
      await setDoc(doc(db, COLLECTIONS.UNITS, id), {
        ...record,
        serverTimestamp: serverTimestamp()
      }, { merge: true });
    } catch (error) {
      console.error('[Firestore] Unit update failed:', error);
      throw error;
    }
  }

  saveStoredUnits([...existingUnits.filter((unit) => unit.id !== id), record]);
  await logActivity({
    userId: user?.uid,
    userEmail: user?.email,
    userRole: user?.role,
    action: 'UPDATE_UNIT',
    module: 'Units',
    targetId: id,
    targetType: 'unit',
    reason: `Updated unit ${record.name} (${record.symbol})`
  });
  return record;
};

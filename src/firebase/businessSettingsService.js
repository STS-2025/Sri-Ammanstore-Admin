import { doc, getDoc } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './config';
import { COLLECTIONS } from './collections';

export const BUSINESS_SETTINGS_STORAGE_KEY = 'grocery_admin_business_settings_v5';
const SETTINGS_DOCUMENT_ID = 'businessSettings';
const SETTINGS_UPDATED_EVENT = 'business-settings-updated';

export const readCachedBusinessSettings = () => {
  try {
    return JSON.parse(localStorage.getItem(BUSINESS_SETTINGS_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
};

export const getBusinessSettings = async () => {
  const cachedSettings = readCachedBusinessSettings();
  if (!isFirebaseConfigured) return cachedSettings;

  try {
    const snapshot = await getDoc(doc(db, COLLECTIONS.BUSINESS_SETTINGS, SETTINGS_DOCUMENT_ID));
    if (!snapshot.exists()) return cachedSettings;

    const settings = { ...cachedSettings, ...snapshot.data() };
    localStorage.setItem(BUSINESS_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    return settings;
  } catch (error) {
    console.warn('[BusinessSettings] Could not load Firestore settings; using cached settings:', error);
    return cachedSettings;
  }
};

export const notifyBusinessSettingsUpdated = (settings) => {
  localStorage.setItem(BUSINESS_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: settings }));
  }
};

export const BUSINESS_SETTINGS_UPDATED_EVENT = SETTINGS_UPDATED_EVENT;

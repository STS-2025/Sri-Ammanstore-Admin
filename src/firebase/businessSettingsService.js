import { doc, getDoc } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './config';
import { COLLECTIONS } from './collections';

export const BUSINESS_SETTINGS_STORAGE_KEY = 'grocery_admin_business_settings_v5';
const SETTINGS_DOCUMENT_ID = 'businessSettings';
const SETTINGS_UPDATED_EVENT = 'business-settings-updated';

// The store pin shown in Google Maps as F85M+HXR, Kasipalayam, Tamil Nadu.
export const DEFAULT_STORE_LOCATION = Object.freeze({
  storeAddress: 'F85M+HXR, Kasipalayam, Tadapalli, Tamil Nadu 638454, India',
  storeLatitude: 11.458984375,
  storeLongitude: 77.3349125
});

export const normalizeBusinessSettings = (settings = {}) => {
  const latitude = Number(settings.storeLatitude);
  const longitude = Number(settings.storeLongitude);
  const hasCoordinates = settings.storeLatitude !== '' && settings.storeLatitude != null &&
    settings.storeLongitude !== '' && settings.storeLongitude != null &&
    Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
    Number.isFinite(longitude) && longitude >= -180 && longitude <= 180 &&
    !(latitude === 0 && longitude === 0);
  const address = String(settings.storeAddress || '');
  const isOldCoimbatoreFallback = Math.abs(latitude - 11.017) < 0.000001 &&
    Math.abs(longitude - 76.966) < 0.000001 &&
    /kasipalayam|tadapalli|638454|gobichettipalayam/i.test(address);

  return {
    ...DEFAULT_STORE_LOCATION,
    ...settings,
    ...(!hasCoordinates || isOldCoimbatoreFallback ? {
      storeLatitude: DEFAULT_STORE_LOCATION.storeLatitude,
      storeLongitude: DEFAULT_STORE_LOCATION.storeLongitude
    } : {}),
    storeAddress: settings.storeAddress || DEFAULT_STORE_LOCATION.storeAddress
  };
};

export const readCachedBusinessSettings = () => {
  try {
    return normalizeBusinessSettings(JSON.parse(localStorage.getItem(BUSINESS_SETTINGS_STORAGE_KEY) || '{}'));
  } catch {
    return normalizeBusinessSettings();
  }
};

export const getBusinessSettings = async () => {
  const cachedSettings = readCachedBusinessSettings();
  if (!isFirebaseConfigured) return cachedSettings;

  try {
    const snapshot = await getDoc(doc(db, COLLECTIONS.BUSINESS_SETTINGS, SETTINGS_DOCUMENT_ID));
    if (!snapshot.exists()) return cachedSettings;

    const settings = normalizeBusinessSettings({ ...cachedSettings, ...snapshot.data() });
    localStorage.setItem(BUSINESS_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    return settings;
  } catch (error) {
    console.warn('[BusinessSettings] Could not load Firestore settings; using cached settings:', error);
    return cachedSettings;
  }
};

export const notifyBusinessSettingsUpdated = (settings) => {
  const normalizedSettings = normalizeBusinessSettings(settings);
  localStorage.setItem(BUSINESS_SETTINGS_STORAGE_KEY, JSON.stringify(normalizedSettings));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: normalizedSettings }));
  }
};

export const BUSINESS_SETTINGS_UPDATED_EVENT = SETTINGS_UPDATED_EVENT;

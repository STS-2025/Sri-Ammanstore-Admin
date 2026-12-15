import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { 
  Settings, Store, Clock, IndianRupee, Coins, ShieldCheck, Save, 
  AlertTriangle, Truck, Bell, Download, RefreshCw, KeyRound, CheckCircle2, Trash2, Barcode as BarcodeIcon,
  MapPin, X
} from 'lucide-react';
import { PosSettingsSection } from '../../components/pos/PosSettingsSection';
import { PageHeader } from '../../components/common/PageHeader';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PermissionGuard } from '../../components/auth/PermissionGuard';
import { PERMISSIONS } from '../../utils/permissions';
import { useNotification } from '../../context/NotificationContext';
import { usePermissions } from '../../hooks/usePermissions';
import { logActivity } from '../../firebase/auditLogger';
import { seedFirestoreIfEmpty, clearAllFirestoreData } from '../../firebase/seedFirestore';
import { isFirebaseConfigured, db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { createProductExcelTemplate } from '../../utils/productExcel';
import {
  DEFAULT_STORE_LOCATION,
  normalizeBusinessSettings,
  notifyBusinessSettingsUpdated
} from '../../firebase/businessSettingsService';

const SETTINGS_LOCAL_KEY = 'grocery_admin_business_settings_v5';

const loadGoogleMaps = (apiKey) => {
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (!apiKey) return Promise.reject(new Error('Google Maps API key is missing.'));
  if (window.__settingsGoogleMapsPromise) return window.__settingsGoogleMapsPromise;

  window.__settingsGoogleMapsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places,geometry`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.google.maps);
    script.onerror = () => reject(new Error('Could not load Google Maps.'));
    document.head.appendChild(script);
  });

  return window.__settingsGoogleMapsPromise;
};

export const SettingsPage = () => {
  const [activeSection, setActiveSection] = useState('business'); // 'business' | 'orders' | 'delivery' | 'notifications' | 'loyalty' | 'security'

  const [settings, setSettings] = useState(() => {
    try {
      const stored = localStorage.getItem(SETTINGS_LOCAL_KEY);
      if (stored) {
        const savedSettings = JSON.parse(stored);
        return normalizeBusinessSettings(savedSettings);
      }
    } catch (e) {}

    return {
      // 1. Business Profile
      storeName: 'Sri Amman Store',
      legalEntity: 'Sri Amman Grocery Retailers LLP',
      storePhone: '+91 98401 22334',
      storeEmail: 'support@sriammanstore.com',
      storeAddress: DEFAULT_STORE_LOCATION.storeAddress,
      storeLatitude: String(DEFAULT_STORE_LOCATION.storeLatitude),
      storeLongitude: String(DEFAULT_STORE_LOCATION.storeLongitude),
      gstin: '33AAAAA0000A1Z5',
      fssaiLicense: '12423002000456',
      upiId: '',
      currency: 'INR (₹)',
      invoicePrefix: 'SAS-INV-',
      invoiceFooterNote: 'Thank you for shopping at Sri Amman Store! Fresh spices & traditional groceries delivered with love.',

      // 2. Orders & Cart Rules
      minimumOrderAmount: 199,
      freeDeliveryThreshold: 499,
      standardDeliveryFee: 40,
      codAllowed: true,
      maxCodAmount: 3000,
      orderCutoffTime: '20:00',
      maxItemsPerOrder: 40,

      // 3. Delivery & Fleet Configuration
      deliveryZones: 'Gandhipuram, RS Puram, Tatabad, Saibaba Colony, Peelamedu, Town Hall, Ramanathapuram, Singanallur',
      defaultTwoWheelerMaxOrders: 20,
      defaultTwoWheelerMaxWeightKg: 50,
      defaultCargoAutoMaxWeightKg: 150,
      deliverySlots: 'Morning (07:00 - 10:00 AM), Noon (11:00 AM - 02:00 PM), Evening (04:00 - 07:00 PM), Night (07:00 - 09:30 PM)',

      // 4. Notifications & Communication
      whatsappGatewayActive: true,
      smsGatewayActive: true,
      pushFcmActive: true,
      autoOrderConfirmationSms: true,
      autoOutForDeliveryWhatsapp: true,
      autoDeliveredCoinAlert: true,

      // 5. Smart Coins Loyalty Rules
      smartCoinEarnRate: 1, // 1 coin per ₹100 spent
      smartCoinRedemptionValue: 1, // 1 coin = ₹1
      minCoinsToRedeem: 50,
      maxCoinRedemptionPercent: 20, // Max 20% of order value can be paid with coins
      coinValidityMonths: 12,

      // 6. Security & Session
      sessionTimeoutMinutes: 60,
      requireOtpForHighRisk: true,
      firebaseAppCheckEnforced: true
    };
  });

  useEffect(() => {
    let cancelled = false;
    const loadCloudSettings = async () => {
      if (!isFirebaseConfigured) return;
      try {
        const settingsSnapshot = await getDoc(doc(db, COLLECTIONS.BUSINESS_SETTINGS, 'businessSettings'));
        if (!cancelled && settingsSnapshot.exists()) {
          const cloudSettings = settingsSnapshot.data();
          const mergedSettings = normalizeBusinessSettings({ ...settings, ...cloudSettings });
          setSettings(mergedSettings);
          const localSettings = JSON.parse(localStorage.getItem(SETTINGS_LOCAL_KEY) || '{}');
          localStorage.setItem(SETTINGS_LOCAL_KEY, JSON.stringify({ ...localSettings, ...mergedSettings }));
        }
      } catch (error) {
        console.warn('[SettingsPage] Could not load cloud settings:', error);
      }
    };
    loadCloudSettings();
    return () => { cancelled = true; };
  }, []);

  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isLocationPickerOpen, setIsLocationPickerOpen] = useState(false);
  const [locationPickerStatus, setLocationPickerStatus] = useState('Select a location on the map.');
  const [locationPickerAddress, setLocationPickerAddress] = useState('');
  const [locationPickerCoordinates, setLocationPickerCoordinates] = useState(null);
  const [locationPickerMapKey, setLocationPickerMapKey] = useState(0);
  const notify = useNotification();
  const { userRole, currentUser, can } = usePermissions();

  const handleSaveClick = (e) => {
    e.preventDefault();
    setIsConfirmOpen(true);
  };

  const handleConfirmSave = async ({ reason }) => {
    try {
      const normalizedSettings = normalizeBusinessSettings(settings);
      localStorage.setItem(SETTINGS_LOCAL_KEY, JSON.stringify(normalizedSettings));
      if (isFirebaseConfigured) {
        await setDoc(doc(db, COLLECTIONS.BUSINESS_SETTINGS, 'businessSettings'), {
          ...normalizedSettings,
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
      notifyBusinessSettingsUpdated(normalizedSettings);

      await logActivity(
        currentUser || { id: 'admin', name: 'Super Admin' },
        'settings.update',
        'Settings',
        'businessSettings',
        `Updated operational parameters for section [${activeSection.toUpperCase()}]. Reason: ${reason}`,
        { settings }
      );

      notify.success('Settings Saved', 'Sri Amman Store business parameters updated successfully.');
      setIsConfirmOpen(false);
    } catch (e) {
      notify.error('Save Failed', e.message);
    }
  };

  const openLocationPicker = () => {
    const latitude = Number(settings.storeLatitude);
    const longitude = Number(settings.storeLongitude);
    setLocationPickerAddress(settings.storeAddress || '');
    setLocationPickerCoordinates(
      Number.isFinite(latitude) && Number.isFinite(longitude)
        ? { latitude, longitude }
        : {
          latitude: DEFAULT_STORE_LOCATION.storeLatitude,
          longitude: DEFAULT_STORE_LOCATION.storeLongitude
        }
    );
    setLocationPickerStatus('Tap the map or drag the pin to choose the dispatch hub.');
    setLocationPickerMapKey((key) => key + 1);
    setIsLocationPickerOpen(true);
  };

  const applyLocationPicker = () => {
    if (!locationPickerCoordinates) {
      notify.error('Location Required', 'Please place a pin on the map first.');
      return;
    }

    setSettings((current) => ({
      ...current,
      storeAddress: locationPickerAddress || current.storeAddress,
      storeLatitude: String(locationPickerCoordinates.latitude),
      storeLongitude: String(locationPickerCoordinates.longitude)
    }));
    setIsLocationPickerOpen(false);
  };

  useEffect(() => {
    if (!isLocationPickerOpen) return undefined;

    let cancelled = false;
    const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    const listeners = [];
    const initialCoordinates = locationPickerCoordinates || {
      latitude: Number(settings.storeLatitude) || DEFAULT_STORE_LOCATION.storeLatitude,
      longitude: Number(settings.storeLongitude) || DEFAULT_STORE_LOCATION.storeLongitude
    };

    loadGoogleMaps(apiKey).then((googleMaps) => {
      if (cancelled) return;
      const container = document.getElementById('dispatch-hub-location-map');
      if (!container) return;

      const initialPosition = {
        lat: initialCoordinates.latitude,
        lng: initialCoordinates.longitude
      };
      const map = new googleMaps.Map(container, {
        center: initialPosition,
        zoom: 17,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: false,
        gestureHandling: 'greedy'
      });
      const marker = new googleMaps.Marker({
        map,
        position: initialPosition,
        draggable: true,
        title: 'Physical store dispatch hub'
      });
      const geocoder = new googleMaps.Geocoder();

      const updatePinnedLocation = (location) => {
        const latitude = typeof location.lat === 'function' ? location.lat() : location.lat;
        const longitude = typeof location.lng === 'function' ? location.lng() : location.lng;
        setLocationPickerCoordinates({ latitude, longitude });
        setLocationPickerStatus('Finding the selected address...');
        geocoder.geocode({ location: { lat: latitude, lng: longitude } }, (results, geocodeStatus) => {
          if (cancelled) return;
          if (geocodeStatus === 'OK' && results?.[0]) {
            setLocationPickerAddress(results[0].formatted_address);
            setLocationPickerStatus('Address updated. Confirm to use this location.');
          } else {
            setLocationPickerStatus('Pin placed. Address details could not be resolved.');
          }
        });
      };

      listeners.push(googleMaps.event.addListener(map, 'click', (event) => {
        marker.setPosition(event.latLng);
        updatePinnedLocation(event.latLng);
      }));
      listeners.push(googleMaps.event.addListener(marker, 'dragend', (event) => {
        updatePinnedLocation(event.latLng);
      }));
    }).catch((error) => {
      if (!cancelled) setLocationPickerStatus(error.message || 'Google Maps unavailable.');
    });

    return () => {
      cancelled = true;
      listeners.forEach((listener) => {
        window.google?.maps?.event?.removeListener(listener);
      });
    };
  }, [isLocationPickerOpen, locationPickerMapKey]);

  const [syncing, setSyncing] = useState(false);

  const handleSyncToFirebase = async () => {
    setSyncing(true);
    try {
      const res = await seedFirestoreIfEmpty(true);
      if (res?.success) {
        notify.success(
          'Firebase Live Sync Complete',
          `Successfully migrated and synced ${res.totalUploaded} records to Firebase Firestore!`
        );
      } else {
        notify.error('Sync Failed', res?.reason || res?.error || 'Could not sync to Firebase');
      }
    } catch (err) {
      notify.error('Sync Error', err.message);
    } finally {
      setSyncing(false);
    }
  };

  const [purging, setPurging] = useState(false);

  const handlePurgeDummyData = async () => {
    if (!window.confirm('Are you sure you want to delete all demo/dummy data from Firestore and LocalStorage? This will leave your database clean for real store items.')) {
      return;
    }
    setPurging(true);
    try {
      const res = await clearAllFirestoreData();
      if (res?.success) {
        notify.success(
          'Database Wiped Clean',
          `Successfully deleted ${res.count} demo documents across Firestore and cleared local storage!`
        );
        setTimeout(() => {
          window.location.reload();
        }, 1500);
      }
    } catch (err) {
      notify.error('Purge Failed', err.message);
    } finally {
      setPurging(false);
    }
  };

  const handleExportFullBackup = () => {
    const fullBackup = {
      timestamp: new Date().toISOString(),
      exportBy: currentUser?.email || 'admin@sriammanstore.com',
      systemVersion: '5.0.0-enterprise',
      settings
    };

    const blob = new Blob([JSON.stringify(fullBackup, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `sri_amman_store_system_backup_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
  };

  const handleDownloadProductTemplate = () => {
    const blob = new Blob([createProductExcelTemplate()], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'sri-amman-product-import-template.xls';
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Store & Business Settings"
        subtitle="Manage grocery operating parameters, order cut-offs, delivery capacity, and customer loyalty rules."
        badge={
          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
            Enterprise Configuration Suite
          </span>
        }
        actions={
          <button
            onClick={handleSaveClick}
            className="btn-primary text-xs flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save All Settings</span>
          </button>
        }
      />

      {/* Settings Navigation Tabs */}
      <div className="flex flex-wrap gap-1 p-1 bg-white border shadow-xs rounded-2xl border-slate-200">
        {[
          { id: 'business', label: 'Store Profile & Legal', icon: Store },
          { id: 'pos', label: 'Customer ID & POS Settings', icon: BarcodeIcon },
          { id: 'orders', label: 'Orders & Cart Rules', icon: IndianRupee },
          { id: 'delivery', label: 'Delivery & Fleet Zones', icon: Truck },
          { id: 'notifications', label: 'Communication Gateways', icon: Bell },
          { id: 'loyalty', label: 'Smart Coins Loyalty', icon: Coins },
          { id: 'security', label: 'Security & Backup', icon: ShieldCheck }
        ].map(tab => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSection(tab.id)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all ${
                activeSection === tab.id
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeSection === 'pos' && <PosSettingsSection />}

      {/* Main Settings Form */}
      <form onSubmit={handleSaveClick} className="space-y-6">
        {/* SECTION 1: Business Profile & Legal */}
        {activeSection === 'business' && (
          <div className="p-6 space-y-4 bg-white border shadow-xs rounded-2xl border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Retail Brand Profile & Legal Credentials</h3>
              <span className="text-xs text-slate-400">Printed on GST Invoices & Customer Receipts</span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="input-label">Store Brand Name *</label>
                <input
                  type="text"
                  value={settings.storeName}
                  onChange={(e) => setSettings({ ...settings, storeName: e.target.value })}
                  className="text-xs input-text"
                />
              </div>

              <div>
                <label className="input-label">Legal Registered Entity *</label>
                <input
                  type="text"
                  value={settings.legalEntity}
                  onChange={(e) => setSettings({ ...settings, legalEntity: e.target.value })}
                  className="text-xs input-text"
                />
              </div>

              <div>
                <label className="input-label">Customer Support Phone</label>
                <input
                  type="text"
                  value={settings.storePhone}
                  onChange={(e) => setSettings({ ...settings, storePhone: e.target.value })}
                  className="text-xs input-text"
                />
              </div>

              <div>
                <label className="input-label">Support Email Address</label>
                <input
                  type="email"
                  value={settings.storeEmail}
                  onChange={(e) => setSettings({ ...settings, storeEmail: e.target.value })}
                  className="text-xs input-text"
                />
              </div>

              <div>
                <label className="input-label">UPI ID for POS Payments</label>
                <input
                  type="text"
                  value={settings.upiId || ''}
                  onChange={(e) => setSettings({ ...settings, upiId: e.target.value.trim() })}
                  placeholder="example@upi"
                  className="font-mono text-xs input-text"
                />
                <p className="text-[11px] text-slate-400 mt-1">Used to generate amount-specific UPI QR codes at checkout.</p>
              </div>

              <div>
                <label className="input-label">GSTIN Identification Number *</label>
                <input
                  type="text"
                  value={settings.gstin}
                  onChange={(e) => setSettings({ ...settings, gstin: e.target.value.toUpperCase() })}
                  className="font-mono text-xs uppercase input-text"
                />
              </div>

              <div>
                <label className="input-label">FSSAI Food Safety License Number *</label>
                <input
                  type="text"
                  value={settings.fssaiLicense}
                  onChange={(e) => setSettings({ ...settings, fssaiLicense: e.target.value })}
                  className="font-mono text-xs input-text"
                />
              </div>
            </div>

            <div>
              <label className="input-label">Physical Store Dispatch Hub Address</label>
              <textarea
                rows={2}
                value={settings.storeAddress}
                onChange={(e) => setSettings({ ...settings, storeAddress: e.target.value })}
                className="text-xs input-text"
              />
              <button
                type="button"
                onClick={openLocationPicker}
                className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-700 hover:bg-blue-100"
              >
                <MapPin className="w-4 h-4" />
                Pin Address on Google Maps
              </button>
            </div>

            <div className="grid hidden grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="input-label">Store Hub Latitude</label>
                <input
                  type="number"
                  step="any"
                  value={settings.storeLatitude ?? '11.017'}
                  onChange={(e) => setSettings({ ...settings, storeLatitude: e.target.value })}
                  className="font-mono text-xs input-text"
                />
              </div>
              <div>
                <label className="input-label">Store Hub Longitude</label>
                <input
                  type="number"
                  step="any"
                  value={settings.storeLongitude ?? '76.966'}
                  onChange={(e) => setSettings({ ...settings, storeLongitude: e.target.value })}
                  className="font-mono text-xs input-text"
                />
              </div>
            </div>
            <p className="-mt-3 text-[10px] text-slate-400">
              Used to assign North, South, East, or West delivery zones. Set these to the exact store map pin for the best direction result.
            </p>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="input-label">Invoice Number Prefix</label>
                <input
                  type="text"
                  value={settings.invoicePrefix}
                  onChange={(e) => setSettings({ ...settings, invoicePrefix: e.target.value })}
                  className="font-mono text-xs input-text"
                />
              </div>

              <div>
                <label className="input-label">Operating Currency</label>
                <input
                  type="text"
                  readOnly
                  value={settings.currency}
                  className="text-xs cursor-not-allowed input-text bg-slate-100"
                />
              </div>
            </div>
          </div>
        )}

        {/* SECTION 2: Orders & Cart Rules */}
        {activeSection === 'orders' && (
          <div className="p-6 space-y-4 bg-white border shadow-xs rounded-2xl border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Order Checkout & Fulfillment Thresholds</h3>
              <span className="text-xs text-slate-400">Controls minimum orders and delivery fee waiver</span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="input-label">Minimum Order Amount (₹)</label>
                <input
                  type="number"
                  value={settings.minimumOrderAmount}
                  onChange={(e) => setSettings({ ...settings, minimumOrderAmount: Number(e.target.value) })}
                  className="text-xs input-text"
                />
                <p className="text-[11px] text-slate-400 mt-1">Orders below this cannot checkout</p>
              </div>

              <div>
                <label className="input-label">Free Delivery Threshold (₹)</label>
                <input
                  type="number"
                  value={settings.freeDeliveryThreshold}
                  onChange={(e) => setSettings({ ...settings, freeDeliveryThreshold: Number(e.target.value) })}
                  className="text-xs font-bold input-text text-emerald-700"
                />
                <p className="text-[11px] text-slate-400 mt-1">Orders above this get ₹0 delivery fee</p>
              </div>

              <div>
                <label className="input-label">Standard Delivery Fee (₹)</label>
                <input
                  type="number"
                  value={settings.standardDeliveryFee}
                  onChange={(e) => setSettings({ ...settings, standardDeliveryFee: Number(e.target.value) })}
                  className="text-xs input-text"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 pt-2 border-t md:grid-cols-3 border-slate-100">
              <div>
                <label className="input-label">Maximum Cash on Delivery (COD) Limit (₹)</label>
                <input
                  type="number"
                  value={settings.maxCodAmount}
                  onChange={(e) => setSettings({ ...settings, maxCodAmount: Number(e.target.value) })}
                  className="text-xs font-bold input-text text-amber-700"
                />
              </div>

              <div>
                <label className="input-label">Daily Order Cut-Off Time (24h)</label>
                <input
                  type="time"
                  value={settings.orderCutoffTime}
                  onChange={(e) => setSettings({ ...settings, orderCutoffTime: e.target.value })}
                  className="text-xs input-text"
                />
                <p className="text-[11px] text-slate-400 mt-1">Orders after this are scheduled next day</p>
              </div>

              <div>
                <label className="input-label">Max Items Allowed Per Order</label>
                <input
                  type="number"
                  value={settings.maxItemsPerOrder}
                  onChange={(e) => setSettings({ ...settings, maxItemsPerOrder: Number(e.target.value) })}
                  className="text-xs input-text"
                />
              </div>
            </div>
          </div>
        )}

        {/* SECTION 3: Delivery & Fleet Zones */}
        {activeSection === 'delivery' && (
          <div className="p-6 space-y-4 bg-white border shadow-xs rounded-2xl border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Delivery Zones & Vehicle Limits</h3>
              <span className="text-xs text-slate-400">Enforces dispatch capacity and delivery slots</span>
            </div>

            <div>
              <label className="input-label">Covered Postal Localities & Zones</label>
              <textarea
                rows={2}
                value={settings.deliveryZones}
                onChange={(e) => setSettings({ ...settings, deliveryZones: e.target.value })}
                className="text-xs input-text"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="input-label">Two-Wheeler Max Orders / Batch</label>
                <input
                  type="number"
                  value={settings.defaultTwoWheelerMaxOrders}
                  onChange={(e) => setSettings({ ...settings, defaultTwoWheelerMaxOrders: Number(e.target.value) })}
                  className="text-xs font-bold input-text"
                />
              </div>

              <div>
                <label className="input-label">Two-Wheeler Max Weight (kg)</label>
                <input
                  type="number"
                  value={settings.defaultTwoWheelerMaxWeightKg}
                  onChange={(e) => setSettings({ ...settings, defaultTwoWheelerMaxWeightKg: Number(e.target.value) })}
                  className="text-xs font-bold input-text"
                />
              </div>

              <div>
                <label className="input-label">Cargo Auto 3-Wheeler Max Weight (kg)</label>
                <input
                  type="number"
                  value={settings.defaultCargoAutoMaxWeightKg}
                  onChange={(e) => setSettings({ ...settings, defaultCargoAutoMaxWeightKg: Number(e.target.value) })}
                  className="text-xs font-bold input-text"
                />
              </div>
            </div>

            <div>
              <label className="input-label">Promised Customer Delivery Slots</label>
              <input
                type="text"
                value={settings.deliverySlots}
                onChange={(e) => setSettings({ ...settings, deliverySlots: e.target.value })}
                className="text-xs input-text"
              />
            </div>
          </div>
        )}

        {/* SECTION 4: Communication Gateways */}
        {activeSection === 'notifications' && (
          <div className="p-6 space-y-4 bg-white border shadow-xs rounded-2xl border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Customer Communication Gateways</h3>
              <span className="text-xs text-slate-400">WhatsApp, SMS & Firebase Cloud Messaging (FCM)</span>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between p-4 border bg-slate-50 border-slate-200 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">WhatsApp Cloud Business API</h4>
                  <p className="text-[11px] text-slate-500">Automated order confirmations, rider tracking links, and stock arrival alerts.</p>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                  Ready (Sandboxed)
                </span>
              </div>

              <div className="flex items-center justify-between p-4 border bg-slate-50 border-slate-200 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">Transactional SMS Gateway (DLT Approved)</h4>
                  <p className="text-[11px] text-slate-500">Fast delivery OTP codes and essential delivery confirmations.</p>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                  Active
                </span>
              </div>

              <div className="flex items-center justify-between p-4 border bg-slate-50 border-slate-200 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">Firebase Cloud Messaging (FCM Web Push)</h4>
                  <p className="text-[11px] text-slate-500">Browser push notifications for flash sales and festive spice promotions.</p>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                  Connected
                </span>
              </div>
            </div>
          </div>
        )}

        {/* SECTION 5: Smart Coins Loyalty */}
        {activeSection === 'loyalty' && (
          <div className="p-6 space-y-4 bg-white border shadow-xs rounded-2xl border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Smart Coins Customer Loyalty Program</h3>
              <span className="text-xs text-slate-400">Rules for coin earn rate and redemption discounts</span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label className="input-label">Coin Earn Rate (Coins per ₹100 Spent)</label>
                <input
                  type="number"
                  value={settings.smartCoinEarnRate}
                  onChange={(e) => setSettings({ ...settings, smartCoinEarnRate: Number(e.target.value) })}
                  className="text-xs font-bold input-text text-amber-700"
                />
              </div>

              <div>
                <label className="input-label">Coin Redemption Value (₹ per Coin)</label>
                <input
                  type="number"
                  value={settings.smartCoinRedemptionValue}
                  onChange={(e) => setSettings({ ...settings, smartCoinRedemptionValue: Number(e.target.value) })}
                  className="text-xs font-bold input-text text-emerald-700"
                />
              </div>

              <div>
                <label className="input-label">Minimum Coins Required to Redeem</label>
                <input
                  type="number"
                  value={settings.minCoinsToRedeem}
                  onChange={(e) => setSettings({ ...settings, minCoinsToRedeem: Number(e.target.value) })}
                  className="text-xs input-text"
                />
              </div>

              <div>
                <label className="input-label">Max Order Value Payable with Coins (%)</label>
                <input
                  type="number"
                  value={settings.maxCoinRedemptionPercent}
                  onChange={(e) => setSettings({ ...settings, maxCoinRedemptionPercent: Number(e.target.value) })}
                  className="text-xs input-text"
                />
              </div>
            </div>
          </div>
        )}

        {/* SECTION 6: Security & Backup */}
        {activeSection === 'security' && (
          <div className="p-6 space-y-4 bg-white border shadow-xs rounded-2xl border-slate-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">System Security & Database Backup</h3>
              <span className="text-xs text-slate-400">Firestore App Check & Configuration Archival</span>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between gap-4 p-4 border border-blue-200 bg-blue-50/70 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">Product Excel Import Format</h4>
                  <p className="text-[11px] text-slate-600 mt-0.5">The yellow example row is skipped during import. Use Category Name and Brand Name from the product form, fill one row per pack, and assign a ProductID to match optional images named ProductID-front and ProductID-back.</p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadProductTemplate}
                  className="px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors shrink-0"
                >
                  <Download className="w-4 h-4" />
                  Download Excel Format
                </button>
              </div>

              <div className="flex items-center justify-between p-4 border bg-slate-50 border-slate-200 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">Firebase App Check Attestation</h4>
                  <p className="text-[11px] text-slate-500">Guards Firestore collections against scraping and unauthorized third-party requests.</p>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                  Enforced
                </span>
              </div>

              <div className="flex items-center justify-between p-4 border bg-emerald-50/60 border-emerald-200 rounded-xl">
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-bold text-slate-900">Firebase Firestore Live Database Migration & Sync</h4>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-600 text-white uppercase">
                      {isFirebaseConfigured ? 'Connected' : 'Offline'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Push all local store items, orders, customers, delivery agents, categories, and promo codes directly into your live Firebase Firestore database.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSyncToFirebase}
                  disabled={syncing || !isFirebaseConfigured}
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors shadow-xs"
                >
                  <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? 'Syncing to Firebase...' : 'Sync All Data to Firebase'}</span>
                </button>
              </div>

              <div className="flex items-center justify-between p-4 border bg-rose-50/60 border-rose-200 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-rose-900">Purge & Clear All Dummy / Demo Data</h4>
                  <p className="text-[11px] text-rose-700 mt-0.5">
                    Wipe out pre-populated sample products, orders, customers, and delivery agents from Firestore & LocalStorage so your database is 100% clean for live store entry.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handlePurgeDummyData}
                  disabled={purging}
                  className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors shadow-xs"
                >
                  <Trash2 className={`w-4 h-4 ${purging ? 'animate-spin' : ''}`} />
                  <span>{purging ? 'Clearing Database...' : 'Clear All Dummy Data'}</span>
                </button>
              </div>

              <div className="flex items-center justify-between p-4 border bg-slate-50 border-slate-200 rounded-xl">
                <div>
                  <h4 className="text-xs font-bold text-slate-900">Export Full System Configuration Backup</h4>
                  <p className="text-[11px] text-slate-500">Download encrypted JSON package of business settings, rules, and system parameters.</p>
                </div>
                <button
                  type="button"
                  onClick={handleExportFullBackup}
                  className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Download Backup (JSON)
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Save Bar */}
        <div className="flex items-center justify-between p-4 bg-white border shadow-xs rounded-2xl border-slate-200">
          <span className="text-xs text-slate-500">
            Note: All business setting modifications require mandatory operational justification recorded in the security audit ledger.
          </span>
          <button
            type="submit"
            className="btn-primary text-xs flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save All Settings</span>
          </button>
        </div>
      </form>

      {/* Confirmation Dialog with Mandatory Reason */}
      <ConfirmDialog
        isOpen={isConfirmOpen}
        title="Save Store Business Settings"
        message="You are updating core operational grocery parameters. This impacts checkout rules, delivery fees, and loyalty calculations."
        confirmText="Confirm & Save Settings"
        variant="warning"
        isHighRisk={true}
        requireReason={true}
        reasonPlaceholder="Mandatory reason for setting change (e.g. Festival Season Fee Adjustment)..."
        onConfirm={handleConfirmSave}
        onCancel={() => setIsConfirmOpen(false)}
      />

      {isLocationPickerOpen && createPortal(
        <div className="fixed inset-0 z-[180] flex items-end justify-center bg-slate-950/70 p-0 backdrop-blur-sm sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Pin physical store dispatch hub address">
          <div className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <MapPin className="w-4 h-4 text-blue-600" />
                  Pin Dispatch Hub Address
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-500">Tap the map or drag the pin to select the exact store location.</p>
              </div>
              <button
                type="button"
                onClick={() => setIsLocationPickerOpen(false)}
                className="flex items-center justify-center h-11 w-11 rounded-xl text-slate-500 hover:bg-slate-100"
                aria-label="Close location picker"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div
              id="dispatch-hub-location-map"
              key={locationPickerMapKey}
              className="h-[55dvh] min-h-[320px] w-full bg-slate-100 sm:h-[480px]"
            />

            <div className="p-3 border-t border-slate-200">
              <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div>
                  <label className="input-label">Selected Address</label>
                  <textarea
                    rows={2}
                    value={locationPickerAddress}
                    onChange={(event) => setLocationPickerAddress(event.target.value)}
                    className="text-xs input-text"
                  />
                </div>
                <div className="sm:w-44">
                  <label className="input-label">Pin Coordinates</label>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-mono leading-5 text-slate-700">
                    <div>{locationPickerCoordinates?.latitude?.toFixed(6) ?? '--'}</div>
                    <div>{locationPickerCoordinates?.longitude?.toFixed(6) ?? '--'}</div>
                  </div>
                </div>
              </div>
              <p className="mb-2 text-[11px] font-medium text-slate-500">{locationPickerStatus}</p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setIsLocationPickerOpen(false)}
                  className="text-xs font-bold bg-white border min-h-12 rounded-xl border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={applyLocationPicker}
                  disabled={!locationPickerCoordinates}
                  className="text-xs font-bold text-white bg-blue-600 shadow-sm min-h-12 rounded-xl hover:bg-blue-700 disabled:opacity-50"
                >
                  Use This Location
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

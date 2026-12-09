import { useEffect, useState } from 'react';
import {
  BUSINESS_SETTINGS_UPDATED_EVENT,
  getBusinessSettings,
  readCachedBusinessSettings
} from '../firebase/businessSettingsService';

export const useBusinessSettings = () => {
  const [settings, setSettings] = useState(readCachedBusinessSettings);

  useEffect(() => {
    let active = true;
    const handleSettingsUpdated = (event) => {
      setSettings(event.detail || {});
    };

    window.addEventListener(BUSINESS_SETTINGS_UPDATED_EVENT, handleSettingsUpdated);
    getBusinessSettings().then((loadedSettings) => {
      if (active) setSettings(loadedSettings);
    });

    return () => {
      active = false;
      window.removeEventListener(BUSINESS_SETTINGS_UPDATED_EVENT, handleSettingsUpdated);
    };
  }, []);

  return settings;
};

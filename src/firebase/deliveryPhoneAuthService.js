import { deleteApp, getApp, initializeApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  inMemoryPersistence,
  RecaptchaVerifier,
  setPersistence,
  signInWithPhoneNumber,
  signOut
} from 'firebase/auth';
import { isFirebaseConfigured } from './config';

let phoneAuthSession = null;

const clearRecaptcha = (session = phoneAuthSession) => {
  if (!session) return;
  try {
    session.verifier?.clear();
  } catch (error) {
    console.warn('Could not clear delivery OTP reCAPTCHA:', error);
  }
  const host = session.host;
  if (host) host.remove();
};

const closeSession = async () => {
  if (!phoneAuthSession) return;
  const session = phoneAuthSession;
  phoneAuthSession = null;
  clearRecaptcha(session);
  try {
    await signOut(session.auth);
  } catch (error) {
    // The isolated Auth app may not have signed a user in yet.
  }
  try {
    await deleteApp(session.app);
  } catch (error) {
    console.warn('Could not close isolated delivery OTP Auth app:', error);
  }
};

const formatToE164 = (value) => {
  const raw = String(value || '').trim();
  if (raw.startsWith('+')) {
    if (!/^\+[1-9]\d{7,14}$/.test(raw)) throw new Error('Enter a valid customer phone number in international format.');
    return raw;
  }
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.startsWith('91') && digits.length === 12 && /^[6-9]/.test(digits.slice(2))) return `+${digits}`;
  throw new Error('Enter a valid customer phone number with its country code.');
};

const getPhoneAuthError = (error) => {
  if (error?.code === 'auth/unauthorized-domain') {
    return new Error(`This site (${window.location.hostname}) is not authorized for Firebase Phone Auth. Add it under Firebase Authentication → Settings → Authorized domains.`);
  }
  if (['auth/invalid-app-credential', 'auth/captcha-check-failed'].includes(error?.code)) {
    return new Error('Firebase could not verify this app for phone OTP. Check the Firebase Phone Auth reCAPTCHA configuration and authorized domain, then try again.');
  }
  if (error?.code === 'auth/operation-not-allowed') {
    return new Error('Phone sign-in is disabled for this Firebase project. Enable the Phone provider in Firebase Authentication.');
  }
  if (error?.code === 'auth/too-many-requests') {
    return new Error('Firebase temporarily blocked OTP requests after too many attempts. Wait a while before trying again.');
  }
  if (String(error?.message || '').toLowerCase().includes('already been rendered')) {
    return new Error('The phone verification widget was already used. Close this delivery window and reopen it before requesting another OTP.');
  }
  return error;
};

export const sendDeliveryPhoneOtp = async (phoneNumber) => {
  if (!isFirebaseConfigured) throw new Error('Firebase Phone Auth is not configured.');
  await closeSession();

  const host = document.createElement('div');
  host.id = `delivery-otp-recaptcha-${crypto.randomUUID()}`;
  host.className = 'delivery-otp-recaptcha fixed bottom-0 right-0 z-[100]';
  document.body.appendChild(host);

  let app;
  try {
    app = initializeApp(getApp().options, `delivery-phone-otp-${Date.now()}-${crypto.randomUUID()}`);
    const auth = getAuth(app);
    await setPersistence(auth, inMemoryPersistence);
    if (import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true') {
      connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
    }
    phoneAuthSession = { app, auth, verifier: null, host, confirmation: null };
    const verifier = new RecaptchaVerifier(auth, host, { size: 'invisible', badge: 'inline' });
    phoneAuthSession.verifier = verifier;
    await verifier.render();
    const confirmation = await signInWithPhoneNumber(auth, formatToE164(phoneNumber), verifier);
    phoneAuthSession.confirmation = confirmation;
    return { phoneNumber: formatToE164(phoneNumber) };
  } catch (error) {
    if (phoneAuthSession?.host === host) {
      await closeSession();
    } else {
      host.remove();
      if (app) {
        try {
          await deleteApp(app);
        } catch (cleanupError) {
          console.warn('Could not close failed delivery OTP Auth app:', cleanupError);
        }
      }
    }
    throw getPhoneAuthError(error);
  }
};

export const confirmDeliveryPhoneOtp = async (code) => {
  if (!phoneAuthSession?.confirmation) throw new Error('Send a new OTP before verifying it.');
  const session = phoneAuthSession;
  const credential = await session.confirmation.confirm(String(code || '').trim());
  try {
    return await credential.user.getIdToken(true);
  } finally {
    await closeSession();
  }
};

export const cancelDeliveryPhoneOtp = closeSession;

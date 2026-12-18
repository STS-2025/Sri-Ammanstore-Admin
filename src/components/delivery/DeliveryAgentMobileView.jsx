import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { 
  Truck, Phone, Navigation, CheckCircle2, XCircle, AlertTriangle, 
  Camera, KeyRound, IndianRupee, MapPin, Clock, ArrowLeft, RefreshCw,
  FileCheck, ThumbsUp, ShieldCheck, X, Bike, LogOut
} from 'lucide-react';
import { useBusinessSettings } from '../../hooks/useBusinessSettings';
import { useAuth } from '../../hooks/useAuth';
import { prepareDeliveryOtpChallenge, verifyDeliveryOtp, markDeliveryStopReached, markDeliveryStopFailed } from '../../firebase/deliveryService';
import { cancelDeliveryPhoneOtp, confirmDeliveryPhoneOtp, sendDeliveryPhoneOtp } from '../../firebase/deliveryPhoneAuthService';

const getFullDeliveryAddress = (stop = {}) => {
  if (stop.fullAddress) return stop.fullAddress;

  const addressLine = stop.address ||
    [
      stop.flatNo,
      stop.houseNo,
      stop.houseNumber,
      stop.doorNo,
      stop.street,
      stop.addressLine1,
      stop.addressLine2
    ].filter(Boolean).join(', ');

  return [...new Set([
    addressLine,
    stop.landmark,
    stop.locality,
    stop.area,
    stop.city,
    stop.district,
    stop.state,
    stop.pincode,
    stop.pinCode,
    stop.zipCode
  ].filter(Boolean).map((part) => String(part).trim()))].join(', ');
};

const loadGoogleMaps = (apiKey) => {
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (!apiKey) return Promise.reject(new Error('Google Maps API key is missing.'));
  if (window.__deliveryGoogleMapsPromise) return window.__deliveryGoogleMapsPromise;

  window.__deliveryGoogleMapsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places,geometry`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.google.maps);
    script.onerror = () => reject(new Error('Could not load Google Maps.'));
    document.head.appendChild(script);
  });

  return window.__deliveryGoogleMapsPromise;
};

const GoogleLiveNavigationMap = ({ stop, agentLocation, navigationStarted, routeRequestId }) => {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const riderOverlayRef = useRef(null);
  const destinationMarkerRef = useRef(null);
  const routeClassRef = useRef(null);
  const routePolylinesRef = useRef([]);
  const routeRequestSequenceRef = useRef(0);
  const lastRouteLocationRef = useRef(null);
  const lastRouteRequestedAtRef = useRef(0);
  const lastRouteModeRef = useRef(null);
  const lastRouteStopKeyRef = useRef(null);
  const lastRouteRequestIdRef = useRef(routeRequestId);
  const destinationCacheRef = useRef(null);
  const latestAgentLocationRef = useRef(agentLocation);
  latestAgentLocationRef.current = agentLocation;
  const [mapStatus, setMapStatus] = useState('Loading Google Maps...');
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;

    loadGoogleMaps(apiKey).then(async (googleMaps) => {
      const { Route } = await googleMaps.importLibrary('routes');
      if (cancelled || !containerRef.current) return;
      routeClassRef.current = Route;

     /* const initialLocation = agentLocation
        ? { lat: agentLocation.latitude, lng: agentLocation.longitude }
        : { lat: 11.0168, lng: 76.9558 };*/

        const currentLocation = latestAgentLocationRef.current;

const initialLocation = currentLocation
  ? {
      lat: currentLocation.latitude,
      lng: currentLocation.longitude
    }
  : { lat: 11.0168, lng: 76.9558 };

      const map = new googleMaps.Map(containerRef.current, {
        center: initialLocation,
        zoom: 15,
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: true,
        zoomControl: true,
        gestureHandling: 'greedy'
      });
      mapRef.current = map;

      class RiderOverlay extends googleMaps.OverlayView {
        constructor(position, heading) {
          super();
          this.position = position;
          this.heading = heading;
          this.element = null;
          this.image = null;
        }

        onAdd() {
          this.element = document.createElement('div');
          this.element.style.position = 'absolute';
          this.element.style.width = '64px';
          this.element.style.height = '64px';
          this.element.style.pointerEvents = 'none';
          this.element.title = 'Delivery agent live location';

          this.image = document.createElement('img');
          this.image.src = `${import.meta.env.BASE_URL}delivery-rider.svg`;
          this.image.alt = '';
          this.image.width = 64;
          this.image.height = 64;
          this.image.style.display = 'block';
          this.image.style.transition = 'transform 300ms linear';
          this.element.appendChild(this.image);
          this.getPanes().overlayLayer.appendChild(this.element);
        }

        draw() {
          if (!this.element || !this.image) return;
          const point = this.getProjection().fromLatLngToDivPixel(this.position);
          if (!point) return;

          this.element.style.transform = `translate(${point.x - 32}px, ${point.y - 32}px)`;
          this.image.style.transform = `rotate(${this.heading}deg)`;
        }

        onRemove() {
          this.element?.remove();
          this.element = null;
          this.image = null;
        }

        setPosition(position) {
          this.position = position;
          this.draw();
        }

        setHeading(heading) {
          this.heading = heading;
          this.draw();
        }
      }

      const currentHeading = Number.isFinite(currentLocation?.heading)
        ? currentLocation.heading
        : 0;
      riderOverlayRef.current = new RiderOverlay(
        new googleMaps.LatLng(initialLocation),
        currentHeading
      );
      riderOverlayRef.current.setMap(map);

      destinationMarkerRef.current = new googleMaps.Marker({
        map,
        position: initialLocation,
        visible: false,
        title: stop.customerName || 'Customer destination'
      });

      setMapStatus(navigationStarted ? 'Calculating live route...' : 'Preparing route preview...');
      setMapReady(true);
    }).catch((error) => {
      if (!cancelled) setMapStatus(error.message || 'Google Maps unavailable.');
    });

    return () => {
      cancelled = true;
      routeRequestSequenceRef.current += 1;
      riderOverlayRef.current?.setMap(null);
      destinationMarkerRef.current?.setMap(null);
      routePolylinesRef.current.forEach((polyline) => polyline.setMap(null));
    };
  }, []);

  useEffect(() => {
    if (!agentLocation || !riderOverlayRef.current) return;
    const googleMaps = window.google?.maps;
    if (!googleMaps) return;

    const nextPosition = new googleMaps.LatLng(
      agentLocation.latitude,
      agentLocation.longitude
    );

    riderOverlayRef.current.setPosition(nextPosition);
    riderOverlayRef.current.setHeading(
      Number.isFinite(agentLocation.heading) ? agentLocation.heading : 0
    );

    if (navigationStarted) {
      mapRef.current?.panTo(nextPosition);
      mapRef.current?.setZoom(Math.max(mapRef.current.getZoom() || 15, 17));
    } else {
      mapRef.current?.panTo(nextPosition);
    }
  }, [agentLocation, navigationStarted]);

  useEffect(() => {
    let cancelled = false;
    const googleMaps = window.google?.maps;
    const Route = routeClassRef.current;
    if (!mapReady || !googleMaps || !mapRef.current || !Route) return undefined;

    const origin = agentLocation
      ? new googleMaps.LatLng(agentLocation.latitude, agentLocation.longitude)
      : null;
    if (!origin) {
      setMapStatus('Waiting for live location...');
      return undefined;
    }

    const storedLat = Number(stop.lat ?? stop.latitude ?? stop.location?.lat ?? stop.location?.latitude);
    const storedLng = Number(stop.lng ?? stop.longitude ?? stop.lon ?? stop.location?.lng ?? stop.location?.longitude);
    const hasStoredCoordinates = Number.isFinite(storedLat)
      && Number.isFinite(storedLng)
      && storedLat !== 0
      && storedLng !== 0;

    const getDestination = () => {
      if (hasStoredCoordinates) {
        return Promise.resolve(new googleMaps.LatLng(storedLat, storedLng));
      }

      const address = getFullDeliveryAddress(stop);
      const cacheKey = `${stop.orderId || ''}|${address}`;
      if (destinationCacheRef.current?.cacheKey === cacheKey) {
        return destinationCacheRef.current.promise;
      }

      setMapStatus('Finding customer address...');
      const promise = new Promise((resolve, reject) => {
        new googleMaps.Geocoder().geocode({ address }, (results, status) => {
          if (status !== googleMaps.GeocoderStatus.OK || !results?.length) {
            reject(new Error('Customer address could not be located.'));
            return;
          }
          resolve(results[0].geometry.location);
        });
      }).catch((error) => {
        if (destinationCacheRef.current?.cacheKey === cacheKey) {
          destinationCacheRef.current = null;
        }
        throw error;
      });
      destinationCacheRef.current = { cacheKey, promise };
      return promise;
    };

    const updateRoute = async () => {
      let activeRequestId = null;
      try {
        const destination = await getDestination();
        if (cancelled) return;

        destinationMarkerRef.current?.setPosition(destination);
        destinationMarkerRef.current?.setVisible(true);

        const movedSinceLastRoute = lastRouteLocationRef.current
          ? googleMaps.geometry.spherical.computeDistanceBetween(lastRouteLocationRef.current, origin)
          : Number.POSITIVE_INFINITY;

        const now = Date.now();
        const elapsedSinceRoute = now - lastRouteRequestedAtRef.current;
        const navigationModeChanged = lastRouteModeRef.current !== navigationStarted;
        const stopKey = JSON.stringify([
          stop.orderId || '',
          getFullDeliveryAddress(stop),
          storedLat,
          storedLng
        ]);
        const stopChanged = lastRouteStopKeyRef.current !== stopKey;
        const requestManuallyRefreshed = lastRouteRequestIdRef.current !== routeRequestId;
        lastRouteRequestIdRef.current = routeRequestId;
        const shouldUpdateRoute = !lastRouteLocationRef.current
          || navigationModeChanged
          || stopChanged
          || requestManuallyRefreshed
          || (movedSinceLastRoute >= 100 && elapsedSinceRoute >= 10000)
          || (navigationStarted && elapsedSinceRoute >= 30000);

        if (!shouldUpdateRoute) return;

        lastRouteLocationRef.current = origin;
        lastRouteRequestedAtRef.current = now;
        lastRouteModeRef.current = navigationStarted;
        lastRouteStopKeyRef.current = stopKey;
        activeRequestId = ++routeRequestSequenceRef.current;
        setMapStatus(navigationStarted ? 'Updating live route...' : 'Updating route preview...');

        const { routes } = await Route.computeRoutes({
          origin,
          destination,
          travelMode: 'TWO_WHEELER',
          routingPreference: 'TRAFFIC_AWARE',
          polylineQuality: 'HIGH_QUALITY',
          region: 'IN',
          fields: ['path', 'distanceMeters', 'durationMillis', 'localizedValues']
        });
        if (activeRequestId !== routeRequestSequenceRef.current) return;

        const route = routes?.[0];
        if (!route) {
          setMapStatus('Google Maps could not calculate this route.');
          return;
        }

        const newPolylines = route.createPolylines();
        newPolylines.forEach((polyline) => {
          polyline.setOptions({
            strokeColor: '#2563eb',
            strokeOpacity: 0.95,
            strokeWeight: 7
          });
          polyline.setMap(mapRef.current);
        });
        routePolylinesRef.current.forEach((polyline) => polyline.setMap(null));
        routePolylinesRef.current = newPolylines;

        const distanceText = route.localizedValues?.distance?.text
          || `${(route.distanceMeters / 1000).toFixed(1)} km`;
        const durationText = route.localizedValues?.duration?.text
          || `${Math.ceil(route.durationMillis / 60000)} min`;
        setMapStatus(`${distanceText} • ${durationText}`);

        if (navigationStarted) {
          mapRef.current?.setZoom(17);
          mapRef.current?.panTo(origin);
        } else if (route.viewport) {
          mapRef.current?.fitBounds(route.viewport, 48);
        }
      } catch (error) {
        if (!cancelled || activeRequestId === routeRequestSequenceRef.current) {
          setMapStatus(error.message || 'Google Maps could not calculate this route.');
        }
      }
    };

    updateRoute();

    return () => {
      cancelled = true;
    };
  }, [
    mapReady,
    stop.orderId,
    getFullDeliveryAddress(stop),
    stop.lat,
    stop.lng,
    stop.latitude,
    stop.longitude,
    stop.location?.lat,
    stop.location?.lng,
    stop.location?.latitude,
    stop.location?.longitude,
    agentLocation,
    navigationStarted,
    routeRequestId
  ]);

  return (
    <div className="relative w-full h-full">
      <div ref={containerRef} className="w-full h-full" aria-label="Google live delivery navigation map" />
      <div className="pointer-events-none absolute right-3 top-3 max-w-[220px] rounded-xl bg-slate-900/90 px-3 py-2 text-right text-[11px] font-bold text-white shadow-lg">
        {mapStatus}
      </div>
    </div>
  );
};

export const DeliveryAgentMobileView = ({ 
  agent, 
  activeBatch, 
  onUpdateStopStatus, 
  onCloseSimulation = null 
}) => {
  const businessSettings = useBusinessSettings();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [selectedStopForAction, setSelectedStopForAction] = useState(null);
  const [actionType, setActionType] = useState(null); // 'deliver' | 'fail'
  const [mapStopId, setMapStopId] = useState(null);
  const [fullscreenMapStopId, setFullscreenMapStopId] = useState(null);
  const [navigationStartedStopId, setNavigationStartedStopId] = useState(null);
  const [routeRequestId, setRouteRequestId] = useState(0);
  const [agentLocation, setAgentLocation] = useState(null);
  const [locationError, setLocationError] = useState('');
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const lastMapLocationRef = useRef(null);
  const lastMapUpdateAtRef = useRef(0);

 /* useEffect(() => {
    if (!mapStopId) {
      setAgentLocation(null);
      setLocationError('');
      return undefined;
    }

    if (!navigator.geolocation) {
      setLocationError('Live location is not available in this browser.');
      return undefined;
    }

    setAgentLocation(null);
    setLocationError('');
    lastMapLocationRef.current = null;
    lastMapUpdateAtRef.current = 0;
    const watchId = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const nextLocation = { latitude: coords.latitude, longitude: coords.longitude };
        const previousLocation = lastMapLocationRef.current;
        const movedMeters = previousLocation
          ? Math.hypot(
            (nextLocation.latitude - previousLocation.latitude) * 111320,
            (nextLocation.longitude - previousLocation.longitude) * 111320 * Math.cos(nextLocation.latitude * Math.PI / 180)
          )
          : Number.POSITIVE_INFINITY;
        const now = Date.now();
        if (!previousLocation || movedMeters >= 100 || now - lastMapUpdateAtRef.current >= 30000) {
          lastMapLocationRef.current = nextLocation;
          lastMapUpdateAtRef.current = now;
          setAgentLocation(nextLocation);
        }
        setLocationError('');
      },
      (error) => {
        setLocationError(error.code === error.PERMISSION_DENIED
          ? 'Allow location access to track your position on the map.'
          : 'Waiting for GPS location. Check that location services are enabled.');
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, [mapStopId]);*/

  
useEffect(() => {
  if (!mapStopId) {
    setAgentLocation(null);
    setLocationError('');
    lastMapLocationRef.current = null;
    lastMapUpdateAtRef.current = 0;
    return undefined;
  }

  if (!navigator.geolocation) {
    setLocationError('GPS location is not supported by this browser.');
    return undefined;
  }

  setAgentLocation(null);
  setLocationError('');

  lastMapLocationRef.current = null;
  lastMapUpdateAtRef.current = 0;

  let active = true;

  const MAX_ACCURACY = 100; // meters
  const MIN_MOVEMENT = 10; // meters
  const UPDATE_INTERVAL = 5000; // milliseconds
  const MAX_SPEED = 45; // meters per second

  const toRadians = (value) => value * Math.PI / 180;

  const calculateDistance = (a, b) => {
    const R = 6371000;

    const lat1 = toRadians(a.latitude);
    const lat2 = toRadians(b.latitude);

    const dLat = lat2 - lat1;
    const dLng = toRadians(b.longitude - a.longitude);

    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) *
      Math.cos(lat2) *
      Math.sin(dLng / 2) ** 2;

    return R * 2 * Math.atan2(
      Math.sqrt(h),
      Math.sqrt(1 - h)
    );
  };

  const calculateBearing = (a, b) => {
    const lat1 = toRadians(a.latitude);
    const lat2 = toRadians(b.latitude);
    const dLng = toRadians(b.longitude - a.longitude);
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2)
      - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  };

  const watchId = navigator.geolocation.watchPosition(
    (position) => {
      if (!active) return;

      const {
        latitude,
        longitude,
        accuracy,
        speed,
        heading
      } = position.coords;

      // Validate coordinates
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180 ||
        (latitude === 0 && longitude === 0)
      ) {
        return;
      }

      // Ignore inaccurate GPS readings
      if (
        !Number.isFinite(accuracy) ||
        accuracy > MAX_ACCURACY
      ) {
        setLocationError(
          `Weak GPS signal. Accuracy: ${Math.round(accuracy || 0)}m. Waiting for better signal.`
        );
        return;
      }

      const nextLocation = {
        latitude,
        longitude,
        accuracy,
        heading: Number.isFinite(heading) ? ((heading % 360) + 360) % 360 : null,
        timestamp: position.timestamp
      };

      const previousLocation = lastMapLocationRef.current;
      const now = Date.now();

      if (previousLocation) {
        const distance = calculateDistance(
          previousLocation,
          nextLocation
        );
        if (!Number.isFinite(nextLocation.heading)) {
          nextLocation.heading = calculateBearing(previousLocation, nextLocation);
        }

        const elapsedSeconds = Math.max(
          1,
          (now - lastMapUpdateAtRef.current) / 1000
        );

        // Reject unrealistic GPS jumps
        const allowedDistance =
          Math.max(
            150,
            elapsedSeconds * MAX_SPEED +
            accuracy +
            previousLocation.accuracy
          );

        if (distance > allowedDistance) {
          setLocationError(
            'GPS position jumped unexpectedly. Waiting for a stable reading.'
          );
          return;
        }

        // Ignore inconsistent GPS speed readings
        if (
          Number.isFinite(speed) &&
          speed > MAX_SPEED
        ) {
          return;
        }

        // Update only when movement or time threshold is reached
        if (
          distance < MIN_MOVEMENT &&
          now - lastMapUpdateAtRef.current < UPDATE_INTERVAL
        ) {
          return;
        }
      }

      lastMapLocationRef.current = nextLocation;
      lastMapUpdateAtRef.current = now;

      setAgentLocation(nextLocation);
      setLocationError('');
    },

    (error) => {
      if (!active) return;

      if (error.code === error.PERMISSION_DENIED) {
        setLocationError(
          'Location permission denied. Please allow GPS access.'
        );
      } else if (error.code === error.POSITION_UNAVAILABLE) {
        setLocationError(
          'GPS position unavailable. Check your device location settings.'
        );
      } else {
        setLocationError(
          'GPS timeout. Waiting for a new location.'
        );
      }
    },

    {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000
    }
  );

  return () => {
    active = false;
    navigator.geolocation.clearWatch(watchId);
  };
}, [mapStopId]);


  useEffect(() => {
    if (!fullscreenMapStopId) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [fullscreenMapStopId]);
  
  // Deliver form state
  const [otpCode, setOtpCode] = useState('');
  const [otpSending, setOtpSending] = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpPopupOpen, setOtpPopupOpen] = useState(false);
  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [otpError, setOtpError] = useState('');
  const [customerAuthToken, setCustomerAuthToken] = useState('');
  const [codCollectionMethod, setCodCollectionMethod] = useState('CASH');
  const [codAmountCollected, setCodAmountCollected] = useState('');
  const [proofPhotoUrl, setProofPhotoUrl] = useState('');
  const otpDigitRefs = useRef([]);

  // Failure form state
  const [failureReason, setFailureReason] = useState('Customer unavailable');
  const [failureNotes, setFailureNotes] = useState('');

  useEffect(() => {
    if (actionType === 'deliver' && selectedStopForAction) return undefined;
    cancelDeliveryPhoneOtp();
    return undefined;
  }, [actionType, selectedStopForAction]);

  useEffect(() => () => cancelDeliveryPhoneOtp(), []);

  if (!agent) {
    return (
      <div className="p-8 text-center text-slate-500">
        No active delivery agent profile found.
      </div>
    );
  }

  const stops = activeBatch?.stops || [];
  const fullscreenStop = stops.find((stop) => stop.orderId === fullscreenMapStopId);
  const pendingCount = stops.filter(s => s.status === 'pending' || s.status === 'reached').length;
  const deliveredCount = stops.filter(s => s.status === 'delivered').length;
  const failedCount = stops.filter(s => s.status === 'failed').length;
  const totalCodPending = stops
    .filter(s => s.status !== 'delivered' && s.paymentMethod === 'COD')
    .reduce((sum, s) => sum + (s.codAmount || 0), 0);

  const handleSendOtp = async (stop) => {
    if (!activeBatch || otpSending) return;
    setOtpSending(true);
    setOtpSent(false);
    setOtpVerified(false);
    setCustomerAuthToken('');
    setOtpDigits(['', '', '', '', '', '']);
    setOtpError('');
    try {
      await sendDeliveryPhoneOtp(stop.phone);
      await prepareDeliveryOtpChallenge(activeBatch.id, stop.orderId);
      setOtpSent(true);
      setOtpPopupOpen(true);
      window.setTimeout(() => otpDigitRefs.current[0]?.focus(), 50);
    } catch (error) {
      await cancelDeliveryPhoneOtp();
      setOtpError(error.message || 'Could not send the customer OTP.');
    } finally {
      setOtpSending(false);
    }
  };

  const handleOpenDeliverModal = (stop) => {
    setFullscreenMapStopId(null);
    setNavigationStartedStopId(null);
    setSelectedStopForAction(stop);
    setActionType('deliver');
    setOtpCode('');
    setOtpSent(false);
    setOtpVerified(false);
    setCustomerAuthToken('');
    setOtpDigits(['', '', '', '', '', '']);
    setOtpPopupOpen(false);
    setOtpError('');
    setCodCollectionMethod('CASH');
    setCodAmountCollected(stop.paymentMethod === 'COD' ? stop.codAmount : '');
    setProofPhotoUrl('https://images.unsplash.com/photo-1549465220-1a8b9238cd48?auto=format&fit=crop&w=400&q=80');
  };

  const handleOtpDigitChange = (index, value) => {
    const digits = value.replace(/\D/g, '').slice(0, 6 - index);
    if (digits.length > 1) {
      setOtpDigits((current) => {
        const next = [...current];
        digits.split('').forEach((digit, offset) => {
          if (index + offset < 6) next[index + offset] = digit;
        });
        return next;
      });
      otpDigitRefs.current[Math.min(index + digits.length, 5)]?.focus();
      return;
    }

    const digit = digits.slice(-1);
    setOtpDigits((current) => {
      const next = [...current];
      next[index] = digit;
      return next;
    });
    if (digit && index < 5) otpDigitRefs.current[index + 1]?.focus();
  };

  const handleOtpDigitKeyDown = (index, event) => {
    if (event.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpDigitRefs.current[index - 1]?.focus();
    }
  };

  const handleOtpDigitPaste = (event) => {
    event.preventDefault();
    const pastedDigits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pastedDigits) return;
    const next = ['', '', '', '', '', ''];
    pastedDigits.split('').forEach((digit, index) => { next[index] = digit; });
    setOtpDigits(next);
    otpDigitRefs.current[Math.min(pastedDigits.length, 5)]?.focus();
  };

  const handleVerifyOtpOnly = async () => {
    const enteredOtp = otpDigits.join('');
    if (!/^\d{6}$/.test(enteredOtp)) {
      setOtpError('Enter the 6-digit OTP sent to the customer.');
      return;
    }

    setOtpVerifying(true);
    setOtpError('');
    try {
      const token = await confirmDeliveryPhoneOtp(enteredOtp);
      setCustomerAuthToken(token);
      setOtpCode(enteredOtp);
      setOtpVerified(true);
      setOtpPopupOpen(false);
      setOtpDigits(['', '', '', '', '', '']);
    } catch (error) {
      setOtpError(error.message || 'OTP verification failed. Please try again.');
    } finally {
      setOtpVerifying(false);
    }
  };

  const handleOpenFailModal = (stop) => {
    setFullscreenMapStopId(null);
    setNavigationStartedStopId(null);
    setSelectedStopForAction(stop);
    setActionType('fail');
    setFailureReason('Customer unavailable');
    setFailureNotes('');
  };

  const handleMarkReached = async (stop) => {
    if (!activeBatch) return;
    try {
      await markDeliveryStopReached(activeBatch.id, stop.orderId);
      await onUpdateStopStatus(activeBatch.id, stop.orderId, { refreshOnly: true });
    } catch (error) {
      alert(`Could not update stop: ${error.message}`);
    }
  };

  const handleConfirmDeliver = async () => {
    if (!selectedStopForAction || !activeBatch) return;
    if (!otpVerified || !customerAuthToken) {
      setOtpError('Verify the customer OTP before completing delivery.');
      return;
    }
    if (selectedStopForAction.paymentMethod === 'COD' && (!codAmountCollected || Number(codAmountCollected) <= 0)) {
      alert('Cash collection required: enter the amount collected from the customer.');
      return;
    }

    setOtpVerifying(true);
    setOtpError('');
    try {
      await verifyDeliveryOtp({
        batchId: activeBatch.id,
        orderId: selectedStopForAction.orderId,
        customerAuthToken,
        proofPhotoUrl,
        codCollectedAmount: selectedStopForAction.paymentMethod === 'COD'
          ? Number(codAmountCollected || selectedStopForAction.codAmount)
          : 0,
        codCollectionMethod: selectedStopForAction.paymentMethod === 'COD'
          ? codCollectionMethod
          : null
      });
      setSelectedStopForAction(null);
      setActionType(null);
      await onUpdateStopStatus(activeBatch.id, selectedStopForAction.orderId, { refreshOnly: true });
    } catch (error) {
      setOtpError(error.message || 'OTP verification failed. The order has not been marked delivered.');
    } finally {
      setOtpVerifying(false);
    }
  };
  const handleConfirmFail = async () => {
    if (!selectedStopForAction || !activeBatch) return;
    if (!failureReason) {
      alert('Please select a failure reason.');
      return;
    }
    try {
      await markDeliveryStopFailed(activeBatch.id, selectedStopForAction.orderId, failureReason, failureNotes);
      setSelectedStopForAction(null);
      setActionType(null);
      await onUpdateStopStatus(activeBatch.id, selectedStopForAction.orderId, { refreshOnly: true });
    } catch (error) {
      alert(`Could not update stop: ${error.message}`);
    }
  };

  const openStopDirections = (stop) => {
    setRouteRequestId((current) => current + 1);
    setMapStopId(stop.orderId);
    setNavigationStartedStopId(null);
    setFullscreenMapStopId(stop.orderId);
  };

  const handleLogout = async () => {
    if (isLoggingOut) return;
    if (!window.confirm('Are you sure you want to sign out?')) return;

    setIsLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      alert(`Could not sign out: ${error.message}`);
      setIsLoggingOut(false);
    }
  };

  return (
    <>
    <div className="delivery-rider-app mx-auto h-[100dvh] w-full max-w-md overflow-x-hidden overflow-y-auto bg-slate-100 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:border-x sm:border-slate-200">
      {/* Top Mobile Bar */}
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-900 px-3.5 py-3 text-white shadow-md" style={{ paddingTop: 'max(env(safe-area-inset-top), 12px)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            {onCloseSimulation && (
              <button
                onClick={onCloseSimulation}
                className="flex items-center justify-center border h-11 w-11 shrink-0 rounded-xl border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                title="Exit Simulation"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div className="flex items-center justify-center text-sm font-bold border rounded-full w-9 h-9 bg-emerald-500/20 text-emerald-400 border-emerald-500/40">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold leading-tight">{agent.name}</h2>
              <p className="text-[11px] text-emerald-400 font-medium">
                {agent.vehicleNumber} • {agent.status === 'on_delivery' ? 'On Delivery' : 'Available'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="text-right">
              <span className="inline-block rounded-md border border-emerald-500/30 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                Rider Portal
              </span>
              <p className="mt-1 max-w-[100px] truncate text-[10px] text-slate-400">{businessSettings.storeAddress || `${businessSettings.storeName || 'Store'} Hub`}</p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              disabled={isLoggingOut}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 disabled:opacity-50"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-4 pt-2 mt-2 text-center border-t divide-x divide-slate-700 border-slate-800">
          <div>
            <span className="block text-[9px] uppercase text-slate-400">Stops</span>
            <p className="text-sm font-bold text-white">{stops.length}</p>
          </div>
          <div>
            <span className="block text-[9px] uppercase text-amber-400">Pending</span>
            <p className="text-sm font-bold text-amber-400">{pendingCount}</p>
          </div>
          <div>
            <span className="block text-[9px] uppercase text-emerald-400">Done</span>
            <p className="text-sm font-bold text-emerald-400">{deliveredCount}</p>
          </div>
          <div>
            <span className="block text-[9px] uppercase text-amber-300">COD</span>
            <p className="text-sm font-bold text-amber-300">₹{totalCodPending}</p>
          </div>
        </div>
      </header>

      {/* Batch Header */}
      {activeBatch ? (
        <div className="p-3">
          <section className="mb-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm" aria-label="Current delivery run">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[9px] font-bold uppercase text-slate-400">Current run</span>
                <h3 className="text-sm font-bold truncate text-slate-900">{activeBatch.batchNumber}</h3>
                <p className="truncate text-[11px] text-slate-500">{activeBatch.clusterLocality || 'Assigned route'}</p>
              </div>
              <div className="text-right shrink-0">
                <span className="inline-block rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700">
                  {activeBatch.status.toUpperCase()}
                </span>
                <p className="mt-1 text-[10px] text-slate-500">~{activeBatch.estimatedMinutes || 0} min</p>
              </div>
            </div>
            {stops.length > 0 && (
              <div className="flex items-center gap-2 mt-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-500"
                    style={{ width: `${Math.round(((deliveredCount + failedCount) / stops.length) * 100)}%` }}
                  />
                </div>
                <span className="text-[10px] font-bold tabular-nums text-slate-500">
                  {deliveredCount + failedCount}/{stops.length}
                </span>
              </div>
            )}
          </section>

          {/* Sequential Order Cards */}
          <div className="space-y-3">
            {stops.map((stop, index) => {
              const isDelivered = stop.status === 'delivered';
              const isFailed = stop.status === 'failed';
              const isReached = stop.status === 'reached';

              return (
                <div
                  key={stop.orderId}
                  className={`bg-white rounded-2xl border p-4 shadow-xs transition-all ${
                    isDelivered
                      ? 'border-emerald-200 bg-emerald-50/20'
                      : isFailed
                      ? 'border-rose-200 bg-rose-50/20'
                      : isReached
                      ? 'border-cyan-400 ring-2 ring-cyan-200'
                      : 'border-slate-200'
                  }`}
                >
                  {/* Stop Header */}
                  <div className="flex items-start justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs ${
                        isDelivered
                          ? 'bg-emerald-600 text-white'
                          : isFailed
                          ? 'bg-rose-600 text-white'
                          : 'bg-slate-900 text-white'
                      }`}>
                        {index + 1}
                      </span>
                      <div>
                        <span className="text-xs font-bold text-slate-900">{stop.orderId}</span>
                        <p className="text-sm font-bold text-slate-800">{stop.customerName}</p>
                      </div>
                    </div>

                    <span className={`text-xs font-bold px-2 py-0.5 rounded ${
                      stop.paymentMethod === 'COD' ? 'bg-amber-100 text-amber-900' : 'bg-blue-100 text-blue-900'
                    }`}>
                      {stop.paymentMethod} {stop.paymentMethod === 'COD' ? `₹${stop.codAmount}` : 'PAID'}
                    </span>
                  </div>

                  {/* Address */}
                  {(() => {
                    const fullAddress = getFullDeliveryAddress(stop);

                    return (
                      <div className="mt-2.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl bg-slate-50 p-2.5">
                        <button
                          type="button"
                          onClick={() => openStopDirections(stop)}
                          className="flex items-center min-w-0 gap-2 text-xs text-left text-slate-600"
                          aria-label={`Open directions to ${fullAddress}`}
                        >
                          <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
                          <span className="flex-1 min-w-0">
                            <span className="block break-words [overflow-wrap:anywhere] font-medium leading-5 text-slate-800">
                              {fullAddress || 'Address not provided'}
                            </span>
                          </span>
                        </button>
                        {stop.phone && (
                          <a
                            href={`tel:${stop.phone}`}
                            className="flex h-11 w-[72px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-2 text-xs font-bold text-white"
                            aria-label={`Call ${stop.customerName}`}
                          >
                            <Phone className="w-4 h-4" />
                            Call
                          </a>
                        )}
                      </div>
                    );
                  })()}

                  {/* Status Banner if Finalized */}
                  {isDelivered && (
                    <div className="mt-3 p-2.5 bg-emerald-100/70 border border-emerald-300 rounded-xl flex items-center justify-between text-xs text-emerald-900 font-semibold">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                        {stop.otpVerified ? 'Doorstep Handover Verified' : 'Handover Completed'}
                      </span>
                      <span className="text-[11px] text-emerald-700">
                        {new Date(stop.deliveredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                  )}

                  {isFailed && (
                    <div className="mt-3 p-2.5 bg-rose-100/70 border border-rose-300 rounded-xl text-xs text-rose-900 font-medium">
                      <div className="flex items-center gap-1.5 font-bold">
                        <XCircle className="w-4 h-4 text-rose-700" />
                        Delivery Failed
                      </div>
                      <p className="text-[11px] text-rose-700 mt-0.5">Reason: {stop.failureReason}</p>
                    </div>
                  )}

                  {/* Action Buttons for Pending / Reached */}
                  {!isDelivered && !isFailed && (
                    <div className="mt-3 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        {!isReached ? (
                          <>
                            <button
                              type="button"
                              onClick={() => openStopDirections(stop)}
                              className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-blue-50 px-3 py-2.5 text-xs font-bold text-blue-700"
                            >
                              <Navigation className="w-4 h-4 text-blue-600" />
                              Direction
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMarkReached(stop)}
                              className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-bold text-white shadow-md"
                            >
                              <MapPin className="w-4 h-4 shrink-0 text-cyan-400" />
                              Reached
                            </button>
                          </>
                        ) : (
                          <div className="grid w-full grid-cols-2 col-span-2 gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenDeliverModal(stop)}
                              className="flex items-center justify-center gap-2 px-3 py-3 text-xs font-bold text-white shadow-md min-h-12 rounded-xl bg-emerald-600"
                            >
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                              Delivered
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenFailModal(stop)}
                              className="flex items-center justify-center gap-2 px-3 py-3 text-xs font-bold text-white shadow-md min-h-12 rounded-xl bg-rose-600"
                            >
                              <XCircle className="w-4 h-4 shrink-0" />
                              Failed
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="p-8 py-12 m-4 text-center bg-white border shadow-sm rounded-3xl border-slate-200">
          <div className="flex items-center justify-center w-16 h-16 mx-auto mb-4 border shadow-xs rounded-2xl bg-amber-50 text-amber-600 border-amber-200">
            <Truck className="w-8 h-8" />
          </div>
          <h3 className="text-lg font-extrabold text-slate-900">No Order Assigned</h3>
          <p className="max-w-xs mx-auto mt-2 text-xs leading-relaxed text-slate-500">
            No active delivery batch or customer orders assigned to your profile yet. Once the Delivery Manager assigns orders to you, all route and customer details will appear here.
          </p>
          <div className="mt-5 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>Status: Available for Assignment</span>
          </div>
        </div>
      )}

      {/* Deliver Order Modal */}
      {actionType === 'deliver' && selectedStopForAction && (
        <div className="fixed inset-0 z-[120] flex items-end justify-center bg-slate-900/70 p-0 backdrop-blur-sm sm:items-center sm:p-3">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="deliver-modal-title"
            className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-sm flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl"
            style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="shrink-0 bg-slate-900 px-4 pb-4 pt-3 text-white">
              <div className="mb-3 flex h-1 w-10 items-center justify-center self-center rounded-full bg-slate-500/70 sm:hidden" aria-hidden="true" />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">Handover checkpoint</p>
                  <h4 id="deliver-modal-title" className="text-lg font-bold leading-tight">Complete delivery</h4>
                  <p className="mt-1 truncate text-xs font-medium text-slate-300">
                    #{selectedStopForAction.orderId} · {selectedStopForAction.customerName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => { setOtpPopupOpen(false); setActionType(null); setSelectedStopForAction(null); }}
                  className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-300 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white"
                  aria-label="Close deliver order modal"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="mt-4 flex items-center" aria-label="Delivery confirmation steps">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-400 text-xs font-black text-slate-950">1</span>
                  <span className="text-xs font-bold text-white">Payment</span>
                </div>
                <div className="mx-2 h-px flex-1 bg-slate-600" aria-hidden="true" />
                <div className="flex items-center gap-2">
                  <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-black ${otpVerified ? 'bg-emerald-400 text-slate-950' : otpSent ? 'bg-blue-400 text-slate-950' : 'bg-slate-700 text-slate-200 ring-1 ring-slate-500'}`}>2</span>
                  <span className={`text-xs font-bold ${otpVerified || otpSent ? 'text-white' : 'text-slate-300'}`}>OTP</span>
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-0 space-y-4 overflow-y-auto px-4 py-4">
              {/* COD Collection Check */}
              {selectedStopForAction.paymentMethod === 'COD' ? (
                <section className="rounded-xl border border-amber-300 bg-amber-50 p-2" aria-labelledby="cash-collection-title">
                  <div className="mb-1 flex items-start justify-between gap-3">
                    <div>
                      <p id="cash-collection-title" className="text-xs font-black uppercase tracking-wider text-amber-950">COD amount</p>
                      <p className="text-[11px] font-medium text-amber-800">Fixed order amount</p>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-right">
                      <p className="text-[10px] font-bold uppercase text-amber-700">Expected</p>
                      <p className="text-sm font-black text-slate-900">₹{selectedStopForAction.codAmount}</p>
                    </div>
                  </div>
                  <label htmlFor="cod-amount" className="sr-only">Collected COD amount</label>
                  <div className="relative">
                    <IndianRupee className="absolute left-3 top-2.5 h-5 w-5 text-amber-700" />
                    <input
                      id="cod-amount"
                      type="number"
                      value={codAmountCollected}
                      readOnly
                      aria-readonly="true"
                      title="Collected COD amount is locked"
                      className="h-10 w-full cursor-not-allowed rounded-lg border border-slate-300 bg-slate-100 pl-10 pr-3 text-lg font-black text-slate-700 outline-none"
                    />
                  </div>
                  <p className="mt-1 text-[11px] font-semibold text-amber-900">
                    Collected amount: ₹{codAmountCollected || '0'}
                  </p>
                </section>
              ) : (
                <section className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5" aria-label="Prepaid order">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                    <CheckCircle2 className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="text-sm font-black text-emerald-950">Already paid</p>
                    <p className="mt-0.5 text-xs font-medium text-emerald-800">UPI / Card · No cash to collect</p>
                  </div>
                </section>
              )}

              {selectedStopForAction.paymentMethod === 'COD' && otpVerified && (
                <section className="rounded-xl border border-slate-200 bg-slate-50 p-3" aria-labelledby="collection-method-title">
                  <p id="collection-method-title" className="text-xs font-black uppercase tracking-wider text-slate-800">
                    Collection method
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="COD collection method">
                    {['CASH', 'UPI'].map((method) => (
                      <button
                        key={method}
                        type="button"
                        role="radio"
                        aria-checked={codCollectionMethod === method}
                        onClick={() => setCodCollectionMethod(method)}
                        className={`min-h-11 rounded-lg border px-3 text-sm font-black outline-none transition-colors focus-visible:ring-2 focus-visible:ring-emerald-600 ${
                          codCollectionMethod === method
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400'
                        }`}
                      >
                        {method === 'CASH' ? 'Cash' : 'UPI'}
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Customer SMS Notification Banner */}
              <section className={`rounded-xl border p-3 ${otpVerified ? 'border-emerald-300 bg-emerald-50' : 'border-blue-200 bg-blue-50'}`} aria-labelledby="otp-status-title">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white ${otpVerified ? 'bg-emerald-600' : 'bg-blue-600'}`}>
                      {otpVerified ? <CheckCircle2 className="h-5 w-5" /> : <Phone className="h-4 w-4" />}
                    </span>
                    <div className="min-w-0">
                      <p id="otp-status-title" className={`text-xs font-black ${otpVerified ? 'text-emerald-950' : 'text-blue-950'}`}>
                        {otpVerified ? 'Verified successfully' : otpSending ? 'Sending OTP…' : otpSent ? 'OTP sent to customer' : 'Customer OTP required'}
                      </p>
                      <p className={`mt-0.5 font-mono text-[11px] font-bold ${otpVerified ? 'text-emerald-700' : 'text-blue-700'}`}>
                        {selectedStopForAction.phone ? `Mobile •••• ${selectedStopForAction.phone.slice(-4)}` : 'Phone number unavailable'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={otpSending || otpVerifying || !selectedStopForAction.phone}
                    onClick={() => handleSendOtp(selectedStopForAction)}
                    className={`min-h-11 shrink-0 rounded-lg border bg-white px-3 text-xs font-black outline-none transition-colors focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50 ${
                      otpVerified
                        ? 'border-emerald-300 text-emerald-800 focus-visible:ring-emerald-600'
                        : 'border-blue-300 text-blue-800 hover:bg-blue-100 focus-visible:ring-blue-600'
                    }`}
                  >
                    {otpVerified ? 'Resend' : otpSent ? 'Resend' : otpSending ? 'Sending' : 'Send OTP'}
                  </button>
                </div>
                <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
                  Protected by reCAPTCHA. Google{' '}
                  <a className="underline underline-offset-2" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Privacy</a>{' · '}
                  <a className="underline underline-offset-2" href="https://policies.google.com/terms" target="_blank" rel="noreferrer">Terms</a>
                </p>
              </section>

              {otpError && (
                <div id="delivery-otp-error" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-bold text-rose-800" role="alert">
                  <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
                  <span>{otpError}</span>
                </div>
              )}
              {otpSent && !otpVerified && !otpError && <p id="delivery-otp-expiry" className="sr-only">The OTP expires after 10 minutes.</p>}

              <div className={`flex items-center gap-3 rounded-xl border p-3 ${otpVerifying ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50'}`}>
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 text-emerald-300">
                  {otpVerifying ? <RefreshCw className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-5 w-5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-black text-slate-900">Secure doorstep handover</p>
                  <p className="mt-0.5 text-[11px] font-medium text-slate-600">
                    {otpVerifying
                      ? 'Verifying customer phone…'
                      : otpVerified
                      ? 'Phone verified · ready to complete'
                      : otpSent
                      ? 'OTP sent · enter code in popup'
                      : 'Send the OTP before completing'}
                  </p>
                </div>
                {otpVerified && (
                  <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-1 text-[10px] font-black text-emerald-800">Verified</span>
                )}
              </div>
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-white p-3">
              <button
                type="button"
                onClick={handleConfirmDeliver}
                disabled={!otpVerified || otpSending || otpVerifying}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-black text-white shadow-lg shadow-emerald-900/10 outline-none transition-colors hover:bg-emerald-700 focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none"
              >
                {otpVerifying ? <RefreshCw className="h-5 w-5 animate-spin" /> : <CheckCircle2 className="h-5 w-5" />}
                {otpVerifying ? 'Completing delivery…' : 'Complete delivery'}
              </button>
            </div>
          </div>
        </div>
      )}

      {otpPopupOpen && selectedStopForAction && createPortal(
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="otp-popup-title"
        >
          <div className="w-full max-w-[340px] rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-black uppercase tracking-[0.16em] text-blue-700">Customer verification</p>
                <h4 id="otp-popup-title" className="mt-1 text-lg font-black text-slate-950">Enter 6-digit OTP</h4>
              </div>
              <button
                type="button"
                onClick={() => setOtpPopupOpen(false)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-slate-500 outline-none hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-slate-500"
                aria-label="Close OTP popup"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-xs font-medium text-slate-600">
              Code sent to •••• {selectedStopForAction.phone?.slice(-4)}
            </p>

            <div className="mt-4 grid grid-cols-6 gap-2" onPaste={handleOtpDigitPaste}>
              {otpDigits.map((digit, index) => (
                <input
                  key={index}
                  ref={(element) => { otpDigitRefs.current[index] = element; }}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={index === 0 ? 6 : 1}
                  name={index === 0 ? 'one-time-code' : undefined}
                  autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  value={digit}
                  onChange={(event) => handleOtpDigitChange(index, event.target.value)}
                  onKeyDown={(event) => handleOtpDigitKeyDown(index, event)}
                  aria-label={`OTP digit ${index + 1}`}
                  className="h-12 min-w-0 rounded-lg border border-slate-300 bg-slate-50 text-center text-lg font-black text-slate-950 outline-none focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-500"
                />
              ))}
            </div>

            <p className="mt-2 text-[11px] font-medium text-slate-500">The OTP expires after 10 minutes.</p>

            {otpError && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800" role="alert">
                <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
                <span>{otpError}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleVerifyOtpOnly}
              disabled={otpVerifying || otpDigits.join('').length !== 6}
              className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-black text-white outline-none transition-colors hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
            >
              {otpVerifying ? <RefreshCw className="h-5 w-5 animate-spin" /> : <ShieldCheck className="h-5 w-5" />}
              {otpVerifying ? 'Verifying phone…' : 'Verify'}
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Report Delivery Failure Modal */}
      {actionType === 'fail' && selectedStopForAction && (
        <div className="fixed inset-0 z-[120] flex items-end justify-center bg-slate-900/70 p-0 backdrop-blur-sm sm:items-center sm:p-3">
          <div
            className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-sm flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl"
            style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b shrink-0 border-slate-100">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Report Delivery Failure</h4>
                <p className="text-xs text-slate-500">{selectedStopForAction.orderId} • {selectedStopForAction.customerName}</p>
              </div>
              <button onClick={() => { setActionType(null); setSelectedStopForAction(null); }} className="flex items-center justify-center h-11 w-11 text-slate-400">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 px-4 py-4 space-y-4 overflow-y-auto">
              <div>
                <label className="block mb-1 text-xs font-bold tracking-wider uppercase text-slate-700">
                  Reason for Failure *
                </label>
                <select
                  value={failureReason}
                  onChange={(e) => setFailureReason(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-medium bg-white border rounded-lg outline-none border-slate-300 focus:ring-2 focus:ring-rose-500"
                >
                  <option value="Customer unavailable">Customer unavailable / Phone not reachable</option>
                  <option value="Wrong address">Wrong or incomplete address</option>
                  <option value="Customer refused">Customer refused order / Cancelled at door</option>
                  <option value="Payment issue">Payment issue (COD cash unavailable / UPI failed)</option>
                  <option value="Product issue">Product package damaged / Leaked in transit</option>
                  <option value="Delivery location inaccessible">Delivery location inaccessible / Road blocked</option>
                  <option value="Other">Other reason (describe below)</option>
                </select>
              </div>

              <div>
                <label className="block mb-1 text-xs font-bold tracking-wider uppercase text-slate-700">
                  Rider Field Remarks (Optional)
                </label>
                <textarea
                  rows={2}
                  value={failureNotes}
                  onChange={(e) => setFailureNotes(e.target.value)}
                  placeholder="e.g. Called customer 3 times, gate locked."
                  className="w-full px-3 py-2 text-xs border rounded-lg outline-none resize-none border-slate-300 focus:ring-2 focus:ring-rose-500"
                />
              </div>
            </div>

            <div className="p-3 bg-white border-t shrink-0 border-slate-100">
            <button
              type="button"
              onClick={handleConfirmFail}
              className="flex items-center justify-center w-full gap-2 py-3 text-sm font-bold text-white shadow-md min-h-12 rounded-xl bg-rose-600"
            >
              <AlertTriangle className="w-5 h-5" />
              Confirm Delivery Failure
            </button>
            </div>
          </div>
        </div>
      )}
    </div>
    {fullscreenStop && createPortal((() => {
      const destination = getFullDeliveryAddress(fullscreenStop);
      const origin = agentLocation
        ? `${agentLocation.latitude},${agentLocation.longitude}`
        : '';
      const navigationStarted = navigationStartedStopId === fullscreenStop.orderId;
      const googleMapsApiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
      const googleMapsKeyQuery = googleMapsApiKey
        ? `&key=${encodeURIComponent(googleMapsApiKey)}`
        : '';
      const mapUrl = origin
        ? `https://maps.google.com/maps?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}&dirflg=d&travelmode=driving&output=embed${navigationStarted ? '&nav=1' : ''}${googleMapsKeyQuery}`
        : `https://maps.google.com/maps?q=${encodeURIComponent(destination)}&travelmode=driving&output=embed${googleMapsKeyQuery}`;
      const isReached = fullscreenStop.status === 'reached';

      return (
        <div className="fixed inset-0 z-[100] flex h-[100dvh] w-screen flex-col bg-white" role="dialog" aria-modal="true" aria-label={`Full screen map to ${fullscreenStop.customerName}`}>
          <header
            className="flex items-center justify-between gap-3 px-4 pb-3 text-white shadow-md shrink-0 bg-slate-900"
            style={{ paddingTop: 'max(env(safe-area-inset-top), 12px)' }}
          >
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-300">{activeBatch?.batchNumber || 'Current delivery'}</p>
              <p className="text-sm font-bold truncate">{fullscreenStop.customerName}</p>
              <p className="truncate text-[11px] text-slate-300">{destination}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setFullscreenMapStopId(null);
                setNavigationStartedStopId(null);
                setMapStopId(null);
              }}
              className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-slate-700 px-3 text-xs font-bold text-white hover:bg-slate-600"
              aria-label="Close full screen map"
            >
              <X className="w-4 h-4" /> Close
            </button>
          </header>

          <div className="relative flex-1 min-h-0 bg-slate-100">
            <GoogleLiveNavigationMap
              stop={fullscreenStop}
              agentLocation={agentLocation}
              navigationStarted={navigationStarted}
              routeRequestId={routeRequestId}
            />
            <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-white/95 px-3 py-2 text-[11px] font-bold text-slate-800 shadow-md">
              {navigationStarted ? (
                <span className="flex items-center gap-1.5 text-blue-700">
                  <Navigation className="h-3.5 w-3.5" /> Navigation running
                </span>
              ) : agentLocation ? (
                <span className="flex items-center gap-1.5 text-emerald-700">
                  <span className="w-2 h-2 rounded-full animate-pulse bg-emerald-500" /> Live location
                </span>
              ) : 'Locating delivery agent…'}
            </div>
          </div>

          {locationError && (
            <p className="shrink-0 bg-amber-50 px-4 py-2 text-[11px] text-amber-800" role="status">{locationError}</p>
          )}

          <footer
            className="px-3 pt-3 bg-white border-t shrink-0 border-slate-200"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}
          >
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setNavigationStartedStopId(
                  navigationStarted ? null : fullscreenStop.orderId
                )}
                className={`relative flex min-h-12 items-center overflow-hidden rounded-xl px-2 py-3 text-xs font-bold text-white shadow-md ${
                  navigationStarted ? 'justify-start bg-rose-600' : 'justify-center bg-emerald-600'
                }`}
              >
                {navigationStarted ? (
                  <>
                    <span className="absolute inset-x-0 z-10 text-left left-8 top-4">Stop</span>
                    <span className="absolute h-3 delivery-road-line bottom-2 left-1 right-1" />
                    <Bike className="absolute z-10 w-5 h-5 delivery-bike-running bottom-4 right-8" />
                  </>
                ) : (
                  <>
                    <Bike className="w-5 h-5" />
                    Start
                  </>
                )}
              </button>
              <a
                href={`tel:${fullscreenStop.phone}`}
                className="flex items-center justify-center gap-2 px-3 py-3 text-xs font-bold text-white min-h-12 rounded-xl bg-slate-900"
              >
                <Phone className="w-4 h-4 text-emerald-400" /> Call
              </a>
              {!isReached ? (
                <button
                  type="button"
                  onClick={() => handleMarkReached(fullscreenStop)}
                  className="flex items-center justify-center gap-2 px-3 py-3 text-xs font-bold text-white min-h-12 rounded-xl bg-slate-900"
                >
                  <MapPin className="w-4 h-4 text-cyan-400" /> Reached
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenDeliverModal(fullscreenStop)}
                    className="flex items-center justify-center gap-2 px-3 py-3 text-xs font-bold text-white shadow-md min-h-12 rounded-xl bg-emerald-600"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    Delivered
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenFailModal(fullscreenStop)}
                    className="flex items-center justify-center col-span-3 gap-2 px-3 py-3 text-xs font-bold text-white shadow-md min-h-12 rounded-xl bg-rose-600"
                  >
                    <XCircle className="w-4 h-4 shrink-0" />
                    Mark Failed
                  </button>
                </>
              )}
            </div>
          </footer>
        </div>
      );
    })(), document.body)}
    </>
  );
};

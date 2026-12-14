import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { 
  Truck, Phone, Navigation, CheckCircle2, XCircle, AlertTriangle, 
  Camera, KeyRound, IndianRupee, MapPin, Clock, ArrowLeft, RefreshCw,
  FileCheck, ThumbsUp, ShieldCheck, Maximize2, X
} from 'lucide-react';
import { useBusinessSettings } from '../../hooks/useBusinessSettings';
import { prepareDeliveryOtpChallenge, verifyDeliveryOtp, markDeliveryStopReached, markDeliveryStopFailed } from '../../firebase/deliveryService';
import { cancelDeliveryPhoneOtp, confirmDeliveryPhoneOtp, sendDeliveryPhoneOtp } from '../../firebase/deliveryPhoneAuthService';

export const DeliveryAgentMobileView = ({ 
  agent, 
  activeBatch, 
  onUpdateStopStatus, 
  onCloseSimulation = null 
}) => {
  const businessSettings = useBusinessSettings();
  const [selectedStopForAction, setSelectedStopForAction] = useState(null);
  const [actionType, setActionType] = useState(null); // 'deliver' | 'fail'
  const [mapStopId, setMapStopId] = useState(null);
  const [fullscreenMapStopId, setFullscreenMapStopId] = useState(null);
  const [agentLocation, setAgentLocation] = useState(null);
  const [locationError, setLocationError] = useState('');
  const lastMapLocationRef = useRef(null);
  const lastMapUpdateAtRef = useRef(0);

  useEffect(() => {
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
  const [otpError, setOtpError] = useState('');
  const [codAmountCollected, setCodAmountCollected] = useState('');
  const [proofPhotoUrl, setProofPhotoUrl] = useState('');
  const [signatureCaptured, setSignatureCaptured] = useState(false);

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
    setOtpError('');
    try {
      await sendDeliveryPhoneOtp(stop.phone);
      await prepareDeliveryOtpChallenge(activeBatch.id, stop.orderId);
      setOtpSent(true);
    } catch (error) {
      await cancelDeliveryPhoneOtp();
      setOtpError(error.message || 'Could not send the customer OTP.');
    } finally {
      setOtpSending(false);
    }
  };

  const handleOpenDeliverModal = (stop) => {
    setFullscreenMapStopId(null);
    setSelectedStopForAction(stop);
    setActionType('deliver');
    setOtpCode('');
    setOtpSent(false);
    setOtpError('');
    setCodAmountCollected(stop.paymentMethod === 'COD' ? stop.codAmount : '');
    setProofPhotoUrl('https://images.unsplash.com/photo-1549465220-1a8b9238cd48?auto=format&fit=crop&w=400&q=80');
    setSignatureCaptured(false);
  };

  const handleOpenFailModal = (stop) => {
    setFullscreenMapStopId(null);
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
    const enteredOtp = otpCode.trim();
    if (!/^\d{6}$/.test(enteredOtp)) {
      setOtpError('Enter the 6-digit OTP sent to the customer.');
      return;
    }
    if (selectedStopForAction.paymentMethod === 'COD' && (!codAmountCollected || Number(codAmountCollected) <= 0)) {
      alert('Cash collection required: enter the amount collected from the customer.');
      return;
    }

    setOtpVerifying(true);
    setOtpError('');
    try {
      const customerAuthToken = await confirmDeliveryPhoneOtp(enteredOtp);
      await verifyDeliveryOtp({
        batchId: activeBatch.id,
        orderId: selectedStopForAction.orderId,
        customerAuthToken,
        proofPhotoUrl,
        codCollectedAmount: selectedStopForAction.paymentMethod === 'COD'
          ? Number(codAmountCollected || selectedStopForAction.codAmount)
          : 0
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
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
                title="Exit Simulation"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <div className="w-9 h-9 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 flex items-center justify-center font-bold text-sm">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold leading-tight">{agent.name}</h2>
              <p className="text-[11px] text-emerald-400 font-medium">
                {agent.vehicleNumber} • {agent.status === 'on_delivery' ? 'On Delivery' : 'Available'}
              </p>
            </div>
          </div>

          <div className="shrink-0 text-right">
            <span className="inline-block rounded-md border border-emerald-500/30 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
              Rider Portal
            </span>
            <p className="mt-1 max-w-[140px] truncate text-[10px] text-slate-400">{businessSettings.storeAddress || `${businessSettings.storeName || 'Store'} Hub`}</p>
          </div>
        </div>

        <div className="mt-2 grid grid-cols-4 divide-x divide-slate-700 border-t border-slate-800 pt-2 text-center">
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
                <h3 className="truncate text-sm font-bold text-slate-900">{activeBatch.batchNumber}</h3>
                <p className="truncate text-[11px] text-slate-500">{activeBatch.clusterLocality || 'Assigned route'}</p>
              </div>
              <div className="shrink-0 text-right">
                <span className="inline-block rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700">
                  {activeBatch.status.toUpperCase()}
                </span>
                <p className="mt-1 text-[10px] text-slate-500">~{activeBatch.estimatedMinutes || 0} min</p>
              </div>
            </div>
            {stops.length > 0 && (
              <div className="mt-2 flex items-center gap-2">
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
                  <div className="mt-2.5 text-xs text-slate-600 flex items-start gap-1.5 bg-slate-50 p-2.5 rounded-xl">
                    <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-medium text-slate-800">{stop.address}</p>
                      {stop.locality && <p className="text-[11px] text-slate-500">{stop.locality}</p>}
                    </div>
                  </div>

                  {/* Status Banner if Finalized */}
                  {isDelivered && (
                    <div className="mt-3 p-2.5 bg-emerald-100/70 border border-emerald-300 rounded-xl flex items-center justify-between text-xs text-emerald-900 font-semibold">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                        Handover Completed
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
                      {/* Navigation & Call Row */}
                      <div className={`grid ${mapStopId === stop.orderId ? 'grid-cols-1' : 'grid-cols-2'} gap-2`}>
                        {mapStopId !== stop.orderId && (
                          <a
                            href={`tel:${stop.phone}`}
                            className="flex items-center justify-center gap-2 py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs transition-colors"
                          >
                            <Phone className="w-4 h-4 text-emerald-600" />
                            Call Customer
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => setMapStopId(mapStopId === stop.orderId ? null : stop.orderId)}
                          aria-expanded={mapStopId === stop.orderId}
                          className="flex items-center justify-center gap-2 py-2.5 px-3 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-xl font-bold text-xs transition-colors"
                        >
                          <Navigation className="w-4 h-4 text-blue-600" />
                          {mapStopId === stop.orderId ? 'Hide Map' : 'GPS Directions'}
                        </button>
                      </div>

                      {mapStopId === stop.orderId && fullscreenMapStopId !== stop.orderId && (() => {
                        const destination = [stop.address, stop.locality].filter(Boolean).join(', ');
                        const origin = agentLocation
                          ? `${agentLocation.latitude},${agentLocation.longitude}`
                          : '';
                        const mapUrl = origin
                          ? `https://maps.google.com/maps?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}&output=embed`
                          : `https://maps.google.com/maps?q=${encodeURIComponent(destination)}&output=embed`;

                        return (
                          <div className="relative z-10 mt-3 flex flex-col overflow-hidden rounded-xl border border-blue-200 bg-white">
                            <div className="flex items-center justify-between gap-2 px-3 py-2 bg-blue-50 text-[11px]">
                              <span className="font-semibold text-blue-900 truncate">Live route to {stop.customerName}</span>
                              {agentLocation && (
                                <span className="flex shrink-0 items-center gap-1 text-emerald-700 font-bold">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  LIVE
                                </span>
                              )}
                            </div>
                            <div className="relative h-[55vh] min-h-[280px] max-h-[520px] w-full">
                              <iframe
                                key={`${stop.orderId}-${origin || 'destination'}`}
                                title={`Live route to ${stop.customerName}`}
                                src={mapUrl}
                                className="w-full h-full border-0"
                                loading="lazy"
                                referrerPolicy="no-referrer-when-downgrade"
                                allow="geolocation"
                              />
                              <button
                                type="button"
                                onClick={() => setFullscreenMapStopId(stop.orderId)}
                                className="absolute top-3 right-3 z-10 flex items-center gap-1.5 rounded-lg bg-white/95 px-3 py-2 text-xs font-bold text-slate-800 shadow-lg border border-slate-200"
                                aria-label="Show map full screen"
                              >
                                <Maximize2 className="w-4 h-4" /> Full screen
                              </button>
                            </div>
                            {locationError && (
                              <p className="px-3 py-2 text-[11px] text-amber-800 bg-amber-50" role="status">
                                {locationError}
                              </p>
                            )}
                          </div>
                        );
                      })()}

                      <div className="grid grid-cols-1 gap-2">
                        {mapStopId === stop.orderId && (
                          <a
                            href={`tel:${stop.phone}`}
                            className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-bold text-white"
                          >
                            <Phone className="h-4 w-4 text-emerald-400" />
                            Call Customer
                          </a>
                        )}

                        {!isReached ? (
                          <button
                            type="button"
                            onClick={() => handleMarkReached(stop)}
                            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-xs font-bold text-white shadow-md"
                          >
                            <MapPin className="h-4 w-4 shrink-0 text-cyan-400" />
                            Mark Reached
                          </button>
                        ) : (
                          <div className="grid w-full grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenDeliverModal(stop)}
                              className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 py-3 text-xs font-bold text-white shadow-md"
                            >
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              Delivered
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenFailModal(stop)}
                              className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-rose-600 px-3 py-3 text-xs font-bold text-white shadow-md"
                            >
                              <XCircle className="h-4 w-4 shrink-0" />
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
        <div className="p-8 text-center bg-white m-4 rounded-3xl border border-slate-200 shadow-sm py-12">
          <div className="w-16 h-16 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto mb-4 border border-amber-200 shadow-xs">
            <Truck className="w-8 h-8" />
          </div>
          <h3 className="text-lg font-extrabold text-slate-900">No Order Assigned</h3>
          <p className="text-xs text-slate-500 max-w-xs mx-auto mt-2 leading-relaxed">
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
            className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-sm flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl"
            style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Confirm Delivery Handover</h4>
                <p className="text-xs text-slate-500">{selectedStopForAction.orderId} • {selectedStopForAction.customerName}</p>
              </div>
              <button onClick={() => { setActionType(null); setSelectedStopForAction(null); }} className="flex h-11 w-11 items-center justify-center text-slate-400">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
              {/* COD Collection Check */}
              {selectedStopForAction.paymentMethod === 'COD' ? (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl">
                  <label className="block text-xs font-bold text-amber-900 uppercase tracking-wider mb-1">
                    Collect Cash on Delivery (₹) *
                  </label>
                  <div className="relative">
                    <IndianRupee className="w-4 h-4 absolute left-3 top-2.5 text-amber-700" />
                    <input
                      type="number"
                      value={codAmountCollected}
                      onChange={(e) => setCodAmountCollected(e.target.value)}
                      placeholder="e.g. 540"
                      className="w-full pl-9 pr-3 py-2 text-base font-bold text-slate-900 bg-white border border-amber-300 rounded-lg focus:ring-2 focus:ring-amber-500 outline-none"
                    />
                  </div>
                  <p className="text-[11px] text-amber-800 mt-1">Expected bill amount: ₹{selectedStopForAction.codAmount}</p>
                </div>
              ) : (
                <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-medium">
                  ✓ Prepaid Order (UPI/Card). No cash to collect.
                </div>
              )}

              {/* Customer SMS Notification Banner */}
              <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Phone className="w-4 h-4 text-blue-600 shrink-0" />
                  <div>
                    <p className="font-bold text-[11px] leading-tight">
                      {otpSending ? 'Sending Firebase OTP…' : otpSent ? 'OTP sent to customer' : 'OTP not sent'}
                    </p>
                    <p className="text-[10px] text-blue-700 font-mono">
                      {selectedStopForAction.phone ? `••••${selectedStopForAction.phone.slice(-4)}` : 'Phone number unavailable'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={otpSending || !selectedStopForAction.phone}
                  onClick={() => handleSendOtp(selectedStopForAction)}
                  className="shrink-0 rounded-lg border border-blue-300 bg-white px-2.5 py-1.5 text-[10px] font-bold text-blue-800 disabled:opacity-50"
                >{otpSent ? 'Resend OTP' : 'Send OTP'}</button>
              </div>
              <p className="text-[10px] text-slate-500">
                This site is protected by reCAPTCHA. The Google{' '}
                <a className="underline" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>{' '}
                and{' '}
                <a className="underline" href="https://policies.google.com/terms" target="_blank" rel="noreferrer">Terms of Service</a>{' '}
                apply.
              </p>

              {/* Customer OTP */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Customer 6-Digit Delivery OTP *
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type="text"
                    maxLength={6}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter OTP provided by customer"
                    className="w-full pl-9 pr-3 py-2 text-sm font-semibold tracking-wider border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>

              {otpError && <p className="text-xs font-medium text-rose-700" role="alert">{otpError}</p>}
              {otpSent && <p className="text-[11px] text-slate-500">Ask the customer for the code. It expires after 10 minutes.</p>}

              {/* Proof of Delivery / Signature Toggle */}
              <div className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl">
                <div className="flex items-center gap-2">
                  <FileCheck className="w-4 h-4 text-emerald-600" />
                  <span className="text-xs font-semibold text-slate-700">Doorstep Handover Verified</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSignatureCaptured(!signatureCaptured)}
                  className={`px-3 py-1 text-xs font-bold rounded-lg border transition-colors ${
                    signatureCaptured
                      ? 'bg-emerald-600 text-white border-emerald-700'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  {signatureCaptured ? '✓ Verified' : 'Tap to Verify'}
                </button>
              </div>
            </div>

            <div className="shrink-0 border-t border-slate-100 bg-white p-3">
            <button
              type="button"
              onClick={handleConfirmDeliver}
              disabled={!otpSent || otpSending || otpVerifying}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-bold text-white shadow-md transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="w-5 h-5" />
              {otpVerifying ? 'Verifying OTP…' : 'Verify OTP & Complete Handover'}
            </button>
            </div>
          </div>
        </div>
      )}

      {/* Report Delivery Failure Modal */}
      {actionType === 'fail' && selectedStopForAction && (
        <div className="fixed inset-0 z-[120] flex items-end justify-center bg-slate-900/70 p-0 backdrop-blur-sm sm:items-center sm:p-3">
          <div
            className="flex max-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full max-w-sm flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl"
            style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-4 py-3">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Report Delivery Failure</h4>
                <p className="text-xs text-slate-500">{selectedStopForAction.orderId} • {selectedStopForAction.customerName}</p>
              </div>
              <button onClick={() => { setActionType(null); setSelectedStopForAction(null); }} className="flex h-11 w-11 items-center justify-center text-slate-400">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Reason for Failure *
                </label>
                <select
                  value={failureReason}
                  onChange={(e) => setFailureReason(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-rose-500 outline-none bg-white font-medium"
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
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  Rider Field Remarks (Optional)
                </label>
                <textarea
                  rows={2}
                  value={failureNotes}
                  onChange={(e) => setFailureNotes(e.target.value)}
                  placeholder="e.g. Called customer 3 times, gate locked."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-rose-500 outline-none resize-none"
                />
              </div>
            </div>

            <div className="shrink-0 border-t border-slate-100 bg-white p-3">
            <button
              type="button"
              onClick={handleConfirmFail}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-rose-600 py-3 text-sm font-bold text-white shadow-md"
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
      const destination = [fullscreenStop.address, fullscreenStop.locality].filter(Boolean).join(', ');
      const origin = agentLocation
        ? `${agentLocation.latitude},${agentLocation.longitude}`
        : '';
      const mapUrl = origin
        ? `https://maps.google.com/maps?saddr=${encodeURIComponent(origin)}&daddr=${encodeURIComponent(destination)}&output=embed`
        : `https://maps.google.com/maps?q=${encodeURIComponent(destination)}&output=embed`;
      const isReached = fullscreenStop.status === 'reached';

      return (
        <div className="fixed inset-0 z-[100] flex h-[100dvh] w-screen flex-col bg-white" role="dialog" aria-modal="true" aria-label={`Full screen map to ${fullscreenStop.customerName}`}>
          <header
            className="flex shrink-0 items-center justify-between gap-3 bg-slate-900 px-4 pb-3 text-white shadow-md"
            style={{ paddingTop: 'max(env(safe-area-inset-top), 12px)' }}
          >
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-300">{activeBatch?.batchNumber || 'Current delivery'}</p>
              <p className="truncate text-sm font-bold">{fullscreenStop.customerName}</p>
              <p className="truncate text-[11px] text-slate-300">{destination}</p>
            </div>
            <button
              type="button"
              onClick={() => setFullscreenMapStopId(null)}
              className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-slate-700 px-3 text-xs font-bold text-white hover:bg-slate-600"
              aria-label="Close full screen map"
            >
              <X className="h-4 w-4" /> Close
            </button>
          </header>

          <div className="relative min-h-0 flex-1 bg-slate-100">
            <iframe
              key={`fullscreen-${fullscreenStop.orderId}-${origin || 'destination'}`}
              title={`Live route to ${fullscreenStop.customerName}`}
              src={mapUrl}
              className="h-full w-full border-0"
              loading="eager"
              referrerPolicy="no-referrer-when-downgrade"
              allow="geolocation"
            />
            <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-white/95 px-3 py-2 text-[11px] font-bold text-slate-800 shadow-md">
              {agentLocation ? (
                <span className="flex items-center gap-1.5 text-emerald-700">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> Live location
                </span>
              ) : 'Locating delivery agent…'}
            </div>
          </div>

          {locationError && (
            <p className="shrink-0 bg-amber-50 px-4 py-2 text-[11px] text-amber-800" role="status">{locationError}</p>
          )}

          <footer
            className="shrink-0 border-t border-slate-200 bg-white px-3 pt-3"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}
          >
            <div className="grid grid-cols-2 gap-2">
              <a
                href={`tel:${fullscreenStop.phone}`}
                className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-3 text-xs font-bold text-white"
              >
                <Phone className="h-4 w-4 text-emerald-400" /> Call
              </a>
              {!isReached ? (
                <button
                  type="button"
                  onClick={() => handleMarkReached(fullscreenStop)}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-3 text-xs font-bold text-white"
                >
                  <MapPin className="h-4 w-4 text-cyan-400" /> Reached
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenDeliverModal(fullscreenStop)}
                    className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 py-3 text-xs font-bold text-white shadow-md"
                  >
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    Delivered
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenFailModal(fullscreenStop)}
                    className="col-span-2 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-rose-600 px-3 py-3 text-xs font-bold text-white shadow-md"
                  >
                    <XCircle className="h-4 w-4 shrink-0" />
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

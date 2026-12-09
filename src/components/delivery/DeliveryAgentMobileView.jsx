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
      await sendDeliveryPhoneOtp(stop.phone, 'delivery-otp-recaptcha');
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
    handleSendOtp(stop);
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
    <div id="delivery-otp-recaptcha" className="delivery-otp-recaptcha fixed bottom-0 right-0 z-[100]" />
    <div className="max-w-md mx-auto bg-slate-100 min-h-screen pb-16 shadow-2xl border-x border-slate-200">
      {/* Top Mobile Bar */}
      <div className="bg-slate-900 text-white p-4 sticky top-16 z-20 shadow-md">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {onCloseSimulation && (
              <button
                onClick={onCloseSimulation}
                className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-slate-300"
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

          <div className="text-right">
            <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              Rider Portal
            </span>
            <p className="mt-1 max-w-[150px] text-[10px] text-slate-400">{businessSettings.storeAddress || `${businessSettings.storeName || 'Store'} Hub address not configured`}</p>
          </div>
        </div>

        {/* Quick KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-4 pt-3 border-t border-slate-800 text-center">
          <div className="bg-slate-800/80 p-2 rounded-xl">
            <span className="text-[10px] text-slate-400 uppercase">Assigned</span>
            <p className="text-base font-bold text-white">{stops.length}</p>
          </div>
          <div className="bg-slate-800/80 p-2 rounded-xl">
            <span className="text-[10px] text-amber-400 uppercase">Pending</span>
            <p className="text-base font-bold text-amber-400">{pendingCount}</p>
          </div>
          <div className="bg-slate-800/80 p-2 rounded-xl">
            <span className="text-[10px] text-emerald-400 uppercase">Delivered</span>
            <p className="text-base font-bold text-emerald-400">{deliveredCount}</p>
          </div>
          <div className="bg-slate-800/80 p-2 rounded-xl">
            <span className="text-[10px] text-cyan-400 uppercase">COD Due</span>
            <p className="text-sm font-bold text-cyan-300">₹{totalCodPending}</p>
          </div>
        </div>
      </div>

      {/* Batch Header */}
      {activeBatch ? (
        <div className="p-4">
          <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs mb-3">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase">Current Run</span>
                <h3 className="text-xs font-bold text-slate-900">{activeBatch.batchNumber}</h3>
                <p className="text-[11px] text-slate-500">{activeBatch.clusterLocality}</p>
              </div>
              <div className="text-right">
                <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                  {activeBatch.status.toUpperCase()}
                </span>
                <p className="text-[10px] text-slate-400 mt-1">Est. {activeBatch.estimatedMinutes} mins</p>
              </div>
            </div>
          </div>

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

                      <div className='flex flex-row gap-2'>

                        {mapStopId === stop.orderId && (
                        <a
                          href={`tel:${stop.phone}`}
                          className="flex w-[100%] items-center justify-center gap-2 py-2.5 px-3 bg-slate-900 hover:bg-slate-200 text-white rounded-xl font-bold text-xs transition-colors"
                        >
                          <Phone className="w-4 h-4 text-emerald-600" />
                          Call Customer
                        </a>
                      )}

                      {/* Primary Execution Buttons: Large & Easy to Tap */}
                      {!isReached ? (
                        <button
                          type="button"
                          onClick={() => handleMarkReached(stop)}
                          className="flex items-center justify-center w-full py-3 px-4 gap-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs sm:text-sm text-center shadow-md transition-colors"
                        >
                          <MapPin className="w-4 h-4 text-cyan-400 shrink-0" />
                          <span>Mark Reached Location</span>
                        </button>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 w-[200%]">
                          <button
                            type="button"
                            onClick={() => handleOpenDeliverModal(stop)}
                            className="flex items-center justify-center w-full py-3 px-4 gap-2 bg-emerald-600 hover:bg--emerald-700 text-white rounded-xl font-bold text-xs sm:text-sm text-center shadow-md transition-colors"
                          >
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            Deliver Order
                          </button>

                          <button
                            type="button"
                            onClick={() => handleOpenFailModal(stop)}
                            className="flex items-center justify-center w-full px-3 gap-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-xs text-center shadow-md transition-colors"
                          >
                            <XCircle className="w-4 h-4 shrink-0" />
                            Mark Failed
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
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-3">
          <div className="bg-white rounded-2xl w-full max-w-sm overflow-hidden p-5 shadow-2xl animate-in fade-in slide-in-from-bottom duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Confirm Delivery Handover</h4>
                <p className="text-xs text-slate-500">{selectedStopForAction.orderId} • {selectedStopForAction.customerName}</p>
              </div>
              <button onClick={() => setActionType(null)} className="text-slate-400 p-1">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 py-4">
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

            <button
              type="button"
              onClick={handleConfirmDeliver}
              disabled={!otpSent || otpSending || otpVerifying}
              className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-sm shadow-md transition-colors flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="w-5 h-5" />
              {otpVerifying ? 'Verifying OTP…' : 'Verify OTP & Complete Handover'}
            </button>
          </div>
        </div>
      )}

      {/* Report Delivery Failure Modal */}
      {actionType === 'fail' && selectedStopForAction && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-3">
          <div className="bg-white rounded-2xl w-full max-w-sm overflow-hidden p-5 shadow-2xl animate-in fade-in slide-in-from-bottom duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">Report Delivery Failure</h4>
                <p className="text-xs text-slate-500">{selectedStopForAction.orderId} • {selectedStopForAction.customerName}</p>
              </div>
              <button onClick={() => setActionType(null)} className="text-slate-400 p-1">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 py-4">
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

            <button
              type="button"
              onClick={handleConfirmFail}
              className="w-full py-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-sm shadow-md transition-colors flex items-center justify-center gap-2"
            >
              <AlertTriangle className="w-5 h-5" />
              Confirm Delivery Failure
            </button>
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
              className="flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-700 px-3 py-2 text-xs font-bold text-white hover:bg-slate-600"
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
            className="shrink-0 space-y-2 h-[10%] border-t border-slate-200 bg-white px-3 pt-3"
            style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}
          >
            <div className='flex flex-row h-full gap-2 items-center justify-center text-center'>
              <a
              href={`tel:${fullscreenStop.phone}`}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-bold text-white"
            >
              <Phone className="h-4 w-4 text-emerald-600" /> Call Customer
            </a>
            {!isReached ? (
              <button
                type="button"
                onClick={() => handleMarkReached(fullscreenStop)}
                className="flex w-full items-center justify-center gap-1 rounded-xl bg-slate-900 py-3 text-xs font-bold text-white"
              >
                <MapPin className="h-4 w-4 text-cyan-400" /> Mark Reached Location
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2 w-[200%]">
                <button
                  type="button"
                  onClick={() => handleOpenDeliverModal(stop)}
                  className="flex items-center justify-center w-full py-3 px-4 gap-2 bg-emerald-600 hover:bg--emerald-700 text-white rounded-xl font-bold text-xs sm:text-sm text-center shadow-md transition-colors"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Deliver Order
                </button>

                <button
                  type="button"
                  onClick={() => handleOpenFailModal(stop)}
                  className="flex items-center justify-center w-full px-3 gap-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-xs text-center shadow-md transition-colors"
                >
                  <XCircle className="w-4 h-4 shrink-0" />
                  Mark Failed
                </button>
              </div>
            )}
            </div>
          </footer>
        </div>
      );
    })(), document.body)}
    </>
  );
};

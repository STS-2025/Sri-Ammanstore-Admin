import React, { useState } from 'react';
import {
  ShoppingCart,
  User,
  Phone,
  MapPin,
  Clock,
  Printer,
  Truck,
  CheckCircle2,
  XCircle,
  PackageCheck,
  CircleDollarSign,
  AlertTriangle,
  RotateCcw,
  IndianRupee,
  Calendar,
  Compass,
  X
} from 'lucide-react';
import { StatusBadge } from '../common/StatusBadge';
import { OrderTimeline } from '../common/OrderTimeline';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { getOrderCoordinates, updateOrderStatus } from '../../firebase/orderService';
import { getActivePackingStaffProfiles } from '../../firebase/authService';
import { useNotification } from '../../context/NotificationContext';
import { usePermissions } from '../../hooks/usePermissions';
import { useBusinessSettings } from '../../hooks/useBusinessSettings';

export const OrderDetailModal = ({
  isOpen,
  onClose,
  order,
  onOrderUpdated,
  onOpenPrint,
  onMoveToDispatchBay,
  isManualOrder = false,
  onToggleManualPayment,
  isManualPaymentUpdating = false
}) => {
  const [statusReason, setStatusReason] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);
  const [mapOrderId, setMapOrderId] = useState(null);
  const [isPickerDialogOpen, setIsPickerDialogOpen] = useState(false);
  const [packingStaff, setPackingStaff] = useState([]);
  const [selectedPickerId, setSelectedPickerId] = useState('');
  const [isLoadingPackingStaff, setIsLoadingPackingStaff] = useState(false);

  const notify = useNotification();
  const businessSettings = useBusinessSettings();
  const { currentUser, can, isStoreManager, userRole } = usePermissions();
  const actionUser = currentUser ? { ...currentUser, role: currentUser.role || userRole } : null;

  if (!isOpen || !order) return null;

  const orderTotal = Number(order.totalAmount ?? order.total ?? 0);
  const paymentStatus = String(order.paymentStatus || '').toLowerCase();
  const paidAmount = Number(order.amountPaid ?? (
    paymentStatus === 'paid'
      ? orderTotal
      : paymentStatus === 'partial'
        ? Math.max(0, orderTotal - Number(order.balanceDue ?? 0))
        : 0
  ));
  const balanceAmount = Number(order.balanceDue ?? Math.max(0, orderTotal - paidAmount));
  const isMapOpen = mapOrderId === order.id;
  const deliveryAddress = order.deliveryAddress || {};
  const orderCoordinates = getOrderCoordinates(order);
  const latitude = orderCoordinates?.latitude;
  const longitude = orderCoordinates?.longitude;
  const hasCoordinates = Boolean(orderCoordinates);
  const destination = hasCoordinates
    ? `${latitude},${longitude}`
    : [
        deliveryAddress.addressLine,
        deliveryAddress.landmark,
        deliveryAddress.locality,
        deliveryAddress.pincode,
        deliveryAddress.city,
        deliveryAddress.state,
        deliveryAddress.country
      ].filter(Boolean).join(', ');
  const mapSearch = hasCoordinates
    ? `${latitude}, ${longitude}`
    : destination;
  const storeAddress = businessSettings.storeAddress || '';
  const storeLatitude = Number(businessSettings.storeLatitude);
  const storeLongitude = Number(businessSettings.storeLongitude);
  const hasStoreCoordinates = Number.isFinite(storeLatitude) && storeLatitude >= -90 && storeLatitude <= 90 &&
    Number.isFinite(storeLongitude) && storeLongitude >= -180 && storeLongitude <= 180 &&
    !(storeLatitude === 0 && storeLongitude === 0);
  const northSouthKm = (latitude - storeLatitude) * 111.32;
  const eastWestKm = (longitude - storeLongitude) * 111.32 * Math.cos(((latitude + storeLatitude) / 2) * Math.PI / 180);
  const deliveryDirection = hasCoordinates && hasStoreCoordinates
    ? Math.abs(northSouthKm) >= Math.abs(eastWestKm)
      ? northSouthKm >= 0 ? 'North' : 'South'
      : eastWestKm >= 0 ? 'East' : 'West'
    : null;
  const storeMapOrigin = hasStoreCoordinates ? `${storeLatitude},${storeLongitude}` : storeAddress;
  const mapEmbedUrl = `https://maps.google.com/maps?saddr=${encodeURIComponent(storeMapOrigin)}&daddr=${encodeURIComponent(destination)}&output=embed`;

  const handleAdvanceStatus = async (nextStatus) => {
    setIsUpdating(true);
    try {
      const updated = await updateOrderStatus(order.id, nextStatus, statusReason, actionUser);
      notify.success('Order Status Advanced', `Order is now marked as "${nextStatus}".`);
      setStatusReason('');
      if (onOrderUpdated) onOrderUpdated(updated);
    } catch (err) {
      notify.error('Status Update Failed', err.message);
    } finally {
      setIsUpdating(false);
    }
  };

  const openPickerAssignment = async () => {
    setIsPickerDialogOpen(true);
    setIsLoadingPackingStaff(true);
    try {
      const staff = await getActivePackingStaffProfiles();
      setPackingStaff(staff);
      setSelectedPickerId(staff[0]?.uid || '');
    } catch (err) {
      setIsPickerDialogOpen(false);
      notify.error('Unable to Load Packing Staff', err.message);
    } finally {
      setIsLoadingPackingStaff(false);
    }
  };

  const handleAssignPicker = async () => {
    const selectedPicker = packingStaff.find((staff) => staff.uid === selectedPickerId);
    if (!selectedPicker) {
      notify.error('Select Packing Staff', 'Choose an active packing and fulfillment staff member to continue.');
      return;
    }

    setIsUpdating(true);
    try {
      const updated = await updateOrderStatus(order.id, 'picking', statusReason, actionUser, selectedPicker);
      notify.success('Picking Work Assigned', `${selectedPicker.displayName || selectedPicker.email} is assigned to this order.`);
      setStatusReason('');
      setIsPickerDialogOpen(false);
      if (onOrderUpdated) onOrderUpdated(updated);
    } catch (err) {
      notify.error('Picking Assignment Failed', err.message);
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
      <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col bg-white rounded-2xl shadow-modal border border-slate-200 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/60">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-100 text-emerald-800">
              <ShoppingCart className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold font-mono text-slate-900">
                  {order.orderNumber}
                </h3>
                {isManualOrder ? (
                  <StatusBadge
                    status={String(order.paymentStatus || '').toLowerCase() === 'paid' ? 'paid' : 'draft'}
                    label={String(order.paymentStatus || '').toLowerCase() === 'paid' ? 'Paid' : 'Un Paid'}
                  />
                ) : <StatusBadge status={order.status} />}
                {!isManualOrder && order.priority === 'Express' && (
                  <span className="text-[10px] font-bold uppercase tracking-wider bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full border border-rose-200">
                    Express Dispatch
                  </span>
                )}
              </div>
              <span className="text-xs text-slate-400 font-mono">
                Placed at {formatDateTime(order.createdAt)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isManualOrder && onToggleManualPayment && (
              <button
                type="button"
                disabled={isManualPaymentUpdating}
                onClick={() => onToggleManualPayment(order)}
                className="btn-secondary text-xs py-1.5 flex items-center gap-1.5 disabled:opacity-50"
              >
                <CircleDollarSign className="w-3.5 h-3.5" />
                <span>
                  {String(order.paymentStatus || '').toLowerCase() === 'paid'
                    ? 'Mark Un Paid'
                    : 'Mark Paid'}
                </span>
              </button>
            )}
            {onOpenPrint && (
              <button
                onClick={() => onOpenPrint(order)}
                className="btn-secondary text-xs py-1.5 flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Docs</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Scroll Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Order Lifecycle Visual Timeline (Section 9) */}
          {!isManualOrder && <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block mb-2">
              Order Lifecycle Stage Progression
            </span>
            <OrderTimeline currentStatus={order.status} history={order.timeline || []} />
          </div>
          }

          {/* Grid: Customer Info & Payment Breakdown */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Customer & Address */}
            <div className="p-4 bg-white rounded-xl border border-slate-200 space-y-3 shadow-subtle text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900 border-b pb-2">
                <User className="w-4 h-4 text-emerald-700" />
                <span>{isManualOrder ? 'Customer & Counter Sale' : 'Customer & Delivery Destination'}</span>
              </div>

              <div>
                <p className="font-bold text-slate-900 text-sm">{order.customerName}</p>
                {order.customerTamil && (
                  <p className="text-slate-500 font-sans">{order.customerTamil}</p>
                )}
                <div className="flex items-center gap-2 text-slate-600 font-mono mt-1">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  <span>{order.phone}</span>
                </div>
              </div>

              {!isManualOrder && <div className="flex items-start gap-2 text-slate-600 pt-1 border-t border-slate-100">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0 leading-relaxed">
                  <p>Area/Street: {deliveryAddress.addressLine}</p>
                  <p>Landmark: {deliveryAddress.landmark || '—'}</p>
                  <p>City: <strong>{deliveryAddress.locality}</strong> (PIN: {deliveryAddress.pincode})</p>
                  <p className="mt-1 font-mono text-[10px] text-slate-500">
                    Lat: {hasCoordinates ? latitude : 'Not provided'} <span className="px-1">·</span>
                    Lng: {hasCoordinates ? longitude : 'Not provided'}
                  </p>
                </div>
              </div>}

              {!isManualOrder && (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-indigo-50 px-2.5 py-2 text-[11px]">
                  <span className="flex items-center gap-1.5 text-slate-600">
                    <Compass className="w-3.5 h-3.5 text-indigo-600" />
                    Delivery zone from store
                  </span>
                  <span className="font-bold text-indigo-800">
                    {deliveryDirection ? `${deliveryDirection} Zone` : hasCoordinates ? 'Store coordinates unavailable' : 'Coordinates unavailable'}
                  </span>
                </div>
              )}

              {isManualOrder ? (
                <div className="p-2.5 bg-emerald-50 rounded-lg text-emerald-800 font-mono text-[11px]">
                  Counter POS sale
                </div>
              ) : (
                <>
                  <div className="bg-slate-50 rounded-lg text-slate-500 font-mono text-[11px] flex justify-between">
                    <span>Slot: {order.delivery.slot}</span>
                  </div>
                  <div className="bg-slate-50 rounded-lg text-slate-500 font-mono text-[11px] flex justify-between">
                    <span>Distance: ~{order.delivery.estimatedDistance} km</span>
                    <button
                      type="button"
                      onClick={() => setMapOrderId(order.id)}
                      className="flex text-[12px] btn-primary h-5"
                      aria-label="Show delivery location on map"
                    >
                      Directions
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Financial Summary & Payment */}
            <div className="p-4 bg-white rounded-xl border border-slate-200 space-y-3 shadow-subtle text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-900 border-b pb-2">
                <IndianRupee className="w-4 h-4 text-emerald-700" />
                <span>Payment & Commercial Breakdown</span>
              </div>

              <div className="space-y-1.5 font-mono">
                <div className="flex justify-between text-slate-600">
                  <span>Grocery Subtotal:</span>
                  <span>{formatCurrency(order.subtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>GST Taxes:</span>
                  <span>{formatCurrency(order.gstAmount)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Delivery Charge:</span>
                  <span className="text-emerald-700">{order.deliveryFee === 0 ? 'FREE' : formatCurrency(order.deliveryFee)}</span>
                </div>
                {order.discountAmount > 0 && (
                  <div className="flex justify-between text-rose-600">
                    <span>Discount / Coins:</span>
                    <span>-{formatCurrency(order.discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-slate-900 pt-2 border-t text-sm font-sans">
                  <span>Grand Total:</span>
                  <span className="text-emerald-800">{formatCurrency(orderTotal)}</span>
                </div>
                {isManualOrder && (
                  <>
                    <div className="flex justify-between text-slate-600 pt-1">
                      <span>Paid Amount:</span>
                      <span>{formatCurrency(paidAmount)}</span>
                    </div>
                    <div className="flex justify-between font-bold text-amber-700">
                      <span>Balance Amount:</span>
                      <span>{formatCurrency(balanceAmount)}</span>
                    </div>
                  </>
                )}
              </div>

              <div className="p-2.5 bg-slate-50 rounded-lg text-[11px] flex items-center justify-between">
                <span className="font-semibold text-slate-700">Payment: {order.paymentMethod}</span>
                <span className={`font-bold uppercase ${String(order.paymentStatus || '').toLowerCase() === 'paid' ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {isManualOrder
                    ? String(order.paymentStatus || '').toLowerCase() === 'paid' ? 'Paid' : 'Un Paid'
                    : order.paymentStatus}
                </span>
              </div>
            </div>
          </div>

          {/* Items Table */}
          <div className="space-y-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Order Items ({order.items?.length || 0})
            </span>

            <div className="border border-slate-200 rounded-xl overflow-hidden shadow-subtle">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] font-semibold">
                  <tr>
                    <th className="py-2.5 px-3">Item Description</th>
                    <th className="py-2.5 px-3">SKU & Barcode</th>
                    <th className="py-2.5 px-3 text-right">Price</th>
                    <th className="py-2.5 px-3 text-center">Qty</th>
                    <th className="py-2.5 px-3 text-right">Total</th>
                    {!isManualOrder && <th className="py-2.5 px-3 text-center">Pick Status</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(order.items || []).map((item, idx) => {
                    const itemPickStatus = order.status === 'picked' && item.pickStatus === 'pending'
                      ? 'picked'
                      : item.pickStatus;
                    return (
                    <tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900">{item.productName}</div>
                        <div className="text-[10px] text-slate-400 font-mono">{item.variantName}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                        {item.sku}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono">{formatCurrency(item.unitPrice)}</td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold">{item.quantity}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold">{formatCurrency(item.totalPrice)}</td>
                      {!isManualOrder && <td className="py-2.5 px-3 text-center">
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                            itemPickStatus === 'packed'
                              ? 'bg-emerald-100 text-emerald-800'
                              : itemPickStatus === 'picked'
                              ? 'bg-indigo-100 text-indigo-800'
                              : itemPickStatus === 'replaced'
                              ? 'bg-purple-100 text-purple-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {itemPickStatus}
                        </span>
                      </td>}
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Operational Status Advance Actions */}
          {!isManualOrder && <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-700 block">
              Operational Status Transitions
            </span>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {order.status === 'pending' && (
                <button
                  disabled={isUpdating}
                  onClick={() => handleAdvanceStatus('confirmed')}
                  className="btn-primary"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirm Order</span>
                </button>
              )}

              {order.status === 'confirmed' && isStoreManager && (
                <button
                  disabled={isUpdating}
                  onClick={openPickerAssignment}
                  className="btn-primary"
                >
                  <PackageCheck className="w-3.5 h-3.5" />
                  <span>Start Picking Workstation</span>
                </button>
              )}

              {order.status === 'picking' && order.assignedPickerName && (
                <span className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-indigo-800">
                  Picking assigned to <strong>{order.assignedPickerName}</strong>
                </span>
              )}

              {order.status === 'picking' && isStoreManager && (
                <button
                  disabled={isUpdating}
                  onClick={() => handleAdvanceStatus('picked')}
                  className="btn-primary"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Mark Order Picked</span>
                </button>
              )}

              {order.status === 'picked' && (
                <>
                  <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-800">
                    Fulfillment staff completed picking. Order status is <strong>Picked</strong>.
                  </span>
                  <button
                    disabled={isUpdating}
                    onClick={() => handleAdvanceStatus('packed')}
                    className="btn-primary"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Mark All Items Packed & Bagged</span>
                  </button>
                </>
              )}

              {order.status === 'packed' && (
                <button
                  disabled={isUpdating}
                  onClick={() => {
                    if (onMoveToDispatchBay) {
                      onMoveToDispatchBay(order);
                    } else {
                      handleAdvanceStatus('ready');
                    }
                  }}
                  className="btn-primary"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>Move to Dispatch Bay</span>
                </button>
              )}

              {order.status === 'ready' && (
                <button
                  disabled={isUpdating}
                  onClick={() => handleAdvanceStatus('out_for_delivery')}
                  className="btn-primary"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>Dispatch Out for Delivery</span>
                </button>
              )}

              {order.status === 'out_for_delivery' && (
                <button
                  disabled={isUpdating}
                  onClick={() => handleAdvanceStatus('delivered')}
                  className="btn-primary"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Mark Doorstep Delivered</span>
                </button>
              )}

              {order.status !== 'delivered' && order.status !== 'cancelled' && (
                <button
                  disabled={isUpdating}
                  onClick={() => handleAdvanceStatus('cancelled')}
                  className="btn-outline-danger"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Cancel Order</span>
                </button>
              )}
            </div>
          </div>}
        </div>

        {isPickerDialogOpen && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="picker-assignment-title">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
              <div className="mb-4">
                <h4 id="picker-assignment-title" className="text-base font-bold text-slate-900">Assign Picking Work</h4>
                <p className="mt-1 text-xs text-slate-500">Choose an active Packing &amp; Fulfillment Staff member. The order will move to Picking after assignment.</p>
              </div>

              {isLoadingPackingStaff ? (
                <p className="py-5 text-center text-sm text-slate-500">Loading available staff…</p>
              ) : packingStaff.length ? (
                <label className="block space-y-1.5 text-xs font-semibold text-slate-700">
                  Packing &amp; Fulfillment Staff
                  <select
                    value={selectedPickerId}
                    onChange={(event) => setSelectedPickerId(event.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                  >
                    {packingStaff.map((staff) => (
                      <option key={staff.uid} value={staff.uid}>
                        {staff.displayName || staff.email}{staff.email && staff.displayName ? ` · ${staff.email}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">No active Packing &amp; Fulfillment Staff accounts are available. The order remains confirmed.</p>
              )}

              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={isUpdating}
                  onClick={() => setIsPickerDialogOpen(false)}
                  className="btn-secondary"
                >Cancel</button>
                <button
                  type="button"
                  disabled={isLoadingPackingStaff || !packingStaff.length || !selectedPickerId || isUpdating}
                  onClick={handleAssignPicker}
                  className="btn-primary disabled:cursor-not-allowed disabled:opacity-50"
                >{isUpdating ? 'Assigning…' : 'Assign & Start Picking'}</button>
              </div>
            </div>
          </div>
        )}

        {isMapOpen && (
          <div className="absolute inset-0 z-20 flex flex-col bg-white" role="dialog" aria-modal="true" aria-label="Delivery location map">
            <div className="flex items-center justify-between gap-4 px-5 py-3 border-b border-slate-200 bg-white">
              <div className="min-w-0">
                <h4 className="text-sm font-bold text-slate-900">Store to Delivery Route</h4>
                <p className="text-xs text-slate-500 truncate">
                  From {storeAddress} ({storeLatitude}, {storeLongitude}) to {hasCoordinates ? `Lat ${latitude}, Lng ${longitude}` : mapSearch}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMapOrderId(null)}
                className="shrink-0 p-2 text-slate-500 hover:text-slate-800 rounded-lg hover:bg-slate-100"
                aria-label="Return to order details"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <iframe
              title={`Route from ${storeAddress} to order ${order.orderNumber}`}
              src={mapEmbedUrl}
              className="w-full flex-1 border-0"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
            />
          </div>
        )}
      </div>
    </div>
  );
};

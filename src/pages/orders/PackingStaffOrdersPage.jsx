import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckCircle2, ClipboardList, RefreshCw } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { getOrdersAssignedToPicker, updateItemPickStatus, updateOrderStatus } from '../../firebase/orderService';
import { formatDateTime } from '../../utils/formatters';
import { useNotification } from '../../context/NotificationContext';
import { usePermissions } from '../../hooks/usePermissions';

export const PackingStaffOrdersPage = () => {
  const [orders, setOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingItemId, setSavingItemId] = useState(null);
  const [completing, setCompleting] = useState(false);
  const notify = useNotification();
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const { currentUser, userRole } = usePermissions();
  const actionUser = currentUser ? { ...currentUser, role: userRole } : null;

  const loadOrders = useCallback(async () => {
    if (!currentUser?.uid) {
      setOrders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const assignedOrders = await getOrdersAssignedToPicker(currentUser.uid);
      setOrders(assignedOrders);
      setSelectedOrderId((currentId) =>
        assignedOrders.some((order) => order.id === currentId)
          ? currentId
          : assignedOrders[0]?.id || null
      );
    } catch (error) {
      notifyRef.current.error('Failed to load assigned orders', error.message);
    } finally {
      setLoading(false);
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const selectedOrder = useMemo(
    () => orders.find((order) => order.id === selectedOrderId) || null,
    [orders, selectedOrderId]
  );
  const allItemsPicked = Boolean(
    selectedOrder?.items?.length &&
    selectedOrder.items.every((item) => ['picked', 'packed'].includes(item.pickStatus))
  );

  const handlePickToggle = async (order, item, checked) => {
    setSavingItemId(item.id);
    try {
      const updated = await updateItemPickStatus(
        order.id,
        item.id,
        checked ? 'picked' : 'pending',
        actionUser
      );
      setOrders((current) => current.map((entry) => entry.id === updated.id ? updated : entry));
    } catch (error) {
      notify.error('Could not update picked item', error.message);
    } finally {
      setSavingItemId(null);
    }
  };

  const handleCompletePicking = async () => {
    if (!selectedOrder || !allItemsPicked) return;
    setCompleting(true);
    try {
      const updated = await updateOrderStatus(
        selectedOrder.id,
        'packed',
        'Picking completed by assigned fulfillment staff',
        actionUser
      );
      setOrders((current) => current.filter((order) => order.id !== updated.id));
      setSelectedOrderId((currentId) => currentId === updated.id ? null : currentId);
      notify.success('Picking completed', `${updated.orderNumber} is now packed and ready for dispatch.`);
    } catch (error) {
      notify.error('Could not complete picking', error.message);
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Picking Orders"
        subtitle="Orders assigned to you. Mark each item as picked, then complete the order."
        actions={(
          <button onClick={loadOrders} className="btn-secondary text-xs" disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        )}
      />

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading your assigned orders...
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-subtle">
          <ClipboardList className="mx-auto h-9 w-9 text-slate-300" />
          <h2 className="mt-3 text-sm font-bold text-slate-800">No orders assigned</h2>
          <p className="mt-1 text-xs text-slate-500">New picking assignments will appear here.</p>
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(250px,0.8fr)_minmax(0,2fr)]">
          <section className="space-y-2" aria-label="Assigned orders">
            <h2 className="px-1 text-xs font-bold uppercase tracking-wide text-slate-500">
              Assigned orders ({orders.length})
            </h2>
            {orders.map((order) => (
              <button
                key={order.id}
                type="button"
                onClick={() => setSelectedOrderId(order.id)}
                className={`w-full rounded-xl border p-4 text-left transition-colors ${
                  selectedOrderId === order.id
                    ? 'border-indigo-300 bg-indigo-50 shadow-sm'
                    : 'border-slate-200 bg-white hover:border-indigo-200'
                }`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-bold text-slate-900">{order.orderNumber}</span>
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">Picking</span>
                </span>
                <span className="mt-2 block text-xs font-semibold text-slate-700">{order.customerName}</span>
                <span className="mt-1 block text-[11px] text-slate-500">{formatDateTime(order.createdAt)}</span>
                <span className="mt-1 block truncate text-[11px] text-slate-500">
                  {order.deliveryAddress?.locality || order.deliveryAddress?.addressLine || 'Delivery details unavailable'}
                </span>
              </button>
            ))}
          </section>

          {selectedOrder && (
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-subtle">
              <div className="border-b border-slate-100 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-indigo-600">Order details</p>
                    <h2 className="mt-1 font-mono text-lg font-extrabold text-slate-900">{selectedOrder.orderNumber}</h2>
                    <p className="mt-1 text-sm font-semibold text-slate-700">{selectedOrder.customerName}</p>
                  </div>
                  <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">Picking in progress</span>
                </div>
                <div className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <p className="font-semibold text-slate-500">Phone</p>
                    <p className="mt-0.5 text-slate-800">{selectedOrder.customerPhone || 'Not provided'}</p>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-500">Delivery slot</p>
                    <p className="mt-0.5 text-slate-800">{selectedOrder.deliverySlot || selectedOrder.delivery?.slot || 'Not specified'}</p>
                  </div>
                  <div className="sm:col-span-2">
                    <p className="font-semibold text-slate-500">Delivery address</p>
                    <p className="mt-0.5 text-slate-800">
                      {[
                        selectedOrder.deliveryAddress?.addressLine,
                        selectedOrder.deliveryAddress?.locality,
                        selectedOrder.deliveryAddress?.pincode
                      ].filter(Boolean).join(', ') || 'Not provided'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">Items to pick</h3>
                  <span className="text-[11px] text-slate-500">
                    {selectedOrder.items.filter((item) => ['picked', 'packed'].includes(item.pickStatus)).length} / {selectedOrder.items.length} picked
                  </span>
                </div>
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {selectedOrder.items.map((item) => {
                    const isPicked = ['picked', 'packed'].includes(item.pickStatus);
                    const isUnavailable = ['replaced', 'unavailable'].includes(item.pickStatus);
                    return (
                      <li key={item.id} className="flex items-center gap-3 p-3 sm:p-4">
                        <input
                          type="checkbox"
                          checked={isPicked}
                          disabled={Boolean(savingItemId) || isUnavailable}
                          onChange={(event) => handlePickToggle(selectedOrder, item, event.target.checked)}
                          aria-label={`Mark ${item.productName} picked`}
                          className="h-5 w-5 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-50"
                        />
                        <span className="min-w-0 flex-1">
                          <span className={`block text-sm font-semibold ${isPicked ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
                            {item.productName}
                          </span>
                          {item.variantName && <span className="mt-0.5 block text-xs text-slate-500">{item.variantName}</span>}
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block text-sm font-bold text-slate-800">Qty: {item.quantity}</span>
                          <span className={`mt-0.5 block text-[10px] font-bold uppercase ${isPicked ? 'text-emerald-700' : isUnavailable ? 'text-rose-600' : 'text-slate-400'}`}>
                            {isPicked ? <><Check className="mr-1 inline h-3 w-3" />Picked</> : isUnavailable ? item.pickStatus : 'Pending'}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>

                <button
                  type="button"
                  onClick={handleCompletePicking}
                  disabled={!allItemsPicked || completing || Boolean(savingItemId)}
                  className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {completing ? 'Completing...' : 'Complete Picking'}
                </button>
                {!allItemsPicked && (
                  <p className="mt-2 text-center text-[11px] text-slate-500">Mark every item as picked to complete this order.</p>
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

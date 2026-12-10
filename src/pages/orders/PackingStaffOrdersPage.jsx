import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCircle2, ClipboardList, RefreshCw } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { getOrdersAssignedToPicker, markAssignedOrderPicked } from '../../firebase/orderService';
import { formatDateTime } from '../../utils/formatters';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../hooks/useAuth';

const getPreviouslyPickedIds = (order) => new Set(
  (order?.items || [])
    .filter((item) => ['picked', 'packed'].includes(item.pickStatus))
    .map((item) => String(item.id))
);

export const PackingStaffOrdersPage = () => {
  const [orders, setOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [draftPickedItems, setDraftPickedItems] = useState({});
  const [loading, setLoading] = useState(true);
  const [completing, setCompleting] = useState(false);
  const notify = useNotification();
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const { currentUser, userProfile, userRole } = useAuth();
  const staffName = userProfile?.displayName || userProfile?.name || userProfile?.fullName ||
    currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Fulfillment Staff';
  const actionUser = currentUser ? { ...currentUser, displayName: staffName, role: userRole } : null;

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
        assignedOrders.some((order) => order.id === currentId) ? currentId : null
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

  const getPickedIdsForOrder = (order) =>
    order.status === 'picked'
      ? new Set(order.items.map((item) => String(item.id)))
      : draftPickedItems[order.id] || getPreviouslyPickedIds(order);
  const selectedPickedIds = selectedOrder ? getPickedIdsForOrder(selectedOrder) : new Set();
  const allItemsPicked = Boolean(
    selectedOrder?.items?.length && selectedOrder.items.every((item) => selectedPickedIds.has(String(item.id)))
  );

  const handlePickToggle = (order, item) => {
    if (order.status === 'picked' || order.pickingCompletedAt) return;
    setDraftPickedItems((current) => {
      const pickedIds = new Set(current[order.id] || getPreviouslyPickedIds(order));
      const itemId = String(item.id);
      if (pickedIds.has(itemId)) pickedIds.delete(itemId);
      else pickedIds.add(itemId);
      return { ...current, [order.id]: pickedIds };
    });
  };

  const handleCompletePicking = async () => {
    if (!selectedOrder || !allItemsPicked || selectedOrder.status === 'picked' || completing) return;
    setCompleting(true);
    try {
      const updated = await markAssignedOrderPicked(
        selectedOrder.id,
        Array.from(selectedPickedIds),
        actionUser
      );
      setOrders((current) => current.map((order) => order.id === updated.id ? updated : order));
      setSelectedOrderId(null);
      notify.success('Picking completed', `${updated.orderNumber} is now marked Picked for admin review.`);
    } catch (error) {
      notify.error('Could not complete picking', error.message);
    } finally {
      setCompleting(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className='flex'>
        {!selectedOrder && (
          <h1 className='font-extrabold text-xl'>My Picking Orders<p className='font-normal text-[12px]'>Select one order to view its product list</p></h1>
        )}
        {selectedOrder && (
          <button
              type="button"
              onClick={() => setSelectedOrderId(null)}
              className="mb-4 inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
            >
              <ArrowLeft className="h-4 w-4" />
              All orders
        </button>
        )}
        <button onClick={loadOrders} className="btn-secondary min-h-6 text-xs ml-auto" disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
       </div>


      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading your assigned orders...
        </div>
      ) : selectedOrder ? (
        <section className="mx-auto max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-subtle">
          <div className="border-b border-slate-100 p-4 sm:p-5">

            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-mono text-lg font-extrabold text-slate-900">{selectedOrder.orderNumber}</h2>
                <p className="mt-1 text-sm font-semibold text-slate-700">{selectedOrder.customerName}</p>
              </div>
              {selectedOrder.status === 'picked' || selectedOrder.pickingCompletedAt ? (
                <span className="shrink-0 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">Picked</span>
              ) : (
                <span className="shrink-0 rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-700">In progress</span>
              )}
            </div>
            <div className="mt-3 space-y-1 text-xs text-slate-600">
              <p>{selectedOrder.customerPhone || 'No phone number'}</p>
              <p>{selectedOrder.deliverySlot || selectedOrder.delivery?.slot || 'Delivery slot not specified'}</p>
              <p className="break-words">
                {[selectedOrder.deliveryAddress?.addressLine, selectedOrder.deliveryAddress?.locality, selectedOrder.deliveryAddress?.pincode]
                  .filter(Boolean).join(', ') || 'Delivery address not provided'}
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-slate-900">Products in this order</h3>
              <span className="shrink-0 text-xs font-semibold text-slate-500">
                {selectedPickedIds.size} / {selectedOrder.items.length} checked
              </span>
            </div>
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
              {selectedOrder.items.map((item) => {
                const isPicked = selectedPickedIds.has(String(item.id));
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => handlePickToggle(selectedOrder, item)}
                      disabled={selectedOrder.status === 'picked' || Boolean(selectedOrder.pickingCompletedAt)}
                      aria-pressed={isPicked}
                      className="flex min-h-[68px] w-full items-center gap-3 p-3 text-left transition-colors hover:bg-slate-50 active:bg-slate-100 disabled:cursor-default"
                    >
                      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border-2 ${
                        isPicked ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white text-transparent'
                      }`}>
                        <Check className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block text-sm font-semibold ${isPicked ? 'text-emerald-800' : 'text-slate-900'}`}>
                          {item.productName}
                        </span>
                        {item.variantName && <span className="mt-0.5 block text-xs text-slate-500">{item.variantName}</span>}
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-bold text-slate-800">Qty: {item.quantity}</span>
                        <span className={`mt-0.5 block text-[10px] font-bold uppercase ${isPicked ? 'text-emerald-700' : 'text-slate-400'}`}>
                          {isPicked ? 'Checked' : 'Tap to check'}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {selectedOrder.status === 'picked' || selectedOrder.pickingCompletedAt ? (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Picking is complete. The order status is Picked and ready for admin review.</span>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleCompletePicking}
                  disabled={!allItemsPicked || completing}
                  className="mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {completing ? 'Saving completed pick...' : 'Complete Picking'}
                </button>
                {!allItemsPicked && (
                  <p className="mt-2 text-center text-[11px] text-slate-500">Check every product before completing this order.</p>
                )}
              </>
            )}
          </div>
        </section>
      ) : orders.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-subtle">
          <ClipboardList className="mx-auto h-9 w-9 text-slate-300" />
          <h2 className="mt-3 text-sm font-bold text-slate-800">No orders assigned</h2>
          <p className="mt-1 text-xs text-slate-500">New picking assignments will appear here.</p>
        </div>
      ) : (
        <section className="mx-auto max-w-2xl space-y-3" aria-label="Assigned orders">
          {orders.map((order) => {
            const pickedCount = getPickedIdsForOrder(order).size;
            const isComplete = order.status === 'picked' || Boolean(order.pickingCompletedAt);
            return (
              <button
                key={order.id}
                type="button"
                onClick={() => setSelectedOrderId(order.id)}
                className="w-full rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50/40 active:bg-indigo-50"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate font-mono text-base font-extrabold text-slate-900">{order.orderNumber}</span>
                    <span className="mt-1 block truncate text-sm font-semibold text-slate-700">{order.customerName}</span>
                  </span>
                  <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                    isComplete ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-50 text-amber-700'
                  }`}>
                    {isComplete ? 'Picking complete' : 'Picking'}
                  </span>
                </span>
                <span className="mt-2 block truncate text-xs text-slate-500">
                  {order.deliveryAddress?.locality || order.deliveryAddress?.addressLine || 'Delivery details unavailable'}
                </span>
                <span className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                  <span>{order.items.length} products · {pickedCount} checked</span>
                  <span>{formatDateTime(order.createdAt)}</span>
                </span>
              </button>
            );
          })}
        </section>
      )}
    </div>
  );
};

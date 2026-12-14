import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardList,
  MapPin,
  PackageCheck,
  RefreshCw,
  UserRound
} from 'lucide-react';
import { getOrdersAssignedToPicker, markAssignedOrderPicked } from '../../firebase/orderService';
import { getAllProducts } from '../../firebase/productService';
import { formatDateTime } from '../../utils/formatters';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../hooks/useAuth';

const getLocationValue = (source, field) => {
  if (!source) return '';

  const directValues = field === 'shelf'
    ? [source.shelf, source.self]
    : [source[field]];
  const storageValues = field === 'shelf'
    ? [source.storage?.shelf, source.storage?.self]
    : [source.storage?.[field]];
  const locationValues = field === 'shelf'
    ? [source.location?.shelf, source.location?.self]
    : [source.location?.[field]];

  return [...directValues, ...storageValues, ...locationValues]
    .find((value) => value !== undefined && value !== null && String(value).trim() !== '') || '';
};

const getMatchedProductAndVariant = (item = {}, products = []) => {
  const productId = item.productId || item.productID || item.productDocId ||
    item.product?.id || item.productDetails?.id;
  const variantId = item.variantId || item.variantID || item.productVariantId ||
    item.variant?.id || item.variantDetails?.id;
  const itemSku = item.sku || item.variantSku || item.variant?.sku;
  const itemBarcode = item.barcode || item.variantBarcode || item.variant?.barcode;

  const product = products.find((candidate) => {
    const candidateId = candidate.id || candidate.productId;
    return (productId && String(candidateId) === String(productId)) ||
      (itemSku && (candidate.sku === itemSku ||
        candidate.variants?.some((variant) => variant.sku === itemSku))) ||
      (itemBarcode && (candidate.barcode === itemBarcode ||
        candidate.variants?.some((variant) => variant.barcode === itemBarcode)));
  });

  const variant = product?.variants?.find((candidate) =>
    (variantId && (String(candidate.id) === String(variantId) ||
      String(candidate.variantId) === String(variantId))) ||
    (itemSku && candidate.sku === itemSku) ||
    (itemBarcode && candidate.barcode === itemBarcode)
  ) || product?.variants?.[0];

  return { product, variant };
};

const getItemPackageText = (item = {}, products = []) => {
  const { variant } = getMatchedProductAndVariant(item, products);
  const itemVariant = item.variant || item.variantDetails || {};
  const packageName = [
    item.variantName,
    item.packSize,
    item.packageSize,
    itemVariant.name,
    itemVariant.variantName,
    itemVariant.packSize,
    itemVariant.packageSize,
    variant?.name,
    variant?.variantName,
    variant?.packSize,
    variant?.packageSize
  ].find((value) => value !== undefined && value !== null && String(value).trim() !== '');

  if (packageName) return String(packageName).trim();

  const itemWeight = item.weight ?? itemVariant.weight ?? variant?.weight;
  const itemUnit = item.unit ?? itemVariant.unit ?? variant?.unit;
  if (itemWeight !== undefined && itemWeight !== null && String(itemWeight).trim() !== '') {
    return [String(itemWeight).trim(), itemUnit].filter(Boolean).join(' ');
  }

  return 'Package not specified';
};

const getItemStorageLocation = (item = {}, products = []) => {
  const { product, variant } = getMatchedProductAndVariant(item, products);
  const resolveField = (field) =>
    getLocationValue(item, field) ||
    getLocationValue(variant, field) ||
    getLocationValue(product, field) ||
    'Not set';

  return {
    rack: resolveField('rack'),
    shelf: resolveField('shelf'),
    bin: resolveField('bin')
  };
};

const getPreviouslyPickedIds = (order) => new Set(
  (order?.items || [])
    .filter((item) => ['picked', 'packed'].includes(item.pickStatus))
    .map((item) => String(item.id))
);

export const PackingStaffOrdersPage = () => {
  const [orders, setOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [draftPickedItems, setDraftPickedItems] = useState({});
  const [loading, setLoading] = useState(true);
  const [productsLoading, setProductsLoading] = useState(true);
  const [completing, setCompleting] = useState(false);
  const notify = useNotification();
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const { currentUser, userProfile, userRole } = useAuth();
  const staffName = userProfile?.displayName || userProfile?.name || userProfile?.fullName ||
    currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Fulfillment Staff';
  const actionUser = currentUser ? { ...currentUser, displayName: staffName, role: userRole } : null;

  const loadProducts = useCallback(async () => {
    setProductsLoading(true);
    try {
      setProducts(await getAllProducts());
    } catch (error) {
      console.error('Failed to load products for order locations:', error);
      setProducts([]);
    } finally {
      setProductsLoading(false);
    }
  }, []);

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
    loadProducts();
  }, [loadOrders, loadProducts]);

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
  const selectedOrderIsComplete = Boolean(
    selectedOrder?.status === 'picked' || selectedOrder?.pickingCompletedAt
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
    <div className="max-w-3xl pb-24 mx-auto space-y-4 md:pb-6">
      <header className="overflow-hidden text-white border rounded-2xl border-slate-800 bg-slate-900 shadow-subtle">
        <div className="flex items-center justify-between gap-3 px-4 py-2 sm:px-5">
          {selectedOrder ? (
            <button
              type="button"
              onClick={() => setSelectedOrderId(null)}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-xs font-bold text-slate-100 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              <ArrowLeft className="w-4 h-4" />
              All orders
            </button>
          ) : (
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-emerald-300">Fulfillment desk</p>
              <h1 className="mt-0.5 text-xl font-bold tracking-tight">My Picking Orders</h1>
            </div>
          )}
          <button
            type="button"
            onClick={() => { loadOrders(); loadProducts(); }}
            className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/10 px-2 text-[11px] font-bold text-white hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={loading || productsLoading}
            aria-label="Refresh assigned orders"
          >
            <RefreshCw className={`h-4 w-4 ${loading || productsLoading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
        {!selectedOrder && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-white/10 bg-slate-950/25 sm:px-5">
            <div className="flex items-center min-w-0 gap-2">
              <span className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0 bg-emerald-400/15 text-emerald-300">
                <UserRound className="w-4 h-4" />
              </span>
              <span className="text-xs font-semibold truncate text-slate-200">{staffName}</span>
            </div>
            <span className="ml-3 shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-xs font-bold text-slate-100">
              {orders.length} assigned
            </span>
          </div>
        )}
      </header>

      {loading ? (
        <div className="p-10 text-center bg-white border rounded-2xl border-slate-200">
          <RefreshCw className="w-6 h-6 mx-auto animate-spin text-slate-400" />
          <p className="mt-3 text-sm font-semibold text-slate-600">Loading your assigned orders...</p>
        </div>
      ) : selectedOrder ? (
        <section className="overflow-hidden bg-white border rounded-2xl border-slate-200 shadow-subtle" aria-label={`Order ${selectedOrder.orderNumber}`}>
          <div className="p-3 border-b border-slate-200 bg-slate-50/70 sm:p-4">
            <div className="flex items-center justify-between min-w-0 gap-3">
              <p className="shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Selected order</p>
              <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                selectedOrderIsComplete ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
              }`}>
                {selectedOrderIsComplete && <CheckCircle2 className="w-3 h-3" />}
                {selectedOrderIsComplete ? 'Picked' : 'In progress'}
              </span>
            </div>

            <div className="mt-2 rounded-xl border border-slate-200 bg-white p-2.5 text-xs text-slate-600">
              <div className="flex items-center justify-between min-w-0 gap-2">
                <p className="min-w-0 flex-1 truncate text-sm font-extrabold text-slate-900 [overflow-wrap:anywhere]">
                  {selectedOrder.customerName || 'Customer'}
                </p>
                <span className="shrink-0 rounded-md bg-slate-100 px-2 py-1 font-mono text-[10px] font-extrabold text-slate-700">
                  {selectedOrder.orderNumber}
                </span>
              </div>
              <dl className="grid min-w-0 grid-cols-2 mt-2 gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <dt className="font-bold text-slate-400">Mobile</dt>
                  <dd className="mt-0.5 break-words font-semibold text-slate-700 [overflow-wrap:anywhere]">{selectedOrder.customerPhone || 'No phone number'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="font-bold text-slate-400">Delivery slot</dt>
                  <dd className="mt-0.5 break-words font-semibold text-slate-700 [overflow-wrap:anywhere]">
                    {selectedOrder.deliverySlot || selectedOrder.delivery?.slot || 'Slot not specified'}
                  </dd>
                </div>
                <div className="min-w-0 col-span-2">
                  <dt className="font-bold text-slate-400">Full address</dt>
                  <dd className="mt-0.5 break-words font-semibold text-slate-700 [overflow-wrap:anywhere]">
                    {[
                      selectedOrder.deliveryAddress?.addressLine ||
                        selectedOrder.deliveryAddress?.fullAddress ||
                        selectedOrder.deliveryAddress?.address ||
                        [
                          selectedOrder.deliveryAddress?.line1,
                          selectedOrder.deliveryAddress?.line2
                        ].filter(Boolean).join(', '),
                      selectedOrder.deliveryAddress?.locality,
                      selectedOrder.deliveryAddress?.city,
                      selectedOrder.deliveryAddress?.state,
                      selectedOrder.deliveryAddress?.pincode
                    ].filter(Boolean).join(', ') || 'Delivery address not provided'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          <div className="p-3 sm:p-5">
            <div className="flex items-center justify-between gap-2 px-1 mb-3">
              <div className="min-w-0 shrink-0">
                <h3 className="text-sm font-extrabold text-slate-950">Picking checklist</h3>
                <p className="mt-0.5 text-[11px] text-slate-500">{selectedOrder.items.length} products in this order</p>
              </div>
              <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:max-w-[180px]">
                <div className="h-1.5 min-w-[44px] max-w-[96px] flex-1 overflow-hidden rounded-full bg-slate-100 sm:max-w-[120px]">
                  <div
                    className="h-full rounded-full bg-emerald-600 transition-[width] duration-300"
                    style={{ width: `${selectedOrder.items.length ? (selectedPickedIds.size / selectedOrder.items.length) * 100 : 0}%` }}
                  />
                </div>
                <span className="whitespace-nowrap text-[11px] font-bold text-slate-600">
                  {selectedPickedIds.size} / {selectedOrder.items.length}
                </span>
              </div>
            </div>

            <ul className="space-y-2.5" aria-label="Product checklist">
              {selectedOrder.items.map((item) => {
                const isPicked = selectedPickedIds.has(String(item.id));
                const location = getItemStorageLocation(item, products);
                const isLocationLoading = productsLoading && products.length === 0;
                return (
                  <li key={item.id || `${item.productId}-${item.variantId}`}>
                    <button
                      type="button"
                      onClick={() => handlePickToggle(selectedOrder, item)}
                      disabled={selectedOrder.status === 'picked' || Boolean(selectedOrder.pickingCompletedAt)}
                      aria-pressed={isPicked}
                      className={`w-full rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-default ${
                        isPicked
                          ? 'border-emerald-200 bg-emerald-50/60'
                          : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-indigo-50/30 active:bg-indigo-50'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-h-12">
                        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border-2 ${
                          isPicked ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white text-transparent'
                        }`}>
                          <Check className="w-4 h-4" strokeWidth={3} />
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className={`block text-xs font-extrabold ${isPicked ? 'text-emerald-900' : 'text-slate-950'}`}>
                            {item.productName || item.name || 'Unnamed product'}
                          </span>
                          <span className="mt-0.5 block text-[11px] font-semibold text-slate-600">
                            {getItemPackageText(item, products)}
                          </span>
                        </span>
                        <span className="inline-flex shrink-0 items-baseline gap-1 rounded-lg bg-slate-100 px-2 py-1.5 text-xs">
                          <span className="font-bold text-slate-500">Qty:</span>
                          <span className="font-extrabold text-slate-900">{item.quantity}</span>
                        </span>
                      </span>

                      <span className="flex flex-wrap items-center px-1 mt-3 gap-x-4 gap-y-1">
                        {[
                          ['Rack', location.rack],
                          ['Shelf', location.shelf],
                          ['Bin', location.bin]
                        ].map(([label, value]) => {
                          const colorClasses = {
                            Rack: 'text-blue-700',
                            Shelf: 'text-emerald-700',
                            Bin: 'text-amber-700'
                          };
                          return (
                            <span key={label} className={`text-xs font-bold ${colorClasses[label]}`}>
                              {label}: <span className={value === 'Not set' ? 'text-slate-400' : 'font-extrabold'}>
                                {isLocationLoading ? 'Loading…' : value}
                              </span>
                            </span>
                          );
                        })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {selectedOrder.status === 'picked' || selectedOrder.pickingCompletedAt ? (
              <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-semibold text-emerald-900">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
                <span>Picking is complete. This order is ready for admin review.</span>
              </div>
            ) : (
              <div className="sticky z-10 p-2 mt-4 border bottom-2 rounded-xl border-slate-200 bg-white/95 backdrop-blur-sm">
                <button
                  type="button"
                  onClick={handleCompletePicking}
                  disabled={!allItemsPicked || completing}
                  className="inline-flex items-center justify-center w-full gap-2 px-4 text-sm font-bold text-white transition-colors rounded-lg min-h-12 bg-emerald-700 hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  {completing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <PackageCheck className="w-5 h-5" />}
                  {completing ? 'Saving completed pick...' : 'Complete Picking'}
                </button>
                {!allItemsPicked && (
                  <p className="pt-1.5 text-center text-[11px] font-medium text-slate-500">Check every product before completing this order.</p>
                )}
              </div>
            )}
          </div>
        </section>
      ) : orders.length === 0 ? (
        <div className="px-6 py-12 text-center bg-white border rounded-2xl border-slate-200 shadow-subtle">
          <span className="flex items-center justify-center w-12 h-12 mx-auto rounded-2xl bg-slate-100 text-slate-400">
            <ClipboardList className="w-6 h-6" />
          </span>
          <h2 className="mt-4 text-base font-extrabold text-slate-900">No orders assigned</h2>
          <p className="mt-1 text-sm text-slate-500">New picking assignments will appear here.</p>
        </div>
      ) : (
        <section className="space-y-3" aria-label="Assigned orders">
          {orders.map((order) => {
            const pickedCount = getPickedIdsForOrder(order).size;
            const itemCount = order.items?.length || 0;
            const progress = itemCount ? (pickedCount / itemCount) * 100 : 0;
            const isComplete = order.status === 'picked' || Boolean(order.pickingCompletedAt);
            return (
              <button
                key={order.id}
                type="button"
                onClick={() => setSelectedOrderId(order.id)}
                className="w-full p-4 text-left transition-colors bg-white border shadow-sm rounded-2xl border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/20 active:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block font-mono text-base font-extrabold text-slate-950">{order.orderNumber}</span>
                    <span className="block mt-1 text-sm font-bold truncate text-slate-700">{order.customerName}</span>
                  </span>
                  <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[10px] font-bold ${
                    isComplete ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                  }`}>
                    {isComplete && <CheckCircle2 className="w-3 h-3" />}
                    {isComplete ? 'Picked' : 'Picking'}
                  </span>
                </span>

                <span className="flex items-start gap-2 mt-3 text-xs text-slate-500">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  <span className="line-clamp-2">
                    {order.deliveryAddress?.locality || order.deliveryAddress?.addressLine || 'Delivery details unavailable'}
                  </span>
                </span>

                <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-slate-100">
                  <span className={`block h-full rounded-full ${isComplete ? 'bg-emerald-600' : 'bg-amber-500'}`} style={{ width: `${progress}%` }} />
                </span>
                <span className="mt-2 flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-500">
                  <span>{pickedCount} / {itemCount} checked</span>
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

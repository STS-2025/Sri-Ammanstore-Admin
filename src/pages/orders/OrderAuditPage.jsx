import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, RefreshCw, Search, ShieldCheck, Truck, UserRound } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { getAllOrders, getOrderAuditHistory } from '../../firebase/orderService';
import { formatDateTime, formatPhone } from '../../utils/formatters';

const STATUS_META = {
  order_received: 'Order received',
  pending: 'Pending',
  confirmed: 'Confirmed',
  picking: 'Picking',
  picked: 'Picked',
  packed: 'Packed',
  ready: 'Ready',
  out_for_delivery: 'Out for delivery',
  delivery_reassigned: 'Rider reassigned',
  reached: 'Reached',
  failed: 'Delivery failed',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned'
};

const EVENT_LABELS = {
  order_received: 'Order received',
  confirmed: 'Order confirmed',
  picking: 'Picker assigned',
  picked: 'Picking completed',
  packed: 'Packing completed',
  ready: 'Ready for dispatch',
  out_for_delivery: 'Delivery assigned / dispatched',
  delivery_reassigned: 'Delivery rider reassigned',
  reached: 'Delivery stop reached',
  failed: 'Delivery attempt failed',
  delivered: 'Delivered'
};

const ROLE_LABELS = {
  super_admin: 'Super Admin',
  store_manager: 'Store Manager',
  inventory_staff: 'Inventory Staff',
  packing_staff: 'Packing Staff',
  delivery_manager: 'Delivery Manager',
  delivery_agent: 'Delivery Agent',
  marketing_staff: 'Marketing Staff',
  accounts_staff: 'Accounts Staff',
  manual_staff: 'Manual Staff',
  customer: 'Customer',
  online_customer: 'Customer (Online Order)',
  system: 'System'
};

const humanRole = (role) => {
  if (!role) return 'Not recorded';
  const normalized = String(role).trim();
  return ROLE_LABELS[normalized] || normalized.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
};

const toMillis = (value) => {
  if (!value) return 0;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.toDate === 'function') return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

const mergeAuditEvents = (order, history) => {
  const events = [];
  (order?.timeline || []).forEach((entry) => {
    events.push({
      ...entry,
      status: entry.status || entry.newStatus,
      label: entry.label || EVENT_LABELS[entry.status] || 'Status update',
      timestamp: entry.timestamp || entry.updatedAt
    });
  });
  (history || []).forEach((entry) => {
    const status = entry.newStatus || entry.status;
    events.push({
      ...entry,
      status,
      label: entry.label || EVENT_LABELS[status] || `Status updated to ${status}`,
      timestamp: entry.timestamp || entry.updatedAt,
      actor: entry.actorName || entry.actor?.name || entry.actor,
      actorUid: entry.actorUid || entry.actor?.uid,
      actorName: entry.actorName || entry.actor?.name,
      actorEmail: entry.actorEmail || entry.actor?.email,
      actorRole: entry.actorRole || entry.actor?.role
    });
  });

  const unique = [];
  events.forEach((event) => {
    const time = toMillis(event.timestamp);
    const duplicate = unique.find((existing) =>
      existing.status === event.status &&
      (time && toMillis(existing.timestamp)
        ? Math.abs(time - toMillis(existing.timestamp)) < 60000
        : existing.reason === event.reason)
    );
    if (!duplicate) unique.push(event);
    else if (event.actorName || event.actorEmail || event.assignedRider) {
      Object.assign(duplicate, event);
    }
  });

  if (order?.createdAt) {
    const hasInitialEvent = unique.some((event) => {
      const status = String(event.status || '').toLowerCase();
      return ['pending', 'placed', 'created', 'order_received', 'received'].includes(status);
    });
    if (!hasInitialEvent) {
      unique.push({
        status: 'order_received',
        label: 'Order received',
        timestamp: order.createdAt,
        actor: order.customerName || 'Customer',
        actorName: order.customerName || 'Customer',
        actorRole: 'online_customer',
        actorUid: order.customerId || order.userId || '',
        actorEmail: '',
        synthetic: true,
        reason: `Online order placed${order.customerName ? ` by ${order.customerName}` : ''}.`
      });
    }
  }
  return unique.sort((a, b) => toMillis(a.timestamp) - toMillis(b.timestamp));
};

const statusClass = (status) => {
  if (status === 'order_received') return 'bg-sky-50 text-sky-700 border-sky-200';
  if (status === 'delivered') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'failed' || status === 'cancelled') return 'bg-red-50 text-red-700 border-red-200';
  if (['picking', 'picked', 'packed', 'ready', 'out_for_delivery', 'delivery_reassigned', 'reached'].includes(status)) return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
};

export const OrderAuditPage = () => {
  const [orders, setOrders] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');

  const loadOrders = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getAllOrders();
      const onlineOrders = data.filter((order) => order.orderSource !== 'manual');
      setOrders(onlineOrders);
      setSelectedId((current) => current && onlineOrders.some((order) => order.id === current || order.orderNumber === current)
        ? current
        : (onlineOrders[0]?.id || ''));
    } catch (err) {
      setError(err.message || 'Failed to load orders.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadOrders(); }, []);

  const selectedOrder = useMemo(
    () => orders.find((order) => order.id === selectedId || order.orderNumber === selectedId) || null,
    [orders, selectedId]
  );

  useEffect(() => {
    if (!selectedOrder) {
      setHistory([]);
      return;
    }
    let active = true;
    setHistoryLoading(true);
    setHistoryError('');
    getOrderAuditHistory(selectedOrder.id)
      .then((records) => { if (active) setHistory(records); })
      .catch((err) => { if (active) setHistoryError(err.message || 'Failed to retrieve order history.'); })
      .finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; };
  }, [selectedOrder?.id]);

  const filteredOrders = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return orders;
    return orders.filter((order) =>
      String(order.orderNumber || '').toLowerCase().includes(query) ||
      String(order.id || '').toLowerCase().includes(query) ||
      String(order.customerName || '').toLowerCase().includes(query) ||
      String(order.customerPhone || '').includes(query)
    );
  }, [orders, search]);

  const events = mergeAuditEvents(selectedOrder, history);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Order Audit Trail"
        subtitle="Inspect staff accountability across confirmation, fulfillment, and delivery."
        actions={
          <button onClick={loadOrders} disabled={loading} className="inline-flex items-center gap-2 px-3 py-2 text-xs font-bold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        }
      />

      {error && (
        <div className="flex items-start gap-3 p-4 border border-red-200 rounded-xl bg-red-50 text-red-700">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <div><p className="text-sm font-bold">Could not load orders</p><p className="text-xs mt-0.5">{error}</p></div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-4">
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-3 border-b border-slate-100">
            <div className="relative">
              <Search className="absolute w-4 h-4 -translate-y-1/2 left-3 top-1/2 text-slate-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order, customer, phone…" className="w-full py-2 pl-9 pr-3 text-sm border rounded-lg border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400" />
            </div>
          </div>
          <div className="divide-y divide-slate-100 max-h-[calc(100vh-280px)] overflow-y-auto">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500"><RefreshCw className="w-5 h-5 mx-auto mb-2 animate-spin" />Loading orders…</div>
            ) : filteredOrders.length === 0 ? (
              <div className="p-8 text-center"><Clock3 className="w-8 h-8 mx-auto mb-2 text-slate-300" /><p className="text-sm font-bold text-slate-600">No online orders found</p></div>
            ) : filteredOrders.map((order) => (
              <button key={order.id} onClick={() => setSelectedId(order.id)} className={`w-full text-left p-4 transition-colors ${selectedOrder?.id === order.id ? 'bg-indigo-50/70 border-l-4 border-indigo-600' : 'hover:bg-slate-50 border-l-4 border-transparent'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900">#{order.orderNumber || order.id}</p>
                    <p className="text-xs text-slate-600 mt-1 truncate">{order.customerName || 'Customer'} · {formatPhone(order.customerPhone)}</p>
                  </div>
                  <span className={`shrink-0 px-2 py-1 text-[10px] font-bold border rounded-full ${statusClass(order.status)}`}>{STATUS_META[order.status] || order.status}</span>
                </div>
                <p className="mt-2 text-[11px] text-slate-400">{formatDateTime(order.createdAt)}</p>
              </button>
            ))}
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden min-h-[420px]">
          {!selectedOrder ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[420px] p-8 text-center">
              <ShieldCheck className="w-10 h-10 mb-3 text-slate-300" />
              <p className="text-sm font-bold text-slate-700">Select an order</p>
              <p className="mt-1 text-xs text-slate-500">The chronological staff activity trail will appear here.</p>
            </div>
          ) : (
            <>
              <div className="p-5 border-b border-slate-100">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><p className="text-lg font-black text-slate-900">#{selectedOrder.orderNumber || selectedOrder.id}</p><p className="mt-1 text-sm text-slate-600">{selectedOrder.customerName || 'Customer'} · {formatPhone(selectedOrder.customerPhone)}</p></div>
                  <span className={`px-2.5 py-1.5 text-xs font-bold border rounded-full ${statusClass(selectedOrder.status)}`}>{STATUS_META[selectedOrder.status] || selectedOrder.status}</span>
                </div>
              </div>

              {historyError && (
                <div className="m-4 flex items-start gap-2 p-3 text-xs text-red-700 border border-red-200 rounded-lg bg-red-50"><AlertTriangle className="w-4 h-4 shrink-0" /><span>History fetch failed: {historyError}</span></div>
              )}

              <div className="p-5">
                {historyLoading ? (
                  <div className="py-12 text-center text-sm text-slate-500"><RefreshCw className="w-5 h-5 mx-auto mb-2 animate-spin" />Loading history…</div>
                ) : events.length === 0 ? (
                  <div className="py-12 text-center"><Clock3 className="w-8 h-8 mx-auto mb-2 text-slate-300" /><p className="text-sm font-bold text-slate-600">No recorded timeline events</p><p className="mt-1 text-xs text-slate-400">This order has no captured operational history.</p></div>
                ) : (
                  <ol className="relative ml-2 border-l-2 border-slate-200">
                    {events.map((event, index) => {
                      const name = event.actorName || event.actor?.name || (typeof event.actor === 'string' && event.actor !== 'Not recorded' ? event.actor : '');
                      const email = event.actorEmail || event.actor?.email || '';
                      const role = humanRole(event.actorRole || event.actor?.role);
                      const uid = event.actorUid || event.actor?.uid || '';
                      const isPickerAssignment = event.status === 'picking';
                      const isRiderAssignment = ['out_for_delivery', 'delivery_reassigned'].includes(event.status);
                      const legacyPicker = isPickerAssignment && selectedOrder?.assignedPickerId ? {
                        uid: selectedOrder.assignedPickerId,
                        name: selectedOrder.assignedPickerName || '',
                        email: selectedOrder.assignedPickerEmail || '',
                        role: selectedOrder.assignedPickerRole || ''
                      } : null;
                      const legacyRider = isRiderAssignment && (selectedOrder?.deliveryAgentId || selectedOrder?.deliveryAgentName) ? {
                        uid: selectedOrder.deliveryAgentId || '',
                        name: selectedOrder.deliveryAgentName || '',
                        email: '',
                        role: 'delivery_agent'
                      } : null;
                      const recordedAssignee = event.assignedActor || event.assignedPicker || event.assignedRider ||
                        legacyPicker || legacyRider;
                      const assigned = recordedAssignee || (isPickerAssignment || isRiderAssignment
                        ? { name: 'Not recorded', role: '' }
                        : null);
                      const failed = event.status === 'failed';
                      return (
                        <li key={`${event.status}-${toMillis(event.timestamp)}-${index}`} className="relative pb-6 pl-7 last:pb-1">
                          <span className={`absolute -left-[9px] top-0 flex items-center justify-center w-4 h-4 rounded-full border-2 border-white ${failed ? 'bg-red-500' : event.status === 'delivered' ? 'bg-emerald-500' : 'bg-indigo-500'}`}>
                            {event.status === 'delivered' ? <CheckCircle2 className="w-3 h-3 text-white" /> : failed ? <AlertTriangle className="w-3 h-3 text-white" /> : <span className="w-1.5 h-1.5 bg-white rounded-full" />}
                          </span>
                          <div className="rounded-lg border border-slate-200 p-4">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div><p className="text-sm font-black text-slate-900">{event.label}</p><p className="mt-1 text-xs text-slate-500">{formatDateTime(event.timestamp)}</p></div>
                              <span className={`px-2 py-1 text-[10px] font-bold border rounded-full ${statusClass(event.status)}`}>{STATUS_META[event.status] || event.status}</span>
                            </div>
                            {(event.reason || event.failureReason || event.failureNotes) && (
                              <p className={`mt-3 text-xs ${failed ? 'text-red-700' : 'text-slate-600'}`}>{event.failureReason || event.reason}{event.failureNotes ? ` — ${event.failureNotes}` : ''}</p>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3 pt-3 border-t border-slate-100">
                              <div className="flex items-start gap-2">
                                <UserRound className="w-4 h-4 mt-0.5 text-slate-400" />
                                <div>
                                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                    {event.synthetic ? 'Attributed to' : 'Performed / assigned by'}
                                  </p>
                                  <p className="text-xs font-bold text-slate-800">{name || 'Not recorded'}</p>
                                  <p className="text-[11px] font-medium text-slate-600">
                                    <span className="text-slate-400">Role: </span>{role}
                                  </p>
                                  {email && <p className="text-[11px] text-slate-500 break-all">{email}</p>}
                                  {uid && <p className="text-[10px] text-slate-400 break-all">{uid}</p>}
                                </div>
                              </div>
                              {assigned && (
                                <div className="flex items-start gap-2">
                                  <Truck className="w-4 h-4 mt-0.5 text-slate-400" />
                                  <div>
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Assigned to</p>
                                    <p className="text-xs font-bold text-slate-800">{assigned.name || 'Not recorded'}</p>
                                    <p className="text-[11px] font-medium text-slate-600">
                                      <span className="text-slate-400">Role: </span>{humanRole(assigned.role)}
                                    </p>
                                    {assigned.email && <p className="text-[11px] text-slate-500 break-all">{assigned.email}</p>}
                                    {assigned.uid && <p className="text-[10px] text-slate-400 break-all">{assigned.uid}</p>}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};

import React, { useState, useEffect } from 'react';
import {
  ShoppingCart,
  Search,
  Filter,
  PackageCheck,
  Printer,
  Eye,
  Truck,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Clock,
  Calendar,
  IndianRupee,
  Layers,
  Plus,
  Trash2,
  ArrowRight,
  LoaderCircle
} from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { DataTable } from '../../components/table/DataTable';
import { StatusBadge } from '../../components/common/StatusBadge';
import { OrderDetailModal } from '../../components/orders/OrderDetailModal';
import { PackingWorkstationModal } from '../../components/orders/PackingWorkstationModal';
import { PrintableDocumentsModal } from '../../components/orders/PrintableDocumentsModal';
import { PermissionGuard } from '../../components/auth/PermissionGuard';
import { PERMISSIONS } from '../../utils/permissions';
import { getAllOrders, subscribeToOrder, updateOrderStatus, deleteOrder, clearAllOrdersAndResetSequence } from '../../firebase/orderService';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import { useNotification } from '../../context/NotificationContext';
import { usePermissions } from '../../hooks/usePermissions';
import { ROLES } from '../../utils/roles';
import { getActivePackingStaffProfiles } from '../../firebase/authService';
import { PackingStaffOrdersPage } from './PackingStaffOrdersPage';

export const OrdersPage = () => {
  const { userRole } = usePermissions();
  return userRole === ROLES.PACKING_STAFF ? <PackingStaffOrdersPage /> : <AdminOrdersPage />;
};

const AdminOrdersPage = () => {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [paymentFilter, setPaymentFilter] = useState('ALL');
  const [priorityFilter, setPriorityFilter] = useState('ALL');
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [bulkAdvanceOpen, setBulkAdvanceOpen] = useState(false);
  const [bulkAdvancing, setBulkAdvancing] = useState(false);
  const [bulkPickerOptions, setBulkPickerOptions] = useState([]);
  const [bulkPickerId, setBulkPickerId] = useState('');

  // Modals
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [packingModalOpen, setPackingModalOpen] = useState(false);
  const [packingTargetOrder, setPackingTargetOrder] = useState(null);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [printDocType, setPrintDocType] = useState('invoice');
  const [printTargetOrder, setPrintTargetOrder] = useState(null);

  const notify = useNotification();
  const { currentUser, userRole } = usePermissions();
  const actionUser = currentUser ? { ...currentUser, role: userRole } : null;

  const loadData = async () => {
    setLoading(true);
    try {
      const data = await getAllOrders();
      setOrders(data);
    } catch (err) {
      notify.error('Failed to load orders', err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    if (!detailModalOpen || !selectedOrder?.id) return undefined;
    return subscribeToOrder(
      selectedOrder.id,
      (updatedOrder) => {
        setSelectedOrder(updatedOrder);
        setOrders((current) => current.map((order) => order.id === updatedOrder.id ? updatedOrder : order));
      },
      (error) => console.warn('[OrdersPage] Live order detail update failed:', error)
    );
  }, [detailModalOpen, selectedOrder?.id]);

  const customerOrders = orders.filter((ord) => ord.orderSource !== 'manual');
  const statusCounts = customerOrders.reduce((counts, ord) => {
    counts[ord.status] = (counts[ord.status] || 0) + 1;
    return counts;
  }, {});

  const filteredOrders = orders.filter((ord) => {
    if (ord.orderSource === 'manual') return false;
    if (statusFilter === 'picking' && !['picking', 'picked'].includes(ord.status)) return false;
    if (!['ALL', 'picking'].includes(statusFilter) && ord.status !== statusFilter) return false;
    if (paymentFilter !== 'ALL' && ord.paymentMethod !== paymentFilter) return false;
    if (priorityFilter !== 'ALL' && ord.priority !== priorityFilter) return false;

    if (!searchTerm.trim()) return true;
    const q = searchTerm.toLowerCase();
    return (
      ord.orderNumber.toLowerCase().includes(q) ||
      ord.customerName.toLowerCase().includes(q) ||
      ord.customerPhone.includes(q) ||
      ord.deliveryAddress?.locality?.toLowerCase().includes(q) ||
      ord.assignedAgentName?.toLowerCase().includes(q)
    );
  });

  const handleDeleteOrder = async (orderId) => {
    if (!window.confirm('Are you sure you want to delete this order record?')) return;
    try {
      await deleteOrder(orderId, currentUser);
      notify.success('Order Deleted', 'Order record has been removed.');
      loadData();
    } catch (err) {
      notify.error('Failed to delete order', err.message);
    }
  };

  const handleClearDemoOrders = async () => {
    if (!window.confirm('Are you sure you want to clear ALL test orders and reset the Order ID counter back to 0 (so the next order will be ORD-0000001)?')) return;
    try {
      await clearAllOrdersAndResetSequence(currentUser);
      notify.success('Orders Cleared & Reset', 'All test orders removed and Order ID counter reset to start from ORD-0000001.');
      loadData();
    } catch (err) {
      notify.error('Failed to clear orders', err.message);
    }
  };

  const handleOpenPrint = (ord, type = 'invoice') => {
    setPrintTargetOrder(ord);
    setPrintDocType(type);
    setPrintModalOpen(true);
  };

  const handleOpenPacking = (ord) => {
    setPackingTargetOrder(ord);
    setPackingModalOpen(true);
  };

  const nextOrderStatus = {
    pending: 'confirmed',
    confirmed: 'picking',
    picking: 'picked',
    picked: 'packed',
    packed: 'ready',
    ready: 'out_for_delivery'
  };
  const selectedOrders = orders.filter((order) => selectedOrderIds.includes(order.id));
  const selectedConfirmedOrders = selectedOrders.filter((order) => order.status === 'confirmed');
  const bulkAdvanceableOrders = selectedOrders.filter((order) => nextOrderStatus[order.status]);

  const handleOpenBulkAdvance = async () => {
    if (!bulkAdvanceableOrders.length) {
      notify.info('No Orders Can Advance', 'The selected orders are already at a final stage or need an individual delivery action.');
      return;
    }

    if (selectedConfirmedOrders.length) {
      try {
        const pickers = await getActivePackingStaffProfiles();
        if (!pickers.length) {
          notify.error('No Picker Available', 'Add an active fulfillment staff member or administrator before advancing confirmed orders.');
          return;
        }
        setBulkPickerOptions(pickers);
        setBulkPickerId(pickers.some((picker) => picker.uid === currentUser?.uid)
          ? currentUser.uid
          : pickers[0].uid);
      } catch (error) {
        notify.error('Could Not Load Pickers', error.message);
        return;
      }
    } else {
      setBulkPickerOptions([]);
      setBulkPickerId('');
    }

    setBulkAdvanceOpen(true);
  };

  const handleBulkAdvance = async () => {
    const selectedPicker = bulkPickerOptions.find((picker) => picker.uid === bulkPickerId);
    if (selectedConfirmedOrders.length && !selectedPicker) {
      notify.error('Select a Picker', 'Choose an active fulfillment staff member or administrator for confirmed orders.');
      return;
    }

    setBulkAdvancing(true);
    const results = await Promise.allSettled(bulkAdvanceableOrders.map((order) => {
      const nextStatus = nextOrderStatus[order.status];
      return updateOrderStatus(
        order.id,
        nextStatus,
        'Advanced to the next stage using the bulk order action.',
        actionUser,
        nextStatus === 'picking' ? selectedPicker : null
      );
    }));

    const succeeded = results.filter((result) => result.status === 'fulfilled').length;
    const failed = results.filter((result) => result.status === 'rejected');
    const skipped = selectedOrders.length - bulkAdvanceableOrders.length;
    setBulkAdvancing(false);
    setBulkAdvanceOpen(false);
    setSelectedOrderIds([]);
    await loadData();

    if (succeeded) {
      notify.success('Orders Advanced', `${succeeded} order${succeeded === 1 ? '' : 's'} moved to the next stage.`);
    }
    if (failed.length || skipped) {
      const firstFailure = failed[0]?.reason?.message;
      notify.error('Some Orders Were Not Advanced', [
        failed.length ? `${failed.length} update${failed.length === 1 ? '' : 's'} failed${firstFailure ? `: ${firstFailure}` : ''}` : '',
        skipped ? `${skipped} selected order${skipped === 1 ? '' : 's'} need an individual action` : ''
      ].filter(Boolean).join('. '));
    }
  };

  const columns = [
    {
      key: 'orderNumber',
      header: 'Order ID',
      sortable: true,
      render: (row) => (
        <div className='flex flex-col'>
          <span className="font-mono font-bold text-slate-900">{row.orderNumber}</span>
          {row.priority === 'Express' && (
            <span className="block text-[9px] uppercase font-bold text-rose-700 bg-rose-50 px-1.5 py-0.2 rounded border border-rose-200 w-max mt-0.5">
              Express
            </span>
          )}
          <span className="font-mono text-xs text-slate-500">
          {formatDateTime(row.createdAt)}
        </span>
        </div>
      )
    },
    // {
    //   key: 'createdAt',
    //   header: 'Placed Date',
    //   sortable: true,
    //   render: (row) => (
    //     <span className="font-mono text-xs text-slate-500">
    //       {formatDateTime(row.createdAt)}
    //     </span>
    //   )
    // },
    {
      key: 'customerName',
      header: 'Customer & Contact',
      sortable: true,
      render: (row) => (
        <div>
          <div className="font-bold text-slate-900">{row.customerName}</div>
          <div className="text-[11px] text-slate-400 font-mono">{row.customerPhone}</div>
          <span className="text-[10px] text-slate-500 line-clamp-1">{row.deliveryAddress?.locality}</span>
        </div>
      )
    },
    {
      key: 'deliverySlot',
      header: 'Slot & Distance',
      render: (row) => (
        <div className="text-xs">
          <span className="text-slate-800 font-medium">{row.delivery.slot}</span>
          <span className="block text-[11px] text-slate-400 font-mono">~{row.delivery.estimatedDistance || "Nil"} km</span>
        </div>
      )
    },
    {
      key: 'itemsCount',
      header: 'Items',
      align: 'center',
      render: (row) => (
        <span className="font-mono font-bold text-slate-700">{row.itemsCount} pkgs</span>
      )
    },
    {
      key: 'totalAmount',
      header: 'Amount / Pay',
      align: 'right',
      sortable: true,
      render: (row) => (
        <div className="text-right">
          <div className="font-bold font-sans text-slate-900 text-xs">
            {formatCurrency(row.totalAmount)}
          </div>
          <span className="text-[10px] uppercase font-mono font-semibold text-slate-400">
            {row.paymentMethod} • {row.paymentStatus}
          </span>
        </div>
      )
    },
    {
      key: 'status',
      header: 'Status',
      align: 'center',
      render: (row) => <StatusBadge status={row.status} />
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => (
        <div className="flex items-center justify-end gap-1.5">
          <button
            onClick={() => {
              setSelectedOrder(row);
              setDetailModalOpen(true);
            }}
            className="p-1.5 text-slate-600 hover:text-emerald-700 hover:bg-slate-100 rounded-lg transition-colors"
            title="View Order Details"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>

          {statusFilter === 'picking' && (
            <PermissionGuard permission={PERMISSIONS.ORDERS_PACK}>
              <button
                onClick={() => handleOpenPacking(row)}
                className="p-1.5 text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg transition-colors"
                title="Open Packing Station"
              >
                <PackageCheck className="w-3.5 h-3.5" />
              </button>
            </PermissionGuard>
          )}

          {/* <PermissionGuard permission={PERMISSIONS.ORDERS_PRINT}>
            <button
              onClick={() => handleOpenPrint(row, 'invoice')}
              className="p-1.5 text-slate-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors"
              title="Print Customer Invoice & Shipping Label"
            >
              <Printer className="w-3.5 h-3.5" />
            </button>
          </PermissionGuard> */}

          <button
            onClick={() => handleDeleteOrder(row.id)}
            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
            title="Delete Order"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )
    }
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Grocery Order Fulfillment Operations"
        subtitle="Manage end-to-end order processing, picking workstation checklists, parcel printing, and customer deliveries."
        actions={
          <div className="flex items-center gap-2">
            {orders.some(o => o.id.startsWith('ord-demo-') || o.orderNumber?.startsWith('ORD-984')) && (
              <button
                onClick={handleClearDemoOrders}
                className="px-3 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl transition-colors flex items-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" />
                <span>Clear Test Orders</span>
              </button>
            )}

            <button
              onClick={() => handleOpenPrint(null, 'manifest')}
              className="btn-secondary text-xs"
            >
              <Truck className="w-3.5 h-3.5" />
              <span>Print Batch Manifest</span>
            </button>

            <button
              onClick={() => handleOpenPrint(null, 'cod_sheet')}
              className="btn-secondary text-xs"
            >
              <IndianRupee className="w-3.5 h-3.5" />
              <span>Print COD Cash Sheet</span>
            </button>

            <button
              onClick={loadData}
              className="p-2 text-slate-400 hover:text-slate-700 rounded-xl hover:bg-white border border-slate-200 transition-colors"
              title="Refresh Orders"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        }
      />

      {/* Filter and Search Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-subtle space-y-3">
        <div className="flex flex-col md:flex-row items-center justify-between gap-3">
          <div className="relative w-full md:w-96">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search Order ID, customer name, phone, locality..."
              className="input-text pl-9 text-xs"
            />
          </div>

          <div className="flex items-center gap-2 w-full md:w-auto">
            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              className="input-text text-xs py-1.5"
            >
              <option value="ALL">All Payments</option>
              <option value="COD">Cash On Delivery (COD)</option>
              <option value="UPI">UPI</option>
              <option value="Card">Credit/Debit Card</option>
            </select>

            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="input-text text-xs py-1.5"
            >
              <option value="ALL">All Priorities</option>
              <option value="Normal">Normal</option>
              <option value="Express">Express</option>
            </select>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1.5 pt-2 border-t border-slate-100 overflow-x-auto text-xs">
          {[
            { id: 'ALL', label: 'All Orders' },
            { id: 'pending', label: 'Pending' },
            { id: 'confirmed', label: 'Confirmed' },
            { id: 'picking', label: 'Picking' },
            { id: 'packed', label: 'Packed' },
            { id: 'out_for_delivery', label: 'Out for Delivery' },
            { id: 'delivered', label: 'Delivered' },
            { id: 'cancelled', label: 'Cancelled' }
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1 rounded-lg font-medium whitespace-nowrap transition-colors ${
                statusFilter === tab.id
                  ? 'bg-emerald-800 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-700 border border-slate-300 hover:bg-slate-200'
              }`}
            >
              <span>{tab.label}</span>
              <span className={`ml-1.5 inline-flex min-w-5 justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                statusFilter === tab.id
                  ? 'bg-white/20 text-white'
                  : 'bg-green-900 text-white'
              }`}>
                {tab.id === 'ALL'
                  ? customerOrders.length
                  : tab.id === 'picking'
                    ? (statusCounts.picking || 0) + (statusCounts.picked || 0)
                    : statusCounts[tab.id] || 0}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Orders Table */}
      <DataTable
        columns={columns}
        data={filteredOrders}
        loading={loading}
        emptyTitle="No orders matching your criteria"
        selectable
        selectedRows={selectedOrderIds}
        onSelectRow={(id, checked) => {
          setSelectedOrderIds((prev) =>
            checked ? [...prev, id] : prev.filter((item) => item !== id)
          );
        }}
        onSelectAll={(checked) => {
          setSelectedOrderIds(checked ? filteredOrders.map((o) => o.id) : []);
        }}
        bulkActions={
          <div className="flex flex-wrap items-center gap-2">
            <PermissionGuard permission={PERMISSIONS.ORDERS_EDIT}>
              <button
                type="button"
                onClick={handleOpenBulkAdvance}
                className="btn-primary inline-flex items-center gap-1.5 text-xs py-1"
              >
                <ArrowRight className="h-3.5 w-3.5" />
                Forward to Next Stage
              </button>
            </PermissionGuard>
            <button
              type="button"
              onClick={() => {
                const selectedObjects = orders.filter((o) => selectedOrderIds.includes(o.id));
                setPrintTargetOrder(selectedObjects[0]);
                setPrintDocType('invoice');
                setPrintModalOpen(true);
              }}
              className="btn-secondary text-xs py-1"
            >
              Batch Print Invoices ({selectedOrderIds.length})
            </button>
          </div>
        }
      />

      {bulkAdvanceOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="bulk-advance-title">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="border-b border-slate-100 p-5">
              <h2 id="bulk-advance-title" className="text-base font-bold text-slate-900">Forward selected orders</h2>
              <p className="mt-1 text-xs text-slate-500">Each order moves one stage based on its current status. Orders requiring a customer delivery confirmation are left for the delivery workflow.</p>
            </div>
            <div className="max-h-[55vh] space-y-2 overflow-y-auto p-5">
              {bulkAdvanceableOrders.map((order) => (
                <div key={order.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-xs">
                  <span className="min-w-0 truncate font-mono font-bold text-slate-800">{order.orderNumber}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <StatusBadge status={order.status} size="xs" />
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                    <StatusBadge status={nextOrderStatus[order.status]} size="xs" />
                  </span>
                </div>
              ))}
              {selectedConfirmedOrders.length > 0 && (
                <label className="block space-y-1.5 pt-3 text-xs font-semibold text-slate-700">
                  Picker for confirmed orders ({selectedConfirmedOrders.length})
                  <select
                    value={bulkPickerId}
                    onChange={(event) => setBulkPickerId(event.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
                  >
                    {bulkPickerOptions.map((picker) => (
                      <option key={picker.uid} value={picker.uid}>
                        {picker.displayName || picker.email}{picker.role === 'super_admin' ? ' (Admin)' : picker.role === 'store_manager' ? ' (Store Manager)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {selectedOrders.length > bulkAdvanceableOrders.length && (
                <p className="pt-2 text-[11px] text-amber-700">
                  {selectedOrders.length - bulkAdvanceableOrders.length} selected order(s) at later or final stages will not be changed.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 bg-slate-50 p-4">
              <button
                type="button"
                disabled={bulkAdvancing}
                onClick={() => setBulkAdvanceOpen(false)}
                className="btn-secondary"
              >Cancel</button>
              <button
                type="button"
                disabled={bulkAdvancing || !bulkAdvanceableOrders.length}
                onClick={handleBulkAdvance}
                className="btn-primary"
              >
                {bulkAdvancing ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
                {bulkAdvancing ? 'Forwarding…' : `Forward ${bulkAdvanceableOrders.length} order${bulkAdvanceableOrders.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Detail Modal */}
      <OrderDetailModal
        isOpen={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        order={selectedOrder}
        onOrderUpdated={(updated) => {
          setSelectedOrder(updated);
          loadData();
        }}
        onOpenPrint={(ord) => handleOpenPrint(ord, 'invoice')}
      />

      {/* Packing Station Workstation Modal */}
      <PackingWorkstationModal
        isOpen={packingModalOpen}
        onClose={() => setPackingModalOpen(false)}
        order={packingTargetOrder}
        onOrderUpdated={(updated) => {
          setPackingTargetOrder(updated);
          loadData();
        }}
        onOpenPrint={(ord) => handleOpenPrint(ord, 'parcel_label')}
      />

      {/* Printable Documents Modal */}
      <PrintableDocumentsModal
        isOpen={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        order={printTargetOrder}
        orders={orders}
        initialDocType={printDocType}
      />
    </div>
  );
};

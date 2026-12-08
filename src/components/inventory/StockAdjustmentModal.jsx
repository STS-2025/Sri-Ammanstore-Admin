import React, { useEffect, useState } from 'react';
import { FormModal } from '../common/FormModal';
import { recordStockMovement } from '../../firebase/inventoryService';
import { useNotification } from '../../context/NotificationContext';
import { usePermissions } from '../../hooks/usePermissions';

export const StockAdjustmentModal = ({
  isOpen,
  targetVariant,
  onClose,
  onAdjusted
}) => {
  const [adjustmentType, setAdjustmentType] = useState('Purchase');
  const [adjustmentQty, setAdjustmentQty] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');
  const [supplierInput, setSupplierInput] = useState('');
  const [isAdjusting, setIsAdjusting] = useState(false);
  const notify = useNotification();
  const { currentUser } = usePermissions();

  useEffect(() => {
    if (!isOpen || !targetVariant) return;
    setAdjustmentType('Purchase');
    setAdjustmentQty('');
    setAdjustmentReason('');
    setSupplierInput(targetVariant.supplierName || 'Sri Amman Central Wholesale Distributors');
  }, [isOpen, targetVariant]);

  const handleSubmit = async (event) => {
    event?.preventDefault();
    const qtyChange = Number(adjustmentQty);
    if (!qtyChange || !Number.isFinite(qtyChange)) {
      notify.error('Invalid Quantity', 'Please enter a valid stock delta number.');
      return;
    }
    if (!adjustmentReason.trim()) {
      notify.error('Missing Reason', 'Mandatory operational audit reason is required.');
      return;
    }
    if (!targetVariant) return;

    setIsAdjusting(true);
    try {
      await recordStockMovement({
        productId: targetVariant.productId,
        productName: targetVariant.productName,
        variantId: targetVariant.variantId,
        variantName: targetVariant.variantName,
        sku: targetVariant.sku,
        previousQuantity: targetVariant.stock,
        changedQuantity: qtyChange,
        movementType: adjustmentType,
        supplierName: supplierInput.trim() || targetVariant.supplierName,
        reason: adjustmentReason.trim(),
        user: currentUser
      });

      const updatedTarget = {
        ...targetVariant,
        stock: Math.max(0, Number(targetVariant.stock || 0) + qtyChange)
      };
      notify.success(
        'Stock Adjusted Successfully',
        `${targetVariant.productName} (${targetVariant.variantName}) stock recorded (${qtyChange > 0 ? '+' : ''}${qtyChange}).`
      );
      onClose();
      onAdjusted?.(updatedTarget);
    } catch (error) {
      notify.error('Adjustment Failed', error.message);
    } finally {
      setIsAdjusting(false);
    }
  };

  return (
    <FormModal
      isOpen={isOpen}
      onClose={onClose}
      title="Record Stock Movement / Adjustment"
      subtitle={`Intake, manual count, damage, expired, or missing stock for ${targetVariant?.productName} (${targetVariant?.variantName})`}
      maxWidth="max-w-md"
      onSubmit={handleSubmit}
      submitLabel="Commit Stock Movement"
      isSubmitting={isAdjusting}
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1">
          <div className="flex justify-between">
            <span className="text-slate-400">Current Stock On Hand:</span>
            <strong className="text-slate-900 font-mono text-sm">{targetVariant?.stock} units</strong>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-400">SKU Code:</span>
            <span className="font-mono text-slate-700">{targetVariant?.sku}</span>
          </div>
        </div>

        <div>
          <label className="input-label">Adjustment / Operational Reason Type <span className="text-rose-500">*</span></label>
          <select
            value={adjustmentType}
            onChange={(event) => setAdjustmentType(event.target.value)}
            className="input-text text-xs font-semibold"
          >
            <option value="Purchase">Purchase (Supplier Stock Intake)</option>
            <option value="Manual Adjustment">Manual Adjustment (Shelf Count Audit)</option>
            <option value="Damage">Damage (Spoiled or Torn Packet Write-off)</option>
            <option value="Expired">Expired (Shelf Life Expiry Write-off)</option>
            <option value="Missing">Missing / Shrinkage (Unaccounted Discrepancy)</option>
            <option value="Return">Customer Return Intake</option>
            <option value="Correction">Correction (Barcode / System Mismatch)</option>
          </select>
        </div>

        <div>
          <label className="input-label">Supplier / Source Agency</label>
          <input
            type="text"
            value={supplierInput}
            onChange={(event) => setSupplierInput(event.target.value)}
            placeholder="e.g. Virudhunagar Paddy & Rice Traders"
            className="input-text text-xs"
          />
        </div>

        <div>
          <label className="input-label">
            Quantity Delta (+ to Add Intake, - to Deduct Loss) <span className="text-rose-500">*</span>
          </label>
          <input
            type="number"
            required
            value={adjustmentQty}
            onChange={(event) => setAdjustmentQty(event.target.value)}
            placeholder="e.g. +50 for purchase intake, -5 for damage/missing"
            className="input-text text-xs font-mono font-bold"
          />
        </div>

        <div>
          <label className="input-label">
            Mandatory Operational Audit Reason <span className="text-rose-500">*</span>
          </label>
          <textarea
            rows={2}
            required
            value={adjustmentReason}
            onChange={(event) => setAdjustmentReason(event.target.value)}
            placeholder="Provide reason for audit log (e.g. Received fresh shipment batch #B-104 from supplier)..."
            className="input-text text-xs"
          />
        </div>
      </form>
    </FormModal>
  );
};

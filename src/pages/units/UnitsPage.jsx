import React, { useEffect, useState } from 'react';
import { Scale, Plus, Edit, Eye, EyeOff } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { FormModal } from '../../components/common/FormModal';
import { StatusBadge } from '../../components/common/StatusBadge';
import { PermissionGuard } from '../../components/auth/PermissionGuard';
import { PERMISSIONS } from '../../utils/permissions';
import { createUnit, getAllUnits, updateUnit } from '../../firebase/unitService';
import { useNotification } from '../../context/NotificationContext';
import { usePermissions } from '../../hooks/usePermissions';

const EMPTY_FORM = { name: '', symbol: '', quickAddSizes: '' };

export const UnitsPage = () => {
  const [units, setUnits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUnit, setEditingUnit] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const notify = useNotification();
  const { currentUser } = usePermissions();

  const loadUnits = async () => {
    setLoading(true);
    try {
      setUnits(await getAllUnits());
    } catch (error) {
      notify.error('Failed to load units', error.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUnits();
  }, []);

  const openCreate = () => {
    setEditingUnit(null);
    setFormData(EMPTY_FORM);
    setIsModalOpen(true);
  };

  const openEdit = (unit) => {
    setEditingUnit(unit);
    setFormData({
      name: unit.name || '',
      symbol: unit.symbol || '',
      quickAddSizes: (unit.quickAddSizes || []).join(', ')
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async () => {
    const name = formData.name.trim();
    const symbol = formData.symbol.trim();
    const sizeEntries = formData.quickAddSizes.split(',').map((size) => size.trim());
    const quickAddSizes = sizeEntries.map(Number);

    if (!name || !symbol) {
      notify.error('Missing Details', 'Unit name and symbol are required.');
      return;
    }
    if (!sizeEntries.length || sizeEntries.some((size) => !size) || quickAddSizes.some((size) => !Number.isFinite(size) || size <= 0)) {
      notify.error('Invalid Quick Add Sizes', 'Enter one or more positive numbers separated by commas.');
      return;
    }

    const duplicate = units.find((unit) =>
      unit.id !== editingUnit?.id &&
      (unit.name.toLowerCase() === name.toLowerCase() || unit.symbol.toLowerCase() === symbol.toLowerCase())
    );
    if (duplicate) {
      notify.error('Unit Already Exists', 'Choose a different unit name and symbol.');
      return;
    }

    const payload = {
      name,
      symbol,
      quickAddSizes: [...new Set(quickAddSizes)]
    };

    try {
      if (editingUnit) {
        await updateUnit(editingUnit.id, payload, currentUser);
        notify.success('Unit Updated', `${name} was updated.`);
      } else {
        await createUnit(payload, currentUser);
        notify.success('Unit Added', `${name} was added.`);
      }
      setIsModalOpen(false);
      await loadUnits();
    } catch (error) {
      notify.error('Unit Save Failed', error.message);
    }
  };

  const toggleUnit = async (unit) => {
    try {
      await updateUnit(unit.id, { isActive: !unit.isActive }, currentUser);
      notify.success('Unit Status Updated', `${unit.name} ${unit.isActive ? 'disabled' : 'enabled'}.`);
      await loadUnits();
    } catch (error) {
      notify.error('Unit Status Update Failed', error.message);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Product Units"
        subtitle="Manage units and the Quick Add variant sizes available in the product form."
        actions={
          <PermissionGuard permission={PERMISSIONS.CATEGORIES_MANAGE}>
            <button type="button" onClick={openCreate} className="btn-primary text-xs">
              <Plus className="w-3.5 h-3.5" />
              <span>Add Unit</span>
            </button>
          </PermissionGuard>
        }
      />

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
          Loading units...
        </div>
      ) : units.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
          No units found.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {units.map((unit) => (
            <div key={unit.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-subtle">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-100 bg-emerald-50 text-emerald-700">
                    <Scale className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">{unit.name}</h3>
                    <p className="text-xs text-slate-500">Symbol: <span className="font-semibold">{unit.symbol}</span></p>
                  </div>
                </div>
                <StatusBadge status={unit.isActive ? 'active' : 'inactive'} />
              </div>

              <div className="mt-4 border-t border-slate-100 pt-3">
                <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">Quick Add Variants</p>
                <div className="flex flex-wrap gap-1.5">
                  {(unit.quickAddSizes || []).map((size) => (
                    <span key={size} className="rounded-md border border-emerald-100 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800">
                      {size} {unit.symbol}
                    </span>
                  ))}
                </div>
              </div>

              <div className="mt-4 flex justify-end gap-1 border-t border-slate-100 pt-3">
                <PermissionGuard permission={PERMISSIONS.CATEGORIES_MANAGE}>
                  <button type="button" onClick={() => openEdit(unit)} className="rounded-lg p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-emerald-700" title="Edit Unit">
                    <Edit className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => toggleUnit(unit)} className={`rounded-lg p-2 transition-colors ${unit.isActive ? 'text-slate-500 hover:bg-rose-50 hover:text-rose-600' : 'text-emerald-600 hover:bg-emerald-50'}`} title={unit.isActive ? 'Disable Unit' : 'Enable Unit'}>
                    {unit.isActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </PermissionGuard>
              </div>
            </div>
          ))}
        </div>
      )}

      <FormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingUnit ? `Edit ${editingUnit.name}` : 'Add Unit'}
        subtitle="Set the unit label and the sizes shown as Quick Add buttons."
        onSubmit={handleSubmit}
        submitLabel={editingUnit ? 'Save Unit' : 'Add Unit'}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="input-label">Unit Name <span className="text-rose-500">*</span></label>
            <input
              type="text"
              value={formData.name}
              onChange={(event) => setFormData({ ...formData, name: event.target.value })}
              placeholder="e.g. Gram"
              className="input-text text-xs"
            />
          </div>
          <div>
            <label className="input-label">Symbol <span className="text-rose-500">*</span></label>
            <input
              type="text"
              value={formData.symbol}
              onChange={(event) => setFormData({ ...formData, symbol: event.target.value })}
              placeholder="e.g. g"
              className="input-text text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="input-label">Quick Add Sizes <span className="text-rose-500">*</span></label>
            <input
              type="text"
              value={formData.quickAddSizes}
              onChange={(event) => setFormData({ ...formData, quickAddSizes: event.target.value })}
              placeholder="e.g. 100, 250, 500"
              className="input-text text-xs"
            />
            <p className="mt-1 text-[10px] text-slate-500">Enter positive amounts separated by commas, without the unit symbol.</p>
          </div>
        </div>
      </FormModal>
    </div>
  );
};

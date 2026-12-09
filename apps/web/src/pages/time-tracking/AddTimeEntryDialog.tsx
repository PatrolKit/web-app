import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { TimeEntryResponse } from '../../lib/api.types';
import SearchableSelect from '../../components/SearchableSelect';
import { addEntryBody, addRefusal, canAdd, eventChoices, patrollerOptions, type AddTimeEntryForm } from './addTimeEntry';
import { DUTY_TYPES, useSpecialEvents } from './shared';

/**
 * Add time entry (Plan 61): a whole one, or one still open when the clock-out is left
 * empty. The server refuses an overlap, and a partial one past its sweep; the popover
 * stays open on a refusal so it can be fixed.
 */
export default function AddTimeEntryDialog({ orgId, resorts, defaultResortId, onClose, onAdded }: {
  orgId: string;
  resorts: { id: string; name: string }[];
  defaultResortId: string;
  onClose: () => void;
  onAdded: (entry: TimeEntryResponse) => void;
}) {
  const [form, setForm] = useState<AddTimeEntryForm>({
    patrollerId: '',
    resortId: defaultResortId || (resorts.length === 1 ? resorts[0].id : ''),
    dutyType: 'patrol',
    dutyNote: '',
    specialEventId: '',
    clockIn: '',
    clockOut: '',
  });
  const set = (over: Partial<AddTimeEntryForm>) => setForm((f) => ({ ...f, ...over }));
  const [refused, setRefused] = useState<string | null>(null);

  const { data: patrollers = [] } = useQuery({
    queryKey: ['time-clock/patrollers', orgId],
    queryFn: () => api.timeClock.patrollers(orgId),
  });
  const options = patrollerOptions(patrollers);
  const events = eventChoices(useSpecialEvents(orgId));

  const save = useMutation({
    mutationFn: () => api.timeClock.addEntry(orgId, form.patrollerId, addEntryBody(form)),
    onMutate: () => setRefused(null),
    onSuccess: onAdded,
    onError: (err) => setRefused(addRefusal(err)),
  });
  const ready = canAdd(form) && !save.isPending;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center p-4 overflow-y-auto" onClick={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="add-entry-title"
        className="w-full max-w-lg bg-surface-50 border border-gray-700 rounded-lg mt-16" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-800">
          <h3 id="add-entry-title" className="text-white font-semibold">Add time entry</h3>
        </div>
        <div className="p-5 space-y-4 text-sm">
          {/* Not a <label>: a click on its list would be sent to its input instead. */}
          <div>
            <span className="text-gray-300">Patroller</span>
            <SearchableSelect value={form.patrollerId} onChange={(v) => set({ patrollerId: v })} options={options}
              placeholder="Search by name or NSP id" emptyMessage="No patroller matches" className="mt-1" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-gray-300">Resort</span>
              <select className={`${inputClass} mt-1 w-full`} value={form.resortId} onChange={(e) => set({ resortId: e.target.value })}>
                <option value="">Choose…</option>
                {resorts.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-gray-300">Duty</span>
              <select className={`${inputClass} mt-1 w-full capitalize`} value={form.dutyType} onChange={(e) => set({ dutyType: e.target.value })}>
                {DUTY_TYPES.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          </div>
          {events.length > 0 && (
            <label className="block">
              <span className="text-gray-300">Event</span>
              <select className={`${inputClass} mt-1 w-full`} value={form.specialEventId} onChange={(e) => set({ specialEventId: e.target.value })}>
                <option value="">No event</option>
                {events.map((ev) => <option key={ev.id} value={ev.id}>{ev.name}</option>)}
              </select>
            </label>
          )}
          {form.dutyType === 'other' && (
            <label className="block">
              <span className="text-gray-300">Note</span>
              <input className={`${inputClass} mt-1 w-full`} maxLength={120} value={form.dutyNote}
                onChange={(e) => set({ dutyNote: e.target.value })} placeholder="What they were doing" />
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-gray-300">Clock in</span>
              <input type="datetime-local" className={`${inputClass} mt-1 w-full`} value={form.clockIn}
                onChange={(e) => set({ clockIn: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-gray-300">Clock out</span>
              <input type="datetime-local" className={`${inputClass} mt-1 w-full`} value={form.clockOut}
                onChange={(e) => set({ clockOut: e.target.value })} />
            </label>
          </div>
          <p className="text-xs text-gray-500">Leave Clock out empty if they’re still on shift.</p>
          {refused && <p className="text-red-300" role="alert">{refused}</p>}
        </div>
        <div className="px-5 py-3 border-t border-gray-800 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose}
            className="text-sm px-3 py-1.5 rounded border border-gray-600 bg-surface-100 hover:bg-surface-200 text-gray-200">Cancel</button>
          <button type="button" disabled={!ready} onClick={() => save.mutate()}
            className="bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white px-4 py-1.5 rounded text-sm font-medium">
            {save.isPending ? 'Adding…' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
}

const inputClass = 'bg-surface-100 border border-gray-700 rounded px-2 py-1.5 text-sm text-white';

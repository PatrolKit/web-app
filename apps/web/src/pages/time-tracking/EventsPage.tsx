import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import type { SpecialEventResponse } from '../../lib/api.types';
import type { TimeTrackingContext } from './TimeTrackingLayout';
import { useSpecialEvents } from './shared';

type Editing = { kind: 'add' } | { kind: 'rename'; event: SpecialEventResponse } | { kind: 'retire'; event: SpecialEventResponse };

/**
 * Special events (Plan 62): tags a time entry may carry beside its resort. iPads pick or
 * create them; here staff add, rename, retire and restore them (U3).
 */
export default function EventsPage() {
  const { orgId } = useOutletContext<TimeTrackingContext>();
  const queryClient = useQueryClient();
  const [showRetired, setShowRetired] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const events = useSpecialEvents(orgId, true);
  const shown = showRetired ? events : events.filter((e) => !e.retiredAt);

  const finish = (text: string) => {
    setEditing(null);
    setDone(text);
    queryClient.invalidateQueries({ queryKey: ['time-clock/special-events', orgId] });
    queryClient.invalidateQueries({ queryKey: ['time-clock/entries', orgId] });
  };

  return (
    <div className="space-y-4">
      {done && <p className="text-green-400 text-sm" role="status">{done}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-gray-500 text-sm" title="iPads can create events too.">Tags for time entries, beside their resort.</p>
        <span className="flex-1" />
        <label className="flex items-center gap-2 text-sm text-gray-400">
          <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />
          Show retired
        </label>
        <button onClick={() => { setDone(null); setEditing({ kind: 'add' }); }}
          className="bg-brand-600 hover:bg-brand-700 text-white px-3 py-1.5 rounded text-sm font-medium">
          Add event
        </button>
      </div>

      {shown.length === 0 ? (
        <p className="text-gray-500 text-sm py-8 text-center">No events yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-gray-500 border-b border-gray-800">
            <tr>
              <th className="text-left py-2 font-medium">Event</th>
              <th className="text-right py-2 font-medium">Time entries</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((ev) => (
              <tr key={ev.id} className="border-b border-gray-900">
                <td className="py-2 text-white">
                  {ev.name}
                  {ev.retiredAt && <span className="ml-2 text-xs text-gray-500">retired</span>}
                </td>
                <td className="py-2 text-gray-400 text-right tabular-nums">{ev.entryCount}</td>
                <td className="py-2 text-right space-x-3 whitespace-nowrap">
                  <button onClick={() => { setDone(null); setEditing({ kind: 'rename', event: ev }); }}
                    className="text-gray-400 hover:text-white text-xs">Rename</button>
                  <button onClick={() => { setDone(null); setEditing({ kind: 'retire', event: ev }); }}
                    className={`text-xs ${ev.retiredAt ? 'text-gray-400 hover:text-white' : 'text-red-400 hover:text-red-300'}`}>
                    {ev.retiredAt ? 'Restore' : 'Retire'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing?.kind === 'add' || editing?.kind === 'rename' ? (
        <NameDialog orgId={orgId} event={editing.kind === 'rename' ? editing.event : null}
          onClose={() => setEditing(null)} onDone={finish} />
      ) : editing?.kind === 'retire' ? (
        <RetireDialog orgId={orgId} event={editing.event} onClose={() => setEditing(null)} onDone={finish} />
      ) : null}
    </div>
  );
}

const refusal = (err: unknown) => (err instanceof ApiError ? err.message : 'That didn’t work. Try again.');

/** Add an event, or rename one. */
function NameDialog({ orgId, event, onClose, onDone }: {
  orgId: string; event: SpecialEventResponse | null; onClose: () => void; onDone: (text: string) => void;
}) {
  const [name, setName] = useState(event?.name ?? '');
  const [refused, setRefused] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => (event ? api.timeClock.patchSpecialEvent(orgId, event.id, { name: name.trim() }) : api.timeClock.createSpecialEvent(orgId, name.trim())),
    onMutate: () => setRefused(null),
    onSuccess: (saved) => onDone(event ? `Renamed it “${saved.name}”.` : `Added “${saved.name}”.`),
    onError: (err) => setRefused(refusal(err)),
  });
  const ready = name.trim().length > 0 && name.trim() !== event?.name && !save.isPending;
  return (
    <Frame title={event ? 'Rename event' : 'Add event'} onClose={onClose}
      action={<button type="button" disabled={!ready} onClick={() => save.mutate()}
        className="bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white px-4 py-1.5 rounded text-sm font-medium">
        {save.isPending ? 'Saving…' : event ? 'Rename' : 'Add'}
      </button>}>
      <label className="block">
        <span className="text-gray-300">Name</span>
        <input autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && ready) save.mutate(); }}
          placeholder="e.g. Spring Race" className="mt-1 w-full bg-surface-100 border border-gray-700 rounded px-2 py-1.5 text-white" />
      </label>
      {refused && <p className="text-red-300" role="alert">{refused}</p>}
    </Frame>
  );
}

/** Retire an event, or restore a retired one (R5). */
function RetireDialog({ orgId, event, onClose, onDone }: {
  orgId: string; event: SpecialEventResponse; onClose: () => void; onDone: (text: string) => void;
}) {
  const restoring = !!event.retiredAt;
  const [refused, setRefused] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.timeClock.patchSpecialEvent(orgId, event.id, { retired: !restoring }),
    onMutate: () => setRefused(null),
    onSuccess: () => onDone(restoring ? `Restored “${event.name}”.` : `Retired “${event.name}”.`),
    onError: (err) => setRefused(refusal(err)),
  });
  return (
    <Frame title={restoring ? `Restore “${event.name}”?` : `Retire “${event.name}”?`} onClose={onClose}
      action={<button type="button" disabled={save.isPending} onClick={() => save.mutate()}
        className={`${restoring ? 'bg-brand-600 hover:bg-brand-700' : 'bg-red-600 hover:bg-red-700'} disabled:opacity-40 text-white px-4 py-1.5 rounded text-sm font-medium`}>
        {save.isPending ? 'Saving…' : restoring ? 'Restore' : 'Retire'}
      </button>}>
      <p className="text-white">
        {restoring ? 'It can be picked again on iPads and time entries.' : 'iPads using it stop tagging with it. Its time entries keep it.'}
      </p>
      {refused && <p className="text-red-300" role="alert">{refused}</p>}
    </Frame>
  );
}

/** The Ski Swap popover frame (as `PayOnceDialog`). */
function Frame({ title, onClose, action, children }: {
  title: string; onClose: () => void; action: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center p-4 overflow-y-auto" onClick={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="event-dialog-title"
        className="w-full max-w-sm bg-surface-50 border border-gray-700 rounded-lg mt-16" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-gray-800">
          <h3 id="event-dialog-title" className="text-white font-semibold">{title}</h3>
        </div>
        <div className="p-5 space-y-3 text-sm">{children}</div>
        <div className="px-5 py-3 border-t border-gray-800 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose}
            className="text-sm px-3 py-1.5 rounded border border-gray-600 bg-surface-100 hover:bg-surface-200 text-gray-200">Cancel</button>
          {action}
        </div>
      </div>
    </div>
  );
}

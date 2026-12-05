import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Flag, Trash2, XCircle } from 'lucide-react';
import {
  DisputeStatus,
  PriceDisputeRecord,
  PriceEvidenceRecord,
  SessionUser,
  UserRole,
  VerificationStatus,
  formatChannelLabel,
  formatPaiseToInr,
} from '../shared/types';
import { apiRequest, formatShortTimestamp } from '../lib/api';

interface ReviewerConsoleProps {
  currentUser: SessionUser | null;
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void;
  onRequestRoleSwitch: (role: UserRole) => void;
}

export function ReviewerConsole({ currentUser, onNotify, onRequestRoleSwitch }: ReviewerConsoleProps) {
  const [section, setSection] = useState<'evidence' | 'disputes'>('evidence');
  const [evidence, setEvidence] = useState<PriceEvidenceRecord[]>([]);
  const [disputes, setDisputes] = useState<PriceDisputeRecord[]>([]);
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | null>(null);
  const [ttlHours, setTtlHours] = useState('24');
  const [decisionNote, setDecisionNote] = useState('');
  const [loading, setLoading] = useState(true);

  const authorizedRole =
    currentUser?.role === UserRole.EVIDENCE_REVIEWER || currentUser?.role === UserRole.LEGAL_ADMIN;

  const loadQueue = async () => {
    if (!authorizedRole) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await apiRequest<{ evidence: PriceEvidenceRecord[]; disputes: PriceDisputeRecord[] }>(
        '/api/reviewer/queue',
      );
      setEvidence(data.evidence);
      setDisputes(data.disputes);
      if (data.evidence.length > 0 && (!selectedEvidenceId || !data.evidence.some((e) => e.id === selectedEvidenceId))) {
        setSelectedEvidenceId(data.evidence[0].id);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load reviewer queue.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadQueue();
  }, [currentUser?.id]);

  if (!authorizedRole) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          <p className="text-xs font-medium text-amber-800">Server-Side Access Control (V-18)</p>
          <h1 className="text-xl font-bold text-slate-900 mt-1">Evidence Verification &amp; Dispute Queue</h1>
          <p className="text-sm text-slate-600 mt-2">
            Only designated Evidence Reviewers or Legal Admins may verify user receipts, purge raw evidence, or resolve price disputes.
          </p>
          <button
            type="button"
            onClick={() => onRequestRoleSwitch(UserRole.EVIDENCE_REVIEWER)}
            className="mt-5 px-4 py-2.5 min-h-[44px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            Switch to Evidence Reviewer persona
          </button>
        </div>
      </div>
    );
  }

  const selected = evidence.find((e) => e.id === selectedEvidenceId) ?? evidence[0] ?? null;
  const pendingCount = evidence.filter((e) => e.verificationStatus === VerificationStatus.PENDING_REVIEW).length;
  const openDisputesCount = disputes.filter((d) => d.status === DisputeStatus.OPEN || d.status === DisputeStatus.UNDER_REVIEW).length;

  const handleDecision = async (decision: 'APPROVE' | 'REJECT' | 'DISPUTE', forceConflictDispute = false) => {
    if (!selected) return;
    try {
      await apiRequest(`/api/reviewer/evidence/${selected.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: decisionNote || undefined,
          expiresInHours: Number.parseInt(ttlHours, 10) || 24,
          forceConflictDispute,
        }),
      });
      setDecisionNote('');
      onNotify(
        forceConflictDispute
          ? 'Conflicting evidence escalated to dispute (V-16); savings claims suppressed.'
          : `Evidence ${selected.id} marked ${decision}.`,
        'success',
      );
      await loadQueue();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Decision failed.', 'error');
    }
  };

  const handlePurgeRaw = async (id: string) => {
    try {
      await apiRequest(`/api/reviewer/evidence/${id}/purge-raw`, { method: 'POST' });
      onNotify('Raw evidence purged per retention policy; minimal audit record retained.', 'success');
      await loadQueue();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to purge raw evidence.', 'error');
    }
  };

  const handleResolveDispute = async (id: string, outcome: 'UPHOLD' | 'REJECT') => {
    try {
      await apiRequest(`/api/reviewer/disputes/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          outcome,
          resolution:
            outcome === 'UPHOLD'
              ? 'Dispute upheld after audit; disputed price remains excluded from savings claims.'
              : 'Dispute rejected after cross-checking verified fee breakdown.',
        }),
      });
      onNotify(`Dispute ${id} resolved (${outcome === 'UPHOLD' ? 'Upheld' : 'Rejected'}).`, 'success');
      await loadQueue();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to resolve dispute.', 'error');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        <aside className="w-full lg:w-64 shrink-0 bg-white border border-slate-200 rounded-xl p-4 space-y-5">
          <div>
            <p className="text-xs text-slate-500">Flow C · Reviewer Queue</p>
            <h1 className="text-base font-bold text-slate-900 mt-0.5">Evidence Verification</h1>
          </div>

          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setSection('evidence')}
              className={`w-full min-h-[40px] px-3 py-2 text-xs font-medium rounded-lg flex items-center justify-between cursor-pointer ${
                section === 'evidence' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4" />
                Evidence Queue
              </span>
              <span className="font-mono tabular-nums">{pendingCount}</span>
            </button>
            <button
              type="button"
              onClick={() => setSection('disputes')}
              className={`w-full min-h-[40px] px-3 py-2 text-xs font-medium rounded-lg flex items-center justify-between cursor-pointer ${
                section === 'disputes' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <Flag className="w-4 h-4" />
                Open Disputes
              </span>
              <span className="font-mono tabular-nums">{openDisputesCount}</span>
            </button>
          </nav>

          <div className="pt-4 border-t border-slate-200 text-xs text-slate-600 space-y-1.5">
            <p className="font-semibold text-slate-900">Verification Policy</p>
            <p>User uploads start PENDING_REVIEW and never auto-publish.</p>
            <p>Conflicting evidence triggers a dispute; never silently pick the cheaper price.</p>
          </div>
        </aside>

        <main className="flex-1 min-w-0 w-full">
          {loading ? (
            <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ) : section === 'evidence' ? (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* Queue List */}
              <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900">Submitted &amp; Audited Evidence</h2>
                  <span className="text-xs font-mono tabular-nums text-slate-500">{evidence.length} records</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {evidence.map((ev) => {
                    const isSelected = selected?.id === ev.id;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setSelectedEvidenceId(ev.id)}
                        className={`w-full text-left p-4 transition-colors cursor-pointer ${
                          isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`font-mono font-semibold ${
                              ev.verificationStatus === VerificationStatus.PENDING_REVIEW
                                ? 'text-amber-800'
                                : ev.verificationStatus === VerificationStatus.VERIFIED
                                  ? 'text-teal-800'
                                  : 'text-red-700'
                            }`}
                          >
                            {ev.verificationStatus}
                          </span>
                          <span className="font-mono tabular-nums text-slate-500">{formatShortTimestamp(ev.capturedAt)}</span>
                        </div>
                        <p className="text-sm font-semibold text-slate-900 mt-1">{ev.dishName}</p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {ev.restaurantName} · {ev.locality} · {formatChannelLabel(ev.observedChannel)}
                        </p>
                        <div className="mt-2 flex items-center justify-between text-xs">
                          <span className="text-slate-600">
                            {ev.sourceType} · Use: {ev.permittedUseStatus}
                            {ev.conflictDetected ? ' · CONFLICT DETECTED' : ''}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatPaiseToInr(ev.totalPaise)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Verification Workbench */}
              <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                {!selected ? (
                  <p className="text-sm text-slate-500">Select an evidence record to inspect.</p>
                ) : (
                  <>
                    <div className="pb-3 border-b border-slate-200">
                      <p className="text-xs font-mono text-slate-500">
                        {selected.id} · {selected.isSample ? 'SAMPLE' : 'LIVE'} · {selected.sourceType}
                      </p>
                      <h3 className="text-base font-bold text-slate-900 mt-1">{selected.dishName}</h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {selected.restaurantName} ({selected.locality}) · {selected.quantity} × {selected.portionDescriptor}
                      </p>
                    </div>

                    {selected.conflictDetected && (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-950 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>
                          <strong>Conflicting verified price detected (V-16):</strong> Another verified price exists for this outlet, dish, and channel with a different total. Escalate to dispute rather than silently picking the lower price.
                        </span>
                      </div>
                    )}

                    <dl className="grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <dt className="text-slate-500">Provider &amp; Terms Gate</dt>
                        <dd className="font-medium text-slate-900 mt-0.5">
                          {selected.providerName ?? 'Direct'} · {selected.permittedUseStatus}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">PII Redaction &amp; Consent</dt>
                        <dd className="font-medium text-slate-900 mt-0.5">
                          {selected.redactionStatus} · {selected.consentGrantedAt ? 'Consent logged' : 'Provider feed'}
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-slate-500">Evidence Pointer</dt>
                        <dd className="font-mono text-slate-700 mt-0.5 break-all">
                          {selected.evidenceRef} {selected.rawEvidencePurged ? '(Raw payload purged)' : ''}
                        </dd>
                      </div>
                    </dl>

                    <div className="border-t border-b border-slate-200 py-3">
                      <p className="text-xs font-semibold text-slate-900 mb-2">Extracted Fee Breakdown (INR Paise Exact)</p>
                      <div className="grid grid-cols-2 gap-y-1.5 text-xs">
                        <span className="text-slate-600">Base price</span>
                        <span className="text-right font-mono tabular-nums">{formatPaiseToInr(selected.feeBreakdown.basePricePaise)}</span>
                        <span className="text-slate-600">Tax / GST</span>
                        <span className="text-right font-mono tabular-nums">{formatPaiseToInr(selected.feeBreakdown.taxPaise)}</span>
                        <span className="text-slate-600">Packaging</span>
                        <span className="text-right font-mono tabular-nums">{formatPaiseToInr(selected.feeBreakdown.packagingFeePaise)}</span>
                        <span className="text-slate-600">Delivery fee</span>
                        <span className="text-right font-mono tabular-nums">{formatPaiseToInr(selected.feeBreakdown.deliveryFeePaise)}</span>
                        <span className="text-slate-600">Platform fee</span>
                        <span className="text-right font-mono tabular-nums">{formatPaiseToInr(selected.feeBreakdown.platformFeePaise)}</span>
                        <span className="font-semibold text-slate-900 pt-1 border-t border-slate-100">Extracted Total</span>
                        <span className="text-right font-mono tabular-nums font-bold text-slate-900 pt-1 border-t border-slate-100">
                          {formatPaiseToInr(selected.totalPaise)}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Scoped TTL (Hours)</label>
                          <input
                            type="number"
                            min="1"
                            max="72"
                            value={ttlHours}
                            onChange={(e) => setTtlHours(e.target.value)}
                            className="w-full min-h-[38px] px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-700 mb-1">Review / Rejection Note</label>
                          <input
                            type="text"
                            value={decisionNote}
                            onChange={(e) => setDecisionNote(e.target.value)}
                            placeholder="Optional audit note or rejection reason..."
                            className="w-full min-h-[38px] px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDecision('APPROVE', false)}
                          className="px-3.5 py-2 min-h-[40px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve Scoped</span>
                        </button>
                        {selected.conflictDetected && (
                          <button
                            type="button"
                            onClick={() => handleDecision('APPROVE', true)}
                            className="px-3.5 py-2 min-h-[40px] border border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>Escalate Conflict</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDecision('REJECT', false)}
                          className="px-3.5 py-2 min-h-[40px] border border-red-300 text-red-800 hover:bg-red-50 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                        {!selected.rawEvidencePurged && (
                          <button
                            type="button"
                            onClick={() => handlePurgeRaw(selected.id)}
                            className="px-3 py-2 min-h-[40px] border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 cursor-pointer ml-auto"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Purge Raw</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="text-sm font-bold text-slate-900">Dispute &amp; Conflict Resolution Queue</h2>
              </div>
              {disputes.length === 0 ? (
                <p className="p-6 text-sm text-slate-500">No disputes in queue.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {disputes.map((d) => (
                    <div key={d.id} className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1 text-xs">
                        <p className="font-semibold text-slate-900">
                          {d.restaurantName} · {d.dishName} · <span className="font-mono text-amber-800">{d.status}</span>
                        </p>
                        <p className="text-slate-700">
                          [{d.disputeType}] {d.reason}
                        </p>
                        <p className="text-slate-500">
                          Filed by {d.submittedByName} · {formatShortTimestamp(d.createdAt)}
                        </p>
                        {d.resolution && <p className="text-teal-800 font-medium">Resolution: {d.resolution}</p>}
                      </div>
                      {(d.status === DisputeStatus.OPEN || d.status === DisputeStatus.UNDER_REVIEW) && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleResolveDispute(d.id, 'UPHOLD')}
                            className="px-3 py-2 min-h-[38px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                          >
                            Uphold (Keep Excluded)
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResolveDispute(d.id, 'REJECT')}
                            className="px-3 py-2 min-h-[38px] border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap"
                          >
                            Reject (Restore)
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

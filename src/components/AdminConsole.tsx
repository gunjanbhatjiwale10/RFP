import { useEffect, useState } from 'react';
import { Clock, Download, FileSearch, Power, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import {
  AdapterDescriptor,
  AuditLogRecord,
  ComparisonOutcome,
  EvaluatedComparison,
  ProviderRegistryStatus,
  ProviderTermsProfile,
  SessionUser,
  UserRole,
  formatPaiseToInr,
} from '../shared/types';
import { apiRequest, formatShortTimestamp, getAuthToken } from '../lib/api';

interface AdminConsoleProps {
  currentUser: SessionUser | null;
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void;
  onRequestRoleSwitch: (role: UserRole) => void;
}

interface GovernancePayload {
  effectiveClock: string;
  clockOffsetMinutes: number;
  providerTermsProfiles: ProviderTermsProfile[];
  adapters: AdapterDescriptor[];
  claims: EvaluatedComparison[];
  auditLogs: AuditLogRecord[];
}

export function AdminConsole({ currentUser, onNotify, onRequestRoleSwitch }: AdminConsoleProps) {
  const [section, setSection] = useState<'providers' | 'claims' | 'freshness' | 'audit'>('providers');
  const [data, setData] = useState<GovernancePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedAudit, setSelectedAudit] = useState<AuditLogRecord | null>(null);
  const [clockOffsetInput, setClockOffsetInput] = useState(0);

  const authorizedRole = currentUser?.role === UserRole.LEGAL_ADMIN;

  const loadGovernance = async () => {
    if (!authorizedRole) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const payload = await apiRequest<GovernancePayload>('/api/admin/governance');
      setData(payload);
      setClockOffsetInput(payload.clockOffsetMinutes);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load governance console.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadGovernance();
  }, [currentUser?.id]);

  if (!authorizedRole) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          <p className="text-xs font-medium text-amber-800">Server-Side Access Control (V-18)</p>
          <h1 className="text-xl font-bold text-slate-900 mt-1">Legal &amp; Admin Governance Console</h1>
          <p className="text-sm text-slate-600 mt-2">
            Approving ProviderTermsProfiles, toggling adapter kill-switches, suppressing claims, and exporting audit logs are restricted to the Legal &amp; Admin role.
          </p>
          <button
            type="button"
            onClick={() => onRequestRoleSwitch(UserRole.LEGAL_ADMIN)}
            className="mt-5 px-4 py-2.5 min-h-[44px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            Switch to Legal &amp; Admin persona
          </button>
        </div>
      </div>
    );
  }

  const handleToggleKillSwitch = async (profile: ProviderTermsProfile) => {
    try {
      await apiRequest(`/api/admin/providers/${profile.providerId}/kill-switch`, {
        method: 'POST',
        body: JSON.stringify({
          enabled: !profile.adapterEnabled,
          reason: !profile.adapterEnabled
            ? 'Enabled via Admin Governance after verifying active terms.'
            : 'Disabled via Admin kill-switch (fail-closed DENY).',
        }),
      });
      onNotify(
        `${profile.providerName} adapter ${!profile.adapterEnabled ? 'enabled' : 'disabled (fail-closed)'}. Dependent claims updated.`,
        'success',
      );
      await loadGovernance();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kill-switch toggle failed.', 'error');
    }
  };

  const handleUpdateTerms = async (
    profile: ProviderTermsProfile,
    patch: Partial<{
      registryStatus: ProviderRegistryStatus;
      adapterEnabled: boolean;
      allowedStorage: boolean;
      allowedDisplay: boolean;
      allowedComparison: boolean;
      legalReviewStatus: 'NOT_REVIEWED' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'REVOKED';
      status: 'ACTIVE' | 'INACTIVE' | 'REVOKED';
    }>,
  ) => {
    try {
      await apiRequest(`/api/admin/providers/${profile.providerId}/terms`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      onNotify(`Updated ProviderTermsProfile for ${profile.providerName}; dependent comparisons re-evaluated.`, 'success');
      await loadGovernance();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update provider terms.', 'error');
    }
  };

  const handleToggleSuppress = async (comp: EvaluatedComparison, suppress: boolean) => {
    try {
      await apiRequest(`/api/admin/comparisons/${comp.id}/suppress`, {
        method: 'POST',
        body: JSON.stringify({
          suppressed: suppress,
          reason: suppress ? 'Manually suppressed by Legal/Admin governance.' : '',
        }),
      });
      onNotify(suppress ? `Claim ${comp.id} suppressed.` : `Manual suppression lifted for ${comp.id}.`, 'success');
      await loadGovernance();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update claim suppression.', 'error');
    }
  };

  const handleRunFreshness = async (offsetMinutes: number) => {
    try {
      const res = await apiRequest<{ expiredPrices: number; expiredEvidence: number; effectiveClock: string }>(
        '/api/admin/freshness/run',
        {
          method: 'POST',
          body: JSON.stringify({ clockOffsetMinutes: offsetMinutes }),
        },
      );
      onNotify(
        `Freshness sweep complete (clock: ${formatShortTimestamp(res.effectiveClock)}). Expired ${res.expiredPrices} price(s) and ${res.expiredEvidence} evidence record(s).`,
        'success',
      );
      await loadGovernance();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Freshness sweep failed.', 'error');
    }
  };

  const handleExportAudit = async (format: 'json' | 'csv') => {
    try {
      const token = getAuthToken();
      const response = await fetch(`/api/admin/audit/export?format=${format}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error('Export failed');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `foodcompare-audit-trail.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify(`Exported audit trail as ${format.toUpperCase()}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.', 'error');
    }
  };

  const verifiedSavingCount = data?.claims.filter((c) => c.outcome === ComparisonOutcome.VERIFIED_SAVING).length ?? 0;
  const suppressedCount =
    data?.claims.filter(
      (c) => c.outcome !== ComparisonOutcome.VERIFIED_SAVING && c.outcome !== ComparisonOutcome.VERIFIED_NO_SAVING,
    ).length ?? 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        <aside className="w-full lg:w-64 shrink-0 bg-white border border-slate-200 rounded-xl p-4 space-y-5">
          <div>
            <p className="text-xs text-slate-500">Flow D · Legal &amp; Admin</p>
            <h1 className="text-base font-bold text-slate-900 mt-0.5">Governance Console</h1>
          </div>

          <nav className="space-y-1">
            {(
              [
                { id: 'providers', label: 'Provider Registry', icon: ShieldCheck },
                { id: 'claims', label: 'Claims Dashboard', icon: SlidersHorizontal },
                { id: 'freshness', label: 'Adapters & Clock', icon: Clock },
                { id: 'audit', label: 'Audit Trail', icon: FileSearch },
              ] as const
            ).map((nav) => {
              const Icon = nav.icon;
              return (
                <button
                  key={nav.id}
                  type="button"
                  onClick={() => setSection(nav.id)}
                  className={`w-full min-h-[40px] px-3 py-2 text-xs font-medium rounded-lg flex items-center gap-2.5 cursor-pointer ${
                    section === nav.id ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{nav.label}</span>
                </button>
              );
            })}
          </nav>

          {data && (
            <dl className="pt-4 border-t border-slate-200 space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500">Verified savings</dt>
                <dd className="font-mono tabular-nums font-semibold text-teal-800">{verifiedSavingCount}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Suppressed / gated</dt>
                <dd className="font-mono tabular-nums font-semibold text-amber-800">{suppressedCount}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Audit events</dt>
                <dd className="font-mono tabular-nums font-semibold text-slate-900">{data.auditLogs.length}</dd>
              </div>
            </dl>
          )}
        </aside>

        <main className="flex-1 min-w-0 w-full space-y-6">
          {loading || !data ? (
            <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ) : (
            <>
              {/* SECTION 1: PROVIDER PERMISSION REGISTRY (FR-116, V-02, AC-04) */}
              {section === 'providers' && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200">
                    <h2 className="text-sm font-bold text-slate-900">Provider Permission Registry (DENY by Default)</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Missing, expired, or unapproved terms profiles automatically block comparison. Toggling brand display tests FR-121 UI name omission while retaining internal audit IDs.
                    </p>
                  </div>
                  <div className="divide-y divide-slate-200">
                    {data.providerTermsProfiles.map((p) => (
                      <div key={p.id} className="p-5 space-y-3">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-bold text-sm text-slate-900">{p.providerName}</span>
                              <span className="text-slate-400">·</span>
                              <span
                                className={`font-mono font-semibold ${
                                  p.registryStatus === ProviderRegistryStatus.APPROVED
                                    ? 'text-teal-800'
                                    : p.registryStatus === ProviderRegistryStatus.REVOKED
                                      ? 'text-red-700'
                                      : 'text-amber-800'
                                }`}
                              >
                                {p.registryStatus}
                              </span>
                              <span className="text-slate-400">·</span>
                              <span className="font-mono text-slate-500">{p.agreementReference}</span>
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                              Adapter: {p.adapterKey} · Scope: {p.geographicScope} · Retention: {p.retentionLimitDays}d · Valid until {formatShortTimestamp(p.effectiveTo)}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleKillSwitch(p)}
                              className={`px-3 py-1.5 min-h-[38px] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer border ${
                                p.adapterEnabled
                                  ? 'border-red-300 text-red-800 hover:bg-red-50'
                                  : 'border-teal-700 text-teal-800 hover:bg-teal-50'
                              }`}
                            >
                              <Power className="w-3.5 h-3.5" />
                              <span>{p.adapterEnabled ? 'Disable Adapter' : 'Enable Adapter'}</span>
                            </button>

                            {p.registryStatus !== ProviderRegistryStatus.APPROVED ? (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateTerms(p, {
                                    registryStatus: ProviderRegistryStatus.APPROVED,
                                    legalReviewStatus: 'APPROVED',
                                    status: 'ACTIVE',
                                    adapterEnabled: true,
                                    allowedStorage: true,
                                    allowedComparison: true,
                                  })
                                }
                                className="px-3 py-1.5 min-h-[38px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
                              >
                                Approve Terms
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateTerms(p, {
                                    registryStatus: ProviderRegistryStatus.REVOKED,
                                    legalReviewStatus: 'REVOKED',
                                    status: 'REVOKED',
                                    adapterEnabled: false,
                                    allowedComparison: false,
                                  })
                                }
                                className="px-3 py-1.5 min-h-[38px] border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium rounded-lg cursor-pointer"
                              >
                                Revoke Terms
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Granular Permission Matrix */}
                        <div className="flex flex-wrap items-center gap-5 pt-2 border-t border-slate-100 text-xs text-slate-700">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={p.allowedStorage}
                              onChange={(e) => handleUpdateTerms(p, { allowedStorage: e.target.checked })}
                            />
                            <span>Allow storage</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={p.allowedComparison}
                              onChange={(e) => handleUpdateTerms(p, { allowedComparison: e.target.checked })}
                            />
                            <span>Allow comparison</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={p.allowedDisplay}
                              onChange={(e) => handleUpdateTerms(p, { allowedDisplay: e.target.checked })}
                            />
                            <span>Allow UI brand display (off = omit name, keep audit ID)</span>
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* SECTION 2: CLAIMS GOVERNANCE DASHBOARD */}
              {section === 'claims' && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200">
                    <h2 className="text-sm font-bold text-slate-900">Claims Governance Matrix</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Every published, suppressed, stale, disputed, and permission-blocked comparison evaluated against current gates.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                          <th className="py-2.5 px-4">Dish &amp; Outlet</th>
                          <th className="py-2.5 px-4">Outcome Gate</th>
                          <th className="py-2.5 px-4 text-right">Direct</th>
                          <th className="py-2.5 px-4 text-right">Alternate</th>
                          <th className="py-2.5 px-4 text-right">Saving</th>
                          <th className="py-2.5 px-4">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {data.claims.map((c) => {
                          const isManualSuppressed = c.comparabilityResult === 'ADMIN_SUPPRESSED';
                          return (
                            <tr key={c.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4">
                                <p className="font-medium text-slate-900">
                                  {c.dishName} {c.isSponsored ? '(Sponsored)' : ''}
                                </p>
                                <p className="text-slate-500">
                                  {c.restaurantName} · {c.locality}
                                </p>
                              </td>
                              <td className="py-2.5 px-4">
                                <p
                                  className={`font-mono text-[11px] font-semibold ${
                                    c.outcome === ComparisonOutcome.VERIFIED_SAVING
                                      ? 'text-teal-800'
                                      : c.outcome === ComparisonOutcome.VERIFIED_NO_SAVING
                                        ? 'text-slate-700'
                                        : 'text-amber-800'
                                  }`}
                                >
                                  {c.outcome}
                                </p>
                                {c.suppressionReason && (
                                  <p className="text-[11px] text-slate-500 max-w-xs truncate" title={c.suppressionReason}>
                                    {c.suppressionReason}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaiseToInr(c.directTotalPaise)}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaiseToInr(c.comparatorTotalPaise)}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-teal-800">
                                {c.savingPaise !== null ? formatPaiseToInr(c.savingPaise) : '—'}
                              </td>
                              <td className="py-2.5 px-4">
                                <button
                                  type="button"
                                  onClick={() => handleToggleSuppress(c, !isManualSuppressed)}
                                  className="px-2.5 py-1.5 border border-slate-200 rounded-md text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
                                >
                                  {isManualSuppressed ? 'Restore' : 'Suppress'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SECTION 3: ADAPTERS & CONTROLLABLE FRESHNESS CLOCK */}
              {section === 'freshness' && (
                <div className="space-y-6">
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">PriceFreshnessJob &amp; Controllable Clock (FR-123 / V-06)</h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Advance the server evaluation clock to test automatic expiry invalidation across source-specific TTLs.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      <span className="font-mono tabular-nums text-slate-700">
                        Effective clock: <strong>{formatShortTimestamp(data.effectiveClock)}</strong> (offset +{data.clockOffsetMinutes} min)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {[
                        { label: 'Reset Clock (+0h)', minutes: 0 },
                        { label: 'Advance +12h', minutes: 720 },
                        { label: 'Advance +25h (Expire 24h Feeds)', minutes: 1500 },
                      ].map((preset) => (
                        <button
                          key={preset.minutes}
                          type="button"
                          onClick={() => {
                            setClockOffsetInput(preset.minutes);
                            void handleRunFreshness(preset.minutes);
                          }}
                          className={`px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg border cursor-pointer ${
                            clockOffsetInput === preset.minutes
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200">
                      <h3 className="text-sm font-bold text-slate-900">Registered Source Adapters (Fail-Closed Boundary)</h3>
                    </div>
                    <div className="divide-y divide-slate-100">
                      {data.adapters.map((a) => (
                        <div key={a.key} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                          <div>
                            <p className="font-semibold text-slate-900">
                              {a.name} · <span className="font-mono text-slate-500">{a.sourceType}</span>
                            </p>
                            <p className="text-slate-600 mt-0.5">{a.refreshMethod}</p>
                            <p className="text-slate-500 mt-0.5 font-mono">
                              Actions: {a.allowedActions.join(', ')} · Retention: {a.retentionDays}d · Fail-closed: {a.failClosed ? 'YES' : 'NO'}
                            </p>
                          </div>
                          <span className={`font-mono font-semibold shrink-0 ${a.enabled ? 'text-teal-800' : 'text-amber-800'}`}>
                            {a.enabled ? 'ACTIVE (SAMPLE)' : 'DISABLED / DENY'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* SECTION 4: AUDIT TRAIL & HISTORICAL CLAIM RECONSTRUCTION (FR-126, AC-14) */}
              {section === 'audit' && (
                <div className="space-y-4">
                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-bold text-slate-900">Audit &amp; Claims Governance Log</h2>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Select any event to inspect immutable snapshots and reconstruct historical claims/disclosures.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleExportAudit('csv')}
                          className="px-3 py-1.5 min-h-[38px] border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Export CSV</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportAudit('json')}
                          className="px-3 py-1.5 min-h-[38px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Export JSON</span>
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                            <th className="py-2.5 px-4">Timestamp</th>
                            <th className="py-2.5 px-4">Actor &amp; Role</th>
                            <th className="py-2.5 px-4">Action</th>
                            <th className="py-2.5 px-4">Summary</th>
                            <th className="py-2.5 px-4">Snapshot</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {data.auditLogs.map((log) => (
                            <tr key={log.id} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                {formatShortTimestamp(log.createdAt)}
                              </td>
                              <td className="py-2.5 px-4 whitespace-nowrap">
                                <span className="font-medium text-slate-900">{log.actorName}</span>
                                <span className="block text-[11px] font-mono text-slate-500">{log.actorRole}</span>
                              </td>
                              <td className="py-2.5 px-4 font-mono text-[11px] text-slate-800 whitespace-nowrap">{log.action}</td>
                              <td className="py-2.5 px-4 text-slate-700 max-w-md">{log.summary}</td>
                              <td className="py-2.5 px-4">
                                <button
                                  type="button"
                                  onClick={() => setSelectedAudit(log)}
                                  className="text-teal-800 hover:underline font-medium whitespace-nowrap cursor-pointer"
                                >
                                  Inspect
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {selectedAudit && (
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-slate-900">
                          Reconstructed Audit Record · {selectedAudit.id} ({selectedAudit.action})
                        </h3>
                        <button
                          type="button"
                          onClick={() => setSelectedAudit(null)}
                          className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                        <div>
                          <p className="font-medium text-slate-700 mb-1">Previous State</p>
                          <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg overflow-x-auto font-mono text-[11px] text-slate-700">
                            {selectedAudit.previousSnapshot ?? 'null'}
                          </pre>
                        </div>
                        <div>
                          <p className="font-medium text-slate-700 mb-1">New State</p>
                          <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg overflow-x-auto font-mono text-[11px] text-slate-700">
                            {selectedAudit.newSnapshot ?? 'null'}
                          </pre>
                        </div>
                        <div>
                          <p className="font-medium text-slate-700 mb-1">Disclosure Snapshot</p>
                          <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg overflow-x-auto font-mono text-[11px] text-slate-700">
                            {selectedAudit.disclosureSnapshot ?? 'Not a claim publication event'}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

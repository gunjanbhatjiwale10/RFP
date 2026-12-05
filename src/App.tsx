import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import { SessionUser, UserRole } from './shared/types';
import { apiRequest, setAuthToken } from './lib/api';
import { TopBar, WorkspaceTab } from './components/TopBar';
import { CustomerDiscovery } from './components/CustomerDiscovery';
import { RestaurantPortal } from './components/RestaurantPortal';
import { ReviewerConsole } from './components/ReviewerConsole';
import { AdminConsole } from './components/AdminConsole';

interface ToastState {
  message: string;
  tone: 'neutral' | 'success' | 'error';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('discover');
  const [personas, setPersonas] = useState<SessionUser[]>([]);
  const [currentUser, setCurrentUser] = useState<SessionUser | null>(null);
  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [booting, setBooting] = useState(true);

  const notify = (message: string, tone: 'neutral' | 'success' | 'error' = 'neutral') => {
    setToast({ message, tone });
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const switchToPersona = async (userId: string, silent = false) => {
    try {
      const res = await apiRequest<{ user: SessionUser; token: string }>('/api/auth/switch-role', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });
      setAuthToken(res.token);
      setCurrentUser(res.user);
      setRoleModalOpen(false);
      if (!silent) {
        notify(`Switched active session to ${res.user.name} (${res.user.role}).`, 'success');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to switch persona.', 'error');
    }
  };

  useEffect(() => {
    const boot = async () => {
      try {
        const res = await apiRequest<{ personas: SessionUser[] }>('/api/auth/personas');
        setPersonas(res.personas);
        if (res.personas.length > 0) {
          await switchToPersona(res.personas[0].id, true);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to initialize session.', 'error');
      } finally {
        setBooting(false);
      }
    };
    void boot();
  }, []);

  const handleRequestRoleSwitch = (targetRole: UserRole) => {
    const match = personas.find((p) => p.role === targetRole);
    if (match) {
      void switchToPersona(match.id);
    } else {
      setRoleModalOpen(true);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-slate-900 flex flex-col">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        currentUser={currentUser}
        onOpenRoleModal={() => setRoleModalOpen(true)}
      />

      {/* Main Content Area */}
      <div className="flex-1">
        {booting ? (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10">
            <div className="h-40 bg-white border border-slate-200 rounded-xl animate-pulse" />
          </div>
        ) : (
          <>
            {activeTab === 'discover' && (
              <CustomerDiscovery
                currentUser={currentUser}
                onNotify={notify}
                onNavigateOps={() => setRoleModalOpen(true)}
              />
            )}
            {activeTab === 'restaurant' && (
              <RestaurantPortal
                currentUser={currentUser}
                onNotify={notify}
                onRequestRoleSwitch={handleRequestRoleSwitch}
              />
            )}
            {activeTab === 'reviewer' && (
              <ReviewerConsole
                currentUser={currentUser}
                onNotify={notify}
                onRequestRoleSwitch={handleRequestRoleSwitch}
              />
            )}
            {activeTab === 'admin' && (
              <AdminConsole
                currentUser={currentUser}
                onNotify={notify}
                onRequestRoleSwitch={handleRequestRoleSwitch}
              />
            )}
          </>
        )}
      </div>

      {/* Quiet Editorial Footer */}
      <footer className="hidden md:block border-t border-slate-200 bg-white mt-auto">
        <div className="max-w-7xl mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>FoodCompare · Indore, Madhya Pradesh · Verified-Only Comparison Policy</span>
          <span>Ordering takes place on the restaurant/provider platform · SAMPLE dataset active</span>
        </div>
      </footer>

      {/* Role & Persona Switcher Modal (Server-Signed RBAC Sessions) */}
      {roleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
              <div>
                <h2 className="text-base font-bold text-slate-900">Switch Role &amp; Workspace Persona</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Server-side RBAC enforces outlet ownership, reviewer verification, and legal/admin permissions on every request.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRoleModalOpen(false)}
                aria-label="Close role switcher"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="py-4 space-y-2">
              {personas.map((p) => {
                const active = currentUser?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      void switchToPersona(p.id);
                      if (p.role === UserRole.RESTAURANT_OWNER) setActiveTab('restaurant');
                      else if (p.role === UserRole.EVIDENCE_REVIEWER) setActiveTab('reviewer');
                      else if (p.role === UserRole.LEGAL_ADMIN) setActiveTab('admin');
                      else setActiveTab('discover');
                    }}
                    className={`w-full text-left p-3.5 rounded-xl border flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      active
                        ? 'border-teal-700 bg-teal-50/40'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{p.name}</p>
                      <p className="text-xs text-slate-600 mt-0.5">{p.personaLabel}</p>
                      <p className="text-[11px] font-mono text-slate-500 mt-0.5">{p.role} · {p.email}</p>
                    </div>
                    {active && <Check className="w-4 h-4 text-teal-800 shrink-0" />}
                  </button>
                );
              })}
            </div>

            {/* Mobile workspace quick links */}
            <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 md:hidden">
              <span className="text-xs text-slate-500">Jump to workspace:</span>
              <div className="flex gap-1.5">
                {(['discover', 'restaurant', 'reviewer', 'admin'] as WorkspaceTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab);
                      setRoleModalOpen(false);
                    }}
                    className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 rounded-md capitalize"
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Toast Feedback */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-16 md:bottom-5 right-4 z-50 max-w-md px-4 py-3 rounded-xl border shadow-lg text-xs font-medium flex items-center gap-3 ${
            toast.tone === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : toast.tone === 'success'
                ? 'bg-slate-900 border-slate-800 text-white'
                : 'bg-white border-slate-200 text-slate-800'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

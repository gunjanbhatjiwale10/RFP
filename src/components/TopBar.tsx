import { SessionUser, UserRole } from '../shared/types';

export type WorkspaceTab = 'discover' | 'restaurant' | 'reviewer' | 'admin';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  currentUser: SessionUser | null;
  onOpenRoleModal: () => void;
}

function getShortRoleLabel(role: UserRole): string {
  switch (role) {
    case UserRole.CUSTOMER:
      return 'Customer';
    case UserRole.RESTAURANT_OWNER:
      return 'Restaurant';
    case UserRole.EVIDENCE_REVIEWER:
      return 'Reviewer';
    case UserRole.LEGAL_ADMIN:
      return 'Legal Admin';
  }
}

export function TopBar({ activeTab, onSelectTab, currentUser, onOpenRoleModal }: TopBarProps) {
  const navItems: Array<{ id: WorkspaceTab; label: string }> = [
    { id: 'discover', label: 'Discover' },
    { id: 'restaurant', label: 'Restaurant' },
    { id: 'reviewer', label: 'Reviewer' },
    { id: 'admin', label: 'Admin' },
  ];

  return (
    <header className="bg-white border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line brand wordmark only */}
        <button
          type="button"
          onClick={() => onSelectTab('discover')}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 rounded-sm"
        >
          FoodCompare
        </button>

        {/* Zone 2: 4 concise single-line text nav links */}
        <nav className="hidden md:flex items-center gap-7 text-sm font-medium" aria-label="Primary workspaces">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`py-1 whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 ${
                  isActive
                    ? 'border-teal-700 text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action for active persona & RBAC role switcher */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenRoleModal}
            className="px-4 py-2 min-h-[40px] text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-2"
          >
            {currentUser ? `Role: ${getShortRoleLabel(currentUser.role)}` : 'Switch Role'}
          </button>
        </div>
      </div>
    </header>
  );
}

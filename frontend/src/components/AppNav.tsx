import type { NavTab } from "../lib/view";

type IconName = "daily" | "create" | "load" | "rules" | "stats";

const NAV_ITEMS: Array<{ tab: NavTab; label: string; icon: IconName }> = [
  { tab: "daily", label: "Daily", icon: "daily" },
  { tab: "create", label: "Create", icon: "create" },
  { tab: "load", label: "Load", icon: "load" },
];

type Props = {
  activeTab: NavTab | null;
  onNavigate: (tab: NavTab) => void;
  onBrandClick: () => void;
  onOpenRules: () => void;
  onOpenStats: () => void;
};

type IconAction = {
  label: string;
  icon: IconName;
  onClick: () => void;
  tab?: NavTab;
};

function NavIcon({ name }: { name: IconName }) {
  if (name === "daily") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" /><rect x="14" y="4" width="6" height="6" /><rect x="4" y="14" width="6" height="6" /><rect x="14" y="14" width="6" height="6" /></svg>;
  }
  if (name === "create") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16" /></svg>;
  }
  if (name === "load") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h6l2 2h8v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M10 13h4M12 11v4" /></svg>;
  }
  if (name === "rules") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M9.7 9.2c.2-1.3 1.2-2.2 2.8-2.2 1.6 0 2.8 1 2.8 2.5 0 1.9-1.7 2.4-2.8 3.2-.6.5-.9 1-.9 1.8" /><circle cx="12" cy="17" r=".9" /></svg>;
  }
  if (name === "stats") {
    return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19h16" /><rect x="6" y="12" width="3" height="7" /><rect x="11" y="9" width="3" height="10" /><rect x="16" y="6" width="3" height="13" /></svg>;
  }
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19h16" /><rect x="6" y="12" width="3" height="7" /><rect x="11" y="9" width="3" height="10" /><rect x="16" y="6" width="3" height="13" /></svg>;
}

export default function AppNav({ activeTab, onNavigate, onBrandClick, onOpenRules, onOpenStats }: Props) {
  const actions: IconAction[] = [
    { label: "Rules", icon: "rules", onClick: onOpenRules },
    { label: "Stats", icon: "stats", onClick: onOpenStats },
  ];

  return (
    <header className="top-nav" role="banner">
      <div className="top-nav-group top-nav-main-group">
        <button className="brand brand-button" onClick={onBrandClick} aria-label="Go to home" title="Home">EVOLVLE</button>

        <nav className="top-nav-group" aria-label="Main">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.tab}
              className={activeTab === item.tab ? "icon-btn icon-btn-active" : "icon-btn"}
              onClick={() => onNavigate(item.tab)}
              aria-label={item.label}
              title={item.label}
            >
              <NavIcon name={item.icon} />
            </button>
          ))}
        </nav>
      </div>

      <div className="top-nav-group" aria-label="Actions">
        {actions.map((action) => (
          <button
            key={action.label}
            className={action.tab && activeTab === action.tab ? "icon-btn icon-btn-action icon-btn-active" : "icon-btn icon-btn-action"}
            onClick={action.onClick}
            aria-label={action.label}
            title={action.label}
          >
            <NavIcon name={action.icon} />
          </button>
        ))}
      </div>
    </header>
  );
}

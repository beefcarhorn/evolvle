import type { NavTab } from "../lib/view";

const ITEMS: Array<{ tab: NavTab; label: string }> = [
  { tab: "daily", label: "Daily" },
  { tab: "create", label: "Create" },
  { tab: "load", label: "Load" },
  { tab: "friends", label: "Friends" },
  { tab: "account", label: "Account" },
];

type Props = {
  activeTab: NavTab | null;
  onNavigate: (tab: NavTab) => void;
  onBrandClick: () => void;
};

export default function AppNav({ activeTab, onNavigate, onBrandClick }: Props) {
  return (
    <aside className="side-nav">
      <button className="brand brand-button" onClick={onBrandClick}>Evolvle</button>
      {ITEMS.map((item) => (
        <button
          key={item.tab}
          className={activeTab === item.tab ? "nav-btn nav-btn-active" : "nav-btn"}
          onClick={() => onNavigate(item.tab)}
        >
          {item.label}
        </button>
      ))}
    </aside>
  );
}

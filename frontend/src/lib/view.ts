export type NavTab = "daily" | "create" | "load" | "friends" | "account";

export const TAB_PATHS: Record<NavTab, string> = {
  daily: "/daily",
  create: "/create",
  load: "/load",
  friends: "/friends",
  account: "/account",
};

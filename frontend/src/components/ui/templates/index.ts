// Atomic Design Layer: templates
// Zero-breakage barrel — see docs/FRONTEND_BOUNDARIES.md
export { default as PortalPage } from "./PortalPage";
export { default as PublicNavClient } from "./public-nav.client";
export { default as PublicNav } from "./public-nav";
export { default as PublicFooter } from "./public-footer";
export { default as PublicBottomNav } from "./public-bottom-nav";
export { default as PublicLanguageSwitcher } from "./public-language-switcher";
export * from "./role-workspace";
export * from "./workspace";
export {
  DataTableShell,
  MobileSafeTable,
  FormSection as OperationsFormSection,
  KpiCard,
  WorkflowCard,
  QuickActionGrid,
  DetailPanel,
  Timeline,
  MetricStrip,
  QueueList,
  LedgerSummary,
  WorkflowLane,
  ExceptionPanel,
  ActivityTimeline,
} from "./operations";
export * from "./portal-primitives";

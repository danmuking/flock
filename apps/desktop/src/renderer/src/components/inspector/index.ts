export { InspectorShell, INSPECTOR_WIDTH_STORAGE_KEY } from './InspectorShell'
export type { InspectorShellProps } from './InspectorShell'
export { InspectorTabBar } from './InspectorTabBar'
export type { InspectorTabBarProps } from './InspectorTabBar'
export {
  INSPECTOR_PANELS,
  INSPECTOR_LAUNCHER_ENTRIES,
  getInspectorPanel,
  getPinnedPanels,
  getTabIcon,
  isPanelMaximizable,
  isTabActive,
  resolveTabPanelId
} from './registry'
export {
  useInspectorTabs,
  INSPECTOR_TABS_STORAGE_KEY,
  loadInspectorTabsMap,
  sanitizeInspectorTabsMap
} from './useInspectorTabs'
export type { UseInspectorTabsOptions } from './useInspectorTabs'
export type {
  InspectorLauncherActions,
  InspectorLauncherEntry,
  InspectorLauncherGroup,
  InspectorPanelBadgeContext,
  InspectorPanelContext,
  InspectorPanelDef,
  InspectorPanelId,
  InspectorTab,
  InspectorTabKind,
  RightPaneMode
} from './types'

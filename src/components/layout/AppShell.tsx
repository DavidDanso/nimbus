import { useState, type MouseEvent, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Award,
  CalendarClock,
  HelpCircle,
  LayoutDashboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  Snowflake,
  Sun,
  Target,
  Wallet,
  WifiOff,
} from 'lucide-react';
import { AmbientAurora } from './AmbientAurora';
import { SidebarXpBar } from './SidebarXpBar';
import { useAppUpdateToast, useOnlineStatus } from '../../utils/offline';
import { prefetchRoute } from '../../utils/prefetch';
import type { AmbientTone } from '../../motion/motion-logic';
import { useMotionLevel } from '../../motion/MotionProvider';
import { MOTION_DURATIONS, MOTION_EASINGS, MOTION_SPRINGS } from '../../motion/tokens';
import {
  navigateWithViewTransition,
  supportsViewTransitions,
} from '../../motion/view-transitions';

export interface StatusBannerConfig {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  testId?: string;
  /** Override auto-dismiss duration in ms; null or 0 keeps the toast open until dismissed. */
  autoDismissMs?: number | null;
}

interface AppShellProps {
  children: ReactNode;
  auroraTone: AmbientTone;
  resolvedTheme: 'light' | 'dark';
  snowfallEnabled: boolean;
  onToggleSnowfall: () => void;
  onQuickToggleTheme: (originEl: HTMLElement | null) => void;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
  statusBanner?: string | StatusBannerConfig | null;
  onDismissBanner?: () => void;
  milestoneBanner?: { title: string; subtitle: string; isBadge?: boolean } | null;
  onDismissMilestone?: () => void;
}

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/money', label: 'Money', icon: Wallet, end: false },
  { to: '/career', label: 'Career', icon: Target, shortcut: 'G', end: false },
  { to: '/history', label: 'History', icon: CalendarClock, shortcut: 'H', end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
];

function NimbusMark() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="24" height="24" rx="6" fill="var(--brand-fill-white)" />
      <path
        d="M6.5 14.5C6.5 12.8431 7.84315 11.5 9.5 11.5C9.68 11.5 9.856 11.516 10.027 11.546C10.562 9.93 12.086 8.75 13.875 8.75C16.084 8.75 17.875 10.541 17.875 12.75C17.875 12.84 17.872 12.929 17.866 13.017C18.54 13.41 19 14.14 19 14.98C19 16.234 17.984 17.25 16.73 17.25H9.25C7.731 17.25 6.5 16.019 6.5 14.5Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

export function AppShell({
  children,
  auroraTone,
  resolvedTheme,
  snowfallEnabled,
  onToggleSnowfall,
  onQuickToggleTheme,
  onOpenCommandPalette,
  onOpenShortcuts,
  statusBanner,
  onDismissBanner,
  milestoneBanner,
  onDismissMilestone,
}: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const isOnline = useOnlineStatus();
  const appUpdate = useAppUpdateToast();
  const location = useLocation();
  const navigate = useNavigate();
  const { level } = useMotionLevel();

  const useVt = supportsViewTransitions() && level !== 'off';
  const useFallbackRouteMotion = !supportsViewTransitions() && level !== 'off';

  const handleNavClick = (to: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey
    ) {
      return;
    }
    if (location.pathname === to) return;
    if (useVt) {
      e.preventDefault();
      navigateWithViewTransition(navigate, to, level);
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col lg:flex-row">
      <AmbientAurora tone={auroraTone} resolvedTheme={resolvedTheme} />

      <a
        href="#main-content"
        className="visually-hidden btn-ink fixed top-3 left-3 z-50 px-3 py-2 text-sm font-medium"
      >
        Skip to main content
      </a>

      {/* Desktop Left Sidebar (sticky to viewport across all pages) */}
      <aside
        data-testid="desktop-sidebar"
        className={`hidden lg:sticky lg:top-0 lg:z-20 lg:flex lg:h-dvh lg:self-start lg:flex-col lg:shrink-0 border-r transition-[width] duration-200 ${
          collapsed ? 'w-[68px]' : 'w-[244px]'
        }`}
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          className={`flex h-15 items-center border-b px-4 ${
            collapsed ? 'justify-center' : 'justify-between'
          }`}
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 overflow-hidden">
            <NimbusMark />
            {!collapsed && (
              <span className="text-[15px] font-semibold tracking-tight">
                Nimbus
              </span>
            )}
          </div>
          {!collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse sidebar"
              className="btn-tactile inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/5"
              style={{ color: 'var(--text-muted)' }}
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Command Palette Trigger */}
        <div className="px-2.5 pt-3">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open command palette"
            className={`btn-tactile flex w-full items-center rounded-[var(--radius-control)] border px-2.5 py-1.5 text-xs font-medium ${
              collapsed ? 'justify-center' : 'justify-between'
            }`}
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {!collapsed && <span>Command</span>}
            </span>
            {!collapsed && (
              <kbd
                className="font-mono-num rounded border px-1.5 py-0.5 text-[10px]"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                ⌘K
              </kbd>
            )}
          </button>
        </div>

        <nav aria-label="Primary" className="flex-1 overflow-y-auto px-2.5 py-3">
          <ul className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    onClick={handleNavClick(item.to)}
                    onPointerEnter={() => prefetchRoute(item.to)}
                    onFocus={() => prefetchRoute(item.to)}
                    title={collapsed ? item.label : undefined}
                    className={({ isActive }) =>
                      `relative flex items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 py-2 text-sm font-medium transition-colors ${
                        collapsed ? 'justify-center' : 'justify-between'
                      } ${isActive ? '' : 'hover:opacity-90'}`
                    }
                    style={({ isActive }) => ({
                      color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                    })}
                  >
                    {({ isActive }) => (
                      <>
                        {isActive &&
                          (level !== 'off' ? (
                            <motion.span
                              layoutId="sidebar-active-pill"
                              aria-hidden="true"
                              transition={MOTION_SPRINGS.indicator}
                              className="pointer-events-none absolute inset-0 rounded-[var(--radius-control)] border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                                boxShadow: 'var(--shadow-xs)',
                              }}
                            >
                              <span
                                className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full"
                                style={{ backgroundColor: 'var(--accent-solid)' }}
                              />
                            </motion.span>
                          ) : (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 rounded-[var(--radius-control)] border"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                                boxShadow: 'var(--shadow-xs)',
                              }}
                            >
                              <span
                                className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full"
                                style={{ backgroundColor: 'var(--accent-solid)' }}
                              />
                            </span>
                          ))}
                        <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                          <Icon
                            className="h-4 w-4 shrink-0"
                            style={{ color: isActive ? 'var(--accent-text)' : undefined }}
                            aria-hidden="true"
                          />
                          {!collapsed && <span className="truncate">{item.label}</span>}
                        </span>
                        {!collapsed && item.shortcut && (
                          <kbd
                            className="relative z-10 font-mono-num rounded border px-1.5 py-0.5 text-[11px]"
                            style={{
                              backgroundColor: 'var(--bg-subtle)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {item.shortcut}
                          </kbd>
                        )}
                      </>
                    )}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>

        <div
          className="border-t p-2.5 space-y-1.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {!isOnline && (
            <div
              role="status"
              data-testid="offline-indicator"
              title="Offline mode — all logs save locally on this device"
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
                collapsed ? 'justify-center px-1.5' : ''
              }`}
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <WifiOff className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--emerald-text)' }} aria-hidden="true" />
              {!collapsed && <span className="truncate">Offline · Local</span>}
            </div>
          )}

          <SidebarXpBar collapsed={collapsed} />

          {collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="Expand sidebar"
              className="btn-tactile flex w-full items-center justify-center rounded-lg py-2 transition-colors hover:bg-black/5 dark:hover:bg-white/5"
              style={{ color: 'var(--text-muted)' }}
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleSnowfall}
            aria-label={snowfallEnabled ? 'Pause snowfall' : 'Start snowfall'}
            title={
              level === 'off'
                ? 'Motion is off — enable motion in Settings for snowfall'
                : snowfallEnabled
                  ? 'Snowfall on — click to pause'
                  : 'Snowfall off — click to start'
            }
            data-testid="sidebar-snowfall-toggle"
            className={`btn-tactile flex w-full items-center rounded-lg px-2.5 py-2 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/5 ${
              collapsed ? 'justify-center' : 'justify-between'
            }`}
            style={{
              color:
                snowfallEnabled && level !== 'off'
                  ? 'var(--accent-text)'
                  : 'var(--text-muted)',
            }}
          >
            <span className="flex items-center gap-2">
              <Snowflake
                className={`h-4 w-4 shrink-0 ${
                  snowfallEnabled && level === 'full' ? 'nimbus-snowflake-spin' : ''
                }`}
                aria-hidden="true"
              />
              {!collapsed && <span>Snowfall</span>}
            </span>
            {!collapsed && (
              <span
                className="font-mono-num rounded-full border px-1.5 py-0.5 text-[10px] font-semibold"
                style={{
                  backgroundColor:
                    snowfallEnabled && level !== 'off'
                      ? 'var(--accent-soft)'
                      : 'var(--bg-surface)',
                  borderColor:
                    snowfallEnabled && level !== 'off'
                      ? 'var(--accent-solid)'
                      : 'var(--border-subtle)',
                  color:
                    snowfallEnabled && level !== 'off'
                      ? 'var(--accent-text)'
                      : 'var(--text-muted)',
                }}
              >
                {snowfallEnabled && level !== 'off' ? 'On' : 'Off'}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={(e) => onQuickToggleTheme(e.currentTarget)}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            data-testid="sidebar-theme-toggle"
            className={`btn-tactile flex w-full items-center rounded-lg px-2.5 py-2 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/5 ${
              collapsed ? 'justify-center' : 'justify-between'
            }`}
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="flex items-center gap-2">
              {resolvedTheme === 'dark' ? (
                <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              {!collapsed && <span>{resolvedTheme === 'dark' ? 'Light theme' : 'Dark theme'}</span>}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenShortcuts}
            aria-label="Keyboard shortcuts"
            className={`btn-tactile flex w-full items-center rounded-lg px-2.5 py-2 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/5 ${
              collapsed ? 'justify-center' : 'justify-between'
            }`}
            style={{ color: 'var(--text-muted)' }}
          >
            <span className="flex items-center gap-2">
              <HelpCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {!collapsed && <span>Shortcuts</span>}
            </span>
            {!collapsed && (
              <kbd
                className="font-mono-num rounded border px-1.5 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                ?
              </kbd>
            )}
          </button>
        </div>
      </aside>

      {/* Mobile / Tablet Top Header (safe-area aware) */}
      <header
        className="sticky top-0 z-30 flex min-h-14 items-center justify-between border-b lg:hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          paddingTop: 'env(safe-area-inset-top, 0px)',
          paddingLeft: 'max(1rem, env(safe-area-inset-left, 0px))',
          paddingRight: 'max(1rem, env(safe-area-inset-right, 0px))',
        }}
      >
        <div className="flex items-center gap-2.5">
          <NimbusMark />
          <span className="text-sm font-semibold tracking-tight">Nimbus</span>
          {!isOnline && (
            <span
              role="status"
              data-testid="offline-indicator-mobile"
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              <WifiOff className="h-3 w-3 shrink-0" style={{ color: 'var(--emerald-text)' }} aria-hidden="true" />
              Offline
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleSnowfall}
            aria-label={snowfallEnabled ? 'Pause snowfall' : 'Start snowfall'}
            data-testid="mobile-snowfall-toggle"
            className="btn-tactile inline-flex h-11 w-11 items-center justify-center rounded-lg border"
            style={{
              backgroundColor:
                snowfallEnabled && level !== 'off'
                  ? 'var(--accent-soft)'
                  : 'var(--bg-subtle)',
              borderColor:
                snowfallEnabled && level !== 'off'
                  ? 'var(--accent-solid)'
                  : 'var(--border-subtle)',
              color:
                snowfallEnabled && level !== 'off'
                  ? 'var(--accent-text)'
                  : 'var(--text-secondary)',
            }}
          >
            <Snowflake className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open command palette"
            className="btn-tactile inline-flex h-11 w-11 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(e) => onQuickToggleTheme(e.currentTarget)}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="btn-tactile inline-flex h-11 w-11 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={onOpenShortcuts}
            aria-label="Keyboard shortcuts"
            className="btn-tactile inline-flex h-11 w-11 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <HelpCircle className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Floating non-layout-shifting toast stack (zero CLS; sits above bottom nav on mobile so top action bars are never covered) */}
      <div
        className="pointer-events-none fixed left-4 right-4 z-40 flex flex-col gap-2.5 bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:left-auto sm:w-[min(420px,calc(100vw-2rem))] lg:bottom-auto lg:top-6 lg:right-6"
      >
        <AnimatePresence initial={false}>
          {appUpdate.visible && (
            <motion.div
              key="app-update-toast"
              role="status"
              aria-live="polite"
              data-testid="app-update-toast"
              initial={level !== 'off' ? { opacity: 0, y: -6 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={level !== 'off' ? { opacity: 0, y: -6 } : undefined}
              transition={{ duration: MOTION_DURATIONS.fast, ease: MOTION_EASINGS.out }}
              className="pointer-events-auto flex items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-2.5 text-sm"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--accent-solid)',
                color: 'var(--text-primary)',
                boxShadow: 'var(--shadow-md)',
              }}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2 break-words">
                <RefreshCw
                  className="h-4 w-4 shrink-0"
                  style={{ color: 'var(--accent-text)' }}
                  aria-hidden="true"
                />
                <span>{appUpdate.message}</span>
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={appUpdate.reload}
                  disabled={appUpdate.reloading}
                  className="btn-ink compact-target px-2.5 py-1 text-xs font-semibold shrink-0"
                >
                  {appUpdate.reloading ? 'Reloading…' : appUpdate.reloadLabel}
                </button>
                <button
                  type="button"
                  onClick={appUpdate.dismiss}
                  className="compact-target text-xs font-medium underline underline-offset-2 shrink-0"
                  style={{ color: 'var(--accent-text)' }}
                >
                  {appUpdate.dismissLabel}
                </button>
              </div>
            </motion.div>
          )}

          {milestoneBanner && (
            <motion.div
              key={`milestone-${milestoneBanner.title}`}
              role="status"
              aria-live="polite"
              data-testid="milestone-card"
              initial={level !== 'off' ? { opacity: 0, y: -8, scale: 0.98 } : false}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={level !== 'off' ? { opacity: 0, y: -6 } : undefined}
              transition={{ duration: MOTION_DURATIONS.normal, ease: MOTION_EASINGS.out }}
              className={`pointer-events-auto relative flex items-center justify-between gap-3 overflow-hidden rounded-[var(--radius-hero)] px-4 py-3 text-sm text-white ${
                milestoneBanner.isBadge && level === 'full' ? 'bar-sheen-sweep' : ''
              }`}
              style={{
                background: 'var(--hero-ember)',
                boxShadow: 'var(--shadow-md)',
              }}
            >
              <div className="flex items-start gap-2.5">
                <Award
                  className="h-4 w-4 shrink-0 mt-0.5 text-white"
                  aria-hidden="true"
                />
                <div>
                  <div className="font-semibold text-white">
                    {milestoneBanner.title}
                  </div>
                  <div className="text-xs mt-0.5 text-white/95">
                    {milestoneBanner.subtitle}
                  </div>
                </div>
              </div>
              {onDismissMilestone && (
                <button
                  type="button"
                  onClick={onDismissMilestone}
                  className="compact-target rounded-[var(--radius-chip)] bg-white px-2.5 py-0.5 text-xs font-semibold shrink-0"
                  style={{ color: 'var(--hero-ember-chip-text)' }}
                >
                  Dismiss
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {statusBanner && (() => {
            const bannerObj: StatusBannerConfig =
              typeof statusBanner === 'string'
                ? { message: statusBanner }
                : statusBanner;
            return (
              <motion.div
                key={`status-${bannerObj.message}`}
                role="status"
                aria-live="polite"
                data-testid={bannerObj.testId ?? 'status-toast'}
                initial={level !== 'off' ? { opacity: 0, y: -6 } : false}
                animate={{ opacity: 1, y: 0 }}
                exit={level !== 'off' ? { opacity: 0, y: -6 } : undefined}
                transition={{ duration: MOTION_DURATIONS.fast, ease: MOTION_EASINGS.out }}
                className="pointer-events-auto flex items-center justify-between gap-3 rounded-[var(--radius-card)] border px-4 py-2.5 text-sm"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                  boxShadow: 'var(--shadow-md)',
                }}
              >
                <span className="min-w-0 flex-1 break-words">{bannerObj.message}</span>
                <div className="flex items-center gap-2.5 shrink-0">
                  {bannerObj.actionLabel && bannerObj.onAction && (
                    <button
                      type="button"
                      onClick={() => {
                        bannerObj.onAction?.();
                        onDismissBanner?.();
                      }}
                      className="btn-ink compact-target px-2.5 py-1 text-xs font-semibold shrink-0"
                    >
                      {bannerObj.actionLabel}
                    </button>
                  )}
                  {onDismissBanner && (
                    <button
                      type="button"
                      onClick={onDismissBanner}
                      className="compact-target text-xs font-medium underline underline-offset-2 shrink-0"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </motion.div>
            );
          })()}
        </AnimatePresence>
      </div>

      {/* Main Content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 min-w-0 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] lg:pb-10 outline-none"
      >
        <div className="mx-auto w-full max-w-[1160px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {useFallbackRouteMotion ? (
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={location.pathname}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: MOTION_DURATIONS.fast, ease: MOTION_EASINGS.out }}
              >
                {children}
              </motion.div>
            </AnimatePresence>
          ) : (
            <div>{children}</div>
          )}
        </div>
      </main>

      {/* Mobile / Tablet Bottom Navigation Bar (safe-area aware, >= 44px targets) */}
      <nav
        aria-label="Mobile"
        data-testid="mobile-bottom-nav"
        className="fixed inset-x-0 bottom-0 z-30 border-t lg:hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
        }}
      >
        <ul className="grid grid-cols-5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.to} className="min-w-0">
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={handleNavClick(item.to)}
                  onPointerEnter={() => prefetchRoute(item.to)}
                  onTouchStart={() => prefetchRoute(item.to)}
                  onFocus={() => prefetchRoute(item.to)}
                  className="flex min-h-[52px] min-w-[44px] w-full flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-medium"
                  style={({ isActive }) => ({
                    color: isActive ? 'var(--accent-text)' : 'var(--text-muted)',
                  })}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate max-w-full">{item.label}</span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}

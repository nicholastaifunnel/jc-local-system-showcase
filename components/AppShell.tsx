'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ToastProvider } from '@/components/ToastProvider';

const SIDEBAR_COLLAPSED_KEY = 'jc-local-sidebar-collapsed';

const NAV_ITEMS = [
  { href: '/', label: '控制台', icon: NavIconDashboard },
  { href: '/import', label: '商品导入', icon: NavIconImport },
  { href: '/short-names', label: '短名优化', icon: NavIconShortName },
  { href: '/products', label: '商品池', icon: NavIconProducts },
  { href: '/shipments', label: '海运', icon: NavIconShipment },
  { href: '/receiving', label: '点货', icon: NavIconReceiving },
  { href: '/restock', label: '补货', icon: NavIconRestock },
  { href: '/export', label: '导出', icon: NavIconExport },
  { href: '/hotsnet-upload', label: '直播图片上传', icon: NavIconLiveUpload },
  { href: '/pdf-library', label: 'PDF资料库', icon: NavIconPdf },
  { href: '/settings', label: '设置', icon: NavIconSettings },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    if (stored === '1') setCollapsed(true);
    setHydrated(true);
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      return next;
    });
  };

  const sidebarWidth = collapsed ? 'w-16' : 'w-56';
  const mainMargin = collapsed ? 'ml-16' : 'ml-56';

  return (
    <ToastProvider>
    <div className="flex min-h-screen bg-[var(--bg-app)] text-[var(--text-secondary)]">
      <aside
        className={`jc-app-sidebar fixed inset-y-0 left-0 z-30 flex flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] transition-[width] duration-200 ${sidebarWidth} ${hydrated ? '' : 'w-56'}`}
      >
        <div className={`flex items-center border-b border-[var(--border-subtle)] ${collapsed ? 'justify-center px-2 py-3' : 'justify-between px-3 py-3'}`}>
          {!collapsed && (
            <div className="min-w-0 flex-1 px-1">
              <div className="truncate text-sm font-semibold tracking-wide text-[var(--info)]">JC Local System</div>
              <div className="mt-0.5 truncate text-xs text-[var(--text-muted)]">本地商品管理系统</div>
            </div>
          )}
          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? '展开菜单' : '收起菜单'}
            aria-label={collapsed ? '展开菜单' : '收起菜单'}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--info)]"
          >
            <NavIconToggle collapsed={collapsed} />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden p-2">
          {NAV_ITEMS.map((item) => {
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                title={collapsed ? item.label : undefined}
              className={`flex items-center rounded-lg transition-colors ${
                  collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2'
                } ${
                  active
                    ? 'bg-[var(--bg-selected)] font-medium text-[var(--info)] shadow-[inset_0_0_0_1px_rgb(47_125_223_/_0.28)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-5 w-5 shrink-0" />
                {!collapsed && <span className="truncate text-sm">{item.label}</span>}
              </Link>
            );
          })}
        </nav>
      </aside>

      <main className={`jc-app-main flex min-h-screen min-w-0 flex-1 flex-col transition-[margin] duration-200 ${hydrated ? mainMargin : 'ml-52'}`}>
        <div className="flex-1 px-6 py-6 2xl:px-8">{children}</div>
      </main>
    </div>
    </ToastProvider>
  );
}

function NavIconToggle({ collapsed }: { collapsed: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="1.8">
      {collapsed ? (
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
      ) : (
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
      )}
    </svg>
  );
}

function NavIconDashboard({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M4 10.5L12 4l8 6.5V20a1 1 0 01-1 1h-5v-6H10v6H5a1 1 0 01-1-1v-9.5z" />
    </svg>
  );
}

function NavIconImport({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M12 4v10m0 0l-3.5-3.5M12 14l3.5-3.5M5 18h14" />
    </svg>
  );
}

function NavIconShortName({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M4 7h16M4 12h10M4 17h7" />
    </svg>
  );
}

function NavIconProducts({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M4 7.5A2.5 2.5 0 016.5 5H20v14H6.5A2.5 2.5 0 014 16.5v-9z" />
      <path strokeLinecap="round" d="M8 9h8M8 13h5" />
    </svg>
  );
}

function NavIconShipment({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M3 7h11v10H3V7zm11 3h4l3 3v4h-7v-7z" />
      <circle cx="7.5" cy="18" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="18" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

function NavIconReceiving({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M9 11l3 3 8-8M5 19h14" />
    </svg>
  );
}

function NavIconRestock({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 7h11l3 4v7H5V7zm11 0v4h3M8 4v6m0-6L5.5 6.5M8 4l2.5 2.5" />
      <circle cx="9" cy="18" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="16" cy="18" r="1.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

function NavIconExport({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M12 14V4m0 0L8.5 7.5M12 4l3.5 3.5M5 20h14" />
    </svg>
  );
}

function NavIconLiveUpload({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16v12H4V6zm4 8l2.5-2.5 2 2L15 11l3 3" />
      <circle cx="9" cy="9" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

function NavIconPdf({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" d="M8 4h8l4 4v12a1 1 0 01-1 1H7a1 1 0 01-1-1V5a1 1 0 011-1z" />
      <path strokeLinecap="round" d="M16 4v4h4M9 13h6M9 17h4" />
    </svg>
  );
}

function NavIconSettings({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8">
      <path
        strokeLinecap="round"
        d="M12 15.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7zm8.2-3.5l1.6 1.2-1.5 2.6-1.9-.5a7.2 7.2 0 01-1.3 1.3l.5 1.9-2.6 1.5-1.2-1.6a7.3 7.3 0 01-1.5 0l-1.2 1.6-2.6-1.5.5-1.9a7.2 7.2 0 01-1.3-1.3l-1.9.5L2.2 13.2l1.6-1.2a7.3 7.3 0 010-1.5L2.2 9.3l1.5-2.6 1.9.5c.4-.5.8-.9 1.3-1.3l-.5-1.9 2.6-1.5 1.2 1.6c.5-.1 1-.2 1.5-.2s1 .1 1.5.2l1.2-1.6 2.6 1.5-.5 1.9c.5.4.9.8 1.3 1.3l1.9-.5 1.5 2.6-1.6 1.2c.1.5.2 1 .2 1.5s-.1 1-.2 1.5z"
      />
    </svg>
  );
}

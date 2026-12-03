"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Logo from "./Logo";

/** The hamburger button and the slide-in page menu on its left. The links themselves are rendered by the server and passed in. */
export default function NavMenu({ children, badge = 0 }: { children: React.ReactNode; badge?: number }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  // null until the page has loaded, so the server and first client render agree.
  const [theme, setTheme] = useState<"light" | "dark" | null>(null);
  useEffect(() => {
    const set = document.documentElement.dataset.theme;
    setTheme(set === "light" || set === "dark" ? set : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  }, []);
  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      document.cookie = `cc_theme=${next}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    } catch {
      /* cookies blocked: the choice lasts until the page is reloaded */
    }
  }

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <>
      <button type="button" className="menu-btn" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls="site-menu" onClick={() => setOpen((o) => !o)}>
        <svg suppressHydrationWarning width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
        </svg>
        {badge > 0 && !open && <span className="menu-dot" aria-label={`${badge} new`}>{badge > 99 ? "99+" : badge}</span>}
      </button>
      {open && <div className="menu-overlay" onClick={() => setOpen(false)} />}
      <nav id="site-menu" className={open ? "drawer open" : "drawer"} aria-label="Pages" onClick={(e) => (e.target as HTMLElement).closest("a, button:not([data-keep])") && setOpen(false)}>
        <span className="drawer-logo"><Logo size={36} /></span>
        {children}
        <div className="theme-toggle">
          <button type="button" data-keep onClick={toggleTheme} aria-label="Switch between light and dark mode">
            <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
            {theme === "dark" ? "Light mode" : theme === "light" ? "Dark mode" : "Theme"}
          </button>
        </div>
      </nav>
    </>
  );
}

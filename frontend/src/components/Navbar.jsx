import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import {
  FaRightFromBracket, FaHeart, FaHeartPulse, FaCommentDots, FaFileLines,
  FaChartColumn, FaBars, FaXmark, FaShieldHalved, FaSun, FaMoon,
} from 'react-icons/fa6';

export default function Navbar() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const isAuthPage = ['/login', '/register'].includes(location.pathname);

  // Route badalte hi mobile menu band karo.
  // NOTE: ye effect kisi bhi conditional return se PEHLE rehna chahiye — warna
  // login ke baad hooks ki count badal jati hai aur React crash karta hai
  // ("Rendered more hooks than during the previous render").
  useEffect(() => { setOpen(false); }, [location.pathname]);

  if (!user || isAuthPage) return null;

  const links = [
    { to: '/', label: 'Assessment', icon: <FaHeart size={16} /> },
    { to: '/dashboard', label: 'Dashboard', icon: <FaHeartPulse size={16} /> },
    { to: '/simulator', label: 'Simulator', icon: <FaChartColumn size={16} /> },
    { to: '/chat', label: 'Diet Chat', icon: <FaCommentDots size={16} /> },
    { to: '/reports', label: 'Reports', icon: <FaFileLines size={16} /> },
  ];
  if (user.role === 'admin' || user.role === 'manager') {
    links.push({ to: '/admin', label: 'Admin', icon: <FaShieldHalved size={16} /> });
  }

  const linkClass = (to) =>
    `flex items-center gap-2 px-3 lg:px-4 py-2 min-h-[44px] whitespace-nowrap rounded-lg text-sm font-medium transition-all duration-200 ${
      location.pathname === to
        ? 'bg-primary-500/20 text-primary-300'
        : 'text-gray-400 hover:text-white hover:bg-white/5'
    }`;

  const handleNav = () => setOpen(false);

  return (
    <nav
      className="fixed top-0 left-0 right-0 z-50 glass border-b border-white/5"
      style={{ paddingTop: 'var(--safe-top)', paddingLeft: 'var(--safe-left)', paddingRight: 'var(--safe-right)' }}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between min-h-[4rem]">
          {/* Logo */}
          <Link to="/" className="flex items-center gap-2 shrink-0 group">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-primary-500 to-primary-300 flex items-center justify-center">
              <FaHeart className="text-white" size={18} />
            </div>
            <span className="font-display font-bold text-lg text-white group-hover:text-primary-300 transition-colors">
              VitaLens
            </span>
          </Link>

          {/* Desktop Nav Links (lg se upar — 768-1023px tablet par hamburger) */}
          <div className="hidden lg:flex items-center gap-1">
            {links.map((link) => (
              <Link key={link.to} to={link.to} className={linkClass(link.to)}>
                {link.icon}
                {link.label}
              </Link>
            ))}
          </div>

          {/* User + Logout */}
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-400 hidden sm:block truncate max-w-[8rem] lg:max-w-[10rem]">{user.name}</span>
            {/* Theme toggle (dark ⇄ light / off-white) */}
            <button
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
              className="flex items-center justify-center text-gray-400 hover:text-primary-300 transition-colors min-w-[44px] min-h-[44px] p-2 rounded-lg hover:bg-white/5"
            >
              {theme === 'dark' ? <FaSun size={18} /> : <FaMoon size={18} />}
            </button>
            <button
              onClick={handleLogout}
              aria-label="Logout"
              className="hidden lg:flex items-center justify-center text-gray-400 hover:text-red-400 transition-colors min-w-[44px] min-h-[44px] p-2 rounded-lg hover:bg-white/5"
              title="Logout"
            >
              <FaRightFromBracket size={18} />
            </button>
            {/* Mobile hamburger */}
            <button
              onClick={() => setOpen((o) => !o)}
              aria-label="Toggle navigation menu"
              aria-expanded={open}
              className="lg:hidden flex items-center justify-center text-gray-300 hover:text-white min-w-[44px] min-h-[44px] p-2 rounded-lg hover:bg-white/5"
            >
              {open ? <FaXmark size={22} /> : <FaBars size={22} />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Menu */}
      {open && (
        <div className="lg:hidden border-t border-white/5 bg-surface-50/95 backdrop-blur px-4 py-3 space-y-1 max-h-[calc(100dvh-var(--nav-h))] overflow-y-auto safe-bottom">
          {links.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              onClick={handleNav}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium ${
                location.pathname === link.to
                  ? 'bg-primary-500/20 text-primary-300'
                  : 'text-gray-300 hover:text-white hover:bg-white/5'
              }`}
            >
              {link.icon}
              {link.label}
            </Link>
          ))}
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium text-gray-300 hover:text-red-400 hover:bg-white/5"
          >
            <FaRightFromBracket size={16} /> Logout
          </button>
          <button
            onClick={toggleTheme}
            className="w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium text-gray-300 hover:text-primary-300 hover:bg-white/5"
          >
            {theme === 'dark' ? <FaSun size={16} /> : <FaMoon size={16} />}
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
        </div>
      )}
    </nav>
  );
}

import { Languages, LogIn, Siren } from 'lucide-react';
import { Link, Outlet, ScrollRestoration } from 'react-router';
import { Logo } from '../../components/Logo';
import { buttonClass } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';

export default function PublicLayout() {
  const { t, lang, setLang } = useI18n();
  const { user } = useAuth();

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4">
          <Link to="/" aria-label="AuthenTrace home">
            <Logo className="text-lg" />
          </Link>
          <nav className="flex items-center gap-1 sm:gap-2">
            <Link to="/alerts" className={buttonClass('ghost', 'sm')} aria-label={t('nav.alerts')}>
              <Siren className="size-4" aria-hidden />
              <span className="hidden sm:inline">{t('nav.alerts')}</span>
            </Link>
            <button
              type="button"
              onClick={() => setLang(lang === 'en' ? 'bn' : 'en')}
              className={buttonClass('ghost', 'sm')}
              aria-label={t('lang.switchLabel')}
              lang={lang === 'en' ? 'bn' : 'en'}
            >
              <Languages className="size-4" aria-hidden />
              {t('lang.switch')}
            </button>
            <Link to={user ? '/app' : '/login'} className={buttonClass('secondary', 'sm')}>
              <LogIn className="size-4" aria-hidden />
              <span className="hidden sm:inline">{t('nav.portal')}</span>
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <Logo />
            <p className="mt-2">{t('footer.tagline')}</p>
            <p className="mt-1">{t('footer.privacy')}</p>
          </div>
          <div className="flex gap-4">
            <a href="/docs" className="hover:text-slate-900">
              API
            </a>
            <Link to="/login" className="hover:text-slate-900">
              {t('nav.portal')}
            </Link>
          </div>
        </div>
      </footer>
      <ScrollRestoration />
    </div>
  );
}

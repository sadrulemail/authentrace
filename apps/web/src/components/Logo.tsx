import { cx } from './ui';

export function Logo({ className, inverted = false }: { className?: string; inverted?: boolean }) {
  return (
    <span className={cx('inline-flex items-center gap-2 font-semibold tracking-tight', className)}>
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" className={inverted ? 'fill-white' : 'fill-teal-700'} />
        <path
          d="M16 6.5 8.5 9.4v6.1c0 4.8 3.1 8.6 7.5 10 4.4-1.4 7.5-5.2 7.5-10V9.4z"
          fill="none"
          strokeWidth="2"
          strokeLinejoin="round"
          className={inverted ? 'stroke-teal-700' : 'stroke-white'}
        />
        <path
          d="m12.3 16 2.6 2.6 4.9-5.2"
          fill="none"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={inverted ? 'stroke-teal-700' : 'stroke-white'}
        />
      </svg>
      <span className={inverted ? 'text-white' : 'text-slate-900'}>
        Authen<span className={inverted ? 'text-teal-200' : 'text-teal-700'}>Trace</span>
      </span>
    </span>
  );
}

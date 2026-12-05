import QrScannerEngine from 'qr-scanner';
import { CameraOff, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../lib/i18n';

/**
 * Full-screen camera scanner. Loaded on demand, so the scanning engine is not part of the
 * initial page. Uses the browser's native BarcodeDetector where available.
 */
export default function QrScanner({
  onResult,
  onClose,
}: {
  onResult: (text: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const onResultRef = useRef(onResult);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let done = false;
    const scanner = new QrScannerEngine(
      video,
      (result) => {
        if (done) return;
        done = true;
        scanner.stop();
        onResultRef.current(result.data);
      },
      {
        preferredCamera: 'environment',
        highlightScanRegion: true,
        highlightCodeOutline: true,
        maxScansPerSecond: 10,
      },
    );
    scanner.start().catch(() => setFailed(true));
    return () => {
      done = true;
      scanner.stop();
      scanner.destroy();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('scan.title')}
      className="fixed inset-0 z-50 flex flex-col bg-slate-950"
    >
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <p className="text-sm font-medium">{t('scan.title')}</p>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex size-10 items-center justify-center rounded-full hover:bg-white/10"
          aria-label={t('scan.close')}
        >
          <X className="size-5" aria-hidden />
        </button>
      </div>
      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        {failed ? (
          <div className="max-w-xs px-6 text-center text-slate-200">
            <CameraOff className="mx-auto size-10 text-slate-400" aria-hidden />
            <p className="mt-3 text-sm">{t('scan.noCamera')}</p>
          </div>
        ) : (
          <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
        )}
      </div>
    </div>
  );
}

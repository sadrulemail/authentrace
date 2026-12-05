import { ArrowLeft, SearchX } from 'lucide-react';
import { Logo } from '../components/Logo';
import { ButtonLink, EmptyState } from '../components/ui';

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4">
      <Logo className="mb-6 text-lg" />
      <EmptyState
        icon={SearchX}
        title="Page not found"
        action={
          <ButtonLink to="/" variant="secondary" icon={ArrowLeft}>
            Back to verification
          </ButtonLink>
        }
      >
        The link may be mistyped, or the page has moved. Product codes open at the address printed in their QR
        code.
      </EmptyState>
    </div>
  );
}

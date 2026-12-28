import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * The AI warning and the credit, once per page: at the end of the sheet on `/` and `/r`, at the end of the page
 * elsewhere. The layout does not render it.
 */
export default function FooterNote({ className }: { className?: string }) {
  return (
    <p className={cn('text-xs text-muted-foreground', className)}>
      Reviews are AI-generated. Always verify suggestions before applying them. Powered by{' '}
      <Button asChild variant="link">
        <a href="https://www.anthropic.com/claude" target="_blank" rel="noopener noreferrer">
          Claude
        </a>
      </Button>
      .
    </p>
  );
}

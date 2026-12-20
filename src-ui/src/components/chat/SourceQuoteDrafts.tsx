import { type DraftQuote, isCitation } from '../../utils/answer-quotes';
import { Button } from '../Button';
import { QuoteSourceLink } from './QuoteSourceLink';

export function SourceQuoteDrafts({
  quotes,
  origin,
  onRemove,
}: {
  quotes: readonly DraftQuote[];
  origin: string;
  onRemove: (index: number) => void;
}) {
  if (!quotes.length) return null;
  return (
    <section className="source-quote-drafts" aria-label="Quoted context">
      {quotes.map((quote, index) => {
        // Citations show as chips in the composer, not here.
        if (isCitation(quote)) return null;
        // Numbered among what this list shows, not the draft's citations.
        const position =
          quotes.slice(0, index).filter((saved) => !isCitation(saved)).length +
          1;
        const elsewhere = quote.origin !== origin;
        if ('kind' in quote && quote.kind === 'patch-comment') {
          return (
            <div className="source-quote-draft" key={`patch:${index}`}>
              <span>
                {elsewhere ? 'Comment from another Station' : quote.label}
              </span>
              <Button
                variant="ghost"
                onClick={() => onRemove(index)}
                aria-label={`Remove patch comment ${position}`}
              >
                Remove
              </Button>
            </div>
          );
        }
        if ('kind' in quote && quote.kind === 'terminal')
          return (
            <div
              className="source-quote-draft source-quote-draft--terminal"
              key={`terminal:${index}`}
            >
              <p className="source-quote-draft__label" title={quote.cwd}>
                {quote.cwd ? `Terminal · ${quote.cwd}` : 'Terminal'}
              </p>
              {elsewhere ? (
                <blockquote>This output belongs to another Station.</blockquote>
              ) : (
                <pre className="source-quote-draft__output">
                  {quote.excerpt}
                </pre>
              )}
              <Button
                variant="ghost"
                onClick={() => onRemove(index)}
                aria-label={`Remove terminal output ${position}`}
              >
                Remove
              </Button>
            </div>
          );
        return (
          <div
            className="source-quote-draft"
            key={`${quote.sessionId}:${quote.messageId}:${index}`}
          >
            <blockquote>
              {elsewhere
                ? 'This quote belongs to another Station.'
                : quote.excerpt}
            </blockquote>
            <QuoteSourceLink quote={quote}>Inspect source</QuoteSourceLink>
            <Button
              variant="ghost"
              onClick={() => onRemove(index)}
              aria-label={`Remove quote ${position}`}
            >
              Remove
            </Button>
          </div>
        );
      })}
    </section>
  );
}

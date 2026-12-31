'use client';

/**
 * The first tab stop of every page. It only moves the focus: following the link would write `#main` into the address,
 * where a review keeps the finding that is selected. Without JavaScript it is a plain link.
 */
export default function SkipLink() {
  return (
    <a
      href="#main"
      onClick={(event) => {
        event.preventDefault();
        // The page's content starts right below the header, so there is nothing to scroll to.
        document.getElementById('main')?.focus({ preventScroll: true });
      }}
      className="fixed top-1.5 left-2 z-(--z-toast) -translate-y-16 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:translate-y-0"
    >
      Skip to content
    </a>
  );
}

export interface SearchHit {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
}

interface SearchResultsProps {
  query: string;
  hits: SearchHit[];
}

export function SearchResults({ query, hits }: SearchResultsProps) {
  if (hits.length === 0) {
    return <p className="search-empty">No articles match “{query}”.</p>;
  }

  return (
    <ul className="search-results">
      {hits.map((hit) => (
        <li key={hit.id}>
          <a href={`/articles/${encodeURIComponent(hit.slug)}`}>{hit.title}</a>
          <p className="search-excerpt">{hit.excerpt}</p>
        </li>
      ))}
    </ul>
  );
}

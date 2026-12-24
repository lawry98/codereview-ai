import Link from 'next/link';
import { Code2, Gauge, Github } from 'lucide-react';
import { Button } from '@/components/ui/button';

const REPO_URL = 'https://github.com/lawry98/codereview-ai';

export default function Navbar() {
  return (
    <nav className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          <Link href="/" className="flex items-center gap-2 hover:opacity-80 transition-opacity">
            <Code2 className="h-6 w-6 text-primary" />
            <span className="text-xl font-bold bg-gradient-to-r from-primary to-blue-400 bg-clip-text text-transparent">
              CodeReview AI
            </span>
          </Link>

          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/evals">
                <Gauge className="h-4 w-4" />
                Evals
              </Link>
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                <Github className="h-4 w-4" />
                <span className="hidden sm:inline">GitHub</span>
              </a>
            </Button>
          </div>
        </div>
      </div>
    </nav>
  );
}

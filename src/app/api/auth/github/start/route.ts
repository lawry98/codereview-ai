/** Begins a sign-in: a form of our own page, answered with the way to GitHub. */
import { startSignIn } from '@/lib/account-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = startSignIn;

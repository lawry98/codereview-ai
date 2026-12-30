/** Where GitHub sends people back. This address is in the settings of the GitHub App (`app.yml`). */
import { completeSignIn } from '@/lib/account-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = completeSignIn;

/**
 * What a review loads the first time it is needed. A test file that imports this has all of it from the start. Without
 * it the first test that needs a part waits until that part is read and compiled, which takes seconds on a busy machine.
 * Test-only, and not for tests of the loading itself.
 */
import '@/components/activity/ActivityView';
import '@/components/launch/load-demo-examples';
import '@/components/Replayer';
import '@/components/source/highlighter';
import '@/components/source/ImprovedCode';
import '@/components/workspace/CopyByHand';
import '@/components/workspace/ReviewWorkspace';
import '@/components/workspace/ShortcutsDialog';
import '@/core/demo/schema';
import '@/core/evals/match';
import '@/lib/changed-words';

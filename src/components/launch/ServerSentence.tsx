'use client';

import { useCallback, useState, type CSSProperties } from 'react';

import { useServerInfo, type ServerInfo } from '@/components/launch/use-server-info';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** What follows the name of the model, and the room to keep beside the name: a little more than the words take. */
const SANDBOX_TEXTS: Readonly<Record<ServerInfo['sandbox'], { text: string; room: string }>> = {
  docker: { text: ' and a Docker sandbox.', room: '19em' },
  vercel: { text: ' and a Vercel sandbox.', room: '19em' },
  none: { text: ', no sandbox.', room: '14em' },
  // Nothing about it, rather than something that may be wrong in a moment.
  unknown: { text: '.', room: '8.5em' },
};

/** What `ServerLine` says, and nothing while that is not known. It asks the server when it is first shown. */
export default function ServerSentence({ byokActive }: { byokActive: boolean }) {
  const info = useServerInfo();
  if (info === null) return null;
  const { simulated, model, sandbox } = info;
  // The visitor's own key gets real reviews, also from a server that has none.
  if (simulated) return byokActive ? null : 'Without your own key, results here are simulated.';
  const { text, room } = SANDBOX_TEXTS[sandbox];
  return (
    <>
      This server runs <ModelName name={model} room={room} />
      {text}
    </>
  );
}

/**
 * The name of the model, cut where it would push the sentence onto another row. All of it is in the page for screen
 * readers, and in a hint on hover and focus.
 */
function ModelName({ name, room }: { name: string; room: string }) {
  const [cut, setCut] = useState(false);
  const watch = useCallback((element: HTMLElement) => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setCut(element.scrollWidth > element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const text = (
    <code
      ref={watch}
      tabIndex={cut ? 0 : undefined}
      style={{ '--room': room } as CSSProperties}
      className="inline-block max-w-[calc(100%-var(--room))] truncate rounded-sm align-bottom font-mono text-[0.96em] @max-[27.5em]:max-w-[calc(100%-8.5em)]"
    >
      {name}
    </code>
  );
  if (!cut) return text;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{text}</TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  );
}

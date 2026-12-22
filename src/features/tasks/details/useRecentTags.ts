import { useEffect, useState } from 'react';

import type { LocalMeta } from '../../../data/local';

/** The account's recently used tags, loaded once per `meta`; empty until (or if never) loaded. */
export function useRecentTags(meta: LocalMeta): string[] {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    meta.getRecentTags().then((tags) => { if (live) setRecent(tags); }, () => {});
    return () => { live = false; };
  }, [meta]);
  return recent;
}

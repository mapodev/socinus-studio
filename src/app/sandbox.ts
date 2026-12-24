/**
 * Whether the app runs in the App Sandbox (Mac App Store edition, `commands/sandbox.rs`): a few
 * choices are worded for it (the sync file is picked by its folder, Claude Desktop is set up by hand).
 */
import { useEffect, useState } from 'react';
import { inTauri, sandboxApi } from '../ipc/api';

export function useSandboxed(): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!inTauri()) return;
    let alive = true;
    void sandboxApi.cachedStatus().then((s) => alive && setActive(s?.active === true));
    return () => {
      alive = false;
    };
  }, []);
  return active;
}

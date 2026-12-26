/** One button's request: busy while it runs, a flag if it failed. */

import { useEffect, useRef, useState } from "react";

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await action();
    } catch {
      if (mounted.current) setFailed(true);
    }
    // Success normally closes the sheet, taking this with it.
    if (mounted.current) setBusy(false);
  };

  return { busy, failed, run };
}

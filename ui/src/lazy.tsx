import type { ComponentType } from "preact";
import { useEffect, useState } from "preact/hooks";

/**
 * A screen that's fetched the first time it's opened (its own small file in chunks/), so the app starts no slower.
 * If the file is gone because DanDroid updated while the app was open, the page reloads once to get the new files.
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>, quiet = false): ComponentType<P> {
  let ready: ComponentType<P> | null = null;
  return function Lazy(props: P) {
    const [C, setC] = useState<ComponentType<P> | null>(() => ready);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (C) return;
      let alive = true;
      load()
        .then((c) => {
          ready = c;
          if (alive) setC(() => c);
        })
        .catch(() => {
          let reloaded = false;
          try {
            reloaded = sessionStorage.getItem("md-chunk-reload") === "1";
            if (!reloaded) sessionStorage.setItem("md-chunk-reload", "1");
          } catch {
            /* no storage: just show the message */
          }
          if (!reloaded) location.reload();
          else if (alive) setFailed(true);
        });
      return () => void (alive = false);
    }, []);
    if (C) {
      try {
        sessionStorage.removeItem("md-chunk-reload");
      } catch {
        /* ignore */
      }
      return <C {...props} />;
    }
    if (quiet && !failed) return null; // part of a screen: nothing flashes while it loads
    return (
      <div class="page" role="status">
        <p class="muted">{failed ? "This screen couldn't load. Close and reopen DanDroid." : "Loading…"}</p>
      </div>
    );
  };
}

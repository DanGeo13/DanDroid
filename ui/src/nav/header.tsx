/** The one screen header every screen uses: Back, the screen named in black, an optional note and a right-hand action. */
import type { ComponentChildren } from "preact";
import { IconBack } from "../icons.tsx";

export function ScreenHeader({ title, sub, onBack, right }: { title: string; sub?: string; onBack?: () => void; right?: ComponentChildren }) {
  return (
    <div class="topbar">
      {onBack && <button class="icon-btn" onClick={onBack} aria-label="Back">
        <IconBack />
      </button>}
      <h1>
        {sub ? (
          <span>
            {title}
            <span class="sub">{sub}</span>
          </span>
        ) : (
          title
        )}
      </h1>
      {right}
    </div>
  );
}

/** The two headers every screen uses: one for the three tabs, one (with Back) for everything opened from them. */
import type { ComponentChildren } from "preact";
import { IconBack, IconGear, IconGrid, IconMenu } from "../icons.tsx";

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

/** What the tab headers open: always the same three places, in the same corners. */
export interface TabLinks {
  openChats: () => void;
  openHub: () => void;
  openSettings: () => void;
}

/** Chat, Tasks and Yours: chats on the left, the title (or the droid) in the middle, Apps and skills and Settings on the right. */
export function TabHeader({ title, middle, openChats, openHub, openSettings }: TabLinks & { title: string; middle?: ComponentChildren }) {
  return (
    <div class="topbar tab-top">
      <span class="tab-left">
        <button class="icon-btn chats-button" onClick={openChats} aria-label="Chats and bots">
          <IconMenu />
        </button>
      </span>
      {middle ? <>
        <h1 class="visually-hidden">{title}</h1>
        {middle}
      </> : <h1>{title}</h1>}
      <span class="tab-right">
        <button class="icon-btn" onClick={openHub} aria-label="Apps and skills">
          <IconGrid />
        </button>
        <button class="icon-btn" onClick={openSettings} aria-label="Settings">
          <IconGear />
        </button>
      </span>
    </div>
  );
}

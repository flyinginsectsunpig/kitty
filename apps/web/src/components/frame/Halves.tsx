import type { ColourName } from "@kitty/core";
import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import { AccountMenu, type User } from "./AccountMenu";
import { HomeLink } from "./Header";
import { Message, type FrameMessage } from "./Message";

/**
 * The page's frame. With room for it: two halves, the left in the group's colour and staying put, the right scrolling,
 * its contents at most 900 px wide. On a phone: the colour across the top with the title and `left` on it, then the rest.
 * There, with a `left`, what comes first on the right lies over the colour's edge, so it should be a card.
 *
 * It asks the server for nothing, so a client component can draw it too: pages get `user` from `currentUser()`.
 */
export function Halves({ colour, user, left, title, back, tabs, message = null, children }: {
  colour: ColourName;
  user: User | null;
  left: ReactNode;
  title?: string;
  /** Where the arrow before the title goes. */
  back?: string;
  /** Links between pages: under the title, or level with the account button on a screen with room for them there. */
  tabs?: ReactNode;
  message?: FrameMessage | null;
  children: ReactNode;
}) {
  return (
    <div data-colour={colour} className="halves frame min-h-dvh bg-(--bg) transition-colors duration-200 wide:grid wide:grid-cols-2 wide:bg-(--band)">
      <Message message={message} />

      <header className="flex items-center justify-between bg-(--band) px-4 transition-colors duration-200 wide:contents">
        <HomeLink user={user} className="wide:sticky wide:top-(--short) wide:z-10 wide:col-start-1 wide:row-start-1 wide:ml-7 wide:self-start wide:justify-self-start" />
        {tabs && (
          // Only where there's room for them all short of the account button; narrower, they stay under the title.
          <div className="hidden wide:z-30 wide:col-start-2 wide:row-start-1 wide:ml-[max(32px,(100%-900px)/2)] wide:mt-[14px] wide:max-w-[calc(100%-2*max(32px,(100%-900px)/2)-56px)] wide:self-start wide:justify-self-start min-[1100px]:block">{tabs}</div>
        )}
        {user && (
          // Level with the right edge of what's under it.
          <div className="wide:z-30 wide:col-start-2 wide:row-start-1 wide:mt-[18px] wide:mr-[max(32px,(100%-900px)/2)] wide:self-start wide:justify-self-end">
            <AccountMenu user={user} />
          </div>
        )}
      </header>

      <main className="wide:contents">
        <div
          className={`bg-(--band) px-4 transition-colors duration-200 ${left ? "pb-[46px]" : "pb-4"} wide:sticky wide:top-(--short) wide:col-start-1 wide:row-start-1 wide:flex wide:h-dvh wide:min-h-[620px] wide:flex-col wide:self-start wide:bg-transparent wide:px-7 wide:pt-[53px] wide:pb-[22px]`}
        >
          {title && (
            <div className="flex min-h-11 items-center gap-1 wide:min-h-[54px] wide:gap-3">
              {back && (
                <Link
                  href={back}
                  aria-label="Back"
                  className="-ml-2.5 flex size-11 shrink-0 items-center justify-center rounded-xl hover:bg-(--box) wide:ml-0 wide:size-[38px] wide:bg-(--card) wide:text-(--accent) wide:hover:bg-(--subtle)"
                >
                  <Icon name="back" size={20} />
                </Link>
              )}
              <h1 className="line-clamp-2 min-w-0 text-[22px] leading-[1.2] font-bold tracking-[-.02em] wrap-anywhere wide:text-[length:calc(26*var(--u))]">{title}</h1>
            </div>
          )}
          {tabs && <div className="mt-2 shrink-0 min-[1100px]:hidden">{tabs}</div>}
          {left}
        </div>

        <div className={`relative px-4 pb-10 ${left ? "-mt-[30px]" : "pt-4"} wide:col-start-2 wide:row-start-1 wide:mt-0 wide:min-h-dvh wide:rounded-tl-[32px] wide:bg-(--bg) wide:px-8 wide:pt-20`}>
          <div className="mx-auto max-w-[900px]">{children}</div>
        </div>
      </main>
    </div>
  );
}

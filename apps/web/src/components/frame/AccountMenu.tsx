"use client";

import { useCallback, useRef, useState } from "react";
import { signOutEverywhere } from "@/auth/sign-out";
import { Face } from "@/components/ui/Face";
import { Menu, type MenuItem } from "@/components/ui/Menu";

/** Who's signed in, as the pages get it from `currentUser()`. */
export type User = { name: string; email: string };

export const accountItems = (signOut: () => void): MenuItem[] => [
  { label: "Your groups", icon: "person", href: "/groups" },
  { label: "Your plans", icon: "calendar", href: "/plans" },
  { label: "Notifications", icon: "bell", href: "/settings/notifications" },
  { label: "Sign out", icon: "signOut", onSelect: signOut },
];

/** Your initial, top right, and the small menu under it. */
export function AccountMenu({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const signOut = useRef<HTMLFormElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="relative flex">
      <button
        type="button"
        aria-label="Your account"
        aria-haspopup="menu"
        aria-expanded={open}
        className="-m-1 rounded-full p-1"
        onClick={(e) => {
          e.currentTarget.focus(); // Safari doesn't by itself, and the menu gives the focus back to what had it
          setOpen(!open);
        }}
      >
        <Face name={user.name} size={36} />
      </button>
      {open && (
        <Menu
          label="Your account"
          items={accountItems(() => signOut.current?.requestSubmit())}
          onClose={close}
          className="top-[46px] right-0 w-[250px]"
          top={
            <>
              <b className="block truncate font-semibold">{user.name}</b>
              <small className="block truncate text-[13px] text-(--muted)">{user.email}</small>
            </>
          }
        />
      )}
      {/* A form, outside the menu that closes: called straight from a press, Next tries to fetch Keycloak's page before going to it. */}
      <form ref={signOut} action={signOutEverywhere} hidden />
    </div>
  );
}

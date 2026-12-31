import type { Metadata } from "next";
import { CompanionPage, Outside, Part } from "@/components/Companion";
import { PROJECT_URL, RELEASES_URL } from "@/lib/companion";

export const metadata: Metadata = { title: "Support — Kitty" };

export default function SupportPage() {
  return (
    <CompanionPage title="Support">
      <Part title="Getting the app">
        <p>
          Kitty runs on Android phones. Download the latest .apk from{" "}
          <Outside href={RELEASES_URL}>the releases page</Outside>.
        </p>
      </Part>
      <Part title="A link that won't open">
        <p>Invites and drafts expire, and each works once. Ask whoever sent it for a new one. At a table, scan the QR code again.</p>
      </Part>
      <Part title="Can't sign in">
        <p>Tap Forgot password? on the sign-in page, and Kitty emails you a link to choose a new one.</p>
      </Part>
      <Part title="A table you can't join">
        <p>Once the host confirms or cancels a bill, it closes. Ask them what you owe.</p>
      </Part>
      <Part title="Something's broken">
        <p>
          Tell us on <Outside href={`${PROJECT_URL}/issues`}>Kitty&apos;s GitHub page</Outside>. Anyone can read what&apos;s written there, so leave out
          invite links, table codes, email addresses and what anyone owes.
        </p>
      </Part>
    </CompanionPage>
  );
}

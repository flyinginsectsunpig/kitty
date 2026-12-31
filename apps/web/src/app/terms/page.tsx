import type { Metadata } from "next";
import { CompanionPage, Part } from "@/components/Companion";

export const metadata: Metadata = { title: "Terms — Kitty" };

export default function TermsPage() {
  return (
    <CompanionPage title="Terms">
      <Part title="What Kitty does">
        <p>Kitty keeps track of who paid and who owes what. It doesn&apos;t hold, move or lend money: you pay each other yourselves, then record it.</p>
      </Part>
      <Part title="Check the numbers">
        <p>
          The amounts are only as right as what people enter. Receipts read from a photo, exchange rates and anything an assistant drafts can be wrong,
          so check them before you save or pay.
        </p>
      </Part>
      <Part title="Using it fairly">
        <p>
          Add people, bills and photos only when you&apos;re allowed to share them with the group. Keep invite links and table codes for the people
          they&apos;re meant for, and your password to yourself.
        </p>
      </Part>
      <Part title="No promises">
        <p>Kitty is free. It may change, stop for a while or lose something, so keep your own record of anything that matters.</p>
      </Part>
    </CompanionPage>
  );
}

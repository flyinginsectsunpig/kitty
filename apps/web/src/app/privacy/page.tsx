import type { Metadata } from "next";
import Link from "next/link";
import { CompanionPage, Part } from "@/components/Companion";

export const metadata: Metadata = { title: "Privacy — Kitty" };

/** What Kitty does with what it's given, as the code does it today. Change it when that changes. */
export default function PrivacyPage() {
  return (
    <CompanionPage title="Privacy">
      <Part title="Your account">
        <p>Kitty keeps your name and email address, so you can sign in and the people in your groups can see who you are.</p>
      </Part>
      <Part title="What your groups see">
        <p>
          Everyone in a group sees its expenses, payments, shared plans and history, including what was added before they joined. Bills you mark as
          personal, and your income, are only shown to you.
        </p>
      </Part>
      <Part title="Joining a table as a guest">
        <p>
          You give a name and nothing else. Everyone at that table sees it beside what you tapped. A cookie on your phone lets you back in to that one
          bill, and it expires. Signing in keeps you signed in with a cookie too. This site has no advertising or tracking cookies.
        </p>
      </Part>
      <Part title="Receipts and Ask Kitty">
        <p>
          Kitty reads the words on a receipt photo itself. It takes out card numbers, phone numbers and names it finds labelled on it before a language
          model sorts the rest into items. That can miss something, so don&apos;t photograph what you wouldn&apos;t share.
        </p>
        <p>What you type to Kitty in your own words goes to the language model as you wrote it. The model may be run by another company, such as Google.</p>
      </Part>
      <Part title="Notifications">
        <p>Phone notifications are delivered through Google&apos;s Firebase, and emails through a mail service. You choose which ones you get in the app.</p>
      </Part>
      <Part title="Questions">
        <p>
          The <Link href="/support" className="font-semibold text-(--link) underline underline-offset-4">support page</Link> says where to ask.
        </p>
      </Part>
    </CompanionPage>
  );
}

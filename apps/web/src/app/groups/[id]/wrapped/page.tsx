import { builtinWrapped, wrappedRange, type WrappedPreset, type WrappedWords } from "@kitty/core";
import Link from "next/link";
import { GroupNav } from "@/components/GroupNav";
import { WrappedStory } from "@/components/WrappedStory";
import { wrappedWords } from "@/lib/ai";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";

const PRESETS: { value: WrappedPreset; label: string }[] = [
  { value: "everything", label: "Everything" },
  { value: "thisYear", label: "This year" },
  { value: "thisMonth", label: "This month" },
  { value: "lastMonth", label: "Last month" },
];

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dateOrUndefined = (v?: string) => (v && ISO.test(v) ? v : undefined);
/** Today in South Africa, as "YYYY-MM-DD". */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg" }).format(new Date());

export default async function WrappedPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ range?: string; from?: string; to?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const { ledger, group } = await loadGroup(id);

  // Custom dates win over a preset; dates the wrong way round are ignored rather than an error page.
  const from = dateOrUndefined(sp.from);
  const to = dateOrUndefined(sp.to);
  const custom = (from || to) && !(from && to && from > to) ? { from, to } : null;
  const preset = PRESETS.find((p) => p.value === sp.range)?.value ?? "everything";
  const range = custom ?? wrappedRange(preset, today());

  const facts = unwrap(await ledger.GET("/groups/{groupId}/wrapped", { params: { path: { groupId: id }, query: range } }));
  let words: WrappedWords = builtinWrapped(facts);
  if (!facts.empty) {
    const ai = await wrappedWords(id, range.from, range.to);
    if (!("error" in ai)) words = ai; // the AI service isn't there or refused: Kitty's own lines
  }

  return (
    <section className="space-y-6">
      <GroupNav groupId={id} groupName={group.name} active="" />
      <div>
        <h1 className="text-2xl font-bold">Kitty Wrapped</h1>
        <p className="text-sm text-stone-500">The story of what this group spent.</p>
      </div>

      <div className="space-y-3">
        <nav aria-label="Dates" className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <Link key={p.value} href={`/groups/${id}/wrapped?range=${p.value}`} aria-current={!custom && p.value === preset ? "page" : undefined}
              className="rounded-full border border-stone-200 px-3 py-1 text-sm aria-[current=page]:border-brand-600 aria-[current=page]:bg-brand-50 dark:border-stone-700 dark:aria-[current=page]:bg-stone-900">
              {p.label}
            </Link>
          ))}
        </nav>
        <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-stone-500">From</span>
            <input type="date" name="from" defaultValue={custom?.from} className="field py-1.5" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-stone-500">To</span>
            <input type="date" name="to" defaultValue={custom?.to} className="field py-1.5" />
          </label>
          <button type="submit" className="btn-secondary">Show these dates</button>
        </form>
      </div>

      {facts.empty ? (
        <p className="card text-sm text-stone-500">
          Nothing was spent in these dates.
          {facts.excludedCount > 0 && ` ${facts.excludedCount} ${facts.excludedCount === 1 ? "expense has" : "expenses have"} no exchange rate yet.`}
        </p>
      ) : (
        <WrappedStory key={`${range.from}:${range.to}`} facts={facts} words={words} />
      )}
    </section>
  );
}

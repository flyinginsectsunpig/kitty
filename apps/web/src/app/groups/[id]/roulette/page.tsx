import { PlainPage } from "@/components/frame/PlainPage";
import { Roulette } from "@/components/Roulette";
import { loadGroup } from "@/lib/group-context";

export default async function RoulettePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { group, me } = await loadGroup(id);

  return (
    <PlainPage title="Who pays?" back={`/groups/${id}`} group={group}>
      <p className="text-sm text-stone-500">Kitty picks someone at random. Everyone in the group sees the result.</p>
      <Roulette groupId={id} members={group.members.map((m) => ({ id: m.id, displayName: m.id === me.id ? "You" : m.displayName }))} />
    </PlainPage>
  );
}

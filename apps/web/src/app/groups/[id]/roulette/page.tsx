import { GroupNav } from "@/components/GroupNav";
import { Roulette } from "@/components/Roulette";
import { loadGroup } from "@/lib/group-context";

export default async function RoulettePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { group, me } = await loadGroup(id);

  return (
    <section className="space-y-6">
      <GroupNav groupId={id} groupName={group.name} active="" />
      <div>
        <h1 className="text-2xl font-bold">Who pays?</h1>
        <p className="text-sm text-stone-500">Kitty picks someone at random. Everyone in the group sees the result.</p>
      </div>
      <Roulette groupId={id} members={group.members.map((m) => ({ id: m.id, displayName: m.id === me.id ? "You" : m.displayName }))} />
    </section>
  );
}

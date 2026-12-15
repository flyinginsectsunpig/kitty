import { activityLine, activityText, loadActivity } from "@kitty/core";
import { PlainPage } from "@/components/frame/PlainPage";
import { GroupTabs } from "@/components/GroupNav";
import { loadGroup } from "@/lib/group-context";
import { unwrap } from "@/lib/ledger";

export default async function ActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ledger, group, me } = await loadGroup(id);
  const people = { meUserId: me.userId, members: group.members };
  const feed = unwrap(
    await loadActivity((before) => ledger.GET("/groups/{groupId}/activity", { params: { path: { groupId: id }, query: { limit: 100, before } } }), people),
  );

  return (
    <PlainPage title={group.name} back="/groups" group={group}>
      <GroupTabs groupId={id} active="/activity" />
      <ol className="card divide-y divide-stone-100 p-0 dark:divide-stone-800">
        {feed.map((a) => {
          const line = activityLine(a, people);
          if (!line) return null;
          return (
            <li key={a.id} className="px-4 py-3 text-sm">
              <p>{activityText(line)}</p>
              {line.detail && <p className="text-xs text-stone-500">{line.detail}</p>}
              <time className="text-xs text-stone-500" dateTime={a.at}>
                {new Date(a.at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}
              </time>
            </li>
          );
        })}
      </ol>
    </PlainPage>
  );
}

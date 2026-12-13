import { errorMessage, isUuid } from "@kitty/core";
import { Stack, useLocalSearchParams } from "expo-router";
import { Fragment } from "react";
import { Text, View } from "react-native";
import { LoadState } from "../../../../components/Screen";
import { groupContext, GroupProvider } from "../../../../group/GroupContext";
import { groupScreenOptions } from "../../../../groups/screenOptions";
import { TellKittyProvider } from "../../../../groups/TellKitty";
import { useCachedLoad } from "../../../../hooks/useCachedLoad";
import { useLedger } from "../../../../ledger";
import { font, makeStyles, space } from "../../../../theme";

/** Every screen inside a group shares one load of the group and the signed-in user's place in it. */
export default function GroupLayout() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (!isUuid(id)) return <NotFound />;
  return <LoadedGroup id={id} />;
}

function LoadedGroup({ id }: { id: string }) {
  const ledger = useLedger();
  const state = useCachedLoad(`group:${id}`, async () => {
    const [group, me] = await Promise.all([ledger.GET("/groups/{groupId}", { params: { path: { groupId: id } } }), ledger.GET("/me")]);
    if (group.data === undefined) return group;
    if (me.data === undefined) return { ...me, data: undefined };
    return { ...group, data: { group: group.data, userId: me.data.id } };
  }, [ledger, id]);

  return (
    <LoadState state={state}>
      {({ group, userId }) => {
        const value = groupContext(group, userId, state.reload);
        if (!value) return <NotFound />;
        // Until the next group has loaded, `group` is still the one before it: none of its screens may run under this address.
        const here = group.id.toLowerCase() === id.toLowerCase();
        return (
          <GroupProvider value={value}>
            <TellKittyProvider groupId={group.id}>
              {/* A link to another group reuses this navigator. The key starts its screens afresh, so no figure, scroll
                  position or half-filled form of the first group shows under the second one's name. */}
              <Stack
                screenOptions={({ route }) => groupScreenOptions(route.name, group.name)}
                screenLayout={({ children }) =>
                  here ? <Fragment key={group.id}>{children}</Fragment> : <LoadState state={{ ...state, data: null }}>{() => null}</LoadState>
                }
              />
            </TellKittyProvider>
          </GroupProvider>
        );
      }}
    </LoadState>
  );
}

function NotFound() {
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <Text style={styles.muted}>{errorMessage("not_found")}</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  center: { flex: 1, padding: space.xl, justifyContent: "center", backgroundColor: c.bg },
  muted: { color: c.muted, fontSize: font.base, textAlign: "center" },
}));

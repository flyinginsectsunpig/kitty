import { Tabs } from "expo-router";
import { TabIcon } from "../../../components/TabIcon";
import { fonts, useColors } from "../../../theme";

/** Home, Groups, Personal and Me. Everything else (a group, invites, settings screens) opens over the tabs, without the bar. */
export default function TabsLayout() {
  const c = useColors();
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: c.brand600,
        tabBarInactiveTintColor: c.muted,
        tabBarStyle: { backgroundColor: c.card, borderTopColor: c.border },
        tabBarLabelStyle: { fontFamily: fonts.semibold, fontSize: 12 },
        headerStyle: { backgroundColor: c.bg },
        headerTitleStyle: { fontFamily: fonts.bold, color: c.text },
        headerShadowVisible: false,
      }}
    >
      <Tabs.Screen name="home" options={{ title: "Home", headerShown: false, tabBarIcon: ({ color }) => <TabIcon name="home" color={color} /> }} />
      <Tabs.Screen name="groups" options={{ title: "Your groups", tabBarLabel: "Groups", tabBarIcon: ({ color }) => <TabIcon name="groups" color={color} /> }} />
      <Tabs.Screen name="personal" options={{ title: "Personal", tabBarIcon: ({ color }) => <TabIcon name="personal" color={color} /> }} />
      <Tabs.Screen name="account" options={{ title: "Me", headerShown: false, tabBarIcon: ({ color }) => <TabIcon name="me" color={color} /> }} />
    </Tabs>
  );
}

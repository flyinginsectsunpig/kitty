import AsyncStorage from "@react-native-async-storage/async-storage";

// The server can't be told "Keep mine", so this phone remembers which photo's question was answered, per bill.
const key = (sessionId: string) => `kitty.table.answered.${sessionId}`;

export async function loadAnswered(sessionId: string): Promise<string | null> {
  return AsyncStorage.getItem(key(sessionId));
}

export async function saveAnswered(sessionId: string, scanId: string): Promise<void> {
  await AsyncStorage.setItem(key(sessionId), scanId);
}

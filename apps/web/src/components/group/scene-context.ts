"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { SceneData } from "@/lib/scene";

export type TableOver = { middle: ReactNode; all: boolean; included?: string[]; toggle?: (memberId: string) => void };

export type Scene = {
  /** What's shown now. */
  data: SceneData;
  /** Pointing at an expense: each person's share on their seat. Null stops. */
  point(shares: { memberId: string; minor: number }[] | null, currency?: string): void;
  /** A form takes the middle of the table over; `all` seats everyone. Null gives it back. */
  table(over: TableOver | null): void;
  /** Whom the cat looks at. */
  look(memberId: string | null): void;
  say(message: string, tone?: "good" | "bad"): void;
  /** While a save is on its way: the table keeps what it shows, so a new balance can't come before the cat has dealt it. Each hold needs its release. */
  hold(): void;
  release(): void;
};

export const SceneContext = createContext<Scene | null>(null);

/** For anything inside a group's layout. */
export function useScene(): Scene {
  const scene = useContext(SceneContext);
  if (!scene) throw new Error("useScene is for what's inside a group's layout.");
  return scene;
}

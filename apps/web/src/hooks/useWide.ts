"use client";

import { useMedia } from "./useMedia";

/** Whether there's room for two halves: the same question as `wide:` in a class. False on the server, right once it's on screen. */
export const useWide = (): boolean => useMedia("(width > 860px)");

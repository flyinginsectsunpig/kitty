"use client";

import { useMedia } from "./useMedia";

/** Whether the computer is set to reduce motion. False on the server, right once it's on screen. */
export const useReducedMotion = (): boolean => useMedia("(prefers-reduced-motion: reduce)");

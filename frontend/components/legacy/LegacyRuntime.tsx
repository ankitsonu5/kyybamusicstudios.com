"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain JS ported from the WP theme
import { bootLegacyTheme } from "./theme.js";

/** Boots the old theme's DOM behaviours after every route render. */
export function LegacyRuntime() {
  const pathname = usePathname();
  useEffect(() => {
    document.documentElement.classList.replace("no-js", "js");
    bootLegacyTheme();
  }, [pathname]);
  return null;
}

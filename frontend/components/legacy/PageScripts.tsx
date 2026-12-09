"use client";

import { useEffect } from "react";

/**
 * Runs the small inline scripts that WordPress pages shipped with (FAQ
 * accordions, scrolly sections, table-of-contents builders). They were authored
 * by the site owner and migrated verbatim from the theme output.
 */
export function PageScripts({ scripts, bodyClass }: { scripts: string[]; bodyClass: string }) {
  useEffect(() => {
    const prev = document.body.className;
    if (bodyClass) document.body.className = bodyClass;
    for (const code of scripts) {
      try {
        new Function(code)();
      } catch (err) {
        console.warn("[legacy script]", err);
      }
    }
    return () => {
      document.body.className = prev;
    };
  }, [scripts, bodyClass]);
  return null;
}

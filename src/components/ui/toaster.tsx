"use client";

import { Toaster as Sonner } from "sonner";

export function Toaster() {
  return (
    <Sonner
      position="bottom-right"
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-[min(22rem,calc(100vw-2rem))] items-start gap-2.5 rounded-md border border-ink bg-ink px-3.5 py-2.5 text-base text-paper shadow-pop",
          error: "!border-bad !bg-bad",
          title: "font-semibold leading-snug",
          description: "text-sm opacity-85",
          icon: "mt-0.5",
        },
      }}
    />
  );
}

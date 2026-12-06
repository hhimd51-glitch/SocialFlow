"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

/**
 * Shows a message that arrived in the URL (after an OAuth round trip the
 * result comes back as `?connected=…` or `?error=…`) and then cleans the URL,
 * so a reload does not show it again.
 */
export function FlashToast({ message, tone }: { message: string; tone: "ok" | "bad" }) {
  const router = useRouter();
  const pathname = usePathname();
  const shown = useRef(false);

  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    if (tone === "ok") toast.success(message);
    else toast.error(message, { duration: 8000 });
    router.replace(pathname, { scroll: false });
  }, [message, tone, router, pathname]);

  return null;
}

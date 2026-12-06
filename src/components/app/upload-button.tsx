"use client";

import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { ACCEPT_ATTRIBUTE, MAX_UPLOAD_MB, uploadFile } from "@/lib/client/upload";

/** Picks one or more files and uploads them to the media library, one after another. */
export function UploadButton({ slug }: { slug: string }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [percent, setPercent] = useState<number | null>(null);

  async function upload(files: File[]) {
    for (const file of files) {
      setPercent(0);
      const outcome = await uploadFile(slug, file, (fraction) => setPercent(Math.round(fraction * 100)));
      if (outcome.ok) toast.success(t("media.uploaded"), { description: file.name });
      else toast.error(t(`composer.errors.${outcome.error === "forbidden" ? "upload_failed" : outcome.error}`, { max: MAX_UPLOAD_MB }), { description: file.name });
    }
    setPercent(null);
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // Clear the field so that picking the same file again fires a change.
          event.target.value = "";
          if (files.length) void upload(files);
        }}
      />
      <Button variant="primary" disabled={percent !== null} onClick={() => input.current?.click()}>
        <Upload aria-hidden />
        {percent === null ? t("media.upload") : t("composer.uploading", { percent })}
      </Button>
    </>
  );
}

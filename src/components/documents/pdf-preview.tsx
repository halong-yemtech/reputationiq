"use client";

import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

/*
 * A PDF shown inside the page: fetched once, held as a blob URL (so the
 * site's no-framing headers do not apply), with "Open in a new tab" and
 * "Download" for browsers that will not show a PDF in a frame (most phones).
 */

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "error"; message: string };

async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (body && typeof body.error === "string") return body.error;
  return response.status === 404 ? "The document was not found." : "The preview could not be made. Try again.";
}

export function usePdfPreview() {
  const [state, setState] = useState<PreviewState>({ status: "idle" });
  const url = useRef<string | null>(null);
  const request = useRef(0);

  const close = useCallback(() => {
    request.current += 1;
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    setState({ status: "idle" });
  }, []);

  const show = useCallback(async (load: () => Promise<Response>) => {
    const id = (request.current += 1);
    setState({ status: "loading" });
    try {
      const response = await load();
      if (!response.ok) {
        const message = await errorMessage(response);
        if (id === request.current) setState({ status: "error", message });
        return;
      }
      const blob = new Blob([await response.arrayBuffer()], { type: "application/pdf" });
      if (id !== request.current) return;
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(blob);
      setState({ status: "ready", url: url.current });
    } catch {
      if (id === request.current) setState({ status: "error", message: "The preview could not be loaded. Check the connection and try again." });
    }
  }, []);

  return { state, show, close };
}

export function PdfPreviewDialog({
  preview,
  title,
  description,
  fileName,
}: {
  preview: ReturnType<typeof usePdfPreview>;
  title: string;
  description?: ReactNode;
  fileName: string;
}) {
  const { state } = preview;
  return (
    <Dialog open={state.status !== "idle"} onOpenChange={(open) => (open ? undefined : preview.close())}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <div className="relative h-[70vh] min-h-80 overflow-hidden rounded-md border bg-surface-200">
          {state.status === "ready" ? (
            <iframe src={state.url} title={title} className="size-full" />
          ) : state.status === "error" ? (
            <p className="p-4 text-sm text-destructive">{state.message}</p>
          ) : (
            <div className="flex size-full items-center justify-center">
              <Spinner />
            </div>
          )}
        </div>
        <DialogFooter>
          {state.status === "ready" ? (
            <>
              <Button asChild variant="outline" size="sm">
                <a href={state.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLinkIcon /> Open in a new tab
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={state.url} download={fileName}>
                  <DownloadIcon /> Download
                </a>
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

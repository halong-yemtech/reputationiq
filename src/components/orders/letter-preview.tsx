"use client";

import type { ReactNode } from "react";
import { PdfPreviewDialog, usePdfPreview } from "@/components/documents/pdf-preview";

/** Opens an order's stored letter of authorisation in a viewer inside the customer file. */
export function LetterPreviewButton({ orderId, orderLabel, fileName, children }: { orderId: string; orderLabel: string; fileName: string; children: ReactNode }) {
  const preview = usePdfPreview();
  return (
    <>
      <button
        type="button"
        onClick={() => preview.show(() => fetch(`/api/orders/${orderId}/authorisation`, { cache: "no-store" }))}
        className="inline-flex items-center gap-1.5 text-left font-medium text-brand-link hover:underline"
      >
        {children}
      </button>
      <PdfPreviewDialog
        preview={preview}
        title={`Letter of authorisation · ${orderLabel}`}
        description="As it was made with the order and stored. It cannot be changed."
        fileName={fileName}
      />
    </>
  );
}
